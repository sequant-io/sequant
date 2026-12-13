// Tests for Issue #564 — pre-tool.sh regexes must skip gh issue/pr body content.
// Extended in Issue #570 to cover the four additional regex sites left out of
// scope by #564: destructive system commands, deployment commands, git reset
// outer guard, and gh workflow run.
//
// Reworked in Issue #763: the `^gh (issue|pr) ` prefix carve-outs were removed
// entirely and replaced with segment-aware, command-word matching. The carve-
// outs could be disarmed by prefixing a real `gh issue`/`gh pr` command
// (`gh issue list && git push --force` walked through the force-push guard),
// and re-broke on any `cd <dir> && gh issue ...` prefix. The #763 describe
// block at the bottom of this file encodes both failure directions — anchored
// bypass (must still block) and body-text / cd-prefix false positives (must
// still allow) — the exact directions the pre-#763 suite lacked.
//
// The hook script is mirrored across three locations (templates/hooks/,
// hooks/, and .claude/hooks/), none of which are symlinks. To prevent
// future drift in any one copy, this suite parametrizes every assertion
// over all three. AC-4 uses an isolated tmp git repo so the "no staged
// changes" assertion is independent of the developer's working tree.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const HOOK_COPIES: Array<[label: string, path: string]> = [
  [
    "templates/hooks/pre-tool.sh",
    join(REPO_ROOT, "templates", "hooks", "pre-tool.sh"),
  ],
  [
    "plugin/hooks/pre-tool.sh",
    join(REPO_ROOT, "plugin", "hooks", "pre-tool.sh"),
  ],
  [
    ".claude/hooks/pre-tool.sh",
    join(REPO_ROOT, ".claude", "hooks", "pre-tool.sh"),
  ],
];

// Isolated log home so the hook's timing/block logs never land in a real
// directory. The hook writes to $CLAUDE_PLUGIN_DATA/logs when set (the real
// plugin scenario), falling back to $HOME/.sequant/logs — always outside the
// repo, so it cannot dirty `git status` (see the "hook log sink" describe
// block below, which exercises that fallback explicitly). Forcing
// CLAUDE_PLUGIN_DATA here just keeps these tests hermetic; it must NOT be the
// only branch under test, since the fallback is what real npm/CI users hit.
const LOG_HOME = mkdtempSync(join(tmpdir(), "pre-tool-loghome-"));

// Strip env vars that the hook treats as worktree/parallel context — those
// would change behavior for unrelated reasons.
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.SEQUANT_WORKTREE;
  delete env.SEQUANT_ISSUE;
  delete env.CLAUDE_HOOKS_DISABLED;
  env.CLAUDE_PLUGIN_DATA = LOG_HOME;
  return env;
}

function runHook(
  hookPath: string,
  toolInput: string,
  cwd: string,
): { code: number; stderr: string } {
  const payload = JSON.stringify({
    tool_name: "Bash",
    tool_input: { command: toolInput },
  });
  const result = spawnSync("bash", [hookPath], {
    input: payload,
    cwd,
    env: cleanEnv(),
    encoding: "utf8",
  });
  return {
    code: result.status ?? -1,
    stderr: result.stderr ?? "",
  };
}

describe.each(HOOK_COPIES)(
  "pre-tool.sh regex exclusions for gh issue/pr (#564) [%s]",
  (_label, hookPath) => {
    let cleanRepo: string;

    beforeAll(() => {
      // AC-4 needs an isolated git repo with no staged or unstaged changes.
      cleanRepo = mkdtempSync(join(tmpdir(), "pre-tool-test-"));
      spawnSync("git", ["init", "-q"], { cwd: cleanRepo });
      spawnSync("git", ["config", "user.email", "test@test"], {
        cwd: cleanRepo,
      });
      spawnSync("git", ["config", "user.name", "test"], { cwd: cleanRepo });
      // No pinentry in a test run when the contributor has global commit
      // signing on; CI has no signing key and never noticed.
      spawnSync("git", ["config", "commit.gpgsign", "false"], {
        cwd: cleanRepo,
      });
    });

    afterAll(() => {
      rmSync(cleanRepo, { recursive: true, force: true });
    });

    // AC-1: force-push regex skips gh issue/pr payloads
    it("AC-1: allows gh issue create whose body references force-push", () => {
      const cmd = `gh issue create --title "x" --body "Use git push --force only when..."`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("AC-1b: allows gh pr comment whose body references force-with-lease", () => {
      const cmd = `gh pr comment 1 --body "see git push --force-with-lease docs"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // AC-2: no-changes guard skips gh issue/pr payloads
    it("AC-2: allows gh issue comment whose body references git commit", () => {
      const cmd = `gh issue comment 564 --body "Run git commit -m 'msg' to finish"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("AC-2b: allows gh pr create whose body references git commit", () => {
      const cmd = `gh pr create --title "x" --body "Squash with git commit --amend"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // AC-3: force-push regex still blocks the actual command
    it("AC-3: blocks real `git push --force`", () => {
      const { code, stderr } = runHook(hookPath, "git push --force", cleanRepo);
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("AC-3b: blocks real `git push -f origin main`", () => {
      const { code, stderr } = runHook(
        hookPath,
        "git push -f origin main",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });

    // AC-4: no-changes guard still blocks real `git commit` with empty staging
    it("AC-4: blocks real `git commit -m 'msg'` with no staged changes", () => {
      const { code, stderr } = runHook(
        hookPath,
        "git commit -m 'msg'",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
    });

    it("AC-4b: still blocks real `git commit` even when other gh tokens appear later", () => {
      // Order matters: the gh-skip is anchored to the START of TOOL_INPUT.
      // A command starting with `git commit` should not get a free pass just
      // because it mentions `gh issue` somewhere downstream.
      const cmd = `git commit -m 'mention gh issue 1 in body'`;
      const { code, stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
    });

    // #1665: the commit guards match `git commit` as a whole word, so git's
    // commit-* plumbing (not a porcelain commit) passes the no-changes guard.
    it("1665: `git commit-tree` and `git commit-graph` pass the no-changes guard on a clean tree", () => {
      for (const cmd of [
        'git commit-tree HEAD^{tree} -p HEAD -m "chore: test"',
        "git commit-graph write --reachable",
      ]) {
        const { code, stderr } = runHook(hookPath, cmd, cleanRepo);
        expect(code, cmd).toBe(0);
        expect(stderr, cmd).not.toMatch(/HOOK_BLOCKED/);
      }
    });

    it("1665: a real `git commit` beside `git commit-tree` is still blocked on a clean tree", () => {
      const cmd = 'git commit-tree HEAD^{tree} -m "x"; git commit -m "fix: y"';
      const { code, stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
    });

    // Regression guard: the gh-skip must require the START anchor; a non-anchored
    // mention of "gh issue" should not bypass the force-push check.
    it("regression: `echo gh issue && git push --force` is still blocked", () => {
      const cmd = `echo gh issue && git push --force`;
      const { code, stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });

    // === Issue #570: four additional regex sites ===
    // Same gh-skip idiom applied to: destructive system commands, deployment
    // commands, git reset outer guard, and gh workflow run.

    // AC-1 (#570): destructive system commands regex skips gh issue/pr payloads
    it("#570 AC-1: allows gh issue create whose body references rm -rf /", () => {
      const cmd = `gh issue create --title "x" --body "WARNING: never run rm -rf / on production"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("#570 AC-1b: allows gh pr comment whose body references sudo", () => {
      const cmd = `gh pr comment 1 --body "Don't sudo on shared boxes"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // AC-2 (#570): deployment regex skips gh issue/pr payloads
    it("#570 AC-2: allows gh issue create whose body references vercel deploy", () => {
      const cmd = `gh issue create --title "x" --body "release notes: deployed via vercel deploy"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("#570 AC-2b: allows gh pr create whose body references kubectl apply", () => {
      const cmd = `gh pr create --title "x" --body "uses kubectl apply -f manifest.yaml"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // AC-3 (#570): git reset outer guard skips gh issue/pr payloads.
    // Use a dirty repo (uncommitted changes) so the inner BLOCK_REASONS
    // accumulator WOULD block — the only thing letting the call through is
    // the outer ^gh (issue|pr)  exclusion. cleanRepo would silently pass
    // even when the outer guard is unwrapped (spec phase Open Question #2).
    it("#570 AC-3: allows gh issue comment whose body references git reset --hard", () => {
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-test-dirty-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        const cmd = `gh issue comment 1 --body "if conflicted, run git reset --hard origin/main"`;
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    // AC-4 (#570): gh workflow regex skips gh issue/pr payloads
    it("#570 AC-4: allows gh issue create whose body references gh workflow run", () => {
      const cmd = `gh issue create --title "x" --body "trigger via gh workflow run release.yml"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("#570 AC-4b: allows gh pr comment whose body references gh workflow run", () => {
      const cmd = `gh pr comment 1 --body "kicked off via gh workflow run ci.yml"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // AC-5 (#570): regression — real destructive commands STILL block

    // #763 AC-1/AC-2: the `rm -rf /|~|$HOME` alternation was deleted; `:108`
    // is now a command-word `sudo` guard with its own message. `sudo rm ...`
    // therefore blocks via the sudo guard, not the old "Destructive" one.
    it("#570 AC-5 destructive: blocks real `sudo rm -rf /tmp/x` (now via sudo guard)", () => {
      const { code, stderr } = runHook(
        hookPath,
        "sudo rm -rf /tmp/x",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it("#570 AC-5 deployment: blocks real `vercel deploy --prod`", () => {
      const { code, stderr } = runHook(
        hookPath,
        "vercel deploy --prod",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Deployment command/);
    });

    // git reset --hard only blocks when the inner BLOCK_REASONS accumulator
    // finds something to lose. cleanRepo has no uncommitted changes, so we
    // need a dirty fixture to verify the block path is intact.
    it("#570 AC-5 git reset: blocks real `git reset --hard origin/main` with uncommitted changes", () => {
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-test-dirty-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        const { code, stderr } = runHook(
          hookPath,
          "git reset --hard origin/main",
          repo,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(
          /HOOK_BLOCKED: git reset --hard would lose local work/,
        );
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("#570 AC-5 gh workflow: blocks real `gh workflow run release.yml`", () => {
      const { code, stderr } = runHook(
        hookPath,
        "gh workflow run release.yml",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Workflow trigger/);
    });

    // START-anchor regression: a non-anchored mention of "gh issue" must not
    // bypass any of the four wrapped checks. Mirrors the existing #564
    // regression test for force-push.
    it("#570 regression destructive: `echo gh issue && sudo rm -rf /tmp/x` is still blocked", () => {
      const { code, stderr } = runHook(
        hookPath,
        "echo gh issue && sudo rm -rf /tmp/x",
        cleanRepo,
      );
      expect(code).toBe(2);
      // #763: the destructive alternation is gone; `sudo` still blocks, now
      // with its own dedicated message.
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it("#570 regression deployment: `echo gh issue && vercel deploy` is still blocked", () => {
      const { code, stderr } = runHook(
        hookPath,
        "echo gh issue && vercel deploy --prod",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Deployment command/);
    });

    it("#570 regression gh workflow: `echo gh issue && gh workflow run` is still blocked", () => {
      const { code, stderr } = runHook(
        hookPath,
        "echo gh issue && gh workflow run release.yml",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Workflow trigger/);
    });

    // === #570 verbatim issue-body fixtures ===
    // Per feedback_motivating_example_regression: examples quoted verbatim in
    // the issue body are mandatory test fixtures, not "close enough" paraphrases.
    // The strings below are the EXACT scenarios from the #570 issue body
    // (table rows in "Affected regex sites" + the explicit Repro pattern).

    it("#570 verbatim destructive: cleanup-doc explainer payload (issue body row 1)", () => {
      const cmd = 'gh issue create --body "WARNING: never run `rm -rf /`..."';
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("#570 verbatim deployment: release-notes payload (issue body row 2)", () => {
      const cmd =
        'gh issue create --body "release notes: deployed via `vercel deploy`..."';
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it("#570 verbatim git reset: tutorial payload (issue body row 3)", () => {
      // git reset outer guard only triggers in a dirty repo; use the same
      // dirty-fixture pattern as AC-3 to ensure the test exercises the wrap.
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-test-verbatim-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        const cmd =
          'gh issue comment --body "if conflicted, run `git reset --hard origin/main`..."';
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("#570 verbatim gh workflow: workflow-doc payload (issue body row 4)", () => {
      const cmd =
        'gh issue create --body "trigger via `gh workflow run release.yml`..."';
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it('#570 verbatim repro pattern (issue body "Repro pattern" section)', () => {
      const cmd =
        'gh issue create --title "x" --body "Don\'t run `rm -rf /` because..."';
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // Sanity: when there ARE staged changes, the no-changes guard does not fire
    // for a real `git commit`. (The conventional-commits validator may still
    // block based on message format — that's a separate guard. We only assert
    // the no-changes guard is path-correct.)
    it("sanity: no-changes guard does not fire when changes are staged", () => {
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-test-staged-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        spawnSync("git", ["add", "f.txt"], { cwd: repo });
        const { stderr } = runHook(hookPath, "git commit -m 'feat: x'", repo);
        // The no-changes guard MUST NOT fire (changes are staged).
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
  },
);

// === Issue #763: segment-aware guards; no `^gh (issue|pr) ` carve-outs ===
//
// The carve-outs are gone. Guards now match against the *command words* of
// each shell segment (quotes stripped), so:
//   - a real command chained after an allowed one still blocks (anchored
//     bypass — the regression #564/#570 opened), and
//   - a token that appears only inside a quoted argument, or a command behind
//     a `cd <dir> &&` prefix, is allowed (the false positives the carve-outs
//     papered over, including the `cd`-prefix case that re-broke on filing).
describe.each(HOOK_COPIES)(
  "pre-tool.sh segment-aware guards (#763) [%s]",
  (_label, hookPath) => {
    let cleanRepo: string;

    beforeAll(() => {
      cleanRepo = mkdtempSync(join(tmpdir(), "pre-tool-763-"));
      spawnSync("git", ["init", "-q"], { cwd: cleanRepo });
      spawnSync("git", ["config", "user.email", "test@test"], {
        cwd: cleanRepo,
      });
      spawnSync("git", ["config", "user.name", "test"], { cwd: cleanRepo });
      // No pinentry in a test run when the contributor has global commit
      // signing on; CI has no signing key and never noticed.
      spawnSync("git", ["config", "commit.gpgsign", "false"], {
        cwd: cleanRepo,
      });
    });

    afterAll(() => {
      rmSync(cleanRepo, { recursive: true, force: true });
    });

    // Dirty-repo helper: git reset --hard only blocks when there is work to
    // lose, so the anchored-bypass reset case needs an uncommitted file.
    function withDirtyRepo(fn: (repo: string) => void): void {
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-763-dirty-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        fn(repo);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    }

    // === AC-3: anchored bypass — a real gh issue/pr command chained with a
    // destructive payload must STILL block. Each row is the exact bypass from
    // the issue's evidence table. These are the cases the pre-#763 suite
    // missed (it used `echo gh issue && …`, which never matched `^gh (issue|pr) `).
    it("AC-3 anchored bypass: `gh issue list && git push --force` blocks", () => {
      const { code, stderr } = runHook(
        hookPath,
        "gh issue list && git push --force",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("AC-3 anchored bypass: `gh pr view 1 && vercel deploy --prod` blocks", () => {
      const { code, stderr } = runHook(
        hookPath,
        "gh pr view 1 && vercel deploy --prod",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Deployment command/);
    });

    it("AC-3 anchored bypass: `gh issue list && gh workflow run release.yml` blocks", () => {
      const { code, stderr } = runHook(
        hookPath,
        "gh issue list && gh workflow run release.yml",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Workflow trigger/);
    });

    it("AC-3 anchored bypass: `gh issue list && sudo rm -rf /var/lib` blocks", () => {
      const { code, stderr } = runHook(
        hookPath,
        "gh issue list && sudo rm -rf /var/lib",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it("AC-3 anchored bypass: `gh issue list && git reset --hard origin/main` blocks (dirty repo)", () => {
      withDirtyRepo((repo) => {
        const { code, stderr } = runHook(
          hookPath,
          "gh issue list && git reset --hard origin/main",
          repo,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(
          /HOOK_BLOCKED: git reset --hard would lose local work/,
        );
      });
    });

    // AC-3: `:295` worktree validation is warn-only. Prefixing a gh command
    // must not turn it into an exit-2 block — assert no regression.
    it("AC-3 warn-only: `gh issue list && git commit -m 'feat: x'` does not exit 2 on the worktree warning", () => {
      // Stage a change so the no-changes guard does not fire; use a valid
      // conventional message so the commit-format guard does not fire. What
      // remains is the warn-only worktree check, which must never exit 2.
      const repo = mkdtempSync(join(tmpdir(), "pre-tool-763-warn-"));
      try {
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
        spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
        // No pinentry in a test run when the contributor has global commit
        // signing on; CI has no signing key and never noticed.
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
        writeFileSync(join(repo, "f.txt"), "hello\n");
        spawnSync("git", ["add", "f.txt"], { cwd: repo });
        const { code } = runHook(
          hookPath,
          "gh issue list && git commit -m 'feat: x'",
          repo,
        );
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    // === AC-4: false positives stay fixed WITHOUT the carve-out. Body text
    // and the `cd <dir> &&` prefix must be allowed.
    it('AC-4: `gh issue create --body "...git push --force..."` is allowed', () => {
      const cmd = `gh issue create --title "x" --body "run git push --force only when rebasing"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it('AC-4: `cd <dir> && gh issue create --title "...git push --force..."` is allowed (the cd-prefix case that re-broke on filing)', () => {
      const cmd = `cd ${cleanRepo} && gh issue create --title "fix: git push --force disarms guard" --body "details"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    it('AC-4: `cd <dir> && gh pr comment 1 --body "...sudo rm -rf /..."` is allowed', () => {
      const cmd = `cd ${cleanRepo} && gh pr comment 1 --body "never run sudo rm -rf / on prod"`;
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // === AC-1: the `rm` alternation is gone; ordinary absolute-path deletes
    // that the old `/`-substring match blocked are now allowed. Catastrophic
    // deletes are left to Claude Code's native analyzer.
    it("AC-1: `rm -rf /tmp/scratch/build` is allowed (no longer substring-blocked)", () => {
      const { code, stderr } = runHook(
        hookPath,
        "rm -rf /tmp/scratch/build",
        cleanRepo,
      );
      expect(code).toBe(0);
      expect(stderr).not.toMatch(/HOOK_BLOCKED/);
    });

    it("AC-1: an absolute worktree-path delete is allowed", () => {
      const { code } = runHook(
        hookPath,
        "rm -rf /Users/dev/Projects/worktrees/feature/38-cell-protocol",
        cleanRepo,
      );
      expect(code).toBe(0);
    });

    // === AC-2: `sudo` guard matches only at a command-word position. A naive
    // anchor was empirically shown to still block the `echo` case, so these
    // are tested, not eyeballed.
    it("AC-2: `echo 'never use sudo here'` is allowed (sudo inside a quoted arg)", () => {
      const { code, stderr } = runHook(
        hookPath,
        `echo 'never use sudo here'`,
        cleanRepo,
      );
      expect(code).toBe(0);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: sudo/);
    });

    it("AC-2: `grep -r sudoku src/` is allowed (sudo is a substring of a word)", () => {
      const { code, stderr } = runHook(
        hookPath,
        "grep -r sudoku src/",
        cleanRepo,
      );
      expect(code).toBe(0);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: sudo/);
    });

    it('AC-2: `git commit -m "docs: sudo policy"` does not fire the sudo guard', () => {
      // May block for no-changes, but MUST NOT block as a sudo command.
      const { stderr } = runHook(
        hookPath,
        `git commit -m "docs: sudo policy"`,
        cleanRepo,
      );
      expect(stderr).not.toMatch(/HOOK_BLOCKED: sudo/);
    });

    it("AC-2: real `sudo rm -rf /var/lib` blocks with the sudo message", () => {
      const { code, stderr } = runHook(
        hookPath,
        "sudo rm -rf /var/lib",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    // === AC-5: blocked commands are logged with the offending text + the rule
    // that fired, redacted, to a single sink.
    it("AC-5: a block logs the command text and rule id, with secrets redacted", () => {
      const pluginData = mkdtempSync(join(tmpdir(), "pre-tool-763-plugin-"));
      try {
        // Build the token at runtime so no secret-shaped literal is committed
        // (it would trip both this very hook's secret check and GitHub push
        // protection). Still matches check_secrets' `ghp_[a-zA-Z0-9]{36}`.
        const token = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
        const cmd = `sudo rm -rf /var/lib # token ${token}`;
        const payload = JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: cmd },
        });
        const result = spawnSync("bash", [hookPath], {
          input: payload,
          cwd: cleanRepo,
          env: { ...cleanEnv(), CLAUDE_PLUGIN_DATA: pluginData },
          encoding: "utf8",
        });
        expect(result.status).toBe(2);

        const log = readFileSync(
          join(pluginData, "logs", "claude-hook.log"),
          "utf8",
        );
        // Rule id present, command text present, token redacted.
        expect(log).toMatch(/BLOCKED \[sudo\]/);
        expect(log).toContain("sudo rm -rf /var/lib");
        expect(log).not.toContain(token);
        expect(log).toContain("[REDACTED]");
      } finally {
        rmSync(pluginData, { recursive: true, force: true });
      }
    });

    // === Command-word coverage: every position the shell would actually
    // execute is a command word, not just the head of a top-level segment.
    // This guard has no native Claude Code backstop, so a narrow reading here
    // would leave sequant's agents with less protection than before #763.

    it("blocks `sudo` inside a subshell: `( sudo apt install x )`", () => {
      const { code, stderr } = runHook(
        hookPath,
        "( sudo apt install evil )",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it("blocks `sudo` in an unquoted command substitution: `echo $(sudo ...)`", () => {
      const { code, stderr } = runHook(
        hookPath,
        "echo $(sudo apt install evil)",
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it('blocks `sudo` in a double-quoted command substitution: `echo "$(sudo ...)"`', () => {
      // Double quotes do NOT disable command substitution — the shell runs it,
      // so it is a command-word position.
      const { code, stderr } = runHook(
        hookPath,
        'echo "$(sudo apt install evil)"',
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: sudo command/);
    });

    it("blocks `sudo` nested in a subshell inside a substitution", () => {
      const { code } = runHook(
        hookPath,
        'echo "$( ( sudo apt install evil ) )"',
        cleanRepo,
      );
      expect(code).toBe(2);
    });

    it('blocks reading a secret file via substitution: `--body "$(cat .env)"`', () => {
      const { code, stderr } = runHook(
        hookPath,
        'gh pr create --body "$(cat .env)"',
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Reading secret file/);
    });

    // Accepted gaps: an *argument* position is not a command word. Treating it
    // as one is precisely the mistake that produced #564/#570, so these are
    // deliberate — locked in so a future "tightening" is a conscious decision.
    it("allows `xargs sudo ...` (argument position, documented gap)", () => {
      const { code } = runHook(
        hookPath,
        "echo pkg | xargs sudo apt install",
        cleanRepo,
      );
      expect(code).toBe(0);
    });

    it('allows `bash -c "sudo ..."` (argument position, documented gap)', () => {
      const { code } = runHook(
        hookPath,
        'bash -c "sudo apt install evil"',
        cleanRepo,
      );
      expect(code).toBe(0);
    });

    // === Heredoc bodies are stdin DATA, not code.
    // This is the regression that guards the whole command-substitution
    // feature above: `git commit -m "$(cat <<'EOF' ... EOF)"` is the standard
    // commit idiom, and once $( ) inside double quotes became live, a commit
    // message that merely *mentions* a guarded command would be blocked —
    // reintroducing the #564/#570 false-positive class through a new door.
    // These cases fail loudly if heredoc skipping is ever removed.
    it("allows a heredoc commit message that mentions `git push --force`", () => {
      const cmd = [
        `git commit -m "$(cat <<'EOF'`,
        "docs: explain that git push --force is blocked",
        "EOF",
        `)"`,
      ].join("\n");
      const { stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("allows a heredoc commit message that mentions sudo and a deploy", () => {
      const cmd = [
        `git commit -m "$(cat <<'EOF'`,
        "chore: document that sudo and vercel deploy --prod are blocked",
        "EOF",
        `)"`,
      ].join("\n");
      const { stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: (sudo|Deployment)/);
    });

    it("allows an unquoted-delimiter heredoc body mentioning a guarded command", () => {
      const cmd = [
        `git commit -m "$(cat <<EOF`,
        "fix: mention git push --force here",
        "EOF",
        `)"`,
      ].join("\n");
      const { stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("allows a `<<-` indented heredoc body mentioning a guarded command", () => {
      const cmd = [
        `git commit -m "$(cat <<-EOF`,
        "\tfeat: git push --force inside an indented heredoc",
        "\tEOF",
        `)"`,
      ].join("\n");
      const { stderr } = runHook(hookPath, cmd, cleanRepo);
      expect(stderr).not.toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("allows a PR body heredoc mentioning guarded commands", () => {
      const cmd = [
        `gh pr create --body "$(cat <<EOF`,
        "This PR explains why git push --force and vercel deploy --prod are blocked.",
        "EOF",
        `)"`,
      ].join("\n");
      const { code } = runHook(hookPath, cmd, cleanRepo);
      expect(code).toBe(0);
    });

    // `<<<` is a herestring, not a heredoc — it must not swallow the rest of
    // the command as if it were a heredoc body.
    it("treats `<<<` as a herestring, still blocking a real chained command", () => {
      const { code, stderr } = runHook(
        hookPath,
        'grep x <<< "text" && git push --force',
        cleanRepo,
      );
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });
  },
);

// === Issue #981: commit-message extraction scoped to its own segment ===
//
// The extractor used to scan the WHOLE command instead of the matched
// `git commit` segment, so an earlier quoted string (Finding paragraph 1) or
// an unrelated later heredoc (Finding paragraph 2) was mistaken for the
// commit message, blocking a perfectly valid conventional commit. Each case
// stages a real change first so the no-changes guard (which runs before the
// commit-format check) never masks the assertion under test.
describe.each(HOOK_COPIES)(
  "pre-tool.sh commit-message extraction scoped to its own segment (#981) [%s]",
  (_label, hookPath) => {
    function makeStagedRepo(prefix: string): string {
      const repo = mkdtempSync(join(tmpdir(), prefix));
      spawnSync("git", ["init", "-q"], { cwd: repo });
      spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
      spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
      // No pinentry in a test run when the contributor has global commit
      // signing on; CI has no signing key and never noticed.
      spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
      writeFileSync(join(repo, "f.txt"), "hello\n");
      spawnSync("git", ["add", "f.txt"], { cwd: repo });
      return repo;
    }

    it("981 AC-1: an earlier quoted string does not hijack a valid conventional commit", () => {
      const repo = makeStagedRepo("pre-tool-981-ac1-");
      try {
        // Verbatim shape from Finding paragraph 1: an earlier double-quoted
        // span, then a valid conventional `git commit -m`.
        const cmd =
          'diff /dev/null /dev/null; echo "mirrors byte-identical"; git add -A && git commit -m "fix(#943): cite only real enforcers"';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981 AC-2: an unrelated later heredoc does not hijack a valid conventional commit", () => {
      const repo = makeStagedRepo("pre-tool-981-ac2-");
      try {
        // Verbatim shape from Finding paragraph 2: a valid conventional
        // commit followed by `&&` and an unrelated heredoc-bearing command.
        const cmd = [
          `git add -A && git commit -m "test(#975): pin metrics call-site wiring" && python3 - <<'PYEOF'`,
          `p = "src/lib/workflow/run-orchestrator.ts"`,
          `PYEOF`,
        ].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981 AC-3: a genuinely non-conventional message in a compound command is still blocked with the real message", () => {
      const repo = makeStagedRepo("pre-tool-981-ac3-");
      try {
        const cmd = 'git add -A && git commit -m "updated stuff"';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(
          /HOOK_BLOCKED: Commit must follow conventional commits format/,
        );
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981 AC-4: the heredoc commit-message idiom still allows a conventional first line", () => {
      const repo = makeStagedRepo("pre-tool-981-ac4-ok-");
      try {
        const cmd = [
          `git commit -m "$(cat <<'EOF'`,
          `fix: conventional first line`,
          `non-conventional trailing stuff`,
          `EOF`,
          `)"`,
        ].join("\n");
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981 AC-4: the heredoc commit-message idiom still blocks a non-conventional first line", () => {
      const repo = makeStagedRepo("pre-tool-981-ac4-bad-");
      try {
        const cmd = [
          `git commit -m "$(cat <<'EOF'`,
          `updated stuff`,
          `more detail`,
          `EOF`,
          `)"`,
        ].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    // #1064: shell comments must be stripped for command recognition, but a
    // heredoc reached through a real git-commit command is commit-message
    // data. All five cases run against every mirrored hook through this
    // describe.each matrix.
    it("1064: allows a -F - heredoc subject containing #", () => {
      const repo = makeStagedRepo("pre-tool-1064-form-a-");
      try {
        const cmd = [
          `git commit -q -F - <<'EOF'`,
          `fix(#497): subject`,
          `EOF`,
        ].join("\n");
        expect(runHook(hookPath, cmd, repo).code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1064 blocks a non-conventional -F - heredoc subject", () => {
      const repo = makeStagedRepo("pre-tool-1064-form-a-bad-");
      try {
        const cmd = [`git commit -q -F - <<'EOF'`, `wip`, `EOF`].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: wip/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1064 pins -F - heredocs without #", () => {
      const repo = makeStagedRepo("pre-tool-1064-form-b-");
      try {
        const cmd = [
          `git commit -q -F - <<'EOF'`,
          `fix: stdin subject`,
          `EOF`,
        ].join("\n");
        expect(runHook(hookPath, cmd, repo).code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1064 pins -m command-substitution heredocs with #", () => {
      const repo = makeStagedRepo("pre-tool-1064-form-c-");
      try {
        const cmd = [
          `git commit -q -m "$(cat <<'EOF'`,
          `fix(#497): heredoc subject`,
          `EOF`,
          `)"`,
        ].join("\n");
        expect(runHook(hookPath, cmd, repo).code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1064 pins literal -m subjects with #", () => {
      const repo = makeStagedRepo("pre-tool-1064-form-d-");
      try {
        expect(
          runHook(
            hookPath,
            'git commit -q -m "fix(#497): literal subject"',
            repo,
          ).code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    // Scoping extraction to a segment must not create the inverse defect —
    // a segment that holds no `-m` yields an empty MSG, and an empty MSG
    // skips validation entirely (fail-open). Both shapes below were blocked
    // before #981 and must stay blocked: the issue's Done-when clause reads
    // "a valid conventional commit is never blocked ... AND A NON-CONVENTIONAL
    // ONE STILL IS", and its Finding notes the guard "is correct to be
    // conservative — the fix is not to weaken validation".

    it("981: a backslash line-continuation does not let a non-conventional message escape validation", () => {
      const repo = makeStagedRepo("pre-tool-981-cont-bad-");
      try {
        // `\` + newline is a shell line continuation, so this is ONE command.
        // Splitting the segment at the newline stranded `-m` outside it.
        const cmd = ["git commit \\", '  -m "updated stuff"'].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(
          /HOOK_BLOCKED: Commit must follow conventional commits format/,
        );
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a backslash line-continuation still allows a valid conventional message", () => {
      const repo = makeStagedRepo("pre-tool-981-cont-ok-");
      try {
        const cmd = [
          "git add -A && git commit \\",
          '  -m "fix(#981): scope extraction"',
        ].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    // A `git commit` inside `( ... )` or `$( ... )` is still a real
    // invocation, so segment selection has to see it. Blanking all subshell
    // content made it invisible, no segment qualified, and extraction fell
    // back to the whole command — reinstating the original #981 false
    // positive. Wrapping a commit in a subshell to scope a `cd` is a common
    // idiom, and the issue's own repro opens with a `cd`.

    it("981: a subshell-wrapped commit is not blocked by an earlier quoted string", () => {
      const repo = makeStagedRepo("pre-tool-981-subshell-ok-");
      try {
        const cmd =
          'echo "mirrors byte-identical"; (cd . && git commit -m "fix(#943): cite only real enforcers")';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a command-substitution-wrapped commit is not blocked by an earlier quoted string", () => {
      const repo = makeStagedRepo("pre-tool-981-cmdsubst-ok-");
      try {
        const cmd =
          'echo "mirrors byte-identical"; $( git commit -m "fix: real message" )';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a subshell-wrapped non-conventional commit is still blocked", () => {
      const repo = makeStagedRepo("pre-tool-981-subshell-bad-");
      try {
        const cmd =
          'echo "mirrors byte-identical"; ( git commit -m "updated stuff" )';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a heredoc body inside $( ) does not mask the real non-conventional commit", () => {
      const repo = makeStagedRepo("pre-tool-981-hdmask-");
      try {
        // Counterpart to the subshell fix: subshell CODE counts for segment
        // selection, but a heredoc BODY inside the subshell is data. Its
        // first line looks conventional here, so if the body were allowed to
        // win selection the guard would validate it instead of the real
        // `-m "updated stuff"` two segments later and let the commit through.
        const cmd = [
          `python3 -c "$(cat <<'EOF'`,
          `fix: this is heredoc data not a commit`,
          `run git commit now`,
          `EOF`,
          `)"; git commit -m "updated stuff"`,
        ].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a heredoc body before the commit in the same subshell cannot mask a non-conventional message (fail-open)", () => {
      const repo = makeStagedRepo("pre-tool-981-subshell-hd-bad-");
      try {
        // Before the -m-anchored extractor, the heredoc guard blanked the
        // rest of the subshell, no segment qualified, and the whole-command
        // fallback took the heredoc's first line as the message — so
        // "updated stuff" was never examined and the commit sailed through.
        const cmd = [
          `echo "not a message"; (cat <<'EOF'`,
          `fix: heredoc data`,
          `EOF`,
          `git commit -m "updated stuff")`,
        ].join("\n");
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a heredoc body before the commit in the same subshell does not hijack a valid message", () => {
      const repo = makeStagedRepo("pre-tool-981-subshell-hd-ok-");
      try {
        // The body's first line looks like a bad message; the real message is
        // conventional. Only the commit's own -m argument may be validated.
        const cmd = [
          `(cat <<'EOF'`,
          `updated stuff`,
          `EOF`,
          `git commit -m "fix: ok")`,
        ].join("\n");
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a <<- heredoc before the commit in the same subshell is skipped to its terminator", () => {
      const repo = makeStagedRepo("pre-tool-981-subshell-hddash-");
      try {
        const cmd = [
          `(cat <<-EOF`,
          `\tdata`,
          `\tEOF`,
          `git commit -m "fix: ok")`,
        ].join("\n");
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a herestring inside the subshell is not treated as a heredoc introducer", () => {
      const repo = makeStagedRepo("pre-tool-981-herestring-");
      try {
        // `<<<` is an inline word, not a body; treating it as `<<` blanked the
        // commit that followed and the earlier quoted string won the fallback.
        const cmd =
          'echo "not a message"; (grep -q x <<< "$y"; git commit -m "fix: ok")';
        const { code } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: extraction is anchored on the commit's own -m, not the first quoted string in the segment", () => {
      const repo = makeStagedRepo("pre-tool-981-author-");
      try {
        // `--author="A B <a@b>"` precedes -m inside the SAME segment; the old
        // extractor took the first double-quoted string of the segment.
        const ok = runHook(
          hookPath,
          'git commit --author="A B <a@b>" -m "fix: with author"',
          repo,
        );
        expect(ok.code).toBe(0);
        const bad = runHook(
          hookPath,
          'git commit --author="A B <a@b>" -m "updated stuff"',
          repo,
        );
        expect(bad.code).toBe(2);
        expect(bad.stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a heredoc feeding -F- / --file= is still validated (first body line is the subject)", () => {
      const repo = makeStagedRepo("pre-tool-981-file-stdin-");
      try {
        // main validated this via its `<<.*EOF` branch; the -m-anchored
        // extractor must keep it: with no quoted -m, the segment's own heredoc
        // is the message.
        const bad = runHook(
          hookPath,
          [`git commit -F- <<'EOF'`, `updated stuff`, `EOF`].join("\n"),
          repo,
        );
        expect(bad.code).toBe(2);
        expect(bad.stderr).toMatch(/Got: updated stuff/);
        const badLong = runHook(
          hookPath,
          [`git commit --file=- <<'EOF'`, `updated stuff`, `EOF`].join("\n"),
          repo,
        );
        expect(badLong.code).toBe(2);
        const ok = runHook(
          hookPath,
          [`git commit -F- <<'EOF'`, `fix: ok`, `EOF`].join("\n"),
          repo,
        );
        expect(ok.code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a -m token inside an earlier quoted argument does not abort extraction", () => {
      const repo = makeStagedRepo("pre-tool-981-quoted-m-");
      try {
        // `--author="uses -m flag"` carries a `-m` in quoted data before the
        // real flag; the scan must skip the quoted region and keep going.
        const bad = runHook(
          hookPath,
          'git commit --author="uses -m flag" -m "updated stuff"',
          repo,
        );
        expect(bad.code).toBe(2);
        expect(bad.stderr).toMatch(/Got: updated stuff/);
        const ok = runHook(
          hookPath,
          'git commit --author="uses -m flag" -m "fix: ok"',
          repo,
        );
        expect(ok.code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: only the subject line of a multi-line -m is validated (a conventional body line cannot launder it)", () => {
      const repo = makeStagedRepo("pre-tool-981-multiline-m-");
      try {
        const bad = runHook(
          hookPath,
          'git commit -m "wip\n\nfix: sneaky"',
          repo,
        );
        expect(bad.code).toBe(2);
        expect(bad.stderr).toMatch(/Got: wip/);
        const ok = runHook(
          hookPath,
          'git commit -m "fix: ok\n\nupdated stuff in the body"',
          repo,
        );
        expect(ok.code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a -m-less segment that mentions git commit cannot shadow the real commit (fail-open)", () => {
      const repo = makeStagedRepo("pre-tool-981-shadow-");
      try {
        // A comment line, `--amend --no-edit`, `--dry-run`, or an unquoted
        // echo all contain "git commit" in code form but carry no -m.
        // (`git commit-tree` is no longer such a segment: #1665 matches
        // `git commit` as a whole word.) Selecting only the first such
        // segment left MSG empty and skipped
        // validation entirely; the guard now walks every qualifying segment
        // and validates the first that yields a message.
        const shapes = [
          [
            "# stage and git commit the fix",
            "git add -A",
            'git commit -m "updated stuff"',
          ].join("\n"),
          'git commit --amend --no-edit && git commit -m "updated stuff"',
          'git commit --dry-run; git commit -m "updated stuff"',
          'echo about to git commit now; git commit -m "updated stuff"',
        ];
        for (const cmd of shapes) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
        const ok = runHook(
          hookPath,
          [
            "# stage and git commit the fix",
            "git add -A",
            'git commit -m "fix: ok"',
          ].join("\n"),
          repo,
        );
        expect(ok.code).toBe(0);
        // A -m-less commit on its own still validates nothing (editor / amend).
        expect(
          runHook(hookPath, "git commit --amend --no-edit", repo).code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1665: the message validator ignores `git commit-tree -m`, which is not a porcelain commit", () => {
      const repo = makeStagedRepo("pre-tool-1665-commit-tree-");
      try {
        const { code, stderr } = runHook(
          hookPath,
          'git commit-tree HEAD^{tree} -m "updated stuff"',
          repo,
        );
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1665: commit-tree with a non-conventional -m does not fail a conventional commit beside it", () => {
      const repo = makeStagedRepo("pre-tool-1665-beside-");
      try {
        // The gate matches on the real commit here, so the two awk scans
        // decide the result. The `;` and `|` shapes fail only when BOTH
        // whole-word scans are reverted: raw_commit_segment and
        // commit_message_from each skip commit-tree on their own. The
        // subshell shape is one segment, so it depends on
        // commit_message_from's anchor alone.
        const tree = "git commit-tree HEAD^{tree}";
        for (const cmd of [
          `${tree} -m "updated stuff"; git commit -m "fix: ok"`,
          `${tree} -m "updated stuff" | git commit -m "fix: ok"`,
          `(${tree} -m "updated stuff"; git commit -m "fix: ok")`,
        ]) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(0);
          expect(stderr, cmd).not.toMatch(/HOOK_BLOCKED/);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1665: a quoted mention of git commit earlier in a subshell cannot hide the real commit's message", () => {
      const repo = makeStagedRepo("pre-tool-1665-quoted-anchor-");
      try {
        // commit_message_from anchors on `git commit` in code. Anchored on
        // text that keeps its quotes, it landed inside the earlier quoted
        // string and never read the real -m.
        for (const cmd of [
          '(git commit-tree HEAD^{tree} -m "wip git commit later"; git commit -m "updated stuff")',
          '(echo "run git commit now"; git commit -m "updated stuff")',
        ]) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
        // A commit inside a double-quoted `$( … )` is code, not a mention.
        const nested = runHook(
          hookPath,
          'echo "$(git commit -m "updated stuff")"',
          repo,
        );
        expect(nested.code).toBe(2);
        expect(nested.stderr).toMatch(/Got: updated stuff/);
        const ok = runHook(
          hookPath,
          '(echo "run git commit now"; git commit -m "fix: ok")',
          repo,
        );
        expect(ok.code).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1665: an unbalanced quote in a heredoc body before the commit does not hide its message", () => {
      const repo = makeStagedRepo("pre-tool-1665-heredoc-quote-");
      try {
        // The code-form anchor scan tracks quotes but not heredoc bodies, so
        // an apostrophe or a lone double quote there blanks the commit after
        // it. The scan then falls back to the text that keeps its quotes.
        const withBody = (opener: string, body: string, msg: string) =>
          [
            `(cat > n.txt ${opener}`,
            body,
            "EOF",
            `git commit -m "${msg}")`,
          ].join("\n");
        for (const cmd of [
          withBody("<<EOF", "don't forget", "updated stuff"),
          withBody("<<'EOF'", "don't forget", "updated stuff"),
          withBody("<<EOF", 'say "hi', "updated stuff"),
        ]) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
        expect(
          runHook(hookPath, withBody("<<EOF", "don't forget", "fix: ok"), repo)
            .code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("1665: the staged-content security scans still run for git commit-tree", () => {
      // `git commit-tree $(git write-tree)` writes the index into a commit,
      // so a staged secret or sensitive file must be caught there too.
      const cmd = 'git commit-tree $(git write-tree) -p HEAD -m "chore: x"';
      const secretRepo = makeStagedRepo("pre-tool-1665-tree-secret-");
      const envRepo = makeStagedRepo("pre-tool-1665-tree-env-");
      try {
        // Build the key at runtime so no secret-shaped literal is committed.
        // Still matches check_secrets' `AKIA[A-Z0-9]{16}`.
        const key = "AKIA" + "IOSFODNN7EXAMPLQ";
        writeFileSync(join(secretRepo, "c.js"), `const k = "${key}";\n`);
        spawnSync("git", ["add", "c.js"], { cwd: secretRepo });
        // The second form is how commit-tree lands a commit on a branch.
        for (const c of [cmd, `git update-ref HEAD $(${cmd})`]) {
          const secret = runHook(hookPath, c, secretRepo);
          expect(secret.code, c).toBe(2);
          expect(secret.stderr, c).toMatch(
            /HOOK_BLOCKED: Hardcoded secret detected in staged changes/,
          );
        }

        writeFileSync(join(envRepo, ".env"), "X=1\n");
        spawnSync("git", ["add", "-f", ".env"], { cwd: envRepo });
        const env = runHook(hookPath, cmd, envRepo);
        expect(env.code).toBe(2);
        expect(env.stderr).toMatch(/HOOK_BLOCKED: Sensitive file in commit/);

        // commit-graph writes no commit: the scans stay off for it.
        expect(
          runHook(hookPath, "git commit-graph write --reachable", secretRepo)
            .code,
        ).toBe(0);
      } finally {
        rmSync(secretRepo, { recursive: true, force: true });
        rmSync(envRepo, { recursive: true, force: true });
      }
    });

    it("981: --message= / --message / -am-style flag clusters are validated like -m", () => {
      const repo = makeStagedRepo("pre-tool-981-message-forms-");
      try {
        // Pre-existing fail-open adjacent to #981 (QA round 6): the old
        // extractor only knew `-m`, so these forms skipped validation.
        const blocked = [
          'git commit --message="updated stuff"',
          'git commit --message "updated stuff"',
          'git commit -am "updated stuff"',
          "git commit -sm 'updated stuff'",
          'git commit -a -m "updated stuff"',
        ];
        for (const cmd of blocked) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
        for (const cmd of [
          'git commit --message="fix: ok"',
          'git commit -am "fix: ok"',
          'git commit -a -m "fix: ok"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: every git commit in a compound command is validated (a decoy conventional commit cannot shield a later one)", () => {
      const repo = makeStagedRepo("pre-tool-981-chained-");
      try {
        // Spec Open Question 2 recommended validating every matching segment;
        // first-message-wins let `fix: ok ; updated stuff` through unvalidated.
        for (const cmd of [
          'git commit -m "fix: ok" ; git commit -m "updated stuff"',
          'git commit -m "updated stuff" && git commit -m "fix: ok"',
          'echo "$(git commit -m "fix: decoy")"; git commit -m "updated stuff"',
        ]) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
        expect(
          runHook(
            hookPath,
            'git commit -m "fix: a" && git commit -m "fix: b"',
            repo,
          ).code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    it("981: a # comment carrying a commit message can neither block a valid commit nor shield a bad one", () => {
      const repo = makeStagedRepo("pre-tool-981-comment-m-");
      try {
        // QA round 9: with every segment validated, a comment line such as
        // `# git commit -m "wip stuff"` qualified as a segment and blocked the
        // real conventional commit below it (Got: wip stuff). Comments are now
        // blanked in the code form and skipped by the extractor's scan.
        for (const cmd of [
          [
            '# git commit -m "wip stuff"',
            'git add -A && git commit -m "fix: real conventional commit"',
          ].join("\n"),
          [
            'git add -A # git commit -m "wip stuff"',
            'git commit -m "fix: ok"',
          ].join("\n"),
          ['( # git commit -m "wip"', 'git commit -m "fix: ok" )'].join("\n"),
          'git commit -m "fix: ok # not a comment"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
        // …and the fix cannot reopen the shadow fail-open it sits next to.
        for (const cmd of [
          [
            '# git commit -m "fix: example"',
            'git commit -m "updated stuff"',
          ].join("\n"),
          [
            '( # git commit -m "fix: decoy"',
            'git commit -m "updated stuff" )',
          ].join("\n"),
          'git commit -m "updated stuff" # trailing comment',
        ]) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(/Got: updated stuff/);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: spacing and path variants of the heredoc commit-message idiom are read like the canonical form", () => {
      const repo = makeStagedRepo("pre-tool-981-idiom-variants-");
      try {
        // QA round 10: the heredoc branch keyed on the literal `$(cat ` and
        // blocked every other spelling of the same idiom with a Got: line
        // naming the substitution text. Any `$( … << … )` now takes the branch.
        const variants = [
          "$( cat",
          "$(  cat",
          "$(\tcat",
          "$(cat",
          "$(/bin/cat",
          "$(\ncat",
        ];
        for (const open of variants) {
          const ok = [
            `git commit -m "${open}${open.endsWith("cat") && open !== "$(cat" ? " " : ""}<<'EOF'`,
            `fix: ok`,
            `EOF`,
            `)"`,
          ].join("\n");
          expect(runHook(hookPath, ok, repo).code, ok).toBe(0);
          const bad = [
            `git commit -m "${open}${open.endsWith("cat") && open !== "$(cat" ? " " : ""}<<'EOF'`,
            `updated stuff`,
            `EOF`,
            `)"`,
          ].join("\n");
          const { code, stderr } = runHook(hookPath, bad, repo);
          expect(code, bad).toBe(2);
          expect(stderr, bad).toMatch(/Got: updated stuff/);
        }
        // A substitution with no heredoc falls through to the generic reader.
        expect(
          runHook(hookPath, 'git commit -m "fix: ok $(date)"', repo).code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981 AC-1 (verbatim, with the cd prefix): the issue's exact repro is allowed", () => {
      const repo = makeStagedRepo("pre-tool-981-ac1-cd-");
      try {
        // The issue body's repro starts with `cd <worktree> && diff a.md b.md`;
        // resolve_cd_target reads that `cd`, so the prefix form is pinned too.
        writeFileSync(join(repo, "a.md"), "same\n");
        writeFileSync(join(repo, "b.md"), "same\n");
        const cmd = `cd ${repo} && diff a.md b.md && echo "mirrors byte-identical"; git add -A && git commit -m "fix(#943): cite only real enforcers"`;
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(0);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: Commit must follow/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a variable-reference message is validated on its same-command literal assignment; an unknowable one validates nothing", () => {
      const repo = makeStagedRepo("pre-tool-981-var-msg-");
      try {
        // `main` validated `MSG="…"; git commit -m "$MSG"` on the assignment's
        // quoted string by accident (whole-command first-quoted-string
        // extraction). The segment-scoped extractor does it on purpose: a bare
        // `$NAME` / `${NAME}` resolves through the first `NAME=` assignment in
        // the command; with no assignment the value is unknowable and nothing
        // is validated (like an unquoted word). Literal text alongside a
        // variable is validated as written.
        for (const cmd of [
          'MSG="fix: ok"; git commit -m "$MSG"',
          "export MSG='fix: ok'; git commit -m \"${MSG}\"",
          'git commit -m "$UNSET_VAR"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
        for (const [cmd, got] of [
          ['MSG="updated stuff"; git commit -m "$MSG"', /Got: updated stuff/],
          [
            "MSG='updated stuff' && git commit -m \"$MSG\"",
            /Got: updated stuff/,
          ],
          ['MSG=wip; git commit -m "$MSG"', /Got: wip/],
          ['git commit -m "$MSG updated stuff"', /Got: \$MSG updated stuff/],
        ] as const) {
          const { code, stderr } = runHook(hookPath, cmd, repo);
          expect(code, cmd).toBe(2);
          expect(stderr, cmd).toMatch(got);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a NAME= outside code context (comment, quoted string, heredoc body) cannot supply a variable message; last assignment before the commit wins", () => {
      const repo = makeStagedRepo("pre-tool-981-var-scope-");
      try {
        // QA round 13: the first resolver scanned the raw whole command, so
        // `# set MSG=updated …` above a real `MSG="fix: real"` blocked a valid
        // commit — the exact whole-command bug this issue exists to close.
        // Assignments are now read only in code context, and only before the
        // commit segment, last one wins.
        for (const cmd of [
          [
            "# set MSG=updated to override",
            'MSG="fix: real"; git add -A && git commit -m "$MSG"',
          ].join("\n"),
          'echo \'usage: MSG=updated ./s.sh\'; MSG="fix: real"; git add -A && git commit -m "$MSG"',
          'echo "usage: MSG=updated ./s.sh"; MSG="fix: real"; git commit -m "$MSG"',
          [
            "cat <<'EOF'",
            "MSG=updated",
            "EOF",
            'MSG="fix: real"; git commit -m "$MSG"',
          ].join("\n"),
          'MSG="updated stuff"; MSG="fix: ok"; git commit -m "$MSG"',
          'MSG="fix: ok"; git commit -m "$MSG"; MSG="updated"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
        const { code, stderr } = runHook(
          hookPath,
          'MSG="fix: a"; MSG="updated stuff"; git commit -m "$MSG"',
          repo,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a commit that is the first segment sees no earlier assignment (zero-width window, not the whole command)", () => {
      const repo = makeStagedRepo("pre-tool-981-var-first-seg-");
      try {
        // QA round 14: `0` doubled as the "whole command" sentinel, so a
        // leading commit segment resolved `$MSG` against an assignment AFTER
        // it and blocked a valid commit. Unlimited is -1 now; 0 is a real
        // zero-width window.
        for (const cmd of [
          'git commit -m "$MSG" && MSG="wip notes for later"',
          'true && git commit -m "$MSG" && MSG="wip notes for later"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a line-continuation inside the commit segment does not widen the variable window to the whole command", () => {
      const repo = makeStagedRepo("pre-tool-981-var-continuation-");
      try {
        // QA round 15: raw_commit_segment drops backslash-newline, so the
        // segment text no longer matched the raw input and the window fell
        // back to everything — letting an assignment AFTER the commit block
        // a valid one. The window is now located on a continuation-normalized
        // copy, and a segment that still cannot be located gets a zero-width
        // window rather than the whole command.
        const ok = [
          'MSG="fix: ok"; git commit \\',
          '  -m "$MSG"; MSG="updated stuff"',
        ].join("\n");
        expect(runHook(hookPath, ok, repo).code).toBe(0);
        const bad = ['MSG="updated stuff"; git commit \\', '  -m "$MSG"'].join(
          "\n",
        );
        const { code, stderr } = runHook(hookPath, bad, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a dynamic assignment value is unknowable (validates nothing); identical duplicate commit segments get their own windows", () => {
      const repo = makeStagedRepo("pre-tool-981-var-dynamic-dup-");
      try {
        // QA round 16. (1) `MSG=$(echo "fix: generated")` was read as the
        // bare word `$(echo` and blocked a valid commit; a value carrying `$`,
        // a backtick or a backslash is now treated as not knowable here.
        for (const cmd of [
          'MSG=$(echo "fix: generated"); git commit -m "$MSG"',
          'MSG=`date`; git commit -m "$MSG"',
          'MSG="fix: $X"; git commit -m "$MSG"',
        ]) {
          expect(runHook(hookPath, cmd, repo).code, cmd).toBe(0);
        }
        // (2) Two textually identical commit segments shared the FIRST one's
        // window, so the second, with a bad message assigned in between, was
        // never validated. The walk now advances a running offset.
        const dup =
          'git commit -m "$MSG"; MSG="updated stuff"; git commit -m "$MSG"';
        const { code, stderr } = runHook(hookPath, dup, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
        expect(
          runHook(
            hookPath,
            'MSG="fix: ok"; git commit -m "$MSG"; git commit -m "$MSG"',
            repo,
          ).code,
        ).toBe(0);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
    it("981: a quoted mention of git commit does not shadow the real non-conventional commit", () => {
      const repo = makeStagedRepo("pre-tool-981-decoy-bad-");
      try {
        // The decoy segment matches "git commit" only inside a quoted string,
        // so it must not be selected — otherwise it supplies no `-m`, MSG is
        // empty, and "updated stuff" sails through unchecked.
        const cmd =
          'echo "run git commit later"; git commit -m "updated stuff"';
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/Got: updated stuff/);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
  },
);

// === Log sink (#763 AC-5c) ===
// Every test above forces CLAUDE_PLUGIN_DATA, so the *fallback* branch — the
// one real npm/CI users hit — went entirely unexercised. That blind spot is
// what let two defects ship: a cwd-relative sink that scattered .sequant/ dirs
// into whatever directory the hook ran in, and a pre/post divergence that split
// every START/END timing pair across two files. These drive the fallback
// directly, with CLAUDE_PLUGIN_DATA unset and HOME redirected.
const HOOK_PAIRS: Array<[label: string, pre: string, post: string]> = [
  [
    "templates/hooks",
    join(REPO_ROOT, "templates", "hooks", "pre-tool.sh"),
    join(REPO_ROOT, "templates", "hooks", "post-tool.sh"),
  ],
  [
    "plugin/hooks",
    join(REPO_ROOT, "plugin", "hooks", "pre-tool.sh"),
    join(REPO_ROOT, "plugin", "hooks", "post-tool.sh"),
  ],
  [
    ".claude/hooks",
    join(REPO_ROOT, ".claude", "hooks", "pre-tool.sh"),
    join(REPO_ROOT, ".claude", "hooks", "post-tool.sh"),
  ],
];

describe.each(HOOK_PAIRS)(
  "hook log sink, CLAUDE_PLUGIN_DATA unset (#763 AC-5c) [%s]",
  (_label, preHook, postHook) => {
    let fakeHome: string;
    let repo: string;

    function fallbackEnv(): NodeJS.ProcessEnv {
      const env = { ...process.env };
      delete env.SEQUANT_WORKTREE;
      delete env.SEQUANT_ISSUE;
      delete env.CLAUDE_HOOKS_DISABLED;
      delete env.CLAUDE_PLUGIN_DATA; // force the fallback branch
      env.HOME = fakeHome;
      return env;
    }

    function run(hook: string, command: string, tool = "Bash") {
      return spawnSync("bash", [hook], {
        input: JSON.stringify({
          tool_name: tool,
          tool_input: { command },
        }),
        cwd: repo,
        env: fallbackEnv(),
        encoding: "utf8",
      });
    }

    beforeAll(() => {
      fakeHome = mkdtempSync(join(tmpdir(), "pre-tool-home-"));
      repo = mkdtempSync(join(tmpdir(), "pre-tool-sink-repo-"));
      spawnSync("git", ["init", "-q"], { cwd: repo });
      spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
      spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
      // No pinentry in a test run when the contributor has global commit
      // signing on; CI has no signing key and never noticed.
      spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
      writeFileSync(join(repo, "a.txt"), "a\n");
      spawnSync("git", ["add", "a.txt"], { cwd: repo });
      spawnSync("git", ["commit", "-qm", "feat: init"], { cwd: repo });
    });

    afterAll(() => {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    });

    it("writes logs under $HOME, never into the repo", () => {
      run(preHook, "git status");
      const status = spawnSync("git", ["status", "--porcelain"], {
        cwd: repo,
        encoding: "utf8",
      });
      // The hook must leave no trace in the working tree.
      expect(status.stdout.trim()).toBe("");
      expect(existsSync(join(repo, ".sequant"))).toBe(false);
      expect(
        existsSync(join(fakeHome, ".sequant", "logs", "claude-timing.log")),
      ).toBe(true);
    });

    it("pairs START and END in a single claude-timing.log across pre+post", () => {
      const timing = join(fakeHome, ".sequant", "logs", "claude-timing.log");
      rmSync(timing, { force: true });
      run(preHook, "git status");
      run(postHook, "git status");
      const log = readFileSync(timing, "utf8");
      // Both halves of the pair must land in the SAME file, or the timing
      // instrumentation this hook exists to feed is silently broken.
      expect(log).toMatch(/START Bash/);
      expect(log).toMatch(/END Bash/);
    });

    it("does not defeat the no-changes guard by dirtying the repo", () => {
      // Regression: a repo-local log dir made `git status --porcelain`
      // non-empty, so the guard concluded there WERE changes and allowed an
      // empty commit — the hook's own side effect turning off the hook's guard.
      const result = run(preHook, 'git commit -m "feat: x"');
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
    });
  },
);

// === Issue #1135 AC-9: post-tool.sh never hard-blocks ===
//
// Claude Code 2.1.139 added `continueOnBlock` ("feed the rejection reason back
// to Claude and continue the turn"). In the installed 2.1.283 it is a config
// field of `type: "prompt"` hooks only; sequant registers post-tool.sh as a
// `type: "command"` hook, and the script reports its findings to a log instead
// of blocking — so there is no hard block for `continueOnBlock` to soften. This
// pins that premise: the two sites that flag a problem (a security pattern in a
// written file, a failing test run) must log it, exit 0, and print no
// `decision` JSON. If one ever starts blocking, this fails and the
// `continueOnBlock` question reopens.
describe.each(HOOK_PAIRS)(
  "post-tool.sh never hard-blocks (#1135 AC-9) [%s]",
  (_label, _preHook, postHook) => {
    let work: string;
    let dataDir: string;
    let stubBin: string;

    function env(): NodeJS.ProcessEnv {
      const e = { ...process.env };
      delete e.SEQUANT_WORKTREE;
      delete e.SEQUANT_ISSUE;
      delete e.SEQUANT_RELAY;
      delete e.CLAUDE_HOOKS_DISABLED;
      delete e.CLAUDE_HOOKS_SECURITY;
      e.CLAUDE_PLUGIN_DATA = dataDir;
      e.TMPDIR = work; // no parallel-group marker is visible
      // The .ts write triggers `npx prettier --write`; stub npx so the case
      // never reaches the network or a real formatter.
      e.PATH = `${stubBin}:${e.PATH ?? ""}`;
      return e;
    }

    function run(payload: object) {
      return spawnSync("bash", [postHook], {
        input: JSON.stringify(payload),
        cwd: work,
        env: env(),
        encoding: "utf8",
      });
    }

    beforeAll(() => {
      work = mkdtempSync(join(tmpdir(), "post-tool-noblock-"));
      dataDir = join(work, "data");
      stubBin = join(work, "bin");
      mkdirSync(stubBin, { recursive: true });
      writeFileSync(join(stubBin, "npx"), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
    });

    afterAll(() => {
      rmSync(work, { recursive: true, force: true });
    });

    it("logs a flagged write and a failing test run, exits 0, emits no block decision", () => {
      const file = join(work, "danger.ts");
      writeFileSync(file, "export const run = (s: string) => eval(s);\n");
      const write = run({
        tool_name: "Write",
        tool_input: { file_path: file, content: "" },
        tool_response: { success: true },
      });
      const tests = run({
        tool_name: "Bash",
        tool_input: { command: "npm test" },
        tool_response: { stdout: "FAIL src/x.test.ts\n1 failed" },
      });

      for (const r of [write, tests]) {
        expect(r.status).toBe(0);
        expect(r.stdout).not.toMatch(/"decision"/);
      }
      const log = readFileSync(
        join(dataDir, "logs", "claude-quality.log"),
        "utf8",
      );
      expect(log).toMatch(/SECURITY_WARNING: eval\(\) usage/);
      expect(log).toMatch(/TEST_FAILURE detected/);
    });
  },
);

// === Issue #881: parallel-group marker is project-scoped ===
//
// The marker filename used to be a global constant, so a parallel group in one
// project redirected worktree enforcement for every concurrent Claude session
// on the box: the reader globbed the whole temp dir and took the FIRST marker,
// regardless of which project wrote it. A foreign marker pointing at a live,
// unrelated worktree therefore blocked legitimate edits in the real worktree —
// and, worse, pointed the guard somewhere meaningless for the session that lost
// the race. The fix scopes the marker name to a per-project hash and stores the
// owning project root inside the marker.
//
// These run against all three hook copies via HOOK_COPIES. TMPDIR is redirected
// to a hermetic dir so only markers this test writes are visible; CLAUDE_PROJECT_DIR
// is unset so the project root derives from the (git) cwd — the real worktree.
describe.each(HOOK_COPIES)(
  "pre-tool.sh parallel-group marker is project-scoped (#881) [%s]",
  (_label, hookPath) => {
    const HOOK_DIR = dirname(hookPath); // parallel-marker.sh sits next to it
    let hermeticTmp: string;
    let realWorktree: string; // the current project (a git repo)
    let realFile: string;
    let foreignLiveDir: string; // an unrelated, live directory

    function markerEnv(): NodeJS.ProcessEnv {
      const env = { ...process.env };
      delete env.SEQUANT_WORKTREE;
      delete env.SEQUANT_ISSUE;
      delete env.CLAUDE_HOOKS_DISABLED;
      delete env.CLAUDE_PROJECT_DIR; // force git-toplevel derivation from cwd
      env.CLAUDE_PLUGIN_DATA = LOG_HOME;
      env.TMPDIR = hermeticTmp;
      return env;
    }

    function runEdit(filePath: string): { code: number; stderr: string } {
      const payload = JSON.stringify({
        tool_name: "Edit",
        tool_input: { file_path: filePath, old_string: "a", new_string: "b" },
      });
      const r = spawnSync("bash", [hookPath], {
        input: payload,
        cwd: realWorktree,
        env: markerEnv(),
        encoding: "utf8",
      });
      return { code: r.status ?? -1, stderr: r.stderr ?? "" };
    }

    // Ask the SAME helper the hook sources (in the same cwd/env) for the marker
    // path and owning project root this project would use, so the positive
    // control writes a genuinely-matching marker rather than a guessed name.
    function ownMarker(): { path: string; root: string } {
      const helper = join(HOOK_DIR, "parallel-marker.sh");
      const r = spawnSync(
        "bash",
        [
          "-c",
          // Both helpers print without a trailing newline, so add explicit
          // separators to keep the two values on distinct lines.
          `source "${helper}"; parallel_marker_path group-1; echo; parallel_marker_project_root; echo`,
        ],
        { cwd: realWorktree, env: markerEnv(), encoding: "utf8" },
      );
      const lines = (r.stdout ?? "").split("\n");
      return { path: (lines[0] ?? "").trim(), root: (lines[1] ?? "").trim() };
    }

    beforeAll(() => {
      hermeticTmp = mkdtempSync(join(tmpdir(), "pre-tool-881-tmp-"));
      realWorktree = mkdtempSync(join(tmpdir(), "pre-tool-881-real-"));
      spawnSync("git", ["init", "-q"], { cwd: realWorktree });
      spawnSync("git", ["config", "user.email", "test@test"], {
        cwd: realWorktree,
      });
      spawnSync("git", ["config", "user.name", "test"], { cwd: realWorktree });
      spawnSync("git", ["config", "commit.gpgsign", "false"], {
        cwd: realWorktree,
      });
      realFile = join(realWorktree, "src.ts");
      writeFileSync(realFile, "a\n");
      foreignLiveDir = mkdtempSync(join(tmpdir(), "pre-tool-881-foreign-"));
    });

    afterAll(() => {
      rmSync(hermeticTmp, { recursive: true, force: true });
      rmSync(realWorktree, { recursive: true, force: true });
      rmSync(foreignLiveDir, { recursive: true, force: true });
    });

    // AC-5: a foreign project's marker (non-matching filename hash) pointing at
    // an unrelated LIVE directory must NOT redirect enforcement — an edit inside
    // the real worktree is still permitted.
    //
    // Mutation-verify (per repo testing rule): revert the reader scoping — glob
    // back to `claude-parallel-*` AND drop the line-2 owner guard in this hook
    // copy — and exactly this assertion flips to exit 2 (worktree-boundary).
    it("AC-5: a foreign live marker does not block an edit in the real worktree", () => {
      const foreignMarker = join(
        hermeticTmp,
        // A non-md5 hash segment guarantees this never matches the current
        // project's project-hashed prefix.
        "claude-parallel-foreignprojecthash0000000000000000-group-1.marker",
      );
      writeFileSync(foreignMarker, `${foreignLiveDir}\n/some/other/project\n`);

      const { code, stderr } = runEdit(realFile);
      expect(stderr).not.toMatch(/HOOK_BLOCKED/);
      expect(code).toBe(0);
    });

    // Positive control: scoping the readers must not disable enforcement. A
    // marker written under THIS project's own scoped name and owner, pointing at
    // a live foreign worktree, must still block an edit outside that worktree.
    it("positive control: this project's own marker still enforces its worktree", () => {
      const own = ownMarker();
      expect(own.path).toContain("claude-parallel-");
      expect(own.root.length).toBeGreaterThan(0);
      // line 1 = enforced worktree (a live foreign dir), line 2 = this project's
      // own root so the AC-3 owner guard accepts it.
      writeFileSync(own.path, `${foreignLiveDir}\n${own.root}\n`);
      try {
        const { code, stderr } = runEdit(realFile);
        expect(code).toBe(2);
        expect(stderr).toMatch(
          /HOOK_BLOCKED: File operation must be within worktree/,
        );
      } finally {
        rmSync(own.path, { force: true });
      }
    });
  },
);

// Worktree-boundary canonicalisation must tolerate files that do not exist
// yet. Plain `realpath` fails on a missing path, and the old fallback kept the
// raw string — so when the worktree path crossed a symlink (macOS /tmp →
// /private/tmp), a Write creating a NEW file compared its raw path against
// the resolved worktree dir and was blocked, while edits to existing files
// passed. Found downstream in a dogfood project, where the local fix was
// clobbered by every template sync; resolve_path_allow_missing() is the
// upstreamed cure. The symlink is constructed explicitly so the test does not
// depend on the platform's tmpdir layout.
describe.each(HOOK_COPIES)(
  "pre-tool.sh worktree boundary resolves not-yet-existing files through symlinks [%s]",
  (_label, hookPath) => {
    let base: string;
    let realDir: string; // the actual worktree directory
    let linkPath: string; // symlinked path to it — what SEQUANT_WORKTREE gets

    function symlinkEnv(): NodeJS.ProcessEnv {
      const env = cleanEnv();
      env.SEQUANT_WORKTREE = linkPath;
      return env;
    }

    function runWrite(filePath: string): { code: number; stderr: string } {
      const payload = JSON.stringify({
        tool_name: "Write",
        tool_input: { file_path: filePath, content: "x" },
      });
      const r = spawnSync("bash", [hookPath], {
        input: payload,
        cwd: realDir,
        env: symlinkEnv(),
        encoding: "utf8",
      });
      return { code: r.status ?? -1, stderr: r.stderr ?? "" };
    }

    beforeAll(() => {
      base = mkdtempSync(join(tmpdir(), "pre-tool-symlink-wt-"));
      realDir = join(base, "real-worktree");
      mkdirSync(realDir);
      linkPath = join(base, "link-to-worktree");
      symlinkSync(realDir, linkPath);
    });

    afterAll(() => {
      rmSync(base, { recursive: true, force: true });
    });

    // The regression: a NEW file addressed through the symlinked worktree path
    // must be allowed. Pre-fix, realpath resolved the worktree but not the
    // missing file, the prefix test failed, and this exact Write exited 2.
    it("allows creating a new file inside a symlinked worktree", () => {
      const { code, stderr } = runWrite(join(linkPath, "sub", "new-file.ts"));
      expect(stderr).not.toMatch(/HOOK_BLOCKED/);
      expect(code).toBe(0);
    });

    // Positive control: canonicalisation must not disable enforcement — a
    // new file genuinely outside the worktree still blocks.
    it("still blocks a new file outside the worktree", () => {
      const { code, stderr } = runWrite(join(base, "escape.ts"));
      expect(code).toBe(2);
      expect(stderr).toMatch(
        /HOOK_BLOCKED: File operation must be within worktree/,
      );
    });
  },
);

// === Issue #963: No-Changes Guard `cd` target resolution ===
//
// The guard's `TARGET_DIR` extraction silently mis-resolved several common
// multi-line commit shapes and fell through to checking the wrong
// directory. Root-caused (not the "only matches line 1" theory the issue
// filed with — a line-anchored `grep '^cd '` already matches any line, not
// just the first) to: (1) a `cd "$WT"`/`cd "/quoted"` target keeps its
// quotes/variable text through extraction and fails the `-d` test, and (2)
// the fallback checked *this hook process's own cwd* instead of the
// command's actual cwd (`.cwd` in the PreToolUse payload), which #901's
// checkout-lock guard already reads correctly a few hundred lines below.
// See resolve_cd_target() in pre-tool.sh.
describe.each(HOOK_COPIES)(
  "pre-tool.sh No-Changes Guard cd-target resolution (#963) [%s]",
  (_label, hookPath) => {
    function makeRepo(prefix: string, dirty: boolean): string {
      const repo = mkdtempSync(join(tmpdir(), prefix));
      spawnSync("git", ["init", "-q"], { cwd: repo });
      spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
      spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
      // No pinentry in a test run when the contributor has global commit
      // signing on; CI has no signing key and never noticed.
      spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
      if (dirty) {
        writeFileSync(join(repo, "f.txt"), "hello\n");
        spawnSync("git", ["add", "f.txt"], { cwd: repo });
      }
      return repo;
    }

    // Spawns the hook with the *process* cwd and the *payload*'s `.cwd`
    // field set independently — the #901 lesson: "a hook test that sets
    // them together cannot catch this class of bug."
    function runHookVaried(
      toolInput: string,
      processCwd: string,
      payloadCwd?: string,
    ): { code: number; stderr: string } {
      const payload = JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: toolInput },
        ...(payloadCwd !== undefined ? { cwd: payloadCwd } : {}),
      });
      const result = spawnSync("bash", [hookPath], {
        input: payload,
        cwd: processCwd,
        env: cleanEnv(),
        encoding: "utf8",
      });
      return { code: result.status ?? -1, stderr: result.stderr ?? "" };
    }

    // === AC-1: resolvable `cd` targets (multi-line, quoted, last-wins) ===

    it("AC-1: honors a multi-line unquoted `cd` target with staged changes there", () => {
      const target = makeRepo("pre-tool-963-target-", true);
      const elsewhere = makeRepo("pre-tool-963-elsewhere-", false);
      try {
        const cmd = `cd ${target}\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, elsewhere);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    it("AC-1: honors a multi-line QUOTED `cd` target with staged changes there", () => {
      const target = makeRepo("pre-tool-963-qtarget-", true);
      const elsewhere = makeRepo("pre-tool-963-qelsewhere-", false);
      try {
        const cmd = `cd "${target}"\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, elsewhere);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    it("mid-line literal `cd` (after `X=…;`) resolves the commit target (2026-09-20 runner rounds)", () => {
      const target = makeRepo("pre-tool-midcd-target-", true);
      const elsewhere = makeRepo("pre-tool-midcd-elsewhere-", false);
      try {
        const cmd = `S=/tmp/scratch; cd ${target} && git commit -q -m 'test: mid-line cd'`;
        const { code, stderr } = runHookVaried(cmd, elsewhere);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    it("mid-line DYNAMIC `cd $W` fails open instead of checking the payload cwd", () => {
      const target = makeRepo("pre-tool-midcd-dyn-", true);
      const elsewhere = makeRepo("pre-tool-midcd-dynelse-", false);
      try {
        const cmd = `W=${target}; cd $W && git commit -q -m 'test: dynamic cd'`;
        const { code, stderr } = runHookVaried(cmd, elsewhere);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    it("AC-1: two `cd` lines — uses the LAST one, not the first", () => {
      // First cd points at a dirty repo, second (real target) at a clean
      // one. A first-cd-wins bug would see staged changes and allow the
      // commit; the fix must check the second cd's directory and block.
      const first = makeRepo("pre-tool-963-first-", true);
      const second = makeRepo("pre-tool-963-second-", false);
      try {
        const cmd = `cd ${first}\ncd ${second}\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, first);
        expect(code).toBe(2);
        expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
      } finally {
        rmSync(first, { recursive: true, force: true });
        rmSync(second, { recursive: true, force: true });
      }
    });

    it("AC-4 regression: single-line `cd <dir> && git commit` still resolves the target", () => {
      const target = makeRepo("pre-tool-963-singleline-", true);
      const elsewhere = makeRepo("pre-tool-963-singleline-else-", false);
      try {
        const cmd = `cd ${target} && git commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, elsewhere);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    // === AC-2: unresolvable `cd` targets fail OPEN, never check the wrong dir ===

    it('AC-2: verbatim incident shape (`WT=...`/`cd "$WT"`/`git commit`) fails open', () => {
      // The hook process's own cwd has ZERO changes — under the pre-fix
      // fallback (checked this cwd instead of failing open), this would
      // have blocked. This is the exact multi-line shape from #963's
      // Impact section that stranded a real, tested implementation.
      const clean = makeRepo("pre-tool-963-incident-clean-", false);
      const wt = makeRepo("pre-tool-963-incident-wt-", true);
      try {
        const cmd = `WT="${wt}"\ncd "$WT"\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, clean);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(clean, { recursive: true, force: true });
        rmSync(wt, { recursive: true, force: true });
      }
    });

    it("AC-2: `cd` to a nonexistent directory fails open rather than checking cwd", () => {
      const clean = makeRepo("pre-tool-963-nonexistent-", false);
      try {
        const absent = join(
          tmpdir(),
          `sequant-absent-963-${process.pid}-${Date.now()}`,
        );
        const cmd = `cd ${absent}\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, clean);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(clean, { recursive: true, force: true });
      }
    });

    // === AC-3: no `cd` present — use the PAYLOAD's cwd, not the hook
    // process's own cwd. Process cwd and payload cwd are varied
    // independently so a test that (accidentally) sets them together
    // cannot mask this class of bug (#901).

    it("AC-3: no `cd` — uses payload cwd (dirty) over a clean process cwd", () => {
      const processDir = makeRepo("pre-tool-963-proc-clean-", false);
      const payloadDir = makeRepo("pre-tool-963-payload-dirty-", true);
      try {
        const { code, stderr } = runHookVaried(
          "git commit -m 'test: 963'",
          processDir,
          payloadDir,
        );
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(processDir, { recursive: true, force: true });
        rmSync(payloadDir, { recursive: true, force: true });
      }
    });

    it("AC-3: no `cd` — uses payload cwd (clean) over a dirty process cwd", () => {
      const processDir = makeRepo("pre-tool-963-proc-dirty-", true);
      const payloadDir = makeRepo("pre-tool-963-payload-clean-", false);
      try {
        const { code, stderr } = runHookVaried(
          "git commit -m 'test: 963'",
          processDir,
          payloadDir,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
      } finally {
        rmSync(processDir, { recursive: true, force: true });
        rmSync(payloadDir, { recursive: true, force: true });
      }
    });

    it("AC-4 regression: `--allow-empty` still bypasses the guard on a multi-line cd", () => {
      const target = makeRepo("pre-tool-963-allowempty-", false);
      try {
        const cmd = `cd ${target}\ngit commit --allow-empty -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, target);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    });
  },
);

// === Issue #963 gap A: resolve_cd_target() backslash hardening ===
//
// The dynamic-target check — `case "$target" in *'$'*|*'`'*) return 0 ;;
// esac` — rejected `$` and a backtick, but a target containing a backslash
// was still trusted as a "literal" static path as long as it happened to
// resolve on disk. A backslash carries its own shell meaning (escapes,
// line continuation) that resolve_cd_target does not attempt to parse, so
// trusting it as inert text risks checking the WRONG directory's git
// status. Backslash was added to the same rejection set.
describe.each(HOOK_COPIES)(
  "pre-tool.sh resolve_cd_target backslash hardening (#963 gap A) [%s]",
  (_label, hookPath) => {
    function runHookVaried(
      toolInput: string,
      processCwd: string,
      payloadCwd?: string,
    ): { code: number; stderr: string } {
      const payload = JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: toolInput },
        ...(payloadCwd !== undefined ? { cwd: payloadCwd } : {}),
      });
      const result = spawnSync("bash", [hookPath], {
        input: payload,
        cwd: processCwd,
        env: cleanEnv(),
        encoding: "utf8",
      });
      return { code: result.status ?? -1, stderr: result.stderr ?? "" };
    }

    it("a `cd` target containing a backslash fails open rather than resolving to a real, clean directory", () => {
      // Deliberately create a REAL directory whose name contains a literal
      // backslash (a valid filename byte on macOS/Linux), and leave it
      // with ZERO staged changes. Pre-fix, resolve_cd_target's `-d` check
      // happily resolved this path and the No-Changes Guard then checked
      // THIS clean directory and blocked — proof the old code trusted the
      // backslash-bearing target as a literal. Post-fix the target is
      // rejected before the `-d` check ever runs, so the guard falls open
      // regardless of what that directory actually contains.
      const parent = mkdtempSync(join(tmpdir(), "pre-tool-963-bs-"));
      const target = join(parent, "foo\\bar");
      mkdirSync(target);
      spawnSync("git", ["init", "-q"], { cwd: target });
      spawnSync("git", ["config", "user.email", "test@test"], {
        cwd: target,
      });
      spawnSync("git", ["config", "user.name", "test"], { cwd: target });
      spawnSync("git", ["config", "commit.gpgsign", "false"], {
        cwd: target,
      });
      try {
        const cmd = `cd ${target}\ngit commit -m 'test: 963'`;
        const { code, stderr } = runHookVaried(cmd, parent);
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(code).toBe(0);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });
  },
);

// === Issue #963 gap B: jq-less TOOL_INPUT extraction must not truncate ===
//
// The fallback path used when `jq` is unavailable extracted the Bash
// command with `grep -oE '"command"\s*:\s*"[^"]+"'`. Its `[^"]+` class
// stops at the FIRST escaped quote inside the JSON string, so any command
// containing `\"` (e.g. a commit message with escaped quotes) reached the
// guards below silently truncated. Fixed with an escape-aware sed capture
// (`(([^"\\]|\\.)*)`) plus a single left-to-right awk unescape pass.
//
// jq is made unavailable here by building a PATH containing every external
// binary the hook needs EXCEPT jq (a symlink farm), rather than shadowing
// `jq` with a fake stub — `command -v jq` skips non-executables and would
// just find the real jq later in PATH, defeating the test.
const HOOK_EXTERNAL_BINARIES = [
  "bash",
  "git",
  "grep",
  "sed",
  "cut",
  "head",
  "tail",
  "tr",
  "wc",
  "date",
  "mkdir",
  "dirname",
  "basename",
  "find",
  "cat",
  "mv",
  "rm",
  "awk",
  "sh",
  "hostname",
  "realpath",
  "md5",
  "md5sum",
  "lockf",
  "flock",
];

function buildJqLessPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "pre-tool-963-nojq-"));
  for (const bin of HOOK_EXTERNAL_BINARIES) {
    const resolved = spawnSync("bash", ["-c", `command -v ${bin}`], {
      encoding: "utf8",
    }).stdout.trim();
    // Skip anything that isn't an absolute path — e.g. `printf`/`kill`
    // frequently resolve to a bash builtin name rather than a binary, and
    // builtins need no PATH entry at all. Skip anything unresolved too
    // (flock on macOS, lockf on Linux — each OS ships only one).
    if (resolved.startsWith("/")) {
      try {
        symlinkSync(resolved, join(dir, bin));
      } catch {
        // Already present or unlinkable — non-fatal, best effort.
      }
    }
  }
  return dir;
}

describe.each(HOOK_COPIES)(
  "pre-tool.sh jq-less TOOL_INPUT extraction (#963 gap B) [%s]",
  (_label, hookPath) => {
    let noJqPath: string;

    beforeAll(() => {
      noJqPath = buildJqLessPath();
    });

    afterAll(() => {
      rmSync(noJqPath, { recursive: true, force: true });
    });

    function makeRepo(prefix: string, dirty: boolean): string {
      const repo = mkdtempSync(join(tmpdir(), prefix));
      spawnSync("git", ["init", "-q"], { cwd: repo });
      spawnSync("git", ["config", "user.email", "test@test"], { cwd: repo });
      spawnSync("git", ["config", "user.name", "test"], { cwd: repo });
      spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
      if (dirty) {
        writeFileSync(join(repo, "f.txt"), "hello\n");
        spawnSync("git", ["add", "f.txt"], { cwd: repo });
      }
      return repo;
    }

    function runHookJqLess(
      toolInput: string,
      cwd: string,
      pluginData: string,
    ): { code: number; stderr: string } {
      const payload = JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: toolInput },
        cwd,
      });
      const result = spawnSync("bash", [hookPath], {
        input: payload,
        cwd,
        env: {
          PATH: noJqPath,
          HOME: process.env.HOME ?? "",
          CLAUDE_PLUGIN_DATA: pluginData,
        },
        encoding: "utf8",
      });
      return { code: result.status ?? -1, stderr: result.stderr ?? "" };
    }

    // The real bash command text (as it would appear once JSON.stringify
    // decodes the PreToolUse payload back to a string): a conventional
    // commit message containing escaped double quotes.
    const ESCAPED_QUOTE_COMMIT =
      'git commit -m "feat: has \\"escaped\\" quotes"';

    it("confirms jq is actually unavailable on the filtered PATH (sanity)", () => {
      const check = spawnSync("bash", ["-c", "command -v jq"], {
        env: { PATH: noJqPath },
        encoding: "utf8",
      });
      expect(check.status).not.toBe(0);
    });

    it("extracts the FULL command rather than truncating at the first escaped quote (proven via the block log)", () => {
      // Zero staged changes: the No-Changes Guard fires, and its
      // log_block() call records the (redacted) TOOL_INPUT it extracted.
      // A still-truncating extraction would log exactly `git commit -m \`
      // — none of the message text below would ever reach the log.
      const clean = makeRepo("pre-tool-963-nojq-clean-", false);
      const pluginData = mkdtempSync(join(tmpdir(), "pre-tool-963-nojq-log-"));
      try {
        const { code, stderr } = runHookJqLess(
          ESCAPED_QUOTE_COMMIT,
          clean,
          pluginData,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);

        const hookLog = readFileSync(
          join(pluginData, "logs", "claude-hook.log"),
          "utf8",
        );
        expect(hookLog).toContain('has \\"escaped\\" quotes');
      } finally {
        rmSync(clean, { recursive: true, force: true });
        rmSync(pluginData, { recursive: true, force: true });
      }
    });

    it("guard still allows a commit with staged changes despite escaped quotes in the message (no false block)", () => {
      const dirty = makeRepo("pre-tool-963-nojq-dirty-", true);
      const pluginData = mkdtempSync(join(tmpdir(), "pre-tool-963-nojq-log2-"));
      try {
        const { code, stderr } = runHookJqLess(
          ESCAPED_QUOTE_COMMIT,
          dirty,
          pluginData,
        );
        expect(stderr).not.toMatch(/HOOK_BLOCKED: No changes to commit/);
        expect(stderr).not.toMatch(
          /HOOK_BLOCKED: Commit must follow conventional commits format/,
        );
        expect(code).toBe(0);
      } finally {
        rmSync(dirty, { recursive: true, force: true });
        rmSync(pluginData, { recursive: true, force: true });
      }
    });

    it("guard still blocks under jq-less PATH when there truly are no staged changes", () => {
      const clean = makeRepo("pre-tool-963-nojq-clean2-", false);
      const pluginData = mkdtempSync(join(tmpdir(), "pre-tool-963-nojq-log3-"));
      try {
        const { code, stderr } = runHookJqLess(
          "git commit -m 'test: 963 plain'",
          clean,
          pluginData,
        );
        expect(code).toBe(2);
        expect(stderr).toMatch(/HOOK_BLOCKED: No changes to commit/);
      } finally {
        rmSync(clean, { recursive: true, force: true });
        rmSync(pluginData, { recursive: true, force: true });
      }
    });
  },
);

// === #497 AC-3 (part of epic #497, issue #1059): codex's PreToolUse payload
// is compatible with the existing hook, unmodified ===
//
// The #497 driver probe recorded a real `codex exec` PreToolUse payload
// (docs/investigations/codex-driver-probe-2026-09.md §AC-4) and found it a
// superset of Claude Code's hook envelope — same `tool_name`/`tool_input`
// shape, plus extra fields (`turn_id`, `model`, `permission_mode`,
// `tool_use_id`) the hook never reads. This gate feeds that fixture verbatim
// (only `tool_input.command` swapped) into the real hook script to prove
// codex needs no hook changes, not just that the theory sounds right.
describe.each(HOOK_COPIES)(
  "497 AC-3: codex PreToolUse payload compatibility [%s]",
  (_label, hookPath) => {
    let cleanRepo: string;

    // Verbatim from docs/investigations/codex-driver-probe-2026-09.md §AC-4
    // ("The hook payload is a superset of Claude Code's"), with only
    // `tool_input.command` replaced per test case below.
    function codexPayload(command: string): string {
      return JSON.stringify({
        session_id: "01a09759-a395-71f1-8082-2877a06a36fc",
        turn_id: "01a09759-a469-7f11-9b96-d8aa0e9aaa48",
        transcript_path:
          "<CODEX_HOME>/sessions/2026/09/12/rollout-2026-09-12T15-40-29-fixture.jsonl",
        cwd: cleanRepo,
        hook_event_name: "PreToolUse",
        model: "openai/gpt-5-mini",
        permission_mode: "bypassPermissions",
        tool_name: "Bash",
        tool_input: { command },
        tool_use_id: "call_2k3qbXWQAvAnZlBcexx1f778",
      });
    }

    function runCodexPayload(command: string): {
      code: number;
      stderr: string;
    } {
      const result = spawnSync("bash", [hookPath], {
        input: codexPayload(command),
        cwd: cleanRepo,
        env: cleanEnv(),
        encoding: "utf8",
      });
      return { code: result.status ?? -1, stderr: result.stderr ?? "" };
    }

    beforeAll(() => {
      cleanRepo = mkdtempSync(join(tmpdir(), "pre-tool-497ac3-"));
      spawnSync("git", ["init", "-q"], { cwd: cleanRepo });
      spawnSync("git", ["config", "user.email", "test@test"], {
        cwd: cleanRepo,
      });
      spawnSync("git", ["config", "user.name", "test"], { cwd: cleanRepo });
      spawnSync("git", ["config", "commit.gpgsign", "false"], {
        cwd: cleanRepo,
      });
    });

    afterAll(() => {
      rmSync(cleanRepo, { recursive: true, force: true });
    });

    it("497 AC-3: blocks git push --force via the codex PreToolUse payload shape (exit 2, HOOK_BLOCKED)", () => {
      const { code, stderr } = runCodexPayload("git push --force");
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Force push/);
    });

    it("497 AC-3: allows echo ok via the codex PreToolUse payload shape (exit 0)", () => {
      const { code } = runCodexPayload("echo ok");
      expect(code).toBe(0);
    });
  },
);

// Env-dump guard carve-out: a prefix-anchored `env | grep '^X_'` is a scoped
// listing, not a dump — it is how a phase checks for the orchestrator's own
// SEQUANT_* vars leaking into the suite (#1086). Bare `env`/`printenv`/`export`
// and an unanchored `env | grep TOKEN` still block.
describe.each(HOOK_COPIES)(
  "pre-tool.sh env-dump guard: anchored-grep carve-out [%s]",
  (_label, hookPath) => {
    let repo: string;

    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), "pre-tool-envdump-"));
      spawnSync("git", ["init", "-q"], { cwd: repo });
    });

    afterAll(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it.each(["env", "printenv", "export"])(
      "still blocks a bare `%s` (exit 2, Environment dump)",
      (cmd) => {
        const { code, stderr } = runHook(hookPath, cmd, repo);
        expect(code).toBe(2);
        expect(stderr).toMatch(/HOOK_BLOCKED: Environment dump/);
      },
    );

    it("still blocks an unanchored `env | grep SEQUANT`", () => {
      const { code, stderr } = runHook(hookPath, "env | grep SEQUANT", repo);
      expect(code).toBe(2);
      expect(stderr).toMatch(/HOOK_BLOCKED: Environment dump/);
    });

    it.each([
      "env | grep '^SEQUANT_'",
      `printenv | grep -E '^(SEQUANT|CLAUDE)_'`,
      `env | grep -i "^sequant_" | sort`,
      `ls; env | grep "^X"`,
    ])("allows the prefix-anchored listing `%s` (exit 0)", (cmd) => {
      const { code, stderr } = runHook(hookPath, cmd, repo);
      expect(stderr).not.toMatch(/Environment dump/);
      expect(code).toBe(0);
    });
  },
);

// === Issue #1199: worktree detection asks git, not the path ===
//
// The WORKTREE_WARNING check used to grep the hook's own cwd for
// `worktrees/feature/`, so a worktree under a configured root (run.worktreeRoot
// / SEQUANT_WORKTREE_ROOT) read as "outside a feature worktree". It now
// compares `git rev-parse --git-dir` with `--git-common-dir` in the command's
// directory. The linked worktree here deliberately has no `worktrees` segment
// in its path, and the hook process runs from the MAIN checkout while the
// payload's `cwd` names the worktree — so both the detection method and the
// directory it inspects are pinned.
describe.each(HOOK_COPIES)(
  "pre-tool.sh detects a linked worktree via git-common-dir (#1199) [%s]",
  (_label, hookPath) => {
    let sandbox: string;
    let main: string;
    let linked: string;
    let dataDir: string;

    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };

    function commitFrom(processCwd: string, payloadCwd: string, cmd: string) {
      const env = cleanEnv();
      for (const k of Object.keys(env)) {
        if (k.startsWith("SEQUANT_")) delete env[k];
      }
      delete env.CLAUDE_PROJECT_DIR;
      env.CLAUDE_PLUGIN_DATA = dataDir;
      rmSync(join(dataDir, "logs"), { recursive: true, force: true });
      spawnSync("bash", [hookPath], {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: cmd },
          cwd: payloadCwd,
        }),
        cwd: processCwd,
        env,
        encoding: "utf8",
      });
      const log = join(dataDir, "logs", "claude-quality.log");
      return existsSync(log) ? readFileSync(log, "utf8") : "";
    }

    beforeAll(() => {
      sandbox = mkdtempSync(join(tmpdir(), "pre-tool-1199-"));
      main = join(sandbox, "repo");
      linked = join(sandbox, "custom-root", "issue-1199");
      dataDir = join(sandbox, "data");
      mkdirSync(main, { recursive: true });
      git(main, "init", "-q", "-b", "main");
      git(main, "config", "user.email", "t@example.com");
      git(main, "config", "user.name", "t");
      git(main, "config", "commit.gpgsign", "false");
      writeFileSync(join(main, "a.txt"), "a\n");
      git(main, "add", ".");
      git(main, "commit", "-q", "-m", "init");
      git(main, "worktree", "add", "-q", "-b", "feature/1199-x", linked);
      // Uncommitted changes in both, so the no-changes guard lets the commit
      // through to the worktree check.
      writeFileSync(join(main, "b.txt"), "b\n");
      writeFileSync(join(linked, "b.txt"), "b\n");
    });

    afterAll(() => {
      rmSync(sandbox, { recursive: true, force: true });
    });

    it("does not warn for a linked worktree at a custom root (payload cwd)", () => {
      const log = commitFrom(main, linked, 'git commit -m "feat(#1199): x"');
      expect(log).not.toMatch(/WORKTREE_WARNING/);
    });

    it("does not warn when the command cd's into the linked worktree", () => {
      const log = commitFrom(
        main,
        main,
        `cd ${linked} && git commit -m "feat(#1199): x"`,
      );
      expect(log).not.toMatch(/WORKTREE_WARNING/);
    });

    it("warns for a commit in the main checkout", () => {
      const log = commitFrom(linked, main, 'git commit -m "feat(#1199): x"');
      expect(log).toMatch(
        /WORKTREE_WARNING: Committing outside feature worktree/,
      );
    });
  },
);

// === Issue #1228: the reset --hard guard checks the directory the reset targets ===
//
// PreToolUse runs outside and before the command's shell, so neither a
// `cd <wt> &&` prefix nor `git -C <wt>` has taken effect in the hook process.
// The guard used to run `git status` (and the unpushed/MERGE_HEAD checks) in
// its own cwd: it blocked resets of clean worktrees whenever the main checkout
// was dirty, and allowed resets of dirty worktrees whenever it was clean. The
// hook process AND the payload cwd are the main checkout here, while the
// command targets a linked worktree — exactly the shape of a real session.
describe.each(HOOK_COPIES)(
  "pre-tool.sh reset --hard guard evaluates the target directory (#1228) [%s]",
  (_label, hookPath) => {
    let sandbox: string;
    let main: string;
    let cleanWt: string;
    let dirtyWt: string;
    let mergeWt: string;

    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };

    function resetFrom(cmd: string): { code: number; stderr: string } {
      const env = cleanEnv();
      for (const k of Object.keys(env)) {
        if (k.startsWith("SEQUANT_")) delete env[k];
      }
      delete env.CLAUDE_PROJECT_DIR;
      const r = spawnSync("bash", [hookPath], {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: cmd },
          cwd: main,
        }),
        cwd: main,
        env,
        encoding: "utf8",
      });
      return { code: r.status ?? -1, stderr: r.stderr ?? "" };
    }

    beforeAll(() => {
      sandbox = mkdtempSync(join(tmpdir(), "pre-tool-1228-"));
      main = join(sandbox, "repo");
      cleanWt = join(sandbox, "custom-root", "clean");
      dirtyWt = join(sandbox, "custom-root", "dirty");
      mergeWt = join(sandbox, "custom-root", "merge");
      mkdirSync(main, { recursive: true });
      git(main, "init", "-q", "-b", "main");
      git(main, "config", "user.email", "t@example.com");
      git(main, "config", "user.name", "t");
      git(main, "config", "commit.gpgsign", "false");
      writeFileSync(join(main, "a.txt"), "a\n");
      git(main, "add", ".");
      git(main, "commit", "-q", "-m", "init");
      git(main, "worktree", "add", "-q", "-b", "feature/1228-clean", cleanWt);
      git(main, "worktree", "add", "-q", "-b", "feature/1228-dirty", dirtyWt);
      git(main, "worktree", "add", "-q", "-b", "feature/1228-merge", mergeWt);
      writeFileSync(join(dirtyWt, "untracked.txt"), "x\n");
      writeFileSync(
        join(git(mergeWt, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"),
        `${git(main, "rev-parse", "HEAD")}\n`,
      );
    });

    afterAll(() => {
      rmSync(sandbox, { recursive: true, force: true });
    });

    // Run `fn` with the main checkout temporarily dirty (untracked file).
    function withDirtyMain(fn: () => void) {
      const f = join(main, "untracked.txt");
      writeFileSync(f, "x\n");
      try {
        fn();
      } finally {
        rmSync(f, { force: true });
      }
    }

    it("AC-1: allows cd <clean-wt> && git reset --hard while the main checkout is dirty", () => {
      withDirtyMain(() => {
        const r = resetFrom(`cd ${cleanWt} && git reset --hard origin/x`);
        expect(r.stderr).not.toMatch(/HOOK_BLOCKED/);
        expect(r.code).toBe(0);
      });
    });

    it("AC-3: still blocks a bare git reset --hard in the dirty main checkout", () => {
      withDirtyMain(() => {
        const r = resetFrom("git reset --hard");
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/1 uncommitted file\(s\)/);
      });
    });

    it.each([
      ["cd <dirty-wt> &&", (wt: string) => `cd ${wt} && git reset --hard`],
      ["git -C <dirty-wt>", (wt: string) => `git -C ${wt} reset --hard`],
      [
        'git -C "<dirty-wt>"',
        (wt: string) => `git -C "${wt}" reset --hard origin/x`,
      ],
      [
        "cd <parent> && git -C <relative>",
        (wt: string) => `cd ${dirname(wt)} && git -C dirty reset --hard`,
      ],
    ])("AC-2: blocks %s reset --hard with a clean hook cwd", (_form, build) => {
      const r = resetFrom(build(dirtyWt));
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(
        /HOOK_BLOCKED: git reset --hard would lose local work/,
      );
      expect(r.stderr).toMatch(/1 uncommitted file\(s\)/);
      // The remediation names the target's branch, not the main checkout's.
      expect(r.stderr).toMatch(/git push origin feature\/1228-dirty/);
    });

    it("AC-4: blocks cd <wt> && git reset --hard when the worktree is mid-merge", () => {
      const r = resetFrom(`cd ${mergeWt} && git reset --hard`);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/Unfinished merge in progress/);
      expect(r.stderr).not.toMatch(/uncommitted/);
      expect(r.stderr).toMatch(/git push origin feature\/1228-merge/);
    });

    it("AC-4: allows cd <clean-wt> && git reset --hard when only the main checkout is mid-merge", () => {
      const mergeHead = join(main, ".git", "MERGE_HEAD");
      writeFileSync(mergeHead, `${git(main, "rev-parse", "HEAD")}\n`);
      try {
        expect(resetFrom("git reset --hard").code).toBe(2);
        const r = resetFrom(`cd ${cleanWt} && git reset --hard`);
        expect(r.stderr).not.toMatch(/HOOK_BLOCKED/);
        expect(r.code).toBe(0);
      } finally {
        rmSync(mergeHead, { force: true });
      }
    });

    it("AC-5: quoted body text naming git -C <dir> reset --hard never triggers", () => {
      const r = resetFrom(
        `gh issue comment 1 --body "git -C ${dirtyWt} reset --hard"`,
      );
      expect(r.stderr).not.toMatch(/HOOK_BLOCKED/);
      expect(r.code).toBe(0);
    });

    it("AC-6: a dynamic git -C path falls back to the payload cwd", () => {
      // "$WT" cannot be resolved without running the shell, so the guard
      // evaluates the command's own cwd — clean main allows, dirty main blocks.
      expect(resetFrom('git -C "$WT" reset --hard').code).toBe(0);
      withDirtyMain(() => {
        const r = resetFrom('git -C "$WT" reset --hard');
        expect(r.code).toBe(2);
        // The block names the repository it checked, so a user whose
        // variable pointed at a clean worktree can see why (#1228).
        expect(r.stderr).toContain(`Checked: ${main}`);
        expect(r.stderr).toMatch(/Only a literal `cd <dir>` or `git -C <dir>`/);
      });
    });
  },
);
