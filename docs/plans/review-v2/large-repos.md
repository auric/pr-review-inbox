# Large tasks that change several repositories

Status: design of 2026-12-29, approved by the user on 2026-12-29 with the recommended answers of section 12. LG-1 and LG-2 are built. LG-3 is on hold. spec.md section 6.40 holds the behavior, and it wins for T4 and for the stored old reason. Code read at 0f5d0d5f. "Unverified" marks each fact that I did not check in code.

## 1. Decision

- Lift the limit. Do not build a separate way on from the stop.
- The lift is also the way on. After it, "Continue" on a stopped large task commits the kept work and goes on with one PR per changed repository.
- This costs less than each other way on. A stacked part already runs on the engine of the sub-task parts, and that engine handles several repositories.
- One case needs a rule: a part on top of a part whose change in another repository is not merged yet. The upper part waits for that merge by itself, without a click.
- Build two packages in order. LG-1 lifts the limit. LG-2 makes the wait automatic and shorter. Each one is safe and useful alone.
- A real stack inside the other repository stays on hold. There, the library PR of part 2 would target the library branch of part 1.

## 2. Today

### 2.1 When the app notices

| Moment | Code | Result |
|---|---|---|
| Plan approval | `tasks.ts:3718` `approve` calls `largeRepoProblem` (`plan.ts:51`) | 409 before any write. It fires when a planned file is in a submodule, or when a second repository was added. |
| Commit after green checks | `loop.ts:2592` `commit` | The task gets the reason `size/large_repos`. It fires for each submodule change that the plan did not name. |
| A run asks for a repository | `loop.ts:1133` `Q.mayAskRepo` | The run cannot ask. A request only leaves a Log note. |

So the stop at the plan exists already. The late stop comes only when Claude finds the need during the build, or in a later "Tell Claude", comment, or build fix run.

### 2.2 What exists at the late stop

- All earlier commits, parts, and PRs stay as they are.
- The new work is in the part worktree, checked but not committed. Nothing is lost.
- "Stop" and then "Continue" keeps that work (`loop.ts` `settle`). It then reaches the same check and stops again, so it is a loop without an end.

### 2.3 What the user can do today

- Tell Claude to take the submodule change back. The box is open for this reason (`tasks.ts:1749` `BOX_REASONS`).
- Stop, then "Start this part again" (only before the first push) or "Skip this part".
- Nothing goes on with the change. The advice "Make it medium, or split the task" has no button, because size and plan change only before the approval (`tasks.ts` `loadPlan`).

## 3. The way on: options

| Option | What it needs | Cost | Risk |
|---|---|---|---|
| **A. Lift the check** (recommended) | Delete three checks. "Continue" commits the kept work. | Small, mostly deleted lines | Low. The path is the one that medium and sub-task tasks use. |
| B. Go on as a medium task | A size change after the approval. Parts that have PRs must join into one. The size rule by lines must give way. | Medium to large, a new flow | High. Reviewed PRs would close or change their content. |
| C. Plan again with parts | A new way from building back to the plan, which keeps the started parts | Large | High. The new plan must match code that exists already. |

"Tell Claude to take it back" stays possible in each option, but it does not do the work.

## 4. Is the sub-task mode the same machinery?

Yes. `partsPlan` (`tasks.ts:1783`) covers sub-task tasks, large tasks, and medium tasks with a spec PR. All three use the same part rows, scheduler, start, update, move, and PR code. A medium task with a spec PR already stacks a code part with several repositories on the spec part.

What really differs:

| Point | Sub-tasks | Large |
|---|---|---|
| Order | Claude and the user pick base, stack, or merge | Always a line, each part on the one below (`subtasks.ts:383` `stackParts`) |
| Builds at once | Setting | One (`tasks.ts:2167` `buildsAtOnceOf`) |
| After Skip or Drop | The next part starts from the base | The next part builds on the part below (`loop.ts:6321`) |
| Jira | Keys, statuses, tracked PRs, "Add to plan" | None |
| Plan review | None | Own approval or spec PR |

None of these points concerns repositories.

## 5. The full lift, point by point

| Point | State for a stacked part | Code |
|---|---|---|
| Branches per repository and part | Solved | `loop.ts` `branchOf`, `worktree.ts` `openRepoTrees`, `task_part_start` |
| Pointer in each part | Solved. Each part reads its start from its own pointers. | `implement.ts:1572` `startOf`, `commitTask` |
| Update after the lower part merged | Solved. The three-step merge runs in the main repository. Each other repository updates from its own base. | `loop.ts` `driveUpdate`, `lowerMerges` |
| Pointer after a submodule PR merged | Solved, with the existing click | `pr.ts:1715` `movePointer` |
| "Move part to target" | Solved. Only the main PR targets a lower branch, so only it moves. | `tasks.ts` `lowerOf` |
| Undo | Solved per repository | `loop.ts` `restoreUpdate` |
| "Get their commits" | Solved per repository | `driveUpdate`, branch `theirs` |
| Own review | Solved, one per changed repository | `loop.ts:2451` `reviewDue` |
| Checks | Same as medium. They run in the main worktree with its submodules. An added repository has no checks, and the page says so. | `grant.ts:412` |
| PR grant | Solved per part. It has no size rule. A changed added repository waits for the click. | `grant.ts`, guard G10 |
| Upper part starts while the change of the lower part in another repository is not merged | **Open** | `loop.ts:3833` stops the task and asks for the click "Wait for the merge" |

Two problems in the open row exist for sub-task tasks today:

- The click has no alternative except Stop.
- The check looks only at a lower part that is not merged. When its main PR merged first and its library PR is still open, the upper part starts without that library change.

### What a real stack per repository needs (on hold)

- A base branch per part and repository in `task_pr`, `updateRepos`, and the PR target.
- A start of the library branch from the library branch of the part below.
- The three-step merge, the move to the target, and the lower-part check for each repository.
- Another rule for start commits, because `task_repo` holds one commit per task.
- My rough estimate is 300 to 450 source lines and about 700 test lines. A wrong base shows wrong diffs to colleagues.

## 6. Rules

1. A large part can change a submodule or an added repository. It then has one PR per changed repository, as in a medium task.
2. A run of a large part can ask for a repository. Only the spec part cannot.
3. A part starts only when no part below it has an open change in another repository. "Below" follows the stack starts down to the base.
4. A change is open while its commits have no PR, its PR is open, or commits wait for the push (`task-status.ts` `otherOpen`).
5. While the lower part lives, a merged submodule still holds the upper part. The hold ends when the pushed branch of the lower part points at the merged commit.
6. A declined library PR holds the upper part while the lower part lives. After the lower part merged or was dropped, it holds nothing.
7. The wait stores nothing. It follows from the stored rows each time, so a restart needs no recovery.
8. "Start now" ends only the wait for a review. It shows only for that wait.
9. No push is new. The pointer after a library merge stays a click on the lower part, because it is a push.

Why rule 5 is enough: the pointer click sets the shared start commit to the merged commit (`pr.ts:201` `moved`). The upper part starts from the pushed head of the lower part, which has the same pointer. So its library diff shows only its own change. If the two commits ever differ, the existing start commit wait holds the part (`tasks.ts:2105` `pinWaitOf`).

## 7. Transition tables

### 7.1 A large part with a change in another repository (LG-1)

| State | Event | Next | Effect |
|---|---|---|---|
| Build or follow-up run ended | Checks green | Committed | One commit per repository, the submodule first. A `task_pr` row starts. |
| Build or follow-up run ended | Checks red | Red reason | As today: fix tries, then the reason. The work stays. |
| Build or follow-up run ended | Commit fails | Existing reason of the commit | Nothing is pushed. The work stays. |
| Run or checks active | Stop | Stopped | As today. Continue keeps checked work, else it saves a patch. |
| Run or checks active | App restart | Reason "restart" | As today. Continue goes on. |
| Committed | Own review ok | Ready for the PRs | One review per changed repository. |
| Ready for the PRs | Click, or the grant where its guards hold | PRs open | The submodule goes first. |
| Ready for the PRs | One PR fails to open | "a PR did not open" | The other PRs stay. "Try again" opens only the failed one. |
| PRs open | Library PR merged | "point at the merged submodule" | Existing click. An added repository needs none. |
| PRs open | A follow-up changes another repository first now | Late PR | Existing offer to push and open it. |

### 7.2 A task that stopped with the old reason (LG-1)

The cause `large_repos` goes away. The stored reason then reads as plain `size` (`shared/task.ts:590`), so the page shows "Continue". No migration is needed.

| State | Event | Next | Effect |
|---|---|---|---|
| Reason, part in its build | Continue | Commit of table 7.1 | The kept work goes through the gate and is committed. |
| Reason, part has a PR | Continue | Commit of table 7.1 | See the note below. |
| Reason | Tell Claude | Follow-up run | As today. |
| Reason | Stop | Stopped | As today. Continue then goes on, and the old check does not stop it again. |
| Reason | App restart | Same reason | Nothing changes. |

Note: the old reason names no part (`loop.ts:2595` stores no `part` and `step: null`). For a part with a PR, Continue would only clear the reason and start nothing (`loop.ts:4751` `goOn`). LG-1 therefore takes the part of the newest Claude step of the task for this one reason. A large task runs one step at a time, so that part is the right one.

### 7.3 A planned part on top of another part (LG-2)

The scheduler takes the first row that matches. The part shows the text of that row.

| # | Condition | Result |
|---|---|---|
| 1 | The lower PR merged into another part, and the target does not have it | Wait, as today |
| 2 | Lower part declined | Wait: "Waits for X, which is declined." |
| 3 | Start is "merge", and the lower part lives | Wait: "Waits for X to merge." |
| 4 | A part below has an open change in another repository | Wait, new text T1 |
| 5 | A living part below has a declined library PR | Wait, new text T2 |
| 6 | A living part below does not point at the merged library commit yet | Wait, new text T3 |
| 7 | Lower part merged, dropped, or done in Jira | Start from the base |
| 8 | Lower part has a PR, and it passed the gate or the user clicked "Start now" | Start on the lower part |
| 9 | Else | Wait: "Waits for a review of X." |

After rows 7 and 8, the existing waits for start commits, the PR limit, and the build slot apply.

| State | Event | Next | Effect |
|---|---|---|---|
| Wait T1 | Sync: library PR merged, submodule, lower part lives | Wait T3 | The lower part shows its pointer click. |
| Wait T1 | Sync: library PR merged, added repository | Row 7, 8, or 9 | The start fetches the newest base, which has the change. |
| Wait T1 | Sync: library PR merged, lower part merged | Start from the base | |
| Wait T1 | Sync: library PR declined | Wait T2, or row 7 when the lower part merged | |
| Wait T1 | Sync: the main PR of the lower part merged first | Wait T1 | This closes the gap of section 5. |
| Wait T2 | Sync: library PR open again | Wait T1 | |
| Wait T3 | The pointer push ends ok | Row 8 or 9 | The next sync cycle asks the scheduler. |
| Wait T3 | The pointer commit or push fails | Wait T3 | The lower part shows the error, and the click stays. |
| Wait T1, T2, T3 | "Start now" by an old page | Same wait | 409 with the text of the wait. |
| Any wait | Lower part skipped or dropped | The table runs again | Large: on the part below that one. Sub-tasks: from the base. |
| Any wait | This part dropped | Dropped | As today. |
| Any wait | Stop | Stopped | Continue asks the scheduler again. |
| Any wait | App restart | Same wait | If the part can start now, the page shows "restart" with Continue, as today (`tasks.ts:585`). |
| Starting | Fetch fails | Existing reason | The part stays planned. "Try again" asks again. |
| Starting | The lower part gets a new library commit | The matching wait | The start transaction asks the scheduler again (`loop.ts:3916`). |
| Building or PR open | The lower part changes the library later | Same state | See the next table. |
| Old reason with "Wait for the merge" | Continue | The matching wait | The page shows plain Continue once. |

The lower part changes the library after the upper part started:

| Upper part | Event | Next | Effect |
|---|---|---|---|
| Did not change the library | "Update from X" | Updated | The pointer follows the lower part. |
| Changed the library too | "Update from X" | Reason "update", branch as before | The app refuses, because the two library branches differ (`update.ts:793`). New text T4 names the way out. |
| Changed the library too | Library PR of X merged, X points at it, "Try again" | Updated | The library updates first, then the main repository. |

### 7.4 A repository request in a large part (LG-1)

The machine of add-repo.md section 4.1 stays. Only the entry changes.

| State | Event | Guard | Next |
|---|---|---|---|
| Run ended | The run asks for a repository | The part is not the spec part | Waits for the user's choice |
| Run ended | The run asks for a repository | Spec part | Log note, no wait |
| Waits for the choice | Add, Go on without it, Stop, restart, failed add | | As in add-repo.md section 4.1 |

## 8. Texts for the user

| Key | Text |
|---|---|
| T1 | "Waits for the PROJ/lib change of ABC-123 (1 of 3) to merge." |
| T2 | "Waits: the PROJ/lib PR of ABC-123 (1 of 3) is declined. Reopen it, or tell Claude to take its change back and push." |
| T3 | "Waits until ABC-123 (1 of 3) points at the merged commit of PROJ/lib." |
| T4 | Added to the existing sentence: "Merge the PROJ/lib PR of ABC-123 (1 of 3), then try again." |
| Removed | "Needs you: large tasks change one repository for now. Make it medium, or split the task." |
| Removed | "Needs you: … builds on …, which also changes PROJ/lib. Let … wait for the merge of …" and the button "Wait for the merge" |
| Guide | "A large plan can change several repositories. Each part then has one pull request in each repository that it changes. The next part waits until those changes merged." |

## 9. Acceptance criteria

LG-1:

1. AC-LG1. A large plan that names a submodule file, or that has an added repository, passes the approval.
2. AC-LG2. Part 1 of a large task changes a submodule that the plan did not name. The app commits it, and the part has two PR rows, the submodule first.
3. AC-LG3. A task with the stored old reason shows Continue. One click commits the kept work of a part in its build.
4. AC-LG4. The same holds for a part with an open PR, in the task states implementing and ready.
5. AC-LG5. A run of a large part can ask for a repository. Add takes it into the part. A spec part still cannot ask.
6. AC-LG6. With LG-1 alone, part 2 on such a part 1 shows today's "Wait for the merge", and the click works in a large task.

LG-2:

7. AC-LG7. The scheduler has one test per row of table 7.3, for a large task and a sub-task task.
8. AC-LG8. Part 2 waits with T1, then T3, then starts on part 1 after the pointer push. No click on part 2 is needed.
9. AC-LG9. Both parts change the library. The library PR of part 2 holds only the commits of part 2.
10. AC-LG10. The main PR of part 1 merged first. Part 2 waits until its library PR merged.
11. AC-LG11. Part 1 gets a library change after part 2 started. Part 3 waits for it.
12. AC-LG12. A merged library PR starts the waiting part in the same sync cycle, also when no PR of the main repository changed.
13. AC-LG13. "Start now" does not show for T1, T2, and T3. The route answers 409 with the text.
14. AC-LG14. An app restart in each wait keeps the wait. A stored "Wait for the merge" reason ends with one Continue.
15. AC-LG15. An update that meets two different library branches changes nothing and shows T4. After the merge, "Try again" passes.
16. AC-LG16. Part 1 with a library change merges by squash. Part 2 updates and moves to the target, and both of its diffs hold only its own change.

## 10. Packages

Run them one after another. Both change `loop.ts`, `shared/task.ts`, and `model.ts`.

### LG-1. Lift the limit (tier `implementer`)

About 15 new and 35 deleted source lines, and about 150 test lines.

| File | Change |
|---|---|
| `src/server/tasks/plan.ts` | Delete `largeRepoProblem`. |
| `src/server/tasks/tasks.ts` | `approve` keeps only `sizeProblem`. |
| `src/server/tasks/loop.ts` | Delete the size check in `commit`. `Q.mayAskRepo` keeps only the spec part rule. `goOnReason` finds the part for the old reason (table 7.2). |
| `src/shared/task.ts` | Delete `LARGE_REPOS_TEXT`, the cause `large_repos`, and its exit row. |
| `src/web/tasks/model.ts` | The case `size` has one row. |
| Tests | `large.test.ts` (AC-SA12 turns around), `repos.test.ts:778`, `proposals.test.ts:192`, `repo-ask.test.ts:214` (use a spec part), `tasks-model.test.ts:673` and `:875` |
| Docs | BRIEF.md:93; spec.md:1794, 2054, 2194, 3423, 4127; design.md:618; add-repo.md:43 and 301; `docs/guide/tasks-multi-part.md:12`; CHANGELOG.md; one step in smoke-task.md part LS |

Main risk: Continue on an old follow-up commits in the wrong part. AC-LG4 covers it.

### LG-2. The part above waits by itself (tier `implementer-high`)

About 75 new and 65 deleted source lines, and about 260 test lines.

| File | Change |
|---|---|
| `src/shared/task-status.ts` | One new function gives the open, declined, or pointer hold of a part from its PR rows. It reuses `otherState` and `pointerRow`. |
| `src/server/tasks/schedule.ts` | `SchedulePart` gets the hold text. `startOf` gets rows 4 to 6. `Schedule` marks the parts that wait only for a review. |
| `src/server/tasks/tasks.ts` | `scheduleOf` fills the hold, only for parts with `task_pr` rows. `TaskPartDto` gets `startNow`. |
| `src/server/tasks/loop.ts` | Delete the check in `startPart`, `waitMerge`, `Q.waitMerge`, and `Q.otherRepo`. The update passes T4 to `pointerFor`. |
| `src/server/tasks/routes.ts` | Delete the route `wait-merge`. After each sync cycle, `kick` runs for each building task without a reason, not only for moved tasks. |
| `src/shared/task.ts`, `src/shared/dto.ts` | Delete the cause `lower_repo` and its exit row. Add `startNow`. |
| `src/web/tasks/model.ts`, `data.ts`, `TaskView.tsx` | Delete the action `wait-merge`. "Start now" reads `startNow`. |
| `src/server/review/catalog.ts` | One plan line, if the user agrees (question 4). |
| Tests | `schedule.test.ts`, `gates.test.ts:829`, `subparts.test.ts` (AC-B83), `concurrent.test.ts:943`, `stack.test.ts:1288`, `routes-grid.test.ts:94`, `tasks-model.test.ts:2591` and `:3530`, `large.test.ts` |
| Docs | spec.md:2623, 2835, and the sync section 6.20.11; design.md:649; the guide; CHANGELOG.md; screenshots only if a shown screen changes |

Why the sync line is needed: today only a task with a changed part gets a kick (`routes.ts:301`). A merged library PR changes its own row but no part state, so the waiting part would not start.

Main risk: a start on a wrong library commit. AC-LG9 and AC-LG16 cover it with real git repositories.

### LG-3. A stack per repository (on hold)

Decide after some real large tasks. The question is how long parts waited for library PRs.

## 11. Risks

- **Waiting time.** When each part changes the library, each part waits for a library merge. The main PR of the lower part can stay open.
- **More clicks per part.** A part with a submodule change has the pointer click after the merge. Medium and sub-task tasks have it too.
- **A late library change below.** The upper part did not change the library, updates, and changes it later. Its library PR then also shows the commits of the lower part until those merge. Sub-task tasks can have this today. Unverified by a test.
- **Three-step merge with library changes in both parts.** The code handles pointer conflicts per repository. I found no test that covers this case with a squash merge, so AC-LG16 must.
- **Real Bitbucket.** All flows here are unverified on a real server. The smoke step in part LS covers them.

## 12. Questions for the user

1. May a large task change several repositories, as a medium one does? This reverses your answers Q46, Q51, and Q13. **Recommended: yes.**
2. May the next part start when the library PR below merged and its pointer moved, while the main PR below is still open? **Recommended: yes.** The other choice waits for the whole lower part, which removes most of the stacking.
3. May the automatic wait replace the click "Wait for the merge" for sub-task tasks too? **Recommended: yes.** That click has no alternative except Stop.
4. May the plan run get this line: "In a large plan, change another repository in as few parts as possible, and early"? **Recommended: yes.** Its effect is not measured.
5. Do you want the real stack per repository now? **Recommended: no**, first use LG-1 and LG-2.
