# Hook precision, sampled (2026-11)

Issue #1654 (graph-2026-11-simplify, D-5): before any hook change, 50 pre-tool blocks were hand-labelled. This page publishes the counts per rule. The labelled sheet, with the stopped commands, stays in the owner's private research repo.

## Method

- **Frame.** Three hook logs frozen on 2026-11-04 held 662 block records. 469 of them came from test suites that exercised the hook and wrote to the real log (434 from a downstream repo's hook tests, 35 from this repo's `opencode-hooks.test.ts`), and were excluded. The real frame is 193 blocks over 9 rules.
- **Draw.** 50 blocks, stratified by rule with a proportional share, at least 2 for any rule with 2 or more blocks, seed `20261107`.
- **Labels.** `true`: the hook stopped something that should be stopped. `false`: it stopped legitimate work. `unsure`: the logged line does not settle it. The runner proposed each label on 2026-11-07; the owner accepted the sheet as proposed on 2026-12-04, with no row edited.

## Counts

| Rule | In frame | Sampled | true | false | unsure |
|---|---|---|---|---|---|
| env-dump | 83 | 19 | 0 | 19 | 0 |
| no-changes | 64 | 15 | 1 | 6 | 8 |
| commit-format | 15 | 4 | 1 | 2 | 1 |
| git-reset-hard | 10 | 2 | 1 | 1 | 0 |
| background-task | 9 | 2 | 2 | 0 | 0 |
| checkout-lock | 5 | 2 | 2 | 0 | 0 |
| force-push | 3 | 2 | 0 | 2 | 0 |
| workflow-trigger | 2 | 2 | 2 | 0 | 0 |
| worktree-boundary | 2 | 2 | 0 | 2 | 0 |
| **all** | 193 | 50 | 9 | 32 | 9 |

## What this does and does not show

- Of 50 sampled blocks, 9 were labelled true, 32 false and 9 unsure.
- Every sampled env-dump block (19 of 19) was a phase skill's own environment preflight, which the existing carve-out for that preflight does not match.
- `staged-secret` and `sensitive-file` have no real block in the frame, so these logs say nothing about their precision.
- Rules with 2 sampled blocks are reported as counts only; 2 rows do not make a rate.
- One labeller proposed and the owner accepted; no second independent read was made.
- No hook or rule changes with this page (D-5). Any change is its own issue.
