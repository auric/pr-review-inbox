# Find the commands, and the Settings move (follow-up of task-commands.md)

Status: designed and approved on 2026-12-18. User answers (section 6): (1) task dialog only, (2) the fetched head of the target branch, (3) Claude MAY propose a removal, and the user approves it like any other change, (4) move the section into Repositories. Section 2 holds the removal rule (2.4a).

Build status (2026-12-18): WP-FC1a, WP-FC1b, WP-FC2, WP-FC3, and WP-FC4 are built. Gate U-FC (docs/smoke-task.md part FC) is open. WP-FC2 deviations from section 2.7:
- "Run log" closes the dialog first, then opens the run log.
- The dialog stays open after "Save the choices".
- Since 2026-12-22 (ux-audit-2026-12-22.md finding 15), `CommandProposalForm` shows above the editor and does not replace it. The saved choices merge into the unsaved edits. The Task view shows the search and its end while the dialog is closed.
- `SPEC_ITEMS` (model.ts) also holds item commands, with the status text "looking for the commands". The Log label "Find the commands" is in `SPEC_ITEM` (LogTab.tsx).
- The e2e fake (tests/e2e/serve.ts) got a `findCommands` answer.

**Answer.**
- A: "Find the commands" in the "Commands of this task" dialog starts one read-only Claude run on a snapshot of the target branch. Claude proposes new, changed, or removed commands of any kind. The user approves each one with `CommandProposalForm`.
- B: move "Repository commands and rules" into the Repositories group, right after "Instructions and linked repositories". The one-row-per-repository merge stays out (user answer of 2026-12-10, settings-redesign.md).
- Restore: the name, argv, ID, and time limit of a lost command still exist in the old check rows of the task. Only the kind is missing. The finder gets these rows as input.

Line numbers are of main at 38f1c35f.

## 1. Facts: where a lost command still exists

| Store | What it holds | Can it restore? |
|---|---|---|
| `task_step` rows with kind `check`, `detail_json $.commands[]` (src/shared/task.ts:947-970) | `id` (null in very old rows), `name`, `argv`, `timeoutSec` (null in older rows), exit, tail. No kind. | Name, argv, ID, and time limit: yes. Kind: only for rows with item `setup` (loop.ts:3369, 2014). |
| Deletion of step rows | No `DELETE FROM task_step` exists in src/server. | The rows survive. |
| `task.docs_json $.parsed.testing.commands[]` (task.ts:1286-1303) | `{name, kind, argv, timeoutSec, timeoutReason}`, only for commands that a plan proposed as new. Three paths set docs_json to null (tasks.ts:3253, 3414, 3476). | The kind, by an argv match, when that task still holds docs_json. |
| `repo_task_settings.commands_json` | One row per repository, no history (033, 070). | No. Migration 070 copied the short list into each task. |

The manual path exists today: the Log shows each argv, and the user adds the row in "Commands of this task" (task-commands.md AC-TC9).

## 2. A: "Find the commands"

### 2.1 Where it lives
- Only in the "Commands of this task" dialog (TimeLimitDialog.tsx with `late` null). The task state must be implementing or ready, and `commands_json` must be set.
- Settings gets no run in this wave: `TaskRunStart.task` is required (jobs.ts:495), and the Settings list holds only repositories of tasks (TaskCommands.tsx:46). New tasks get commands from the spec run (catalog.ts:1527-1541) and the plan approval rule R1.
- The check box "Also save it for new tasks of <repo>" updates the defaults (R8, `saveToDefaults` at tasks.ts:841).

### 2.2 The run
- Model it on `planCheckRun` (tasks.ts:2290-2359): `TaskRunStart`, kind `spec`, key `task:<id>:commands`, `branch` = `t.target_branch` (the fetched head), `judgeTask`. The `review_run.kind` CHECK already allows `spec`, so no migration.
- Turn cap: `PLAN_CHECK_TURNS` (40). Read-only tools. No Agent tool.
- One pool slot. `taskRun` gives 409 when the pool is full (jobs.ts:3826-3828). Each click starts exactly one run. Nothing starts it by itself.
- As advice.ts: no task_step row while the run works, because `Q.busy` (tasks.ts:661) would block messages, updates, and Undo.
- `finish` writes one row in one transaction: kind `spec`, item `commands`, part NULL, the run ID, state ok, failed, or cancelled, detail `{summary, notes, proposals}`.
- Restart: recovery marks the run failed (run-rows.ts:199). No row is written, and the state reads idle.

### 2.3 Prompt contract
- `buildFindCommandsPrompt` in catalog.ts. Move catalog.ts:1531-1541 into `commandRules(platform)`; `specRules` spreads it at the same place, so the spec prompt stays byte-equal.
- Rules:
  - "./context/commands.md lists the commands of this task. Change one only when the repository files show that it is wrong. Give its ID."
  - "Add each build, test, lint, or setup command that the repository runs and the list lacks. Read the CI configuration first."
  - "./context/earlier.md lists commands that earlier checks of this task ran. The list no longer holds them. Propose one again when the repository still runs it."
  - "Propose to remove a command only when the repository no longer runs it. In why, name the file that ran it before or the file that replaces it."
  - "In why, name the file and the line that show the command."
- Context: `commandsFile(taskCommands(db, id))` (export it); `earlier.md` from `json_each` over `$.commands` of the check rows of the task, without entries whose argv or name the list holds; item `setup` rows are marked setup, other rows "a check (build, test, or lint)".
- Schema (zod, src/shared/task.ts): `foundCommand` = the `commandChange` item (task.ts:1461-1474) with nullable `timeoutSec`; `findCommandsResult` = `{summary (max 1000), changes: foundCommand[] (max FOUND_COMMANDS_MAX = 10), coverage}`; `findCommandsJsonSchema` = `aiJsonSchema(findCommandsResult)`.

### 2.4 App checks
- `checkFound` in proposals.ts reuses the rule part of `problemOf` (proposals.ts:142-153): a changed command keeps its kind, one change per ID, the schema, "equal to the stored command" is refused, env `-S` and `CI=` are refused. It adds the host check of `localProblem` (tasks.ts:1277-1281) and the validity of `changedList`.
- A new command may have any kind. A null time limit keeps the stored limit, or takes the kind default.
- `changedList` (proposals.ts:80) takes `c.kind` instead of the fixed `"setup"`. The repair path does not change, because `problemOf` still refuses a new non-setup command there.
- No removals through `changedList` and the repair path: they stay as today.

### 2.4a Removals (user answer of 2026-12-18)
- A finder change can have `op: "remove"` with the ID of a command of the task list. The schema gives `op` the values `add`, `change`, `remove`; the repair schema does not get `remove`.
- `checkFound` refuses a removal of an unknown ID, a removal next to a change of the same ID, and a removal that leaves the list with no test command while the task has a test step (text: "The task needs a test command.").
- Approve of a removal takes the command out of the task list only. With the box "Also save it for new tasks of <repo>", the default with the same argv and name goes too (R8 match by content). A removal never touches a default without the box.
- The form shows a removal as "Remove “<name>”: <argv>" with the reason, and Approve and Discard as for other changes.
- Test: Approve of a removal takes it out of the task only; with the box, out of the defaults too; a removal that leaves no test command is refused.

### 2.5 Approve and Stop
- Reuse `POST /api/tasks/:id/commands/:step`. routes.ts sends a finder row to `find.decide` and a repair row to `loop.commands`.
- `decideAll` (pure helper) in proposals.ts, so the `decide(` callers stay loop.ts and proposals.ts (machine.test.ts:451-461).
- `find.decide` writes in one transaction: `saveToDefaults` if the box is ticked, `setTaskCommands`, the decisions. It returns 200 with `defaultsNote`. It sets no reason and starts no GO.
- Raise the caps of `taskCommandsInput` (dto.ts:2012-2029) to `FOUND_COMMANDS_MAX`.
- `POST /api/tasks/:id/runs/:run/cancel` also accepts a run of kind `spec` with `idem_key` `task:<id>:commands`. The task Stop already cancels it (jobs.ts:3780).
- `OPEN` (proposals.ts:191) adds `OR (kind = 'spec' AND item = 'commands')`. A task Stop and the task end drop the proposals; a part Skip or "Start again" does not.
- DTO: `TaskDto.commandFind = { run: number | null; ask: TaskCommandAskDto | null; last: { state: "ok" | "failed" | "cancelled"; text: string } | null }`.

### 2.6 State machine
`commandFindMachine` in machine.ts with states idle, running, open, derived from the rows: running when a `review_run` with the key has status running; open when the newest finder row has an open proposal; else idle. Tests cover every pair, reachability, senders, and the Mermaid diagram. The proposal machine (machine.ts:199-211) does not change.

| From | Event, sender | Guard | To | Effect |
|---|---|---|---|---|
| idle | FIND, `POST /api/tasks/:id/find-commands {version}` | version; implementing or ready; list set; no `command` reason; pool free | running | run row only. No task, part, or step change. |
| idle | FIND | one guard fails | idle | 409 with the text of the failed guard |
| running | FIND | none | running | 409 "<runner> looks for the commands already." |
| running | FOUND, `finish` | at least one change passes `checkFound`; task implementing or ready | open | step ok, open proposals, notes |
| running | NONE, `finish` | no change passes | idle | step ok, "<runner> found no new command.", refusal notes |
| running | FOUND, `finish` | the task left implementing or ready | idle | step ok, proposals discarded, `PROPOSALS_DROPPED` |
| running | FAILED, `finish` | run failed (schema, turn cap, auth, usage limit, process) | idle | step failed, with the text |
| running | STOPPED, `finish` | run cancelled (run Stop or task Stop) | idle | step cancelled |
| running | app restart | none | idle | run failed (restart). No step row. |
| open | FIND | none | open | 409 "Approve or discard the found commands first." |
| open | DECIDED, `POST .../commands/:step` | a choice for each; version; implementing or ready; no driver; Approve not stale; valid list | idle | task list written; defaults if the box is ticked; decisions stored; 200 |
| open | DECIDED | stale, driver runs, invalid list, or wrong state | open | 409 (`STALE_PROPOSAL`, `WORKING`, list text, `TASK_STATE_TEXT`). No write. |
| open | DROP, `dropProposals` with part null (task Stop, done, failed) | none | idle | each change discarded, with the note |

### 2.7 UI (exact labels)
- Dialog, idle: button "Find the commands", text "<runner> reads the repository files, such as the CI configuration, and proposes commands. You approve each one." The last result shows as one line.
- Dialog, running: "<runner> looks for the commands." and "Stop", with "Run log".
- Dialog, open: `CommandProposalForm` shows above the editor, with its own "Save the choices".
- `CommandProposalForm` gets `formId` and `submitLabel`, so the text "then click Continue" (CommandProposal.tsx:84) is correct in the dialog.
- Log: "commands" joins `specItem` (LogTab.tsx:314), label "Find the commands" in `SPEC_ITEMS` (model.ts:946).
- Plan screen (PlanTab.tsx:150, 183): for each saved row that is not ticked, "“<name>” does not run for this task. It stays in the list for new tasks."

## 3. B: Settings layout

| Option | Change | Verdict |
|---|---|---|
| (i) One row per repository with instructions, linked repositories, commands, and rules | Merge ProjectInstructions.tsx and TaskCommands.tsx rows. The repository sources differ, each row gets two autosave editors, and selectors and deep links change. The user answered "not now" on 2026-12-10. | Rejected now |
| (ii) Move the section | `groups` (Settings.tsx:200-213): Repositories = instructions, commands, clones. Tasks = tasks. The page order (365-368) follows the nav order. | **Recommended** |

- The label stays "Repository commands and rules".
- allow.ts:81: "Each later step can run it. Settings, Repository commands and rules lists it."
- capabilities.ts:88 `NO_COMMANDS_LINE`: "…Pick a mode in Settings, Repository commands and rules." Its tests import the constant.
- Breaks: tests/e2e/m1.e2e.ts:425-435 (nav order), docs/guide/getting-started.md:89-93 (group table). No Settings image changes.

## 4. Work packages (one implementer at a time, in order)

1. **WP-FC1a (implementer-xhigh): rules, schemas, checks.** Files: src/shared/task.ts, src/server/review/catalog.ts, src/server/tasks/proposals.ts, src/server/tasks/machine.ts, tests/tasks/machine.test.ts, tests/tasks/find-commands-rules.test.ts (new). T1 (fails first): `changedList` with a new test proposal keeps kind `test`; control mutation puts back `"setup"`. T2: `checkFound` refusals. T3: `specRules` byte-equal. T4: machine tests; repair.test.ts stays green.
2. **WP-FC1b (implementer-xhigh): run, routes, DTO.** Files: src/server/tasks/find-commands.ts (new, like advice.ts), tasks.ts, routes.ts, dto.ts, scripts/demo.ts, tests/tasks/find-commands.test.ts (new). T5 to T10 with the fake CLI: each table row; earlier.md lists a lost command from a seeded check row; Approve adds `unittests` (kind test) to the task only, and to the defaults with the box; stale 409; a running finder leaves `instructTarget` allowed; the cancel route accepts only the finder key; drop on a task Stop, no drop on a part Skip.
3. **WP-FC2 (implementer): UI.** TimeLimitDialog.tsx, CommandProposal.tsx, data.ts, model.ts, LogTab.tsx, PlanTab.tsx, web tests, one e2e test in task-setup.e2e.ts, scripts/screenshots.ts. Skills `shadcn`, `vercel-react-best-practices`.
4. **WP-FC3 (implementer): Settings move.** Settings.tsx, allow.ts, capabilities.ts, m1.e2e.ts.
5. **WP-FC4 (implementer): docs.** docs/guide/tasks-reference.md, getting-started.md, CHANGELOG.md, CLAUDE.md status, settings-redesign.md note, docs/smoke-task.md Gate U-FC (a real CLI finds "unittests" in task A), `bun run screenshots`.

## 5. Acceptance criteria

- AC-FC1: In task A, Find, Approve, then "Save the choices" adds "unittests" (kind test). The next check run runs it.
- AC-FC2: With the box ticked, the defaults gain it by R8.
- AC-FC3: A running finder changes no task, part, or step row, and no busy guard.
- AC-FC4: Each refusal follows the table.
- AC-FC5: A removal shows as a proposal and changes nothing before Approve. Approve removes it from the task only, and from the defaults only with the box. A refused change shows as a note.
- AC-FC6: The spec prompt is byte-equal.
- AC-FC7: Settings shows the Repositories group as Instructions, Commands, Clones. Both renamed strings name the new place.
- AC-FC8: The plan screen names each unticked saved command.

## 6. Open questions (recommended answer first)

1. Settings "Find the commands" with no task? No, not in this wave.
2. A free "Earlier commands, Add back" list in the dialog? No. The finder gets the same rows.
3. Snapshot: the fetched head of the target branch, or the plan base commit? The fetched head ("after I rebased on develop").
5. Removals: never, or a proposal that the user approves? User answer: a proposal that the user approves (section 2.4a).
4. Change `NO_COMMANDS_LINE`, although it is build-prompt text? Yes. It names a group that no longer holds the setting.

Risk: the finder reads the target branch, not the part. A command that only the part adds is not found. Cost is not measured; the pool and the turn cap bound it.
