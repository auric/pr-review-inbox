# Task stops: one card, Finish, and Abandon

Status: approved on 2026-12-30, for the code at a66f76df. The user approved one card for each stop, and the choices "Finish" and "Abandon", on top of the code of today. Section 8 holds the decisions of 2026-12-30. This design replaces packages TB-6 and TB-7W of task-builder-v2.md. TS-1 to TS-3 are built (spec.md section 6.41).

## Summary

1. The card exists in practice: the task header has one status, one main button, one optional second button, and "More". This design keeps it and fixes its gaps.
2. No stop is a dead end. Eight problems are real. The worst: a form stands far below its button, and to give up a waiting task needs Stop, then Close, then a confirm.
3. "Finish the task" replaces "Close the task". "Abandon the task" is new. It works in each open state, also while Claude works.
4. No new task state and no new event. Migration 082 adds one column. Neither choice deletes work or writes to Bitbucket or Jira.
5. Three packages: TS-1 (server) and TS-2 (card) can run in parallel. TS-3 (Finish and Abandon in the UI) follows.

Short names: `model` is src/web/tasks/model.ts, `TV` is src/web/tasks/TaskView.tsx, `loop`, `tasks`, `pr`, and `routes` are the files in src/server/tasks/.

## 1. The stops of today

One function gives the words and the buttons of each stop. A reason of the build comes from `REASON_EXITS` (src/shared/task.ts:620-707). A wait of a built part comes from `partWait` (src/shared/task-status.ts:233-280). The header shows the result (TV:1039-1243).

| Stop | Main button and other choices | Where | Verdict |
|---|---|---|---|
| Interview questions | "Send answers"; More: recommended answers, Stop | model:1542-1552 | P1, P2 |
| Plan approval, changed plan | "Approve the plan"; "Ask Claude again"; More: Edit, size, Stop | model:1563-1579, 3484-3494 | Fine. The plan is a page of its own. |
| Question of a build run | "Answer the question"; More: Stop | model:1699 | P1, P2 |
| Push-back on a review point | "Send decisions"; More: Stop | model:1698 | P1, P2 |
| Question of the app, checks red before the change | "Let Claude find a fix" or "Continue"; More | model:1693-1696 | Fine |
| Change to the plan | "Review the change"; More: Reject, Stop | model:1705 | P1, P2, P6 |
| Command to allow, command change, other repository | "Continue" or "Add the repository" | model:1714-1733 | P1 |
| Red checks or setup, time limit | "Continue", "Run the checks again", or "Change the time limit" | model:1665-1684 | Fine |
| Review points left | "Continue"; More: "Go on without these fixes" | model:1685 | Fine |
| Error, stuck, unfinished, denied path | "Continue"; More: "Start this part again", "See why" | model:1743-1745 | Fine |
| Base branch gone, forge check failed | "Pick a base branch" or "Try again" | model:1708-1713 | Fine |
| Update stopped | "Try again" | model:1734-1742 | Fine |
| Usage limit, run slot | "Resume at …", or it goes on by itself | model:652-665, 1706 | Fine |
| Part on hold | "Continue" | model:620-635 | Fine |
| Stopped by the user | "Continue"; More: Close | model:1525-1540 | Fine |
| Parts of the plan changed | "Build without a spec PR" | model:3538-3547 | Fine |
| Open PR, late PR, failed PR, submodule pointer | One button each | model:1861-1879, 1940-1948 | Fine |
| Push, conflicts, base, get their commits | One button each | model:1883-1961 | Fine |
| Comments, groups, replies, red build, reviewer asks for changes | One button each | model:1964-2043, 3726-3743 | Fine |
| No change to push | "Close the task" or "Skip this part" | model:1843-1859 | Fine. Only the word changes. |
| Files or commits that the app did not make, rewritten branch | None. The text names git commands. | model:1622, 1924, 1963, 3683 | P3 |
| Reason that waits behind another part | None: "Act on <part> first." | model:3597-3606, 3645, 3234 | P3 |
| Declined PR in a parts plan | None. More: "Drop" | model:3692-3699 | P3 |
| Declined PR of a task with one PR | "Close the task" only | model:1628 | P5 |
| Merged, but checklist steps are open | None. The list stands far below. | model:1593-1602, TV:1394 | P3 |

"Tell Claude" is no stop. It is a second way to answer some stops, and it stays as it is. The two lists `BOX_REASONS` (tasks:1762, model:962) stay too.

### Real problems

- P1, split stop. The button stands in the header (TV:1184). Its form stands below the step strip, "Task setup", the folders, and the list of parts (TV:1267, 1268, 1307, 1310, 1365). With the focus on another part, the allow, repository, and command forms still show, without their button (TV:1790, 1802, 1827 do not read the focus).
- P2, several buttons for one step. "Answer the question" and "Review the change" only move the focus (TV:652, 728). The form has its own "Send answers" (Questions.tsx:199). "Reject" stands in the box (TV:1781) and in More. `REASON_EXITS` already names "Accept the change" as the main exit.
- P3, no main button, although the user must act.
- P4, giving up takes three steps. A view with Stop never shows Close (model:2127-2132). The server refuses Close while a step runs (tasks:4308). The Stop also clears the reason (loop:6878).
- P5, a declined PR offers only Close. If the user opens the PR again on the server, the task goes on. No text says so.
- P6, the small state line and the status name one stop with different words: "a change to the plan" and "a change to the spec" (loop:2293).
- P7, an ended task does not say if it was finished or given up (model:1510, task-status.ts:360).
- P8, a merged task that is "Done" still has the main button "Close the task" (model:1514-1519). The click only turns "Done" into "Closed".

## 2. The card

The card is the header block of today with a border. It has no new component, no new route, and no new source of truth.

- Place: directly under the title line. The step strip, "Task setup", the folders, and the list of parts come below it.
- Border: the class of the existing boxes, `rounded-md border bg-card px-4 py-3`, only while `view.needsYou` is true. The wrapper has `data-task-stop`.
- Content, from top to bottom: status (what happened), detail (what is needed), the form, and one button row (main button, optional second button, More).
- The form stands in the card when the main button sends it. The test is the kind of `view.primary`: `send-answers`, `accept-change`, `allow`, `commands`, `add-repo`, or `refuse-repo`. `Content` renders in one of two places, so its code does not split. In each other view, these forms do not show.
- A form has no send button of its own, and its inner border goes. The Stop inside the repository form during its send stays (RepoAsk.tsx:103).
- The small state line does not show in the card of a task without a parts plan. With several parts it stays, because it speaks about the whole task.
- After a state change, a card with a form gives the focus to the status, not to the button below the form. This changes one line of the rule AC-UX10 (TV:876).

Changed buttons:

| Stop | Main button | Second or More |
|---|---|---|
| Question of a build run | "Send answers", sends the form | More: "Use the recommended answers", Stop |
| Change to the plan | "Accept the change" | Second: "Reject". More: Stop |
| Reason or part that waits for another part | "Go to <part>", moves the focus to that part | As today |
| Declined PR in a parts plan | "Go to the PR" | Second: "Drop this part" |
| Declined PR of a task with one PR | "Go to the PR" | More: Finish, Abandon |
| Uncommitted files, foreign commits, rewritten branch | "Check again", sends the existing base check | As today |
| Merged with open checklist steps | None. The checklist stands in the card. | More: Finish, Abandon |

"Check again" uses POST /base-check. That check reads the folder again and renews the hold (loop, `check` and `endParts`, line 5160).

New status for one declined PR: "The PR was declined. Open it again on Bitbucket to go on, or finish or abandon the task."

An allow, command, or repository stop without its stored request has only Stop, then Continue. That way out works, so it stays.

## 3. Finish and Abandon

### 3.1 What exists

| Action | What it does today |
|---|---|
| Stop | Ends the runs and keeps the work. During a follow-up or an update, it ends only that work (loop:6862-6888). |
| Close the task | Ends a task that rests. Undo and "Reopen the task" bring it back (tasks:4302-4364). |
| Skip, Drop, Start again | Act on one part. Skip removes the folder of the part after it saves a patch (loop:6697, 6629, 6756). |
| End after the last merge | By itself, when all PRs merged and the checklist is done. |
| Delete, archive | Do not exist. Folders of ended tasks stay on disk. |

### 3.2 The two choices

- "Finish the task": the result is good, and the app stops its work. It stands where "Close the task" stands today, after the plan approval and while nothing runs. It is the main button for "no change to push".
- "Abandon the task": the user gives up. It is the last item of More in each state that is not done or failed, also while Claude works.
- Stop stays. It is the pause, and Continue goes on.
- A task that stopped before its build offers only Abandon.
- A "Done" task has no button any more (P8).
- The server texts that say "close the task" say "finish the task". The buttons have the same words.

### 3.3 Effects

| Thing | Finish | Abandon | After Undo or "Reopen the task" |
|---|---|---|---|
| Claude runs, checks | Refused while one runs | Stopped, then the task ends | The task is "Stopped" or waits for its PR. "Continue" goes on. |
| Side runs (PR text, second opinion) | Stopped | Stopped | The user starts them again |
| A follow-up or an update that runs | Refused | Taken back, as Stop does today | Send it again |
| Open question or reason | Kept in ready. Cleared by the Stop in a build. | The same | In a build, Continue runs the step of the reason again, so Claude asks again. The old open question goes, so the page shows it once. The question of a follow-up comes back with no new run. |
| Open PRs | Stay open. The app follows them no more. | The same | The app reads their state at once (routes:522-539) |
| Unpushed commits | Stay in the app's folder. The confirm names the branches. | The same | Unchanged |
| Uncommitted files | Stay. The confirm names the repositories. | The same | Unchanged |
| Folders, worktrees, branches | Stay | Stay | Unchanged |
| Later parts | Not built. The confirm names them. | The same | Continue builds them |
| PR grant | Ends | Ends | Stays off. The user opens each PR by a click. |
| Reply drafts | Stay in the PR view. Nothing is posted. | The same | Unchanged |
| Jira | No call | No call | No call |
| Claude sessions, open command changes | Deleted, as Close does today (tasks:449-451) | The same | Not given back. The next step starts a new session. |

### 3.4 Confirm, words, and undo

- Abandon always asks. Finish asks as Close does today: not when each PR merged and all work is on the server.
- Title: "Finish ABC-123?" or "Abandon ABC-123?". The button repeats the choice.
- Lines, each only when it applies: "Claude stops its work now.", "PR #12 stays open on Bitbucket. The app no longer follows it.", "Not built: <parts>.", "The work on <branches> is not on the server. It stays on this computer.", "The app no longer opens PRs by itself.", and "“Reopen the task” brings it back. Claude then starts a new session."
- The existing note about uncommitted files stays below the text (TV:636).
- Toast: "ABC-123 finished" or "ABC-123 abandoned", with "Undo".
- Row in the list: "Finished", "Abandoned", "Done" (all merged), or "Closed" (ended before migration 082).
- Status: "Finished. The branches and PRs stay as they are." or "Abandoned. The branches and PRs stay as they are."
- "Reopen the task" works as today. It refuses while another task of the same key is open (tasks:4354).

### 3.5 Storage and route

Migration 082_task_closed_as.sql, registered in src/server/storage/db.ts:

```sql
ALTER TABLE task ADD COLUMN closed_as TEXT CHECK (closed_as IN ('finished', 'abandoned'));
```

No table rebuild and no backfill. A flag is necessary, because a finished task can have open PRs too. `closed_from` does not help: its CHECK takes only ready and stopped (migration 063), so an Abandon of a build goes through STOP.

`POST /api/tasks/:id/close` takes `{ version, as }`, with `as` "finished" or "abandoned". The DTOs add the optional `closedAs`. One request does the whole work:

1. Refuse an old version (409) and a push in flight (409 with OPENING). Nothing changes.
2. Finish: refuse while a run, a check, or a driver works (409). A driver that only runs its end checks does not work. A message that only waits does not work either. On a stopped task whose work still ends, the answer is the sentence of step 5.
3. If a follow-up or an update works, stop it and wait for its end.
4. If the state is interview, spec_draft, or implementing, send STOP.
5. Wait for the driver of the task and the runs of the task, together with step 3 at most 30 s. When the driver still works then, answer 409: "The app still waits for the end of the work on this task. The task stays open. Try again in a moment." The task is then "Stopped", or it stays in ready. The next click ends it.
6. Read the task again. If it is not stopped, ready, or done, or if new work started, answer 409 with TASK_CHANGED. If a push started, answer 409 with OPENING.
7. Send CLOSE in the same tick as step 6. In the same transaction, write closed_at and closed_as, and turn the grant off. Then cancel the side runs.

Steps 1 to 6 are a new `endWork` in loop.ts. It reuses `stop` and the driver promise. Step 5 needs one new function in src/server/review/jobs.ts: `taskBusy`, which tells if a run of the task still ends. `endWork` reads it every 20 ms, because the wait has a limit. Step 7 extends `close` in tasks.ts, which `endWork` gets as a callback. REOPEN also turns the grant off, for a task that closed before migration 082. The web then loses its own "Stop first" request (src/web/tasks/data.ts:506-509).

## 4. Transitions

The task machine (machine.ts:72-109) does not change. "Works" means a run, a check, or a driver.

| From | Click or event | Guard | To | Stored |
|---|---|---|---|---|
| interview, spec_draft | Finish | none | refused | 409 with the sentence of the state |
| interview, spec_draft | Abandon: STOP, wait, CLOSE | no push in flight | done | stopped_from is the state, closed_from stopped, closed_as abandoned |
| implementing, nothing works | Finish or Abandon: STOP, CLOSE | no push in flight | done | stopped_from implementing, closed_from stopped, closed_as |
| implementing, a build works | Finish | none | refused | 409 |
| implementing, a build works | Abandon: STOP, wait, CLOSE | no push in flight | done | As above |
| implementing, a follow-up or an update works | Abandon: stop that work, wait, STOP, CLOSE | no push in flight | done | As above |
| ready, nothing works | Finish or Abandon: CLOSE | no push in flight | done | closed_from ready, closed_as. The reason stays. |
| ready, a follow-up or an update works | Finish | none | refused | 409 |
| ready, a follow-up or an update works | Abandon: stop that work, wait, CLOSE | no push in flight | done | closed_from ready, closed_as abandoned |
| stopped | Finish or Abandon: CLOSE | nothing works (Finish) | done | closed_from stopped, closed_as. stopped_from stays. |
| ready | ALL_MERGED | nothing left | done | closed_as NULL: "Done" |
| done | CLOSE | none | done | closed_as and the first closed_at stay |
| done | REOPEN | closed_from ready or stopped | that state | closed_at, closed_from, closed_as NULL. The grant stays off. |
| done | REOPEN | closed_from NULL | refused | 409 |
| failed | each | none | refused | 409 |

The part machine does not change. An ended task sends no event to its parts, so Reopen gives back each part as it was.

| Case | Result |
|---|---|
| The app ends before STOP | The rules of today for a restart |
| The app ends between STOP and CLOSE | The task is "Stopped". Nothing ends it later without a click. |
| The app ends after CLOSE | The task stays ended. The restart recovery leaves done tasks. |
| Two clicks with the same version | The first wins. The second gets 409. |
| Two Abandon clicks during a follow-up | That Stop moves no version, so both wait. The first ends the task. The second gets 200 with the same task, and closed_as stays. |
| Continue from another page during the wait | Abandon answers 409, and the task goes on. The newer click wins. |
| A push starts during the wait | 409 with OPENING. The task stays open, and the user clicks again. |
| The work does not end in 30 s | 409 with the sentence of section 3.5 step 5. The task stays open, and the next click ends it. |

## 5. Facts that this design uses

- `advance` is the only writer of `task.state`, and it checks the version (tasks:419-454).
- CLOSE keeps stopped_from and the reason. It deletes only sessions and open command changes (tasks:437-451).
- The grant opens PRs only in implementing, and never in an ended task (grant.ts:174, 183). Today it survives Close, so Reopen and Continue can open a PR without a new click.
- The sync leaves out ended tasks (gates.ts:37, task-pr.ts:44). Reopen reads the part PRs in its own request.
- After STOP, the end checks of a driver return at once, so the wait is the end of the step (loop:4893, 5167).
- A run writes its end before its promise resolves (jobs.ts:3355-3364).

## 6. Acceptance criteria (spec.md section 6.41)

1. AC-PRG303. Each view with needsYou shows its status, detail, form, and buttons in one `data-task-stop` block under the title. No other section stands between them.
2. AC-PRG304. A form of a stop shows only in the view whose main button sends it. With the focus on another part, it does not show.
3. AC-PRG305. A stop with a form has one send button. "Use the recommended answers" is in More for each question with a recommended option.
4. AC-PRG306. A change to the plan has the main button "Accept the change" and the second button "Reject". Each one sends at once.
5. AC-PRG307. Each key of REASON_EXITS and each PartWaitKind has a view with one main button when needsYou is true. The only exceptions are open checklist steps and a missing stored request.
6. AC-PRG308. "Go to <part>" moves the focus to that part. "Check again" removes the hold after the user cleaned the folder.
7. AC-PRG309. Migration 082 keeps old rows with NULL and refuses another value.
8. AC-PRG310. The close route gives each row of the section 4 table, over all states and both values of `as`.
9. AC-PRG311. Abandon during a running step ends with no running run, check, or step row, and with state done. Commits, uncommitted files, folders, and branches are unchanged for a build step.
10. AC-PRG312. Each race and restart of section 4 has a test.
11. AC-PRG313. Finish and Abandon send no write to the forge or the tracker. They turn the grant off, and Reopen keeps it off.
12. AC-PRG314. Undo and "Reopen the task" give back the state of closed_from and clear closed_as.
13. AC-PRG315. More offers Finish and Abandon as section 3.2 says. The confirm names each fact of section 3.4. No text in src/ says "close the task".

## 7. Work packages

| Package | Files | Tests | Main risk | Tier |
|---|---|---|---|---|
| TS-D: save this file, spec 6.41, and the changed rows of 6.12, 6.35, and 6.38 | docs only | none | none | main session |
| TS-1: the server part of Finish and Abandon | 082_task_closed_as.sql, storage/db.ts, tasks.ts, loop.ts (`endWork`, text at 2293), routes.ts, review/jobs.ts, shared/task.ts, shared/dto.ts, web/tasks/data.ts (send `as`, drop the Stop) | storage/db.test.ts, tasks/routes-grid.test.ts (two close rows), new tasks/task-end.test.ts: AC-PRG309 to 314 | A wait that does not end, or a click between STOP and CLOSE | implementer-high |
| TS-2: the card | web/tasks: model.ts, TaskView.tsx, Questions.tsx, AllowAsk.tsx, RepoAsk.tsx, CommandProposal.tsx; docs/guide/tasks.md, CHANGELOG.md | web/tasks-model.test.ts, tasks/row-waits.test.ts, about 29 e2e lines that click a send button in a form: AC-PRG303 to 308 | Focus and keyboard rules, and many e2e edits | implementer |
| TS-3: Finish and Abandon in the UI | web/tasks: model.ts (`withClose`, `closeConfirm`), TaskView.tsx, data.ts; shared/task-status.ts; the "close the task" texts in loop.ts, pr.ts, tasks.ts; docs/guide (tasks, tasks-multi-part, keyboard), docs/smoke-task.md, CHANGELOG.md | tasks-model, row-waits, multi-pr, stack, library-rounds, gone-base, ui-routes, and get-commits tests; e2e task-small and task-session: AC-PRG315 | A text that names a button that the view does not have | implementer |

- Run order: TS-D, then TS-1 and TS-2 in parallel (no shared file), then TS-3. TS-3 needs both.
- After TS-1 alone, the UI looks the same. `closedAs` is optional in the DTOs, so the test fixtures of TS-2 do not change.
- Screenshots after TS-2: task-questions, task-allow, task-command, task-repo-ask, task-repair, task-open-pr, task-red-builds, task-comments, task-update, and task-subtasks. After TS-3: each image with an open More menu.

## 8. Decisions of 2026-12-30

1. Finish and Abandon delete no task folder. "Reopen the task" needs the folders, and they can hold the only copy of the work.
2. Undo and "Reopen the task" do not give the PR grant back. The user then opens each PR by a click.

## 9. Not in this design

- A new state "abandoned", a table of asks, or a rebuild of the tables (November design).
- A delete or archive of tasks, and a decline of PRs on the server.
- The Build form line "Earlier work on ABC-123: abandoned on <date>".
- A copy of the reason through Stop. After a Reopen, Continue raises it again. Limit: a command request or a plan change of a follow-up does not come back. The user sends the message again.
