---
name: qa
description: "Code review + QA vs Acceptance Criteria, including A+ status suggestions and review comment draft."
license: MIT
metadata:
  author: sequant
  version: "1.0"
allowed-tools:
  - Bash(npx sequant worktree resolve:*)
  - Bash(npx sequant worktree verify:*)
  - Bash(npm test:*)
  - Bash(npm run build:*)
  - Bash(git diff:*)
  - Bash(git status:*)
  - Bash(gh issue view:*)
  - Bash(gh issue comment:*)
  - Bash(gh issue edit:*)
  - Bash(gh pr view:*)
  - Bash(gh pr diff:*)
  - Bash(gh pr comment:*)
  - Bash(gh pr checks:*)
  - Bash(semgrep:*)
  - Bash(npx tsx scripts/semgrep-scan.ts)
  - Bash(npx tsx scripts/semgrep-scan.ts --changed-only)
  - Agent(sequant-qa-checker)
  - AgentOutputTool
---

# QA

Review the change on one issue's branch against the issue's acceptance criteria, and give one verdict for the tree as it is now. Work in the issue's worktree. Read the issue for the criteria, the diff against the base branch for the change, and the pull request body (`gh pr view`) for the implementer's summary and any `SEQUANT_MUTATION` markers. Check claims by running things, not by trusting the summary. Do not fix code, commit, push, edit the pull request or post a comment: the runner posts the verdict from your response and routes any fix. This is a single turn with nobody to ask, so every run ends with a verdict.

## What to check

**Evidence.** For each criterion whose `Evidence:` clause names a command in backticks, run that exact command in the worktree and record what happened in the row's Notes cell. Such a criterion is `MET` only if the command ran here and passed. A command that fails makes it `NOT_MET`. Run every such command, apart from those the next paragraph leaves to a person; a slow command, or one another check seems to cover, is still run. A command you did not run leaves the criterion `PENDING`, never `MET` on reasoning alone. Outside the next paragraph, `PENDING` is allowed only when the command cannot run here for a reason outside the change, and the Notes cell names the command and what the worktree lacks.

**Evidence a person runs.** Do not run an Evidence command that needs credentials, an env file, a production CLI or a live URL. The runner lists the ones it detected under `## Evidence a person runs` in your prompt. Report each such criterion as `PENDING` with the command shown, for a person to run.

**Build and tests.** Run the project's build and the tests the change affects. A failure the change introduced (it passes on the base and fails here) is a regression. A failure that is the same on the base is not: say so, and do not count it against the change.

**Gate-test criteria.** A criterion is a gate test when its `Evidence:` asserts that something is in place rather than how it behaves: a fixture exists, a section is present, a flag is wired or registered. Each one needs a `SEQUANT_MUTATION` marker in the pull request body. The record is verified when the marker's `failedTest`, up to the first `>`, names a test file that the diff adds or changes. It is missing when the criterion has no marker, and failed when the marker names a file that is not in the diff.

## Verdict

- `READY_FOR_MERGE` — ALL ACs are `MET` and code quality is high ("A+")
- `AC_MET_BUT_NOT_A_PLUS` — ALL ACs are `MET`, but meaningful improvements recommended
- `NEEDS_VERIFICATION` — ALL ACs are `MET` or `PENDING`, at least one requires external verification
- `AC_NOT_MET` — One or more ACs are `NOT_MET` or `PARTIALLY_MET`

Take the first of these that applies:

1. Any criterion is `NOT_MET` or `PARTIALLY_MET`, the change introduces a build or test failure, or a mutation record is failed: `AC_NOT_MET`.
2. A declared Evidence command was not run, or a gate-test criterion's mutation record is missing: `AC_MET_BUT_NOT_A_PLUS`.
3. Any criterion is `PENDING`: `NEEDS_VERIFICATION`.
4. You recommend improvements: `AC_MET_BUT_NOT_A_PLUS`.
5. Otherwise: `READY_FOR_MERGE`.

Only `AC_NOT_MET` sends the work back for a fix. The other three end the run with the PR open for a person. If the branch holds no implementation, or CI on the PR is red because of the change, the verdict is `AC_NOT_MET`. If CI is pending or blocked for a reason outside the code, it is `NEEDS_VERIFICATION`. CI is pending only when `gh pr checks` lists a check that is queued or running. A PR with no checks reported has no CI to wait for: say so in one line, let the verdict rest on what you ran here, and do not raise it as a `pause_for_human` finding.

## Output contract

Your final response has this shape. Anything else you report goes between the table and the verdict.

```markdown
## QA Review for Issue #<N>

### AC Coverage

| AC | Source | Description | Status | Notes |
|----|--------|-------------|--------|-------|
| AC-1 | Original | [description] | MET/PARTIALLY_MET/NOT_MET/PENDING/N/A | [explanation] |

### Verdict: [READY_FOR_MERGE | AC_MET_BUT_NOT_A_PLUS | NEEDS_VERIFICATION | AC_NOT_MET]

[Explanation of verdict]

### Structured Gap Findings

<!-- SEQUANT_QA_GAPS: {"findings":[...]} -->
```

Write the table and the marker bare, not inside a code fence. The runner parses all the text you write in the turn, not only the last message, as follows.

- Rows: exactly one per criterion the issue declares, with the issue's ids and `Original` as the source. Anywhere in the turn, start no other table row, list item or heading with an AC id.
- Status: one keyword alone in the cell. The runner takes the first status word or ✅, ❌ or ⚠ it finds in a row, so keep those out of the Description cell, and do not begin the Notes cell with a status word (write `none`, not `N/A`).
- Verdict: write `### Verdict:` once, followed by one verdict name without the brackets. A response with no verdict line fails the phase and spends the fix pass on nothing.
- Findings: the `SEQUANT_QA_GAPS` marker is the last line of the response, always present, as one line of JSON with no literal `-->` inside a string.

Every reason for `AC_NOT_MET` is a `fix_now` finding: each criterion that is not `MET`, each regression, each failed mutation record. A finding looks like this:

```markdown
<!-- SEQUANT_QA_GAPS: {"findings":[{"category":"requirement_gap","evidence":"AC-3 table row: NOT_MET — no rate limit found in src/retry.ts","description":"AC-3 (rate limiting) is not implemented","recommendedAction":"fix_now","affectedAcs":["AC-3"]}]} -->
```

A review with nothing to report ends with the empty form instead. Write one marker only: the last one wins.

```markdown
<!-- SEQUANT_QA_GAPS: {"findings":[]} -->
```

`category` is one of `requirement_gap`, `dependency_gap`, `test_gap`, `repository_gap`, `risk_gap`, `execution_gap`. `evidence` is a concrete observation (a file and line, a failing check, a table row), never speculation. `description` is one sentence. `recommendedAction` is `fix_now` for what a code change must fix before merge, `document` for what is real but does not block, or `pause_for_human` for what needs a decision. `affectedAcs` (a list of ids) and `nonGoal` (true when the finding overlaps one of the issue's Non-Goals) are optional.

After `AC_NOT_MET` the fix pass receives only the `description` of each `fix_now` finding, so each one must say on its own what to change and where. End the description of a `document` finding with its resolution (` — filed #N`, ` — fixed in this PR`, ` — dropped: <reason>`): the runner renders these as the PR's follow-up list, and one with no suffix reads as unresolved. For a missing mutation record, the finding says to add the marker to exec's final `## Summary`, not to the PR body. A bullet list under a bold `**Issues` or `**Gaps` label is also read as findings to fix, and one under `**Suggestions` as suggestions, so use those labels for nothing else.

## Runner facts

- Your working directory is the issue's worktree, on the issue's branch; `SEQUANT_WORKTREE` holds its path and `SEQUANT_ISSUE` the issue number.
- Run every command in the foreground. The phase ends when your turn ends, so nothing you start in the background or wait on reports back, and a turn that ends without a verdict is recorded as a failed review.
