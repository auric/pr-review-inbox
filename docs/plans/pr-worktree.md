# Apply into the worktree of the PR (design, 2026-12-21)

Status: approved on 2026-12-21. User answers: no per-PR override (WT3 is not built); exact branch only (a detached worktree or another local branch name does not count). Build WT1 and WT2 after WP-R1. The user asked on 2026-12-21: "we need to provide the worktree per PR, because now it uses the only location, while we have main worktree and working in different worktrees while implementing functionality". Run WT1 and WT2 before FB2 of docs/plans/judge-feedback.md.

## 1. Answer

The app keeps one clone folder per repository, and Apply works only when that folder has the PR branch checked out. The fix: for each PR, find the worktree of that clone that holds the PR source branch. No migration. BRIEF 3.5 does not change; BRIEF 3.6 gets four wording changes (section 3).

## 2. Today

| What | Where |
|---|---|
| Storage | `repo_clone(project, repo, path)`, one row per repository (src/server/storage/migrations/015_fix.sql:4). SQL `clone`, `saveClone`, `dropClone` at src/server/review/fix-routes.ts:121-124 |
| Setting the folder | PUT `/prs/:id/clone` (fix-routes.ts:666-688) calls `clonePath` (src/server/review/clone.ts:57-69): absolute, real path, outside the data folder, not bare, top folder. Settings: GET `/clones` (fix-routes.ts:840-849), src/web/settings/Clones.tsx |
| Check | `cloneState` (fix-routes.ts:270) calls `checkClone` (clone.ts:75-107): exact branch name (:88), not detached (:87), S and the live head are ancestors of HEAD (:90-96), clean tree (:98), no merge or rebase in progress (:99-100), git identity set (:101-105) |
| Apply | `commit` (fix-routes.ts:535-547) locks on `clone:${clone}` (:538). `intoClone` re-checks with the live head (:464), then `applyCheck` (:470), `applyIndex` (:473), `commitIndex` (:480). It stores `clone_path` and `branch` in `fix_commit` (:471) |
| Undo | fix-routes.ts:588-616 uses the stored `fix_commit.clone_path` (:552, :563, :592) |
| Post check | src/server/publish/outbox.ts:174 runs `merge-base` in the stored `clone_path` |
| Open folder | fix-routes.ts:697-708 opens the stored repo path only (tests/review/clone.test.ts:316) |
| Copy prompt | src/web/fix/FixBar.tsx:492-498 puts the GET clone path in the "Open a terminal in …" line |
| Fix bar icons | FixBar.tsx:550-551 read GET `/api/clones`, repo-wide, no git |
| Sessions | consult.ts:523-548 passes the repo clone only to rank sessions; sessions match by `gitBranch` (sessions.ts:96-121), so a session in a worktree is found already |

Today, when the PR branch is checked out in another worktree, the configured clone shows `branch` (clone.ts:88), Apply stays off (ApplyDialog.tsx:94), and git refuses to check out that branch in the clone. Workarounds: set the clone folder to that worktree (repo-wide), or "Commit to an app branch".

## 3. Design

- S1, resolver in clone.ts: `prFolder(clone, branch, dataDir)` returns `{ path, several }`. It runs `git worktree list --porcelain -z` in the configured clone, keeps records with `branch refs/heads/<branch>` (exact name) and no `bare` or `prunable` field, and runs `clonePath(dir, dataDir)` on each (`realpathSync.native` fixes the drive form and case). No match: the configured clone. One match: that folder. Two or more: `several: true`. A failed list falls back to the configured clone. Nothing is stored; the app finds the folder on each check. New problem kind `several` in `cloneProblems` (src/shared/dto.ts:1523) and `CLONE_TEXT`: "Two or more worktrees of the clone have the source branch checked out. Keep it in one worktree."
- S2, GET, PUT, and the check: `CloneDto` gets `clone`, the configured folder; `path` becomes the folder for this PR. `cloneState` resolves, then checks, and adds `several` first when it applies.
- S3, Apply: add `p.source_branch` to `SQL.run` (fix-routes.ts:128). `commit` resolves the folder before the lock and locks on `clone:${resolved}`. `intoClone` refuses `several`, then runs `checkClone` on the resolved folder under the lock. `fixCommitInput` gets an optional `path` that echoes the folder the dialog showed; in clone mode the server returns 409 "The folder of this pull request changed. Check the clone again." when the echo is absent or differs. The server never writes to a path from the client.
- S4, Open folder: POST `…/clone/open-folder?worktree=1` opens the resolved PR folder. Without the flag it opens the stored repo path, as today.
- S5, UI: the Apply dialog shows `path` under "Your clone", and "A worktree of `<clone>`." when it differs. "Change" opens `CloneDialog` with `c.clone` (ApplyDialog.tsx:317). `commit` sends `path: c.path`. `CloneFolder` gets a `worktree` prop. The fix bar icons use `useClone(pr.id)`. Help text in CloneDialog and Clones.tsx: "One folder per repository. Apply uses the worktree of this clone that has the source branch checked out." No picker.
- S6, edge cases: a detached worktree does not count (BRIEF:483); a prunable worktree is skipped; a local branch with another name does not count; only the worktrees of the configured clone count; a worktree outside the clone folder counts when git lists it and it passes `clonePath`; a worktree in the data folder is refused; Windows paths compare after `realpathSync.native`; HEAD moved between check and Apply: the server checks again under the lock, and the path echo catches a different folder.
- Safety: writes only on Apply and Undo; no push; no network git in the clone; claude never runs there (BRIEF:152); a dirty tree is refused. BRIEF 3.6 and the spec change in four places: :179 ("in the user's clone and its git worktrees only on …"), :482 (add the worktree rule), :682 (add "and in its worktrees"), :602 (the `worktree=1` flag and the `clone` field).
- Fit with FB2: FB2 changes only the `base` argument of `checkClone` and the copy commit; this plan changes only its `path` argument. A new Apply always resolves the folder; Undo, the copy ref, and the post check use the stored `fix_commit.clone_path`. FB2 must not read `repo_clone` itself.

## 4. Work packages

- WT1, server (implementer-xhigh). Files: clone.ts, dto.ts, fix-routes.ts, tests/review/clone.test.ts, tests/review/fix.test.ts, BRIEF.md (:179, :482, :602, :682), integration-check.md (the porcelain `-z` facts, before code depends on them). Failing first, in a new `describe("worktrees")` block with temp repos and real `git worktree add`, no network: (a) main clone on another branch, a worktree has the branch: GET gives the worktree and the clone, Apply commits in the worktree with `fix_commit.clone_path` equal to it, the main clone does not change, Undo works; (b) two worktrees made with `worktree add -f` give `several`, Apply 409, no row; (c) a prunable worktree, a worktree in the data folder, and a detached worktree give the clone and the problem `branch`; (d) a different echoed path gives 409 and no row; (e) `open-folder?worktree=1` opens the worktree, without the flag the clone. Trap: in a linked worktree `.git` is a file, so `hook()` (clone.test.ts:161) and the MERGE_HEAD case (:365) need care.
- WT2, UI (implementer), after WT1. Files: src/web/fix/data.ts, CloneDialog.tsx, ApplyDialog.tsx, FixBar.tsx, src/web/settings/Clones.tsx, tests/e2e/serve.ts (a `worktree: true` option on `/__control/clone`), tests/e2e/control.ts, tests/e2e/fix.e2e.ts, docs/guide/fix-and-consult.md, CHANGELOG.md, docs/smoke-r3.md part J. New e2e: "a PR branch in a worktree: the Apply dialog names the worktree, Apply commits there, the main clone stays, and Open folder opens the worktree". Rerun e2e fix, judge, consult, instructions, replies, discuss, and tests/ui/names.test.ts. Screenshots: expect no change.
- Push WT1 only together with WT2: with WT1 alone, Apply from the UI gets 409.
- WT3, optional per-PR override: table `pr_clone` in 074_pr_clone.sql, a scope on PUT, and a picker. Only if the user asks.

## 5. Open questions

1. A per-PR folder override (WT3) for separate, non-linked clones? Recommended: not now.
2. Count a detached worktree, or a local branch with another name? Recommended: no (BRIEF:483, :553).
3. Rank "Ask your session" sessions by the PR worktree? Recommended: no; sessions already match by branch.

Unverified: the minimum git version for `worktree list -z`; the `prunable` and `bare` field strings; Linux CI git. Risk: GET clone runs about 10 git reads when the fix bar shows proposals, not only when the Apply dialog opens.
