---
name: spec
description: "Plan review vs Acceptance Criteria for a single GitHub issue, plus issue comment draft."
license: MIT
metadata:
  author: sequant
  version: "2.1"
allowed-tools:
  - Bash(npm test:*)
  - Bash(gh issue view:*)
  - Bash(gh issue comment:*)
  - Bash(gh issue edit:*)
  - Bash(gh label:*)
  - Bash(git worktree:*)
  - Agent(Explore)
  - AgentOutputTool
---

# Spec

Turn one GitHub issue into a plan that a separate session can implement without asking anything. You run in the main checkout of the repository, not in a worktree: read the issue and the code, then post the plan as an issue comment. Do not create a worktree, edit tracked files or start the implementation. Under `sequant run` nobody answers questions, so decide, and record what you assumed.

## The plan

List the acceptance criteria as the issue declares them. Keep the issue's ids (`AC-1`, `AC-2`, ...) and each criterion's `Evidence:` clause. Do not renumber, merge or split them: the later phases and the runner match on those ids. For each criterion, say what will show that it holds. Name the files the change may touch and, where it matters, the order of the work. Note each open question with the default you chose.

The comment is all the implementing session gets from you. It starts fresh in another directory and reads the issue and its comments.

## Output contract

Post the plan with `gh issue comment <issue-number> --body "..."`. End the comment with the block below, with the real values, and end your final response with the same `SEQUANT_SPEC` line.

```markdown
## Recommended Workflow

**Phases:** [spec →] exec → qa
**Quality Loop:** [enabled/disabled]
**Reasoning:** [Brief explanation]

<!-- SEQUANT_SPEC: {"phases":["exec","qa"],"qualityLoop":false} -->

<!-- SEQUANT_PHASE: {"phase":"spec","status":"completed","timestamp":"<ISO-8601>"} -->
```

`phases` lists the phases that follow spec, by name: `exec` and `qa`. `qualityLoop` is a boolean that mirrors the Quality Loop line; enable it when you judge the change complex enough that a review is likely to send it back. Keep the JSON on one line with no nested object.

Write marker lines bare, never inside a code fence or backticks: the runner removes fenced and inline code before it looks for markers. It fails the spec phase when it finds no valid `SEQUANT_SPEC` marker in your response or in a comment posted during the phase. A comment posted from a body file never reaches your response, which is why the marker goes in both places.

The runner can invoke spec again on an issue that already has a plan. If a comment on the issue already carries a valid `SEQUANT_SPEC` marker, do not plan again and post nothing: say in one line that the plan is reused, and restate that marker verbatim in your response. A skip without the marker fails the phase.

## When a criterion is impossible as written

If no implementation can satisfy a criterion (it contradicts itself, another criterion, or the repository as it is), post the plan anyway, use the line below in place of the `completed` marker, and end your final response with the same line, bare.

```markdown
<!-- SEQUANT_PHASE: {"phase":"spec","status":"failed","timestamp":"<ISO-8601>","outcome":"SPEC_DIVERGENCE","divergenceAcs":"AC-2","error":"AC-2 requires the file to both exist and not exist"} -->
```

`divergenceAcs` is one string of the ids, comma-separated (`"AC-2, AC-5"`), and `error` is one sentence. Keep the object flat. The runner reads this marker from your response text, not from the comment, and stops before exec. Use it only for a real contradiction, not for work that is hard or underspecified.
