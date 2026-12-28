# Parts without a change in the main repository

Status: design of 2026-12-27 against 11e0f750. NM0, NM1, and NM2 are built. The two questions of section 12 take the recommended answers until the user changes them. "NV" marks a fact that nobody verified in code.

## 1. Recommendation

Make a part without a main PR a real state (way a). `task_part.pr` and `remote_pr` stay null. The part takes its events from the PRs of its other repositories. This needs no migration, no new column, and no new machine transition. All targets exist already (src/server/tasks/machine.ts:114-159).

Terms:
- **Unchanged main**: the head of the main row equals its base commit, or the app proved at this head that a PR would be empty.
- **Library**: any other repository of the part, such as PROJ/lib.

## 2. What happens today

State: PROJ/lib has PR #8, the main row is `failed`, the part is `self_reviewed`, and the task is `implementing`.

| Question | Today | Evidence |
|---|---|---|
| Sync | Works. The app follows PR #8 and keeps its state. | pr.ts:1268, sync/engine.ts:67 |
| Show and sort comments | Works, but the main button stays "Try again for PROJ/app". | task-pr.ts:130, task-status.ts:185 |
| Post reply drafts | Works, under More. | publish/routes.ts:53 |
| Claude fixes comments | **Dead end.** The task answers 409 "This part has no PR of the app." The PR page sends the user to the Task view. | loop.ts:6765, review/jobs.ts:3706, fix-routes.ts:641 |
| Tell Claude | Works. | tasks.ts:2104 |
| Push new library commits | **No button.** `open-failed` hides `push`. | task-status.ts:186, :194 |
| Own review | Covers the library, one run per changed repository. It also reviewed the empty main diff until AC-PRG269. | loop.ts:3437-3444 |
| Library PR merges | Only its row changes. The part and the task never move, because the event query joins on `p.pr`. | gates.ts:31 |
| Close | Works: stop, then close. The task ends "Closed", not "Done". The Task view loses its comments, which go to the PR page. | tasks.ts:4130, task-pr.ts:40 |
| Later part | Waits forever. Only "Skip this part" frees it, and that marks shipped work as dropped. | schedule.ts, loop.ts:6033 |

False texts and actions today:
- The dialog lists PROJ/app and can start a PR text run for it.
- The app pushes an empty branch to PROJ/app before it refuses the PR (pr.ts:1194-1219).
- "Try again" fails each time.
- The error says "close the task" while the library PR is still in review.
- The Tasks row says that a PR did not open.

**Submodule with only a pointer move: not affected.** The commit step takes the new pointer into the main repository (implement.ts:1741), so the main PR has a change. One exception exists: somebody else moved the same pointer in the target first. Then the main PR would be empty, and this design covers it.

The state occurs at the plan level `card` only. Other levels commit a plan file into the main repository.

## 3. What the user sees

| Moment | Status | Main button |
|---|---|---|
| The build ends | "ABC-12 is ready: …" and "PROJ/app has no change, so it gets no PR." | "Push and open the PR for PROJ/lib…" |
| The PR is open | "Waiting for review", with the approvals of PROJ/lib #8 | "Go to the PR" |
| Comments arrive | "2 comments on PROJ/lib #8 wait for you." | "Sort the comments", then "Send 1 group" |
| Claude fixed them | As for each other PR of a part | "Push and post 1 reply" |
| The PR merges | "Done. All PRs merged." | None |
| The PR is declined | "The PR of PROJ/lib was declined." | "Go to the PR". More: "Close the task", or "Drop this part" |
| PROJ/app gets a commit later | "PROJ/app has commits and no PR yet." | "Push and open the PR for PROJ/app…" |

The dialog lists only repositories with a change. No click exists for PROJ/app while it has none.

## 4. Ways compared

| | (a) Real state without a main PR | (b) The library PR takes the main role | (c) End the part when the library PR opens |
|---|---|---|---|
| Idea | Events come from the other rows. | `task_part.pr` holds the library PR. | The part gets MERGED at the open. add-repo.md section 12 does the rest. |
| Size | About 150 server lines, 80 web lines | More, in many files | About 15 lines |
| Comments in the task | Yes | Yes | No, on the PR page only |
| Several libraries | All count | The part ends with the lead PR | All count |
| Later main commit | Normal late PR | The lead must change | Refused, because a merged part takes no main PR (task-status.ts:135) |
| Problem | Each reader must accept null | Breaks the rule that `remote_pr` is a number in the main repository (pr.ts:699-716). A library conflict shows as a main conflict (tasks.ts:2206). | The next part starts before the library merges. |

Take (a). Way (c) fails the goal for comments. Way (b) moves the special case into every reader.

## 5. Rules

1. **Mark.** `prRows` sets `same: true` on the main row for an unchanged main. Other rows have this mark already (repos.ts:492). The second proof is the optional step field `landed`. It holds the head, the target branch, and the target commit of the empty-PR refusal. The row then has `landed: true` too. A new commit or another target branch ends the mark by itself.
2. **Open.** The dialog and `openRows` drop an unchanged main row. The app pushes no empty branch.
3. **Start.** The app sends PR_OPENED when three facts hold: the part is `self_reviewed`, main is unchanged, and a library has a PR. LAST_PR_OPEN follows when no part waits for a PR. `linkSub` does it in its own transaction, and each sync cycle repeats the check.
4. **Real failure.** A main row with a change and a failed PR keeps the behavior of today.
5. **Follow.** While `pr` is null, the events come from all library rows (section 6).
6. **Comments.** `partPrs` returns the library PRs for a send when the part is `pr_open`, `changes_requested`, or `approved`.
7. **Late main PR.** `latePrs` also returns a changed main row. `linkMain` sends PR_OPENED only from `self_reviewed`. After that, the part follows its main PR as a normal part.
8. **Text.** PR descriptions of other parts name "PROJ/lib #8". A bare "#8" would link a PR of PROJ/app.
9. **Confirmed mark.** Each repository of a part can have the mark of rule 1. Each base check compares a marked head with the target again. The target still has the change: the mark takes the new target commit. It does not, or git cannot compare them: the mark ends, and the repository needs its PR. A mark is not enough to end a part or a task. Only the base check ends them, directly after it confirmed each mark.
10. **Update of an unchanged main.** An update moves a branch at its base commit to the new base commit, also when the server has that branch. It makes no merge commit.

## 6. Transitions

Part, only while `pr` is null and main is unchanged:

| State | Fact | Event | New state |
|---|---|---|---|
| self_reviewed | One library has a PR | PR_OPENED | pr_open |
| self_reviewed | No library PR opened | None | self_reviewed, "Try again for PROJ/lib" |
| pr_open, approved | A reviewer of any open library PR asks for changes | CHANGES_REQUESTED | changes_requested |
| pr_open, changes_requested | Every open library PR passes the gate | GATE_PASSED | approved |
| changes_requested, approved | The gate fails, and nobody asks for changes | GATE_FAILED | pr_open |
| pr_open, changes_requested, approved | No library is open, late, or ahead, one merged, and no hold of the table below applies | MERGED, only from the base check | merged |
| Same | Every library PR is declined | DECLINED | declined |
| declined | One library PR is open again | REOPENED | pr_open |
| declined | A declined library PR merged later, and no hold applies | MERGED, only from the base check | merged |
| declined | The user drops the part | ABANDON | abandoned |

One merged and one declined library give MERGED. The Done line names the declined PR, as add-repo.md section 12 does.

Holds of MERGED. The part keeps its state while one of them applies. Each sync cycle asks for the base check of such a part when only the rows with a base check can apply (gates.ts `endsDue`).

| Hold | Way out | The page shows |
|---|---|---|
| A step of the part waits or runs | The step ends | The running step |
| The task or the part has a reason, for example a question of Claude | The user answers or clicks another exit of the reason | The reason with its exits |
| A merged submodule needs its pointer moved, and main is not at its base commit | The user clicks "Point PROJ/app at the merged commit". The new commit then gets a late main PR | The wait `pointer` |
| Main is based on the branch of the part below, with or without a mark (AC-PRG240) | That part merges, and the user updates and moves this part. Or the user opens the declined PR of that part again, or closes the task | The wait of the part below, then the wait `lower` |
| The task is stopped | The user clicks "Continue" | "Stopped" |
| The base check did not confirm each mark yet | The base check: a confirmed mark ends the hold, and a mark that ended gives `late-pr` | The part in review, for one base check |
| The app could not read a target or a task branch | The next sync cycle tries again. Without access, the user closes the task (AC-PRG242) | `TaskPartDto.hold` of kind `unread`, and "Waiting to check the merge" in the Tasks list |
| The app could not read the folder | The user clicks "Run the checks again", which puts a missing folder back. For a declined part, the user repairs the folder or closes the task | The wait `uncommitted`, and `TaskPartDto.hold` with the folder and the reason |
| The folder is not on its branch, and its HEAD has commits that the branch does not have (AC-PRG244) | The user runs `git switch` and `git merge` as the sentence says, then clicks "Run the checks again". Without the commits, only the `git switch`. While a rebase is paused, the user runs `git rebase --abort` and clicks "Run the checks again" | The wait `uncommitted`, and `TaskPartDto.hold` with the commands |
| The app put such a folder back on its branch, and a backup ref has the commits (AC-PRG245) | The user merges the ref and clicks "Run the checks again", or deletes the ref | The wait `uncommitted`, and `TaskPartDto.hold` with the ref and the commands |
| The folder has commits that the task does not have (AC-PRG237) | The user clicks "Run the checks again" | The wait `uncommitted`, and `TaskPartDto.hold` with the repositories |
| The folder of a repository whose PR merged has newer commits, and its target does not have their change, or a conflict leaves that open (AC-PRG248, AC-PRG249) | The user pushes them with git and opens a PR, and its merge ends the hold. Or the user runs `git reset --keep` and clicks "Run the checks again" (AC-PRG247) | The wait `uncommitted`, and `TaskPartDto.hold` with both ways |
| A task branch on the server has commits of a colleague, or somebody rewrote it (AC-PRG241) | The user clicks "Get their commits", or follows the sentence for a rewritten branch. For a declined part, the user moves the commits to another branch and closes the task | The wait `theirs`, and `TaskPartDto.hold` of kind `theirs`. For a declined part, the wait `uncommitted` |
| The folder of the part has changes that no commit holds | The user undoes them, or commits them and clicks "Run the checks again". For a declined part, the user undoes them or closes the task (AC-PRG243) | The wait `uncommitted`, and `TaskPartDto.hold` with the repositories and the folder |
| Main has a change without a PR | The user opens the late PR | The wait `late-pr` |

The mark of one repository (`StepDetail.landed`):

| State | Fact | New state |
|---|---|---|
| None | A click finds that a PR would be empty | Holds, with the target branch and its commit |
| Holds | The target moved and still has the change | Holds, with the new target commit |
| None | A click finds commits that change no file, and the target lost the change from before an update, or its start is not known (AC-PRG239) | None. The row fails with the text for a change that was taken out |
| Holds | The target does not have the whole change now (AC-PRG238), the target branch is gone, or git cannot compare them | `over`, for good. The next click can make a new mark |
| Holds | The part ended, and the same base check confirmed the mark | `final` |
| Any | The head has a new commit | No mark |

Task:

| State | Fact | Event | New state |
|---|---|---|---|
| implementing | No part waits for its PR | LAST_PR_OPEN | ready |
| ready | Every part ended, and each marked library of a merged part is `final` | ALL_MERGED | done |
| ready | Every part ended, and a marked library is not `final` | None. The next base check confirms the mark, or the library shows `late-pr` | ready |
| ready | The user closes | CLOSE | done |

Special cases:

| Case | Result |
|---|---|
| Main gets a commit while PR #8 is open | The part keeps its state and shows `late-pr`. The library PRs send no MERGED. |
| Main has a commit, and PR #8 merged | The part stays open until the main PR merges. |
| The main PR opens | `pr` is set. The part follows the main PR. Section 12 covers a library that ends later. |
| The main commit is undone | Main is unchanged again. The next sync sends MERGED when the libraries ended. |
| PROJ/lib is open, PROJ/tools failed | The part is pr_open and shows "Try again for PROJ/tools". It cannot merge, because PROJ/tools is late. |
| Stack: part B on part A | B waits for the merge of A (design.md Q67, loop.ts:3725). A gets MERGED, then B starts from the target. |
| PR grant | No change. The grant already holds a part with an unchanged repository (grant.ts:192-196). |

App stop:

| The app stops | At the next start |
|---|---|
| Before the push, or during it | As today: the row shows "Push not confirmed", and the click works again. |
| After the server made the PR, before the link | As today: the next click finds the open PR and links it. |
| Between the link and PR_OPENED | Not possible. One transaction holds both. |
| After a merge, before the event | The next sync asks for the base check, which sends it. This does not need a changed PR. |
| During the base check, before MERGED | The part is still open. The next sync asks for the base check again. |
| A task that an older version left stuck | The next sync moves it to `ready`. |

## 7. A part with no change in any repository

Today the part becomes `self_reviewed`. The user gets "Push and open the PR", the app pushes an empty branch, and the PR is refused.

New wait `no-change`: "Claude changed nothing for ABC-12." The view shows Claude's summary. The main button is "Close the task", or "Skip this part" in a parts plan. "Tell Claude" stays. `openRows` and `open` refuse before a push. The app does not end the part by itself, because only the user knows if no change is correct.

## 8. Steps and packages

| Step | Files and symbols | Behavior | Main risk |
|---|---|---|---|
| 1 | src/shared/task.ts (`landed`), src/server/tasks/repos.ts (`prRows`) | Mark of rule 1 | A wrong mark hides a needed PR. Test the merge, rebase, and revert cases. |
| 2 | src/shared/task-status.ts (`failedPrs`, `latePrs`, `partWait`, `rowStatus`), src/shared/dto.ts (`PartWaitKind`) | Waits of sections 3 and 7 | Order of the waits. `failedPrs` must keep a real failure. |
| 3 | src/server/tasks/pr.ts (`openRows`, `open`, `runRows`, `refuse`, `linkSub`, `linkMain`, `unsent`, `goes`, `stateOf`) | Rules 2, 3, 7, and 8 | `linkSub` must also call `deps.opened`, as `linkMain` does. |
| 4 | src/server/tasks/gates.ts (`partGate`, `eventOf`, `syncParts`) | Section 6 | Normal parts must take the old path. |
| 5 | src/server/tasks/task-pr.ts (`partPrs`), tasks.ts (`taskDto`) | Rule 6, and the gate and approvals from the libraries | loop.ts needs no edit. |
| 6 | src/web/tasks/model.ts, TaskView.tsx, OpenPrDialog.tsx | Section 3 | Readers of `remotePr` that expect a number |

| Package | Scope | Size | Agent | Order |
|---|---|---|---|---|
| NM0 | This file, spec.md 6.16.8 and 6.24 with new criteria from AC-PRG206, CHANGELOG.md, docs/smoke-task.md | S | implementer | 1 |
| NM1 | Steps 1 to 5 and tests/tasks | M: about 150 lines and 300 test lines | implementer-high | 2 |
| NM2 | Step 6, tests/ui, docs/guide/tasks.md, docs/guide/tasks-multi-part.md, screenshots | M: about 80 lines and 120 test lines | implementer | 3 |

Push NM1 and NM2 together. If the type check needs a case for `no-change` in model.ts, NM1 adds it.

Tests of NM1:
- repo-ask.test.ts:334 changes: the task is `ready`, PROJ/app has no failed step, and its server gets no branch.
- machine and gates: one case per row of section 6, with one and with two libraries.
- row-waits: each new wait, and a real main failure beside an open library PR.
- comments-prs: sort, send, fix, push, and post on PROJ/lib #8 without a main PR.
- multi-pr: a late main commit, its PR, and its undo. Also a pointer that the target has already.
- An old stuck task moves at the next sync. A part with no change pushes nothing.
- One control mutation (`same` never set) must turn the suite red.

Tests of NM2: one view test per row of section 3, the dialog rows, the names test, and one e2e run from the build to Done.

Conflicts:

| Running work | Effect |
|---|---|
| Stacked PR fixes in pr.ts, tasks.ts, machine.ts | NM1 edits pr.ts and tasks.ts. Start NM1 after these fixes merge. machine.ts needs no edit. |
| Merge fixes in update.ts, loop.ts | No shared file. |
| WAR-6 in loop.ts | No shared file. WAR-6 lets sub-task parts add a repository, so the state becomes more frequent. Build NM1 first. |

## 9. Invariants

- Only `advance` and `advancePart` write a state. The design adds events, not writers.
- The scheduler reads part states, not PR numbers (schedule.ts `startOf`, `nextPart`).
- An update rebases a branch that the server does not have (loop.ts:5073). An unpushed, unchanged main branch then lands on the new base, so the mark holds (NV by a test).
- A library row keeps `merged` (sync/engine.ts:66-70).
- A click never sends MERGED for a part without a main PR, apart from "Move" (AC-PRG197). Only `endParts` in loop.ts does.

## 10. Limits

- A revert in the target after the part ended changes nothing, as for a PR that merged and was reverted.
- An update can drop a change that the target has already. The head is then the base commit, so no mark exists, and the app does not see a later revert.
- A newer edit of the same line in the target takes the change out as far as git can tell. The mark ends and the page asks for a PR, although nobody reverted the change.
- A revert and a newer edit in the same place of a file are one conflict. The app counts them as a newer edit.
- Code that somebody moved to another file or another place in the target counts as a change that was taken out. The page then says to close the task when nothing is missing.
- A new name for an added file in the target counts as a change that was taken out. The page then says to close the task when nothing is missing.
- The target lost a change, an update merged that, and the part then got new commits. The app compares only the new commits.
- With a git before 2.43, the app cannot compare a branch with the target and makes no mark.
- A marked submodule can end while the main repository points at its task branch commit. That branch must then stay on the server.

- A later part starts from the old commit of PROJ/lib until WAR-6 is built.
- A branch whose commits cancel out goes to the server once, before the app knows that it is empty.
- A part without a main PR on a declined spec branch is not moved (loop.ts:5835 needs `remote_pr`). Dropping the spec part then waits until this part ends (NV).
- The own review of an empty main diff stays. It can cost one paid run. I found no check for an empty diff in review/jobs.ts:3093-3154 (NV after that line). Fix it separately in loop.ts `reviewRound` and `reviewDue`.

## 11. Not verified

- The exception of Bitbucket for an empty PR. The Bitbucket Server API documents EmptyPullRequestException: "a pull request could not be created because it would have no commits" (docs.atlassian.com, javadoc 4.2.0). So a branch with commits and no file change can still get a PR. No real server was tried.
- That the sync calls the part check in each cycle with an empty PR list. The comment at gates.ts:95 says so.
- The line counts. They are estimates from reading.

## 12. Questions for the user

1. When a part has no change in any repository, should the app wait for your click or end the part? Recommended: wait, and show Claude's summary.
2. With several library PRs and no main PR, when is the part approved? Recommended: when every open PR passes the review rule.
