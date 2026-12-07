/**
 * Display helpers for `sequant run` — pre-run config block + post-run summary.
 *
 * Kept separate from run.ts so the adapter stays thin (see AC-2 of #503).
 *
 * As of #618, the post-run summary delegates to the unified RunRenderer when
 * one is provided. The renderless path (used by --experimental-tui and tests)
 * falls back to `renderRunSummary` so output stays consistent across modes.
 */

import chalk from "chalk";
import { ui, colors } from "../lib/cli-ui.js";
import { renderRunSummary } from "../lib/cli-ui/run-renderer.js";
import type {
  IssueSummary,
  RunRenderer,
} from "../lib/cli-ui/run-renderer-types.js";
import type {
  ResolvedRun,
  RunResult,
} from "../lib/workflow/run-orchestrator.js";
import {
  BillingError,
  RateLimitError,
  formatRateLimitMessage,
  isBillingFailure,
} from "../lib/errors.js";
import { latestWhere } from "../lib/workflow/latest-phase.js";
import { LOOP_PHASE } from "../lib/workflow/status-derivation.js";
import type { IssueResult } from "../lib/workflow/types.js";

/**
 * Print pre-run config block.
 *
 * Columnar alignment via 15-char label padding. Conditional rows only
 * appear when non-default, matching the pre-#503 format.
 */
export function displayConfig(r: ResolvedRun): void {
  const pad = (label: string) => label.padEnd(15);
  const row = (label: string, value: string) =>
    console.log(chalk.gray(`  ${pad(label)}${value}`));

  row("Stack", r.stack);

  if (r.autoDetectPhases) {
    row("Phases", "auto-detect from labels");
  } else {
    row("Phases", r.config.phases.join(" → "));
  }

  row(
    "Mode",
    r.config.sequential
      ? "sequential (stop-on-failure)"
      : `parallel (concurrency: ${r.config.concurrency})`,
  );

  if (r.config.qualityLoop) {
    row("Quality loop", `enabled (max ${r.config.maxIterations} iterations)`);
  }
  if (r.mergedOptions.testgen) row("Testgen", "enabled");
  if (r.config.noSmartTests) row("Smart tests", "disabled");
  if (r.config.dryRun) {
    console.log(chalk.yellow(`  !  DRY RUN - no actual execution`));
  }
  if (r.logEnabled) row("Logging", "JSON");
  if (r.stateEnabled) row("State", "enabled");
  if (r.mergedOptions.force) {
    console.log(chalk.yellow(`  ${pad("Force")}enabled (bypass state guard)`));
  }
  if (r.issueNumbers.length > 0) {
    row("Issues", r.issueNumbers.map((n) => `#${n}`).join(", "));
  }
  if (r.worktreeIsolationEnabled) {
    console.log(chalk.gray(`  Worktree isolation: enabled`));
  }
  if (r.baseBranch) {
    console.log(chalk.gray(`  Base branch: ${r.baseBranch}`));
  }
  if (r.mergedOptions.chain) {
    console.log(
      chalk.gray(`  Chain mode: enabled (each issue branches from previous)`),
    );
  }
  // #795 deliberately prints nothing for `--qa-gate`: the old
  // `QA gate: enabled (chain waits for QA pass)` line advertised gating the
  // flag never performed. `runCommand` prints a deprecation notice instead.
}

/**
 * Convert workflow `IssueResult` to renderer `IssueSummary`.
 */
function toIssueSummary(r: IssueResult): IssueSummary {
  // #766: the reason to show is the LAST failing attempt, not the first.
  // `phaseResults` accumulates every attempt across every quality-loop
  // iteration, so `.find()` (first-wins) rendered a stale first-iteration
  // reason: #762's cell read `Timeout after 1800s` when its real last failure
  // was an API drop. `verdict`/`unmetCount` below hang off the same entry, so
  // they were stale for the same reason. `loop` is excluded on the same grounds
  // the card and log exclude it (see `status-derivation.ts`) — it is auxiliary
  // recovery, and a trailing loop failure would mask the phase that actually
  // failed. Reverse scan rather than `findLast`: tsconfig pins `lib: ES2022`
  // and `findLast` is ES2023.
  const failedPhase = latestWhere(
    r.phaseResults,
    (p) => !p.success && p.phase !== LOOP_PHASE,
  );
  const summary: IssueSummary = {
    issueNumber: r.issueNumber,
    success: r.success,
    durationSeconds: r.durationSeconds,
    phases: r.phaseResults.map((p) => ({ name: p.phase, success: p.success })),
    loopTriggered: r.loopTriggered,
    prNumber: r.prNumber,
    prUrl: r.prUrl,
    prSkippedReason: r.prSkippedReason,
  };
  if (!r.success) {
    // #879: a PR-creation failure has no failed phase — fall back to its error
    // so the summary cell reads the real reason, not the useless "phase failed".
    summary.failureReason =
      failedPhase?.error ??
      r.abortReason ??
      r.prCreationError ??
      `${failedPhase?.phase ?? "phase"} failed`;
    if (failedPhase?.verdict) {
      summary.qaVerdict = String(failedPhase.verdict);
    }
    // #1689: count the issue's `not_met` ACs, not QA's gap bullets (which
    // include non-AC items). An unparsed QA output still yields one `unknown`
    // entry per declared AC, so "parsed" means at least one status is not
    // `unknown`; otherwise fall back to the gap count.
    const acStatuses = failedPhase?.acStatuses;
    if (acStatuses?.some((a) => a.status !== "unknown")) {
      summary.unmetCount = acStatuses.filter(
        (a) => a.status === "not_met",
      ).length;
    } else if (failedPhase?.summary?.gaps?.length !== undefined) {
      summary.unmetCount = failedPhase.summary.gaps.length;
    }
  }
  return summary;
}

/**
 * Detect a chain halted by a rate-limit/billing failure and build the summary
 * notice for it (#761 AC-5). Returns null when the run wasn't a chain, no
 * issue failed, or the halting failure wasn't rate-limit-classified.
 *
 * Extracted from `displaySummary` so the halt-and-print decision is testable
 * standalone — the same treatment #760 gave `planChainResumeFromState` when it
 * hit the executeSequential testability wall.
 *
 * The failing phase is found with the same reverse non-loop scan as
 * `toIssueSummary` (#766): the classification must describe the LAST attempt,
 * not a stale first-iteration failure.
 *
 * @internal Exported for testing
 */
export function buildRateLimitHaltNotice(
  results: IssueResult[],
  chainEnabled: boolean,
): { issueNumber: number; label: string } | null {
  if (!chainEnabled) return null;
  // Chain mode halts at the first failed link, so at most one failed issue
  // exists; scan defensively anyway.
  for (const r of results) {
    if (r.success) continue;
    const failedPhase = latestWhere(
      r.phaseResults,
      (p) => !p.success && p.phase !== LOOP_PHASE,
    );
    const err = failedPhase?.structuredError;
    if (err instanceof RateLimitError || err instanceof BillingError) {
      // Event-derived errors get their message from formatRateLimitMessage, so
      // re-deriving from metadata is exact and includes resetsAt. But errors
      // from the assistant-error channel carry no billing/reset metadata —
      // re-deriving there would mislabel a BillingError as "Rate limited"
      // (isBillingFailure({}) is false) — so fall back to the typed message
      // when the metadata carries no signal.
      const label =
        err.metadata.resetsAt !== undefined || isBillingFailure(err.metadata)
          ? formatRateLimitMessage(err.metadata)
          : err.message;
      return { issueNumber: r.issueNumber, label };
    }
  }
  return null;
}

/**
 * Print post-run summary: per-issue grid, log path, reflection, tips.
 *
 * If a renderer is provided (default path), delegate to its `renderSummary`
 * so the live zone is torn down cleanly first. Otherwise, fall back to the
 * shared `renderRunSummary` helper (used by tests and TUI mode).
 */
export function displaySummary(
  result: RunResult,
  renderer?: RunRenderer | null,
): void {
  const { results, logPath, config, mergedOptions } = result;
  if (results.length === 0) return;

  const issueSummaries = results.map(toIssueSummary);
  // #867: run wall clock, computed once by the orchestrator (RunResult), NOT
  // `results.reduce(sum + durationSeconds)`. Under --parallel that sum
  // double-counts overlapping issues and over-reports by ~the concurrency
  // factor (a 36m 18s run printed 1h 12m at concurrency 3). The orchestrator is
  // the only component that brackets the whole run, so it owns this value.
  const totalSeconds = result.wallClockDurationSeconds;

  if (renderer) {
    renderer.renderSummary({
      issues: issueSummaries,
      totalDurationSeconds: totalSeconds,
      logPath,
      dryRun: config.dryRun,
      cost: result.cost,
    });
  } else {
    renderRunSummary({
      issues: issueSummaries,
      totalDurationSeconds: totalSeconds,
      logPath,
      dryRun: config.dryRun,
      cost: result.cost,
    });
  }

  // #817: when `--ready-gate` ran, surface each issue's gate outcome (threshold
  // reached vs guard halt) in the summary the same way `sequant ready` reports
  // it — the "never merged" contract and stop reason are the human's cue to
  // review and merge manually. Only issues that actually ran the gate carry it.
  //
  // A gate that *failed* is listed here too. It is non-fatal (the PR still
  // opens), but omitting it would make a run whose gate crashed look exactly
  // like one that gated cleanly — the user opted into a second look and needs
  // to know it never happened.
  const gated = results.filter((r) => r.readyGate || r.readyGateError);
  if (gated.length > 0) {
    console.log(colors.muted("  Ready gate (#817) — never merged:"));
    for (const r of gated) {
      if (!r.readyGate) {
        console.log(
          `     #${r.issueNumber}: ${colors.warning("✗ gate did not run")} · ${r.readyGateError} · PR opened ungated — re-run \`sequant ready ${r.issueNumber}\``,
        );
        continue;
      }
      const g = r.readyGate;
      const label = g.ready
        ? colors.success(`✓ ${g.reason}`)
        : colors.warning(`⚠️  ${g.reason}`);
      console.log(
        `     #${r.issueNumber}: ${label} · policy \`${g.policy}\` · ${g.iterations} QA pass(es) · status \`${g.issueStatus}\``,
      );
    }
    console.log("");
  }

  // #1652 (E-4): an AC whose Evidence names an env file, a production CLI or
  // a live URL is a person's to run. Printed from the classifier, not from
  // the QA output: whether the qa agent obeyed the do-not-run block is
  // unverified (OQ-3). The command stays backticked and verbatim (#1655 greps
  // this line).
  const needsHuman = results.filter((r) => r.needsHuman?.length);
  if (needsHuman.length > 0) {
    console.log(colors.muted("  Evidence a person runs (#1652):"));
    for (const r of needsHuman) {
      for (const ac of r.needsHuman ?? []) {
        for (const command of ac.commands) {
          console.log(
            `     #${r.issueNumber} ${ac.id} needs a person: \`${command}\``,
          );
        }
      }
    }
    console.log("");
  }

  // #760: a chain link whose checkpoint commit failed keeps its own work but
  // loses the recovery point resume depends on, and the per-issue warning has
  // long scrolled past by now on a multi-hour chain. Restate it at the summary,
  // where the user is actually looking, so the next run's fail-fast is expected.
  const checkpointFailures = results.filter((r) => r.checkpointFailed);
  if (checkpointFailures.length > 0) {
    console.log(
      colors.warning(
        `  ⚠️  Checkpoint commit failed for ${checkpointFailures
          .map((r) => `#${r.issueNumber}`)
          .join(", ")} — uncommitted work is missing from the feature branch.`,
      ),
    );
    console.log(
      colors.muted(
        "     Resuming this chain will stop at that link until the work is committed (or use --force).",
      ),
    );
    console.log("");
  }

  // #761: a chain halted by a rate limit already stopped at the right link,
  // but the labeled cause has long scrolled past by now (same rationale as the
  // #760 restatement above), and #760 added no resume flag — resume IS
  // re-running the identical command. Say both explicitly, or the halt reads
  // as a bug and the resume path stays undiscovered.
  const rateLimitHalt = buildRateLimitHaltNotice(
    results,
    mergedOptions.chain === true,
  );
  if (rateLimitHalt) {
    console.log(
      colors.warning(
        `  ⚠️  ${rateLimitHalt.label} — chain halted at #${rateLimitHalt.issueNumber}.`,
      ),
    );
    console.log(
      colors.muted(
        `     Re-run the same command to resume from #${rateLimitHalt.issueNumber} (no flag needed; completed links are skipped).`,
      ),
    );
    console.log("");
  }

  const passed = results.filter((r) => r.success).length;
  if (results.length > 1 && passed > 0 && !config.dryRun) {
    console.log(
      colors.muted("  Tip: Verify batch integration before merging:"),
    );
    console.log(colors.muted("     sequant merge --check"));
    console.log("");
  }
  if (config.dryRun) {
    console.log(
      colors.warning(
        "  ℹ️  This was a dry run. Use without --dry-run to execute.",
      ),
    );
    console.log("");
  }
  // Reference imported `ui` so existing tests that depend on side-effect-only
  // imports still pass; explicit retention to keep ui in scope for future
  // formatting reuse.
  void ui;
}
