# Task commands: one list per task

Status: WP-TC1 to WP-TC5 are built. Designed and approved on 2026-12-17. The user answered the questions of section 5 with the recommended answers: (1) a repair Approve changes this task only, (2) the plan approval adds new commands to the defaults by itself, (3) build WP-TC4 in this wave, (4) red after "Run the checks again" waits for the user.

**Answer.** Copy the command list to the task at the plan approval, and make the repository list the default for new tasks only. Add "Run the checks again" to a built part. Root cause: the plan approval of task B replaces the list of the whole repository, and task A reads that list at each run.

Short names: tasks.ts, loop.ts, checks.ts, proposals.ts, capabilities.ts, machine.ts, worktree.ts, implement.ts, and routes.ts are in src/server/tasks/. task.ts and dto.ts are in src/shared/. PlanTab.tsx, TimeLimitDialog.tsx, CommandProposal.tsx, model.ts, and data.ts are in src/web/tasks/. Line numbers are of main at 3d3fdd7f.

## 0. Work packages (strict order, one implementer at a time; WP-TC2 and WP-TC4 edit files of WP-TC1)

- **WP-TC1 (implementer-xhigh): the task list.** Files: src/server/storage/migrations/070_task_commands.sql (new; take the next free number), tasks.ts (`taskCommands`, `setTaskCommands`, plan approval 2898-3005, the task DTO near 1813-1832), checks.ts (`runChecks` 392), capabilities.ts (`buildShell` 36), loop.ts (the readers of section 1, the `commands` route 5073, `REPAIR_CAP` 288), routes.ts (new PUT), dto.ts, tests/tasks/task-commands.test.ts (new). Behavior: R1 to R7. Tests: T1 to T6. Risk: one missed reader keeps the bug on that path; T6 guards it.
- **WP-TC2 (implementer): "Run the checks again" on a built part.** Files: loop.ts (`checksAgainOf` beside `setupAgainOf` 4363, `gateDone` 2030, `resume` 4880), dto.ts (`taskResumeInput` 1952-1960), tasks.ts (`canChecks` beside `canSetup` 1813), tests/tasks/loop.test.ts. Behavior: section 3.5. Tests: T7, T8. Risk: a green click that starts a paid run; T7 fails on any Claude call.
- **WP-TC3 (implementer): UI.** Files: TimeLimitDialog.tsx, model.ts (`withSetup` 220), data.ts (`saveTaskCommands` 141), PlanTab.tsx, CommandProposal.tsx (135), src/web/tasks/TaskView.tsx, src/web/settings/TaskCommands.tsx, tests/web/tasks-model.test.ts, one e2e test in tests/e2e/. Load the skills `shadcn` and `vercel-react-best-practices`. Behavior: section 3.4. Risk: a label that still says "every task".
- **WP-TC4 (implementer, can be cut): "Also save it for new tasks".** Files: tasks.ts (`mergeDefaults`), loop.ts, routes.ts, dto.ts, TimeLimitDialog.tsx, CommandProposal.tsx. Behavior: R8. Test: T9. Risk: a write to the wrong default; the match is by content, never by ID alone.
- **WP-TC5 (implementer): docs.** docs/plans/review-v2/spec.md (lines 1331, 1338, 1618, 1623), fix-setup-checks.md section 5.4 (line 270, with the date of the reversal), docs/plans/task-builder-v2.md section 6.1, docs/guide/tasks-reference.md (lines 52, 93, 98), CHANGELOG.md, the CLAUDE.md status, and `bun run screenshots`.

## 1. Current model (facts)

- Store: one list per repository, `repo_task_settings.commands_json` (033_task.sql:132). `repoSettings` reads and sorts it (tasks.ts:744-755).
- A task has no list: `taskSettings` has no command key (task.ts:841-858). `taskCommand` has no "enabled" field (task.ts:681-687), so "disabled" means removed.
- Writer 1, the plan approval: `Q.approve` replaces the whole list with the ticked rows (tasks.ts:671-674, 2902-2915, 2974-2981).
- Writer 2, Settings: `saveRepoSettings` (tasks.ts:786-833, routes.ts:769-779). Writer 3, "Change the time limit": it saves through the same PUT (TimeLimitDialog.tsx:92, data.ts:141).
- Writer 4, the repair Approve (WP-FS5): `setCommands` with `changedList` (loop.ts:5073-5107). `changedList` never removes a command (proposals.ts:65-81).
- Readers: every run reads the repository list again. Nothing is read once at the build start. Sites: each check run (checks.ts:393-402), setup (loop.ts:3093), the hashes (loop.ts:2025), the GO facts (loop.ts:3193-3201), repair (loop.ts:3368-3375, 3437-3438, 3490, 5086-5092), the test-command check (loop.ts:3507-3508), "Run setup again" (loop.ts:4370), the DTO (tasks.ts:1814, 1826, 1832), and the Claude-run check patterns (capabilities.ts:42-46).
- **Bug path.** The spec run of B keeps only "CI python tests", so "unittests" gets `unused` (tasks.ts:1130). The plan screen starts that row unticked (PlanTab.tsx:150). Approve of B stores only the ticked rows for the repository. The next check run of A reads the short list (checks.ts:402). The gate hash of A moved, so its next GO runs the short list and passes (loop.ts:2034, 3201).
- "Update from <base>" already runs setup and the checks (loop.ts:4091-4096). For A it ran the short list.
- A ready part with no reason has no check action: resume gives 409 (loop.ts:4903, 4936), and the input schema refuses `checks` with a part (dto.ts:1952-1960).

## 2. Options

| Option | Defaults change, tasks that run | B's approval or proposal, effect on A | Save to defaults | Migration | Setup mark and gate | UI | Verdict |
|---|---|---|---|---|---|---|---|
| (a) Copy at the plan approval, task-level edits | no effect | none | plan approval adds new commands; a check box for the rest | copy the list to each approved task | hash of the task list; moves only on the task's own edit | one task dialog, four texts | **recommended** |
| (b) Defaults plus per-task overrides ("inherit") | each inheriting task changes at its next run; setup and the gate run again (loop.ts:2034, 3096, 3197) | none for an overridden row, full for an inherited row | implicit | empty overrides | moves on each default edit | override states per row, merge rules | rejected: weaker isolation, more code |
| (c) Per-part commands from the plan | no effect | none | not solved | needs a plan for each open part | one hash per part | approval per part | rejected now: plan schema and prompt change, paid eval; Claude could leave out a check |
| (d) Smallest patch: the approval adds and never removes | still crosses tasks | Settings and repair still cross; B must run unittests too | automatic | none | still moves in other tasks | none | rejected as the fix; (a) keeps its rule for the defaults |

## 3. Recommended design: (a)

### 3.1 Data model

- Migration 070: `ALTER TABLE task ADD COLUMN commands_json TEXT`. Then copy `repo_task_settings.commands_json` to each task whose state is not interview or spec_draft, and not stopped from one of them.
- NULL means "no approved plan yet". A value is the list of the task, in the shape of the repository list.
- Reader `taskCommands(db, t)`: NULL gives the repository list. A value goes through `taskCommand.array().parse` and `byKind`. A bad value throws; it never falls back.
- Writer `setTaskCommands` goes through `patch` (tasks.ts:873), so the task version moves. The DTO gets `commands` (the resolved list) and `canChecks`.
- The migration cannot return "unittests" to task A. The user adds it in the task (AC-TC9).

### 3.2 Server rules

- R1 Plan approval: the APPROVE transaction writes the ticked rows to the task. The defaults gain each ticked command whose argv no default has (the match of tasks.ts:1122). The approval changes and removes no default. A name clash or the command cap keeps that command in the task only.
- R2 IDs: a new command takes the first free `cmd<n>` that neither the task list nor the defaults hold (today: tasks.ts:2963-2970, proposals.ts:66-76).
- R3 New route `PUT /api/tasks/:id/commands` {version, commands}: task state implementing or ready; 409 while a driver runs; the checks of the Settings PUT apply (unique IDs, `nameClash`, schema, cap).
- R4 Repair: `checkChanges`, `staleProposal`, and `changedList` take the task list. Approve calls `setTaskCommands`.
- R5 The Settings PUT writes the defaults only. No task with a list reads them.
- R6 `runChecks` gets a required `task` and resolves the list inside. The rule "never from a caller" stays (checks.ts:390-391). The warning, home isolation, task cache, shell mode, and allowlist stay per repository.
- R7 Each reader of section 1 calls `taskCommands`. The planning readers stay on the defaults: tasks.ts:1235, 2336, 2370, 2899.
- R8 (WP-TC4) `defaults: true` on the PUT and on the proposal route: a changed command updates the default whose argv and time limit equal its old values. A new command joins when no default has its argv or name. Nothing is removed. No match gives a note and no write.

### 3.3 State machines

Task machine: none. Part machine: none. Phase machine: none (no new state, event, or guard). The fact `checks` gets one more input: `gateDone` returns false while a `rerun` mark waits (loop.ts:971, 2030). Proposal machine: states and events stay (machine.ts:199-211); the guard `same` compares with the task list, and APPROVE writes the task list.

Command list of one task (a nullable column, no xstate machine; T6 tests each row):

| List | Event, sender | Guard | Next | Effect |
|---|---|---|---|---|
| none | APPROVE, POST /api/tasks/:id/plan | the task machine takes APPROVE (machine.ts:84) | own | list := ticked rows; defaults gain new rows (R1) |
| none | SAVE, PUT /api/tasks/:id/commands | none | none | 409 with the task state text |
| own | SAVE | implementing or ready, no driver, valid list | own | list := input; version moves |
| own | SAVE | a driver runs | own | 409, no write |
| own | SAVE | another task state | own | 409, no write |
| own | APPROVE of a command change, POST /api/tasks/:id/commands/:step | reason `command`, no driver, `same` | own | `changedList` on the task list |
| own | approval of a changed plan ("Add to plan") | none | own | none (tasks.ts:3016) |
| none or own | Settings PUT | none | unchanged | only the defaults change |

"Run the checks again" with a part (resume option `checks` plus `part`; a new sender of GO, no new event):

| Part | Condition | Result |
|---|---|---|
| self_reviewed, pr_open, changes_requested, or approved; not adopted; not the spec part | no reason, no driver | 202: `rerun` mark on the newest gate row, follow-up driver, GO, setup if its hash moved, then checking |
| the same | the checks end green | idle, no reason, no commit (implement.ts:1473), task and part states stay |
| the same | the checks end red | reason `red/checks` on the part, no fix run (loop.ts:2343-2350); Continue starts the fix runs |
| the same | a reason of the task or the part waits | 409 "This part waits for you. Act on the first reason first." The exit of the reason stays as today. |
| planned, implementing, merged, declined, abandoned, adopted, or the spec part | any | 409 "This part has no finished build." |
| any | a driver runs, or the task list has no build, test, or lint command | 409 (the working text, or "This task has no check command.") |

### 3.4 UI (exact labels)

- More menu of the task view: "Commands of this task" (new). It opens TimeLimitDialog.tsx without a selected row, with the title "Commands of this task".
- Dialog text: "The app runs these commands for <KEY> only. New tasks of <repo> start from Settings, Repository commands and rules." Buttons: Save, Cancel. "Change the time limit" keeps its title and saves to the task.
- More menu of a built part: "Run the checks again", before "Run setup again" (model.ts:220-232). It reuses the action kind `rerun` and sends the part.
- Plan screen, under "Commands that the app runs after each step": "The ticked commands run for this task only. A new command also joins the list for new tasks of <repo>. An unticked command stays in that list."
- Proposal panel (CommandProposal.tsx:135): "This changes the command for this task only." or "This adds the command to this task only." WP-TC4 adds the check box "Also save it for new tasks of <repo>", default off, here and in the dialog.
- Settings, under "Commands that the app runs": "New tasks start with these commands. A task with an approved plan keeps its own list. Change it in the task: More, Commands of this task."
- `REPAIR_CAP` (loop.ts:288): "Claude looked for a fix 3 times. Change the commands in More, Commands of this task."

### 3.5 "Run the unit tests after I rebased on develop"

- Today: add the command again in Settings, Repository commands and rules. Then click More, "Run setup again" on the part. Setup runs, then the gate, because the list hash moved (loop.ts:4390-4394, 2034). Limits: it needs a setup command (loop.ts:4370), and red checks start fix runs at once.
- After this design: "Update from develop" runs the task's own list. For any later run, click More, "Run the checks again". Red waits for the user and starts no fix run.

### 3.6 Acceptance criteria

- AC-TC1: B's plan approval with "unittests" unticked changes no command of A. The next check run of A runs both commands (T1).
- AC-TC2: the defaults keep "unittests", gain a new ticked command, and keep their text when the user edits a saved row (T2).
- AC-TC3: a Settings save changes no approved task. A's next GO runs no setup and no gate (T3).
- AC-TC4: a repair Approve in B changes only B. Its stale check reads B's list (T4).
- AC-TC5: after migration 070 each approved task has the repository list, and no part runs setup or the gate again (T5).
- AC-TC6: the task route follows the table of 3.3. The Claude-run check patterns come from the task list (T6).
- AC-TC7: a green "Run the checks again" on a ready part runs each check command, and adds no Claude step and no commit (T7).
- AC-TC8: a red one gives `red/checks` with no fix run. The refusals follow the table (T8). A list edit on a built part starts no baseline run.
- AC-TC9, recovery: the user adds "unittests" in task A and clicks "Run the checks again". Both commands run. B and the defaults stay (T1 plus T7).
- AC-TC10 (WP-TC4): the check box follows R8 (T9).

### 3.7 Test plan

- T1, the failing test, at service level: the defaults hold "unittests" and "CI python tests". Approve A with both. Approve B with only "CI python tests". Call `runChecks` for A. Expect both names. On main it returns one.
- Control mutation: `runChecks` reads `repoSettings` again, and T1 turns red. The test prints the import path of checks.ts.
- T6 also holds a source test: no read of `repoSettings(...).commands` stays in checks.ts, loop.ts, or capabilities.ts. It follows the senders test (tests/tasks/machine.test.ts:817).
- T2 to T5 and T9 are service tests in task-commands.test.ts. T7 and T8 use the loop fixture and the fake CLI. One e2e test covers the dialog and the More action.

## 4. Invariants with evidence

- `setupHash` hashes only argv and time limit in list order (worktree.ts:546-549), and the reader sorts with `byKind` (tasks.ts:755). A copy moves no hash.
- `changedList` never removes a command (proposals.ts:65-81). Only the plan approval and Settings can remove one.
- The critic guard needs the part state implementing (loop.ts:3203-3206). The review guard reads work commits and resolved updates only (loop.ts:1032-1035, 2042-2045).
- `baseAgain` needs HEAD equal to the baseline head (loop.ts:2291-2294). A built part has commits, so a list edit starts no baseline.
- A follow-up driver on a ready task moves no task or part state (loop.ts:3871-3882, machine.ts:86-89). "Run setup again" uses this path today (loop.ts:4391-4394).
- The production caller of the checks passes the task (loop.ts:1989).
- Unverified: the test fixture can hold two tasks in one repository. The task row query returns the new column. PlanApproval mounts only before the approval (TaskView.tsx:1214). A part whose follow-up stopped before its own review can have a review due; then a green click starts it.

## 5. Questions (answered by the user on 2026-12-17: the first answer of each)

1. This reverses "Scope: the repository" of fix-setup-checks.md 5.4 (user decision of 2026-12-04). A repair Approve then changes this task only. Recommended: yes.
2. The plan approval and the defaults: add new commands by itself and never remove, or ask with a tick? Recommended: add by itself, no tick.
3. Build WP-TC4 in this wave? Recommended: yes. A repair fix that stays in one task makes each new task pay for the same repair run.
4. Red after "Run the checks again" on a ready part: wait with `red/checks`, or start the fix runs at once? Recommended: wait.

Skipped: per-part commands, a "Reset to the defaults" button, and edits while a driver runs. Not checked: the e2e fixtures that seed commands, and the four unverified items of section 4. Risk: the migration cannot restore the command that task A already lost; the user must add it once in the task.
