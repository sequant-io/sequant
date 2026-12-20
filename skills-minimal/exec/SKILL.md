---
name: exec
description: "Phase 2 - Implementation loop for a single GitHub issue until Acceptance Criteria are satisfied (or as close as practical)."
license: MIT
metadata:
  author: sequant
  version: "1.0"
allowed-tools:
  # File operations (required for implementation)
  - Read
  - Glob
  - Grep
  - Edit
  - Write
  # Build, lint, and test
  - Bash(npm test:*)
  - Bash(npm run build:*)
  - Bash(npm run lint:*)
  # Git operations
  - Bash(git status:*)
  - Bash(git diff:*)
  - Bash(git add:*)
  - Bash(git commit:*)
  - Bash(git log:*)
  - Bash(git push -u origin *)
  - Bash(git worktree:*)
  # Worktree management
  - Bash(npx sequant worktree resolve:*)
  - Bash(npx sequant worktree verify:*)
  # GitHub CLI
  - Bash(gh issue view:*)
  - Bash(gh issue comment:*)
  - Bash(gh issue edit:*)
  - Bash(gh pr create:*)
  - Bash(gh pr view:*)
  # Optional MCP tools (enhanced functionality if available)
  - mcp__context7__*  # Library documentation lookup - falls back to web search if unavailable
  - mcp__sequential-thinking__*  # Complex reasoning - falls back to standard analysis if unavailable
  # Task management
  - Agent(sequant-implementer)
---

# Exec

Implement one GitHub issue in its worktree so that every acceptance criterion holds. Follow the plan in the issue's comments (the latest comment that carries a `SEQUANT_SPEC` marker), and keep the change to what the criteria and the plan need. Check each criterion against its `Evidence:` clause, leave the project's own build and tests passing, then commit and push the branch. Under `sequant run` nobody answers questions and there is no later turn: decide, record the decision in your summary, and finish in this one turn.

## Output contract

End your final response with a `## Summary` section, and put no heading of level 1 or 2 after it. The runner builds the pull request body from the last `## Summary` in your response. Write it for a reviewer: what changed and why, any decision or known gap, and this table with one row per criterion, using the issue's ids.

```markdown
## Summary

| AC | Source | Description | Status | Evidence |
|----|--------|-------------|--------|----------|
| AC-1 | Original | [Description] | ✅ Implemented | [File:line or brief explanation] |
```

Status is `✅ Implemented`, `⚠️ Partial` (say what is missing) or `❌ Not addressed` (say why).

## Gate-test criteria

A criterion is a gate test when its `Evidence:` asserts that something is in place rather than how it behaves: a fixture exists, a section is present, a flag is wired or registered. For each one, show that its test can fail: remove the thing the test asserts, confirm that exactly that test fails, and restore it. Record the result with one marker per criterion, bare, inside your final `## Summary`:

```
<!-- SEQUANT_MUTATION: {"ac":"AC-3","mutation":"deleted the section","failedTest":"scripts/exec-skill-marker.test.ts > exec skill documents the marker > shows the file form"} -->
```

`failedTest` starts with the path of the test file, then ` > <describe> > <case>`. The review resolves only the part before the first `>` against the test files in the diff, and a marker that names a file outside the diff counts as fabricated. Keep the JSON on one line and flat, with no `}` inside `mutation` or `failedTest`.

## When a criterion is impossible as written

If no implementation can satisfy a criterion (it contradicts itself, another criterion, or the repository as it is), do not guess what was meant and do not implement the half you can. End your final response with this marker and stop:

```markdown
<!-- SEQUANT_PHASE: {"phase":"exec","status":"failed","timestamp":"<ISO-8601>","outcome":"SPEC_DIVERGENCE","divergenceAcs":"AC-2","error":"AC-2 requires the file to both exist and not exist"} -->
```

The line you emit is bare, in your response text, not in a code fence and not only in a tool call: the runner reads it from the response and removes fenced code first. `divergenceAcs` is one string of the ids, comma-separated (`"AC-2, AC-5"`), and `error` is one sentence. Keep the object flat. The marker halts the run with no retry. Use it only when nothing can satisfy the criterion, not for work that is hard, underspecified or blocked.

## Runner facts

- Your working directory is the issue's worktree, which the runner created on the issue's branch. `SEQUANT_WORKTREE` holds its path, `SEQUANT_ISSUE` the issue number and `SEQUANT_BASE_BRANCH` the base branch. Work only there, and do not create another worktree or switch branches. If the directory is missing or is not that branch's checkout, stop and report it instead of working in the main checkout.
- Leave at least one commit on the branch and nothing uncommitted. The runner fails exec when the branch has no commit ahead of its base. Work left uncommitted also fails the phase, even though the runner then commits it as a rescue.
- Push with `git push -u origin <branch>` and stop there. Open no pull request, and never change a pull request's title or body by any means: the runner opens the PR right after exec and updates it after review, each time from your latest `## Summary`. Post no issue comment.
- Run every command in the foreground with a time limit. The phase ends when your turn ends, so a background task or a monitor you wait on never reports back and the work is stranded.
- The runner can invoke exec again on a branch that already has commits, after a review sent the work back. Continue from what is there. The PR body is rebuilt from that response, so end it with the full `## Summary` again, table and markers included.
- The runner sets `SEQUANT_*` environment variables in every phase. If a test fails in a file your change does not touch, re-run it with those variables unset before you treat it as a regression.
