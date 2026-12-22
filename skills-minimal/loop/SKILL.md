---
name: loop
description: "Quality loop - Parse test/QA findings and iterate until quality gates pass"
license: MIT
metadata:
  author: sequant
  version: "1.0"
allowed-tools:
  - Read
  - Edit
  - Write
  - Glob
  - Grep
  # Optional MCP tools (enhanced functionality if available)
  - mcp__chrome-devtools__*  # Browser testing - falls back to manual verification if unavailable
  - mcp__sequential-thinking__*  # Complex debugging - falls back to standard analysis if unavailable
  - mcp__context7__*  # Library documentation - falls back to web search if unavailable
  - Bash(gh issue view:*)
  - Bash(gh issue comment:*)
  - Bash(npx sequant worktree resolve:*)
  - Bash(npx sequant worktree verify:*)
  - Bash(npm test:*)
  - Bash(npm run build:*)
  - Bash(git diff:*)
  - Bash(git status:*)
  - Bash(git branch:*)
---

# Loop

A review found gaps in the implementation of one issue. Fix those gaps, once, in the issue's worktree, and stop. Fix only what the latest verdict names: no new plan, no refactoring, no improvement the review did not ask for, and no second round. The runner runs the phases again after you, and the next review judges the result. If you cannot fix a gap, or no code change can fix it, change nothing for it and say why. Nobody answers questions in this turn.

## Input

The runner puts the findings in the prompt that invoked you, between `<!-- SEQUANT_PROMPT_CONTEXT -->` and `<!-- /SEQUANT_PROMPT_CONTEXT -->`. When that block is present it is the authoritative source: do not fetch the review from GitHub. In it:

- `Previous phase "<name>" failed.` names the phase that failed.
- `QA Verdict:` is the verdict.
- `QA Gaps:` is the list to fix. The runner has already removed the findings meant for documentation or for a person.
- `Suggestions:`, `Error:` and `Last output:` are context for understanding the gaps, never more work.

If the block has no `QA Gaps:` list, the verdict names nothing for you to fix: change nothing, and report what the block says.

## Output

Commit the fix on the worktree's branch; the runner does not commit for you. Confirm each fix with the check that failed, not with a new review. End with a short account: for each gap, what you changed and where, or why you did not. If you changed nothing, say so plainly, and make no commit just to show progress.

## When a criterion is impossible as written

If a gap cannot be closed because no implementation can satisfy the criterion (it contradicts itself, another criterion, or the repository as it is), do not guess what was meant. End your final response with this marker and stop:

```markdown
<!-- SEQUANT_PHASE: {"phase":"loop","status":"failed","timestamp":"<ISO-8601>","outcome":"SPEC_DIVERGENCE","divergenceAcs":"AC-2","error":"AC-2 requires the file to both exist and not exist"} -->
```

The line you emit is bare, in your response text, not in a code fence and not only in a tool call. `divergenceAcs` is one string of the ids, comma-separated (`"AC-2, AC-5"`), and `error` is one sentence. Keep the object flat. The marker halts the run with no retry. Use it only when nothing can satisfy the criterion, not for work that is hard, underspecified or blocked.

## Runner facts

- Your working directory is the issue's worktree, on the issue's branch; `SEQUANT_WORKTREE` holds its path and `SEQUANT_ISSUE` the issue number. Work only there. If the directory is missing or is on the base branch, stop and report it: never commit a fix on the base branch.
- Run every command in the foreground with a time limit. The phase ends when your turn ends.
