# TB-5 step 1: reasons and wait routes mapped onto ASK_CAUSES and ASK_EFFECTS

Code base: worktree D:/dev/review-loop-tb5, branch tb5 at 8afa8b0. Design: docs/plans/task-builder-v2.md sections 7, 11.3, 11.6, 16 (TB-5 row, AC-TB12 to AC-TB15).

## 0. Verdict

- Stop after step 1. Rule 1 alone decides the stop.
- Rule 1: TB-5 as designed removes or changes user-visible behavior that later approved designs added. See section 4 (C1, C2, C3, C5): fix-setup-checks.md WP-FS4 and WP-FS5 (2026-12-06, 2026-12-07) and the section 8 note of 2026-12-11.
- Rule 2 (size) is likely but not proven by a line count. See section 6 for the counted terms.
- Section 7 gives a smaller cut that conflicts with no later design.
- Mapping method: grep and file reads. CodeGraph ran once, and the context tool cut its output.

## 1. Where a reason lives today

| Place | Writer | Reader | Note |
|---|---|---|---|
| task.blocked_json | setBlocked (tasks.ts:920, 25 calls), holdBlocked (tasks.ts:1500, 9 calls), loop block/reason/setReason (loop.ts:1092-1113, 3472; 30 block, about 21 reason, 5 setReason calls), patch({blocked_json}) (18 sites), stopForRun (tasks.ts:1000), armTask SQL (tasks.ts:895) | blockedOf (loop.ts:1078, tasks.ts:1252), taskDto, rowDto, SQL.running (tasks.ts:233), notify waitOf (notify.ts:49), task-status NEEDS/CAUSE_NEEDS (task-status.ts:58, 88), web model.ts (15 reason reads) | The first reason. part-session.md 9.4 rule 1 |
| task_part.blocked_json | WAIT.set, WAIT.clear, clearWaits, armParts (tasks.ts:886-898), holdBlocked | WAIT.first, WAIT.count, partDto.blocked (tasks.ts:1702), held checks | Queue of spec.md 6.25 (048). held lives only here |
| task_step.detail_json `instruct.blockedBefore` | instruct (loop.ts:4914), comments (:4952), ci (:4991) | restore (loop.ts:4019-4031), endFollow (:3647), followRun (:3029) | A follow-up clears the reason and puts it back after the run |
| task_step.detail_json `repair.before`, `repair.set` | repairOf (loop.ts:4096), repairRun (:3070) | commands (loop.ts:4760): all Discard puts `repair.before` back | fix-setup-checks.md 5.2, 6.4 |

- Migrations are SQL text only (db.ts:162-170). No migration runs TypeScript.
- Old rows can have no cause. part-session.md 9.4 rule 4 describes a TypeScript derivation of the cause in taskDto, but the code has none: rowDto parses only (tasks.ts:1077), and the web keys a cause-less reason by its kind (web model.ts:356). The interview question (tasks.ts:2042) and several error reasons are written with no cause today.

## 2. Reason keys mapped onto the causes of section 7.2

Exits: CONTINUE = POST /resume; AGAIN = POST /parts/:part/restart; SEE_WHY = GET (link); STOP = POST /stop; LEAVE = POST /resume {option: leave}; REPAIR = POST /resume {option: repair, part}.

| Key today | Setter | Exits today | 7.2 cause | Effects that the cause needs | Gap or conflict |
|---|---|---|---|---|---|
| question/claude (Claude question) | loop.ts:1792 | POST /answers (one submit answers every open loop question); "Use the recommended answers"; STOP | decision | answer, use_recommended | /asks/:ask takes one ask. The batch submit of spec.md 6.25.4 goes |
| question/claude (push-back) | loop.ts:2607 | POST /answers with a choice (PUSHBACK_FIRST: no recommended) | decision | answer (choice only) | The primary of decision is "the recommended option". A push-back has none (pushback.md, AC-B362) |
| question (interview, no cause) | tasks.ts:2042, :3306 | POST /answers -> tasks.answers -> ANSWERED | decision | answer, use_recommended | Text questions need `text`. OK |
| question/red_before | loop.ts:2165 | primary REPAIR; CONTINUE, SEE_WHY, STOP, LEAVE | check_base | go_on_without (new), repair, fix_it_too (new) | C2: the primary changes from REPAIR to "Go on without it", which has no code |
| question/no_change | loop.ts:2203 | CONTINUE, AGAIN, SEE_WHY, STOP, LEAVE | check_red | more_tries, tell_claude, restart_part | LEAVE goes (ready only) |
| question/task_done (legacy) | no setter | CONTINUE, STOP | cut (legacy) | continue | Continue clears it |
| question/paused (legacy, soft) | no setter since PS5-S2 | CONTINUE builds with no reset (loop.ts:4582) | none | continue_no_reset | Not in 7.2. A stored row needs a rule |
| red/checks | loop.ts:2174 | CONTINUE, REPAIR, AGAIN, SEE_WHY, STOP, LEAVE | check_red | more_tries, tell_claude, restart_part | C1: "Let Claude find a fix" goes |
| red/check_env | loop.ts:2136, :2193, :3114 | "Run the checks again" (CONTINUE), REPAIR, SEE_WHY, STOP, LEAVE | check_env | continue, repair, drop_check (new), run_on_host (new, needs TB-11), edit_command (link), time_limit (link) | Two new effects with no code; one needs a package that is not built |
| red/setup | loop.ts:2855, :3108 | CONTINUE (setup runs again), "Run setup again" (option setup + part), REPAIR, SEE_WHY, STOP | setup | setup_again, repair, time_limit (link), edit_commands (link) | OK |
| red/setup_time | loop.ts:2848 | primary "Change the time limit" (PUT task-settings); CONTINUE, REPAIR, SEE_WHY, STOP | setup | as red/setup | The primary changes to "Run setup again" (part-session.md 9.4 row, fix-setup-checks.md:22) |
| red/update | loop.ts:3813 | CONTINUE, "Undo the update" (POST /parts/:part/update/undo), SEE_WHY, "Tell Claude" (POST /instructions), LEAVE | update | continue, undo_update, tell_claude | LEAVE goes |
| blocker | loop.ts:2483 | CONTINUE, "Go on without these fixes" (option without), SEE_WHY, STOP, LEAVE | review | one_more_round (= continue), without_fixes | OK |
| spec_change | loop.ts:1760 | POST /spec-change/:step {accept} | plan_change | accept_change, reject_change | OK |
| allow | loop.ts:1616 | POST /allow {step, decisions per pattern: once, repo, refuse; shellWarning} | allow | allow_once, allow_repo, refuse | C3: one ask holds several patterns, each with its own choice, plus the shell warning confirm (400 SHELL_WARNING_FIRST) |
| command | loop.ts:3104 | POST /commands/:step {decisions per change: approve, discard} | command_change | approve_command, discard_command | C3: per-change choices in one transaction; all Discard puts `repair.before` back (FS5) |
| denied_path/path, denied_path/git_state | implement.ts:2046 | CONTINUE (fresh session run), SEE_WHY, STOP, LEAVE | unsafe | continue, restart_part | LEAVE goes. Continue here is a fresh run |
| denied_path/commit | loop.ts:2012, :2266 (SP-2 plan edit refusals: PLAN_PARTS, deleted plan file, parse error) | CONTINUE (the gate runs again), SEE_WHY, STOP | unsafe | continue, restart_part | Continue differs from path. "Start this part again" on the plan part restarts the spec part (SP-2) |
| preflight | preflight.ts:41; pr.ts:524, :750 | "Try again" (CONTINUE), "Pick a base branch" (PUT /base), STOP | base | continue, pick_base (input) | OK |
| update | loop.ts:3997; tasks.ts:453 (recover) | CONTINUE (update again), "Go to the PR", "Show the diff", LEAVE | update | continue, undo_update, tell_claude | LEAVE and the two links go |
| error (no cause, step or null) | implement.ts:1769, :1792, :2074; loop.ts:1258, :1614 (TOO_MANY_ASKS) | CONTINUE, STOP | app_error or cut | continue | Cause-less. The cause comes from a TypeScript derivation |
| error (no cause) via stopForRun | tasks.ts:1004 (state goes to stopped) | /resume -> tasks.resume or loop.resume (RESUME) | stopped (TB-6, D8) | continue | Needs RESUME, which stays until TB-6 (C5) |
| error with part, no cause (lower PR changes another repository) | loop.ts:2733 | "Wait for the merge" (POST /parts/:part/wait-merge), STOP | base | wait_merge | The key error/lower_repo never matches: no setter writes cause lower_repo |
| error/run | loop.ts:1625, :2448 | CONTINUE, AGAIN, SEE_WHY, STOP, LEAVE | cut | continue, restart_part | LEAVE goes |
| error/app | loop.ts:1864, :1988, :3223, :3243 (SP-2 specEmpty with part) | CONTINUE, STOP | app_error | try_again | G9: specEmpty says "Build without a spec PR, or stop the task". That button comes from the plan part row (web model.ts:2058-2060, skip or drop), which TB-5 keeps. The title "The app hit an error" does not fit it |
| error/restart | tasks.ts:454, :460 (recover) | CONTINUE, AGAIN, STOP, LEAVE | restart | continue, restart_part | LEAVE goes |
| error/lower_repo | no setter | wait-merge, STOP | base | wait_merge | Dead key |
| budget/time (legacy) | no setter | CONTINUE clears | cut (legacy) | continue | none |
| budget/cost | implement.ts:1743 | CONTINUE answers 409 while over (Q-SM5); STOP. No route changes the cost limit | cost | raise_cost_limit (new) | New effect and a new route |
| size/budget (legacy) | no setter | CONTINUE clears | cut (legacy) | continue | none |
| size/large_repos | loop.ts:1995 (unreachable, G13) | STOP only | none | none | Not in 7.2 |
| push (legacy) | no setter | CONTINUE clears | cut (legacy) | continue | none |
| slot (soft) | loop.ts:1294 | the app when the slot frees; STOP; /resume answers 409 | none (derived status R4) | none | slot blocks free() and waitSlot today. Its removal changes the scheduler wait, not only a reader |
| usage, armed false | loop.ts:1633-1641 | CONTINUE: before resumeAt it arms every usage reason; after it the cut run runs again | usage | arm, resume_now (new) | "Resume now" does not exist. Today Continue before the reset arms |
| usage, armed true | same | the timer (RESUME_DUE); "Cancel the resume" (option disarm); STOP | usage | disarm | 7.2 drops "Cancel the resume" (built 3534a18, 2026-11-13) |
| held | loop.ts:4387 (POST /parts/:part/hold) | "Continue" (resume {part}), "Skip this part" (POST /parts/:part/skip), AGAIN | held | resume_part, skip_part, restart_part | held must never become the first ask (part-session.md 9.4 rule 6) |
| stuck/stall, loop, turns, time | loop.ts:1623, :1738 | CONTINUE, AGAIN, STOP, LEAVE | cut | continue, restart_part | LEAVE goes |
| unfinished | loop.ts:2886 | CONTINUE, AGAIN, STOP, LEAVE | cut | continue, restart_part | LEAVE goes |
| unfinished (blocking outside, TB-2) | loop.ts:1776 | CONTINUE after the user does the checklist item | outside | move_to_checklist, tell_claude, drop_task (new) | The app has already moved the item (D10). "Drop the task" has no code |
| stopped state (no reason) | POST /stop (loop.ts:4522 clears the reason) | /resume (RESUME) | stopped | continue | TB-6 content (D8, AC-TB18) |
| declined part state (no reason) | sync | "Drop this part" (POST /parts/:part/drop) | declined | reopen_pr (new), drop_part | "Open the PR again" has no route (web model.ts:2045-2046). TB-6 content |

Count: 37 REASON_EXITS keys (shared/task.ts:537-610, counted), plus 6 cause-less or state-only waits, fold into 21 causes. Inside `cut` and `unsafe`, Continue does different things per old key. The ask payload must keep the old kind and cause, or the effects must prove the same behavior.

## 3. Routes that answer a wait, mapped onto ASK_EFFECTS

| Route | What it answers today | Effect | Design fate |
|---|---|---|---|
| POST /tasks/:id/answers | interview and loop questions, batch, recommended:true | answer, use_recommended | removed by TB-5 (7.2) |
| POST /tasks/:id/resume, no option | Continue rule per kind and cause; usage arm; stopped RESUME; legacy paused | continue, arm, more_tries, one_more_round, try_again | removed by TB-5 |
| /resume {option: leave} | ready: puts blockedBefore back | leave | removed; no 7.2 option (TB-6 removes ready) |
| /resume {option: disarm} | cancels the armed usage resume | disarm | removed; no 7.2 option |
| /resume {option: without} | blocker: skipFix of the must-fix points | without_fixes | kept as an effect |
| /resume {option: setup, part} | deletes the setup mark, then Continue | setup_again | kept |
| /resume {option: repair, part} | starts the read-only repair run (FS4) | repair | kept on setup, check_env, check_base; dropped on check_red (C1) |
| /resume {part} | ends the hold of a part | resume_part | kept |
| POST /tasks/:id/spec-change/:step | accept or reject | accept_change, reject_change | removed by TB-5 |
| POST /tasks/:id/allow | per pattern: once, repo, refuse; shellWarning | allow_once, allow_repo, refuse | removed by TB-5; shape does not fit (C3) |
| POST /tasks/:id/commands/:step | per change: approve, discard; atomic | approve_command, discard_command | not named in 7.2's removal list; shape does not fit (C3) |
| POST /tasks/:id/stop | Stop | none (header) | stays until TB-6 |
| POST /tasks/:id/close, /reopen | end, and undo the end (keeps the reason, tasks.ts:3334) | none | stays until TB-6; a constraint for asks (G10) |
| POST /parts/:part/restart | Start this part again (clears the part reasons) | restart_part | link to the existing route, or an effect |
| POST /parts/:part/skip, /drop | Skip this part; Build without a spec PR (SP-3) | skip_part, drop_part | as above |
| POST /parts/:part/hold | raises held | RAISE held | stays |
| POST /parts/:part/wait-merge | answers the lower-PR wait | wait_merge | stays or effect |
| POST /parts/:part/start | Start now / Start without approval (SP-3) | none (no reason) | stays |
| PUT /tasks/:id/base | Pick a base branch | pick_base | stays (needs a branch input) |
| POST /parts/:part/update, /update/undo | Try the update again, Undo the update | continue, undo_update | stays |
| POST /tasks/:id/instructions | Tell Claude: clears the reason, keeps blockedBefore, puts it back after | tell_claude | needs a re-RAISE after the run (G2) |
| POST /parts/:part/comments, /parts/:part/ci (PS7a) | same blockedBefore rule | none (follow-ups) | needs a re-RAISE after the run (G2) |
| POST /tasks/:id/limit | Change the limit; keeps every reason | none | stays |
| PUT /repos/:project/:repo/task-settings | Change the time limit, Edit the commands | time_limit, edit_commands (links) | stays |
| POST /tasks/:id/external/:item | checklist tick; the blocking outside reason waits for Continue | none | stays |
| POST /tasks/:id/plan-again | RESUME with open questions in interview (tasks.ts:3296-3306) | none | needs RESUME (C5) |
| POST /parts/:part/prs, /parts/:part/move, /tasks/:id/repos/:taskRepo | open PRs, move, Add or Skip a proposed repository | none | answer no reason (checked: routes.ts:413, :434, :533; repoChoice writes no reason) |

Checked and closed: PS9 plan levels (edac50a) and the plan check run (bd2a6b1, plan-check.ts) write no reason and add no wait route. pr.ts:851 only clears a reason after a PR open.

New effects with no code today: go_on_without (check_base), fix_it_too (check_base), more_tries (check_red, if not Continue), drop_check (check_env), run_on_host (check_env, needs TB-11), raise_cost_limit (cost), resume_now (usage), drop_task (outside), reopen_pr (declined, no Bitbucket route), plus the assumption effects confirm and override.

## 4. Conflicts with later approved designs (they block the build)

- C1. red/checks loses "Let Claude find a fix". fix-setup-checks.md:221 and :395 (WP-FS4, built 3d6ca06, 2026-12-06) put the button on red/checks. Its note to this design (fix-setup-checks.md:481) added it only to setup, check_env, and check_base. The 7.2 row check_red has no such option.
- C2. question/red_before changes its primary. fix-setup-checks.md:223 makes "Let Claude find a fix" the main button and moves Continue to More. 7.2 check_base makes "Go on without it" the primary. That effect does not exist today.
- C3. Command changes cannot be answered per change through `POST /asks/:ask {version, option, text?}`. /commands/:step (WP-FS5, built c6b138c, 2026-12-07) takes one choice per change, applies all in one transaction, and puts `repair.before` back on all Discard (fix-setup-checks.md:237, :410). The same shape problem, from earlier designs: /allow takes one choice per pattern and the shell warning confirm (spec.md 6.21); /answers submits every open question at once (queued-reasons.md, spec.md 6.25.4) and refuses a push-back with no choice (pushback.md).
- C5. /resume goes before the stopped state goes. The section 8 note (2026-12-11) keeps STOP, RESUME, and CLOSE until TB-6. AC-TB18 (Stop as an ask) is TB-6. tasks.resume, stopForRun (tasks.ts:1000-1005), and plan-again (tasks.ts:3296-3306) still need RESUME. Without /resume, a stored stopped task has no way back, unless TB-5 also builds the `stopped` ask of TB-6.

Not from a later design, but user-visible and absent from 7.2: "Cancel the resume" (disarm) and "Leave it (ready only)" (both 3534a18, 2026-11-13); the primary "Change the time limit" of red/setup_time; "Go to the PR" and "Show the diff" of update.

## 5. Design gaps (decisions for the user)

- G1. 37 keys and 6 cause-less waits fold into 21 causes. Continue differs inside `cut` (error/run resumes or runs fresh; stuck/turns gives one more run; unfinished resumes with "Go on with the open tasks") and inside `unsafe` (path runs a fresh session; commit runs the gate again). Keep the old kind and cause in payload_json, or prove each effect the same.
- G2. 11.3 makes answered and withdrawn final. leave, all Discard of FS5, a Stop of a follow-up, and the end of instruct, comments, ci (PS7a, feadba8), and update all put an old reason back (blockedBefore since 3534a18, 2026-11-13; loop.ts:4019-4031, :3647). That needs a re-RAISE row (a new ask, or WITHDRAW with a restore event), and no second notification (notify.ts movedUp, spec.md 6.25.7).
- G3. held must never become the task's first ask. The 6.25 queue order (the next reason by part ord after a clear, WAIT.first) must hold for asks.
- G4. `state NOT NULL DEFAULT 'open'` marks every stored answered question as open. The migration must set answered where answered_at is set. Unanswered questions of closed or done tasks need a rule (withdrawn, or open for Reopen).
- G5. Cause-less reasons (old and current) need a cause in the ask row. part-session.md 9.4 rule 4 promised a TypeScript derivation that the code does not have (section 1). Migrations are SQL only (db.ts:162-170). The SQL can map by kind, step, and part (for example error with part and no step is the lower-PR wait), or the app converts at read time.
- G6. 11.6 (TB-6) already lists "blocked_json of task and part -> one ask row each". TB-5 says "blocked_json readers become ask queries". The two packages would convert the same rows twice.
- G7. Reasons stored in task_step.detail_json (blockedBefore, repair.before, repair.set) also need the new form, or a converter on restore.
- G8. "Stop and Abandon live in the task header" (7.2) and the fixed titles (7.4) change web text. TB-7W owns the web. The TB-5 row names no web file, but removing four routes forces data.ts and model.ts changes and the 6 task e2e files that click reason buttons.
- G9. SP-2 (76d60c3, 2026-12-11) raises error/app with "Build without a spec PR, or stop the task" (loop.ts:383, :3243), and denied_path/commit for plan edit refusals (loop.ts:2262-2266). The button comes from the plan part row, so it stays. But 7.2 titles them "The app hit an error" and "The app undid a change that it does not allow", and unsafe offers "Start this part again" for the plan part. Keep the old kind and cause, or add plan-part rows to 7.2.
- G10. Reopen (146b450, 2026-12-11) keeps the reason across a Close (tasks.ts:3334). Close is not Abandon until TB-6, so TB-5 must not withdraw asks on a Close. TB-6 must decide what Reopen gives back after FINISH or ABANDON withdraw the asks.

## 6. Size

All counts are grep counts, so they are upper bounds.

- Designed: the TB-5 row names 7 source files (migration, shared/task.ts, loop.ts, tasks.ts, routes.ts, implement.ts, catalog.ts) and 1 new test file.
- Counted for the design as written:
  - Source files: about 13 task files hold reason references (loop.ts 82, tasks.ts 64, web model.ts 23, implement.ts 7, shared/task.ts 6, notify.ts 6, TaskView.tsx 5, task-status.ts 4, dto.ts 4, preflight.ts 4, pr.ts 4, gates.ts 1, web data.ts for the four routes). By source files alone that is under twice the row.
  - Writers: setBlocked 25 calls, holdBlocked 9, block 30, reason up to 21 (some in publish/outbox.ts), setReason 5, `blocked_json:` up to 18 (some are type fields), and the SQL writers armTask, armParts, clearWaits, WAIT.set, WAIT.clear.
  - Stored reasons in step detail: blockedBefore (11 refs), repair.before and repair.set.
  - Effects with no code today: about 10 (section 3). run_on_host needs TB-11, and reopen_pr needs a Bitbucket route.
  - Tests: 1 designed test file against about 30 touched files: 103 `.resume(` calls in 12 files, 140 `blocked_json` refs in 28 files, up to 280 `.blocked` refs in 30 files (not limited to task tests), 49 route refs in 15 files. 6 task e2e files click reason buttons (task-notify, task-session, task-setup, task-shell, task-small, task-subtasks). Web files are outside the row.
- Result: rule 2 is likely but not proven, because no line count backs it. Rule 1 alone decides the stop.

## 7. Recommended smaller cut (TB-5a)

Scope: Claude's decisions only. App reasons stay in blocked_json. No route goes away.

- Migration 064_task_question_ask.sql: ALTER task_question ADD `cause TEXT`, `state TEXT NOT NULL DEFAULT 'open' CHECK (...)`, `part INTEGER`, `blocking INTEGER NOT NULL DEFAULT 1`, `payload_json TEXT`. Backfill: state answered where answered_at is set. Unanswered rows keep open (G4 decision). A test opens a DB at user_version 63 with a stored question reason and checks that it still shows and resolves through /answers.
- shared/task.ts: `asks` and `assumptions` in the interview, spec, and implement results. The old `question` and `questions` map to blocking decision asks, so the fake CLI fixtures keep working.
- Assumptions: a non-blocking ask becomes a row in state assumed. A new route POST /tasks/:id/asks/:ask {version, option} confirms it (answered) or overrides it (overridden, one instruct run with the picked option, through loop.instruct). Ask machine rows: ASSUME, CONFIRM, OVERRIDE, WITHDRAW (part or task abandoned), with a table test.
- Answers per Jira key (7.5, AC-TB13): answers.md gets "Earlier answers for <KEY>" from answered and overridden rows of every task with the same project, repository, and key. Control mutation: the query by task ID.
- Decide-yourself lines in implement.ts and catalog.ts (7.3); interview and spec rules get "Do not ask what answers.md answers."
- Optional, a user decision: AC-TB12 as a pure catalog. ASK_CAUSES with one title and one primary per cause, and a pure map from each REASON_EXITS key to one cause, with a test that every key maps. No storage or UI change. Nothing uses it until TB-6, and it waits for the answers to C1 and C2.
- Move to TB-6 (it already rebuilds task and task_part and holds the 11.6 row): the move of blocked_json to ask rows, the app causes, the re-RAISE rule (G2), and the removal of /resume, /allow, /spec-change/:step, and /commands/:step (AC-TB15). Move titles and cards to TB-7W.
- Coverage: AC-TB13 and AC-TB14 met. AC-TB12 met only as the optional catalog. AC-TB15 not met; TB-6 takes it.
- Expected size: close to the designed row (migration, shared/task.ts, loop.ts, tasks.ts, routes.ts, implement.ts, catalog.ts, dto.ts, plus tests/tasks/asks.test.ts and a storage migration test). Not counted.

## 8. Not checked

- The web Questions form and the assumption "Change" card: TB-5a adds no UI, so an assumption shows only through the DTO until TB-7W.
- Whether the fake CLI needs new result fixtures for asks and assumptions (design 17 item 3).
