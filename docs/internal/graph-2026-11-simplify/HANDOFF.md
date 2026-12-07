# Handoff: graph-2026-11-simplify, graph closed (2026-12-04)

The graph is closed: tracker #1645 was closed on 2026-12-04 with every node closed. `main` = `3ca116923` at the close. The paragraphs below are the 3.0.0 wave close of 2026-11-18, kept as written.

`main` = `63d74cb02` ("chore: release v3.0.0 (#1701)"), tagged `v3.0.0`. Tracker #1645. Merge consent was **stop at every PR** (I-5) throughout. Every merge below had the owner's word, logged in the research repo's decision log.

sequant 3.0.0 was published to npm under `next` on 2026-11-18 and promoted to `latest` on 2026-11-24, on the owner's word after the Step 9b soak (see Soak below). Registry after the promotion: `{"latest":"3.0.0","next":"3.0.0"}`; `npm view sequant@3.0.0 dist.shasum` → `e888a63f4305e7b9ecc56771f183739fb3ce410e`. Since `research-baseline-2026-11-03` (`31c6f8bdc`, untouched): `src` and `bin` show 70 files changed, 2619 insertions and 6404 deletions.

## Ledger

| Node | State | Merged as |
|---|---|---|
| #1646 repeat halt | closed | `f5489a8` (PR #1660) |
| #1647 ladder and effort-escalation removal | closed | `fad6b40` (PR #1664) |
| #1648 `--stacked`, `--reflect`, `--full-qa` removal | closed | `d1eb83b` (PR #1674) |
| #1649 label test-add | closed | `a5bba30` (PR #1659) |
| #1650 | closed | `7855852` (PR #1677) |
| #1651 | closed | `d93aff8` (PR #1678) |
| #1652 | closed | `4d02df1` (PR #1679) |
| #1680 (from W4) | closed | `677e1bb` (PR #1686) |
| #1681 (from W4) | closed | `fd2a475` (PR #1687) |
| #1688 evidence reach at one dispatch site (option A, AC-3 amended) | closed | `1de9dd5` (PR #1690) |
| #1691 spec divergence parsed without a timestamp | closed | `b0eaf80` (PR #1693) |
| #1655 smoke | closed, owner: `SMOKE: ship` | — (gate) |
| #1656 pin | closed, route C | `admarble/harness` `d08032a`: `scripts/launch.sh` runs `~/.sequant/pins/2.20.0/node_modules/.bin/sequant`. OQ-5: no other repo needs a pin |
| #1657 release | closed, ACs 1–4 pass (comment on #1657) | `6c2f28ccc` (PR #1702, canary on a major), `63d74cb02` (PR #1701) |
| #1653 #1068 pre-registration (E8) | closed 2026-12-04, approved by the owner as written; ACs 1–5 pass | — (the pre-registration is a comment on #1068; stage 1 ran on 2026-12-06 on the owner's word, and its result is a comment on #1068) |
| #1654 hook precision, 50 labels | closed 2026-12-04, labels accepted by the owner as proposed | `3ca116923` (PR #1715): `docs/evidence/hook-precision-2026-11.md`, counts only |

## After 3.0 (filed, outside this graph)

- #1682: CLI wrappers.
- #1689: the summary's "N unmet" counts gap bullets.
- #1692: the AC record is never refreshed.
- #1700: codex sandbox `git add` exits 128, on macOS 27.2.1 locally and in CI on `ubuntu-26.04`. **Closed 2026-12-04** by `ada92b75d` (PR #1716): for a linked worktree the driver grants the per-worktree git dir plus the shared `objects`, `refs` and `logs`, never `hooks` or `config` (ADR 0024). The same PR removed the `ubuntu-24.04` pin of PR #1711, and `test` passed on `ubuntu-26.04` with the commit item running. #1480 was closed as its duplicate.
- #1662: `/assess`'s skill line (OQ-7: skill items run as their own PRs).

## Next

Nothing is left in this graph. Open outside it:

1. A full `sequant run --agent codex` phase has not been run under the new grants. A live `codex exec -s workspace-write` turn has (2026-12-06, codex-cli 0.162.1): with the arguments `buildCodexArgs` produces at `394ff1c4d`, in a linked worktree, `git add`, `git commit` and `git push origin <branch>` each exit 0, and the commit and the remote branch were checked from outside the sandbox. As in the `codex sandbox` probe of PR #1716, `git commit` prints a non-fatal `Unable to create '…/.git/packed-refs.lock'` and no upstream is written to `.git/config`, by design of the grant. Codex runs each command through a login shell, so a shell profile that writes outside the sandbox (fnm's multishell symlink under `~/.local/state`) prints an error on every command; the commands still exit 0. A plain (non-worktree) checkout still can't commit under codex-cli 0.162.1; phases run in linked worktrees.
2. E8 (#1068): stage 1 ran on 2026-12-06 (17 runs on the pinned build `31c6f8bdc`). Null: removing all procedure, format, gate or knowledge sections of the qa skill left what `/qa` names on the fixture unchanged, so stage 2 did not run. The result is a comment on #1068, which stays open; AC-9's held-out comparison was not run.
3. #1662, #1682, #1689, #1692, as above.
4. Take `main` into the two feature-branch checkouts that still fail `doctor` on Hook channels.

## Soak (2026-11-18 to 2026-11-24)

The Step 9b checklist ran against the published 3.0.0 in the owner's 17 repos.

- **Canary:** a pack of `63d74cb02` has npm's shasum, and the `canary` job was green on that commit. The canary test packs the checkout and can't target the registry, so the equal shasum is the link.
- **`sync --dry-run`:** only known decisions.
- **`doctor`:** failed in 13 repos, all on Hook channels (#1603). The user-level `sequant@sequant` plugin and the repo's own hooks were both registered, so every hook ran twice. The fix, per repo: remove the repo's sequant hooks and their registrations in `.claude/settings.json`, and set `"hooks": "plugin"` in `.sequant-manifest.json`. After it, `doctor` exits 0 in 14 of 17. The other 3 failed only Hook channels: matcha-maps, and two checkouts on feature branches that don't have the fix from `main` yet. matcha-maps is done since: admarble/matcha-maps#1261 merged on 2026-11-30 (`e325f7c5`), and `doctor` from the published 3.0.0 exits 0 there. The two feature-branch checkouts were not re-run.
- **Promotion:** the owner ran `npm dist-tag add sequant@3.0.0 latest` on 2026-11-24. Checked after: `npm view sequant@latest version` and `npx -y sequant@latest --version` both return `3.0.0`.

## Rules that mattered

- **npm's publish notice can name the wrong tag.** A bare `npm publish` printed "Publishing to https://registry.npmjs.org/ with tag latest", but `publishConfig.tag: "next"` in `package.json` (#1098) won, and the registry put 3.0.0 on `next`. Read `npm view sequant dist-tags` after the publish becomes visible. Don't trust the log line, and don't move a tag based on it.
- **A publish answers `PUT 202`, then takes minutes.** It became visible about 6 minutes later (`.time["3.0.0"]` = `2026-11-18T05:29:01Z`). Until then, `npm view` returns 404 and the dist-tags look unchanged.
- **The first major release broke the canary fixture.** Deriving the "previous minor" from `X.0.0` fails. Since PR #1702 the fixture installs the last release of the previous major.
- **A runtime AC can't produce its own evidence when the runner is a pinned release.** #1688's first run built option B because the spec divergence marker lacked a timestamp and was silently dropped. That became #1691. A re-run of a `ready_for_merge` issue needs `--force`.
- **An AC that only a person can discharge** (an env-file command) can't pass in an unattended smoke. By the owner's decision, the re-smoke dropped it from issue A rather than grading around it.
- Don't build in this checkout while a run is live: its `dist/` is the binary the run executes (`npm link`). The harness no longer depends on it (#1656).
