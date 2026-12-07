# ADR-0024: The codex driver grants the paths below `.git` that a commit writes, not `.git` itself

**Status:** Proposed
**Date:** 2026-12-04
**Issue:** #1700

## Context

Under `workspace-write`, codex excludes `.git` from the writable workspace. Since #1076 the driver has passed the git common dir (`.git`) as a `sandbox_workspace_write.writable_roots` entry so that a phase can run `git add` and `git commit`.

From codex-cli 0.162.1 that grant has no effect. The sandbox keeps `.git` read-only inside any writable root, including when `.git` itself is the root. `git add` in a linked worktree exits 128 with `Unable to create '…/.git/worktrees/<name>/index.lock': Operation not permitted`. The conformance item that runs a real commit inside the driver's sandbox failed on macOS 27.2 and on `ubuntu-26.04`, and CI was pinned to `ubuntu-24.04` (where the item skips) to keep `main` green.

Measured with `codex sandbox` on 0.162.1: roots *below* `.git` are honoured. In a linked worktree, grants on the per-worktree git dir (`<common>/worktrees/<name>`) and the common `objects`, `refs` and `logs` let `git add`, `git commit` and `git fetch` succeed. Without `refs` the commit fails on `refs/heads/<branch>.lock`. Without `objects`, `git add` fails in the object store.

## Decision

For a linked worktree, `buildCodexArgs` names the per-worktree git dir and the common `objects`, `refs` and `logs` as writable roots. A plain checkout keeps the whole-`.git` grant.

## Options

### Option A: Grant the repository root, or `.git` (status quo)

**Pros:** one path; worked up to 0.154.0. **Cons:** measured not to work on 0.162.1.

### Option B: `danger-full-access`

**Pros:** commits always work. **Cons:** drops the sandbox that sequant's guard hooks are meant to run inside (#1076).

### Option C: Grant every child of `.git`

**Pros:** covers a plain checkout and every git command. **Cons:** includes `hooks` and `config`. A write to either lets code run outside the sandbox on the next unsandboxed git call. That is very likely why codex protects `.git`.

### Option D: Grant the subpaths a commit writes (chosen)

**Pros:** works on 0.162.1 and on the 0.154.0 floor, with no version branching; excludes `hooks` and `config`; no wider than the old `.git` grant. **Cons:** does not cover a plain checkout, where `index`, `HEAD` and `COMMIT_EDITMSG` sit at the root of `.git`. Commands that write other paths (`gc`, `pack-refs` on `packed-refs`) still fail; `git commit` prints a non-fatal `packed-refs.lock` warning.

### Option E: Typed skip naming the codex version gap

**Pros:** no driver change. **Cons:** codex phases still cannot commit, and a working grant set exists.

## Trade-offs

Option D is the only one that restores commits without widening the sandbox past what #1076 already granted. It gives up plain checkouts. Phases run in linked worktrees, so that case is unchanged from before this ADR.

## Consequences

- A codex phase in a linked worktree can commit on 0.162.1, and CI runs the conformance item on `ubuntu-latest` again.
- The grant set now encodes which paths git writes for a commit. A codex release that changes which paths it protects shows up as a failing conformance commit item; the item's assertion message carries git's stderr.
- Revisit if codex adds a first-class "git dir writable" option, or if `--no-worktree` codex runs need to commit.
