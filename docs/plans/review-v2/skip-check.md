# Skip a check for one part (design, 2026-12-30)

Status: designed against 8e836e88 (the card of task-stops.md). The user approved the idea on 2026-12-30. SC-0 to SC-3 are built. It replaces item 4 of check-fix.md. The criteria C1 to C16 are AC-PRG350 to AC-PRG365 in spec.md. Section 13 lists where the build differs.

## 1. Summary

1. The card of a stop with red checks lists each red check with the button "Skip for this part".
2. The app still runs a skipped check. The same failure counts as skipped. A new failure stops the part again.
3. The app compares the error lines, as it already does with the checks on the part base. A check that passes ends its skip.
4. The skip shows in the Log, the part status, and the PR dialog, each with "Undo" where it can act. The part never opens its PR by itself.
5. No migration. The skip is a mark on the row of the red check, like the marks `rerun` and `redBefore` of today.

## 2. Facts

- `sameFailure` (loop.ts:638-644) compares argv, exit code, and error lines with the run on the part base. It treats an output without error lines as new.
- `greenOrFix` (loop.ts:3134) stops once when each failure is old (`red_before`). Its "Continue" starts fix runs. No click goes on without a fix.
- After a red build, the app does not run later tests and lints (checks.ts:410).
- The gate counts as done when its newest row is `ok` at this commit with these commands (loop.ts:2478). The PR grant and the text "checks green" follow from that row.
- Marks in `detail_json` count only after the last "Start this part again" (`MARK`, loop.ts:1232-1234).
- "Run the checks again" marks the row with `rerun`. Red checks then stop before any fix run (loop.ts:3152).
- `TaskDto` holds only the newest 50 steps (tasks.ts:794), so the page cannot find a skip by itself.

## 3. Decisions

- S1, meaning: a skip accepts one failure of one command in one part. It does not turn the command off.
- S2, still run: this is the only way to see that a later commit breaks another test. The cost is the time of the check.
- S3, same failure: the same argv, the same kind of end (exit code, time limit, or not started), and no new error line. A line that comes more often than before is new too. The stored comparison of today drops the count, so the skip needs its own.
- S4, no error line in the output: the app cannot compare. The skip then holds only until the next change: a Claude step, an update, or another content of the files, also by hand. The row says so.
- S5, time limit or command not started: the same end with no new error line is the same failure. The app still waits for the full time limit each time. The user can lower that limit.
- S6, end of a skip: Undo, a green run of that command, a changed command, "Start this part again", or a new failure.
- S7, after the click: with other red checks, the stop stays. After the last one, the checks run once more. The app uses the `rerun` mark, so another failure starts no fix run.
- S8, one click: no confirm, because Undo exists and nothing leaves the computer. The row shows the facts before the click.
- S9, skipped build: the tests after it still do not run, because old binaries could make them green. The row names them. They count as not run in each trace.
- S10, setup commands get no skip. Without setup, the folder is not ready.
- S11, Claude cannot skip: only the route writes the mark. No field of a Claude result maps to it, and a test proves this. Claude can still propose a command change, which waits for the approval of the user, as today.
- S12, the PR text does not name the skip (question 2). The failure is about this computer, and the server runs its own builds.

## 4. Effects

| Thing | Effect |
|---|---|
| Own review | Runs as today. It gets no check results today, so nothing changes. |
| Later fix runs | failure.md leaves the skipped failure out. When a skipped check has a new failure, failure.md names only the new lines. baseline.md names the skipped check and says "Do not change code for this failure." |
| Next parts | The skip does not go along (question 1). The next part finds the same failure on its base and stops once, with the same button. |
| Run the checks again | Runs every check. The same failure stays skipped, and a green check ends its skip. |
| Let Claude find a fix | Works on the red checks that are not skipped. After the last skip there is no stop, so there is no button. Undo brings it back. |
| Time limit | "Change the time limit" stays the main button. The skip stands in the row. |
| Red before the part | The row says so. This is the usual case for a skip. |
| Update from the base branch | Its checks use the skip too. A new failure stops the update, as today. |
| PR grant | A new guard after G17 holds the part while a skip counts. A PR needs a click. |
| Open the PR, push | Allowed by a click, as today. |
| Stop, Continue, Finish, Abandon, Reopen | The skip stays. |

## 5. The page

The list stands in the card between the detail line and the button row, for these stops: `red/checks`, `red/check_env`, `red/check_time`, `red/update`, `question/red_before`, and `question/no_change`.

| Place | Text |
|---|---|
| Row, red before | "Unit tests: exit 1. It failed in the same way before this part." Button: "Skip for this part" |
| Row, passed before | "Unit tests: exit 1. It passed before this part, so the change can be the cause." |
| Row, passed before, and an update came after | "Unit tests: exit 1. It passed before this part, so the change or the update of the branch can be the cause." |
| Row, other errors before | "Unit tests: exit 1. It also failed before this part, but with other errors." |
| Row, red before, and the app cannot compare the outputs | "Unit tests: exit 1. It also failed before this part." |
| Row, no base result | "Unit tests: exit 1. The app has no result from before this part." |
| Row, no error line | "The output has no error line, so the skip holds only until the next change." |
| Row, an output that the app kept only in part | "The app cannot compare its output, so the skip holds only until the next change." |
| Row, build | "Unit tests and Lint do not run after a red build." |
| Row, time limit | "The app still runs it each time, up to 30 minutes." |
| Row after the click | "Unit tests: skipped for this part." Button: "Undo" |
| Status after the last click | "Running the checks once more." |
| Part status | "Part 2 is ready: 5 tasks, 340 lines, checks green except Unit tests (skipped)." Button: "Undo" |
| PR dialog | "Skipped for this part: Unit tests." With a skipped build: "Did not run: Lint." |
| Log, command | "exit 1, skipped by you" |
| Log, note of the row | "You skipped Unit tests for this part." and "You ended the skip of Unit tests." |
| Log, green again | "Unit tests passed, so its skip ended." |
| Grant hold | "You skipped Unit tests in this part. Look at the change, then open the PR." |

The main button of each stop stays. The skip is never the main button. The name of the button includes the check for a screen reader.

## 6. States

The skip of one command in one part:

| State | Event | Guard | Next | Effect |
|---|---|---|---|---|
| Red, stop | Skip | Other red checks stay | Skipped, stop | The mark and the Log note. No run starts. |
| Red, stop | Skip | It is the last red check | Checks run | The mark, the note, and `rerun` in one transaction. The reason goes. |
| Skipped, stop | Undo | No run works | Red, stop | The mark goes |
| Checks run | Green | — | No skip | The note. The part goes on. |
| Checks run | The same failure | — | Skipped, goes on | The row is `ok`. Commit, then own review. |
| Checks run | A new failure, or another red check | — | Red, stop | `red/checks`, no fix run |
| Skipped, goes on | Later checks, the same failure | — | Skipped, goes on | No stop |
| Skipped, goes on | Later checks, green | — | No skip | A later failure stops again |
| Skipped, goes on | Later checks, a new failure | After a change by Claude | Red | The fix tries of today, then a stop |
| Skipped, goes on | Later checks, no error line | A step, an update, or a change by hand came after the click | Red | As above |
| Skipped, goes on | The command changed | — | No skip | The next red result stops |
| Skipped, goes on | Start this part again | — | No skip | Rows before the mark do not count |
| Skipped, goes on | Undo | The part is built, and no run works | Checks run | The mark goes. The checks run with `rerun`, and red stops the part. |
| Any | Skip or Undo | A run works | No change | 409 with the busy text of today |
| Any | Skip | The row is not the red row of this stop | No change | 409 with the current task |
| Red, stop | Two clicks on one Skip | The same version | One skip | The second gets 409 with the current task |
| Skipped, stop | Two clicks on one Undo | The same version | Red, stop | The second gets 409 |
| Red, stop | Skip in one tab, Continue in another | The same version | The first wins | The second gets 409 |
| Any | Restart before the click is stored | — | Red, stop | Nothing happened |
| Any | Restart after the click is stored | — | As stored | The marks are in the database. A check run that the restart cut follows the rule of today. |
| Merged, declined, or adopted part | Skip or Undo | — | No change | 409. The page shows no button. |

## 7. Storage and route

- `StepDetail.skips: string[]`, default empty: the IDs of the commands of this red row that the user skips.
- `StepCommand.userSkip: boolean`, default false: this red result counted as skipped.
- `StepCommand.before: "same" | "other" | "passed"`, absent without a skip: the comparison with the skipped failure. `StepCommand.base: "same" | "other" | "red" | "passed" | "none"`, absent on a green command and an old row: the comparison of a red command with its run on the part base, by the rule S3 to S5. `StepCommand.noCompare: "no_line" | "cut"`: the app cannot compare this output. The app writes them when the checks end.
- `StepDetail.content: { start, end }`: a hash of the files of the part before and after the commands, for S4. It is absent when no output of the row and no skip of the part needs it.
- New file src/server/tasks/skips.ts. `skipsOf(rows)` is pure: a mark sets the skip, and a later green or another argv ends it. `passes(result, skip, changed)` is the rule S3 to S5. `partSkips(db, part)` reads the rows from the first mark on.
- `runChecks` takes `passes`. Green then means that each command passed or is skipped. A test that did not run counts only when its red build is skipped.
- `TaskPartDto.skips?: { command, name, notRun: string[] }[]`. Absent: no skip.
- New route `POST /api/tasks/:id/parts/:part/skip-check` with `{ version, step, command, skip }`. `skip: false` is Undo, and it does not need `step`. It answers 202 with the task. It needs a row in the routes-grid test.
- A stop of a fix run names the fix row. The route finds the check row before it, as `repairOf` does (loop.ts:6358-6363).

## 8. Work packages

Start after TS-3 of task-stops.md, because TS-1 and TS-3 edit the same files.

| Package | Content | Files | Tests | Main risk | Tier |
|---|---|---|---|---|---|
| SC-0 | The shapes, and the exit "Skip for this part" in `REASON_EXITS` | src/shared/task.ts, src/shared/dto.ts, tests/tasks/reasons.test.ts | Old rows parse | None | implementer |
| SC-1 | Rule, gate, route, grant guard, and failure.md | server/tasks/skips.ts (new), checks.ts, loop.ts, tasks.ts, routes.ts, grant.ts; tests/tasks/skips.test.ts (new), checks, base-checks, grant-guards, and routes-grid tests | C1 to C13 | A new failure that looks old | implementer-high |
| SC-2 | List, Undo, and traces | web/tasks/SkipChecks.tsx (new), TaskView.tsx, model.ts, LogTab.tsx, OpenPrDialog.tsx, data.ts; tests/web/tasks-model.test.ts | C14 to C16 | Focus after the click | implementer |
| SC-3 | Spec, guide, changelog, smoke, E2E, screenshots | spec.md 6.7, 6.12, and 6.38, check-fix.md, docs/guide, docs/smoke-task.md, CHANGELOG.md, tests/e2e | One E2E: skip, go on, open the PR | None | implementer |

SC-1 and SC-2 share no file and can run in parallel after SC-0. Screenshots: task-repair, task-open-pr, and each image of a stop with red checks.

## 9. Acceptance criteria

1. C1. A skip of the only red check runs the checks once more. The same failure commits, and the own review starts. No fix run starts.
2. C2. With two red checks, one skip starts nothing. The second one starts the checks.
3. C3. After a skip, a change that adds an error line stops the part. Control mutation: remove the comparison, and this test turns red.
4. C4. The same error line one more time also stops the part.
5. C5. Fewer error lines with the same exit code stay skipped.
6. C6. An output without error lines stays skipped until the next Claude step, update, or change by hand. A commit and the files that the checks write do not end it.
7. C7. A command that passes ends its skip. The same failure after that stops the part.
8. C8. A time limit and a command that did not start follow S5.
9. C9. A skipped build leaves its tests as not run, and the part goes on.
10. C10. A changed command, "Start this part again", and Undo end the skip. Undo on a built part runs the checks and starts no fix run.
11. C11. A part with a skip opens no PR by the grant. After Undo and green checks, the grant goes on.
12. C12. A Claude result, a repair run, and a command proposal that contain `skips` or `userSkip` write no skip.
13. C13. Each row of section 6 has a test, with a restart between the click and the checks. The next part stops once for the same failure.
14. C14. Each of the six stops shows its red checks with the right row text. A stop of setup shows no skip.
15. C15. The part status, the PR dialog, and the Log name the skip, also when more than 50 steps came after it. No text says "checks green" alone.
16. C16. After a skip, the focus goes to Undo or to the status. The keyboard reaches each button.

## 10. Risks

- A new failing test can print exactly the error lines of the old one. The count of S3 finds most of these cases. The app cannot see a new failure that prints no error line in the kept output. The kept output is the last 64 KB and the first error lines. The builds on the server are the second guard.
- An error line with a changing value, such as a time or a port, looks new each time. The part then stops again. This is the safe side.
- A long check runs once more after the click. A record of the worktree could avoid this. It is not worth its size now.

## 11. Left out

A skip for all parts, a skip for the repository, a real "do not run", a skip of setup, a reason text, a confirm, and a skip of one test inside a command.

## 12. Decisions of 2026-12-30

1. A skip counts for one part only. Each later part stops once for the same failure, and one click answers it.
2. The PR text does not name the skipped check. The PR dialog shows it before the click.

## 13. Where the build differs

- `userSkip`, `before`, and `unsure` are absent when they are not used. `unsure` marks a check whose outputs the app cannot compare. `skipAt` holds the newest step at the click.
- A new failure does not erase the skip. When Claude fixed the new failure, the skipped one counts as skipped again.
- `base` never says "same" when the app cannot compare the outputs. It says "none" when another command or another app version ran the part base. The stop `question/red_before` keeps its own rule (`sameFailure`), so a row of that stop can say "but with other errors". A row from before `base` says nothing about the time before the part.
- A red check with an older skip says "This is not the failure that you skipped." or "The app cannot compare it with the failure that you skipped."
- The build row says "After a red build, the app does not run Unit tests and Lint.", so one name and several names read correctly.
- S4 compares the files with those of the checks that gave the failure, not with those of the click. A change between the failure and the click also ends the skip, because the user saw the failure of the files before it. The new red row then takes a new click. A file that git ignores does not count.
- The warnings of ESLint and a missed coverage threshold count as failure lines, because `--max-warnings` and the threshold make the check red. The warnings of a compiler do not count, because an incremental build prints other ones each time.
- The times in an output move the place where the app cuts it. The comparison leaves out the lines that the older output cannot show. A cut output still holds only until the next change.
- One rule on the page (`gateGreen` in src/web/tasks/model.ts) decides if a text calls the checks green. It needs the newest check row of the part that no undone update took back, with state ok, and each red command must have a skip that counts now. Else the text says nothing about the checks. Without any listed check row, the skips of the part give the text.
- After an update, a check that passed before the part says "It passed before this part, so the change or the update of the branch can be the cause."
- "Undo the update" does not bring back or take away a skip.
