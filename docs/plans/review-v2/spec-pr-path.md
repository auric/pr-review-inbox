# Spec PR path beside self-approved plans

Status: design of 2026-12-11 against main 720f8c7. Approved by the user on 2026-12-11 (section 10). SP-D to SP-3 are built. SP-4 to SP-6 (section 5) follow the user answers of 2026-12-12 and are built. Gate US-P is open. It keeps the spec PR of part 6 (WP-B6 to WP-B9) as an opt-in plan review beside the built self-approved plans (self-approved-plans.md, SA-D to SA-3). The user chose "Keep the spec PR path" on 2026-12-11.

## Summary

- Verdict: keep the spec PR as a plan review choice for medium and large tasks. Build it as a spec part on the part engine, as task-builder-v2.md section 8 designs (decision D2 of 2026-11-19).
- Conflict to resolve: the tasks.md WP-B8 note, `RESERVED` (machine.ts:337-341), and spec.md 6.2, 6.12 and 6.35 still describe task-level spec states (spec_pr_open, spec_approved). This design removes them. Q1 asks for confirmation.
- Machines: the part machine and the phase machine do not change. The task machine adds no state and no event. It loses two states and three events that never had a sender. APPROVE always goes to implementing.
- Build: the approval writes a spec part (ord 0, branch `<prefix><KEY>-spec`) under the code parts. The scheduler, the part gate, the push guard, the move, and the three-step merge of spec.md 6.20 apply unchanged.
- Departures from approved decisions: Q1 (states), Q2 (two clicks, not AC-TB20), Q3 (automatic start, not "Start building"), Q9 (order, not "TB-8 after Gate U2").
- Order: three packages, after PS7a and PS9 land on main.

## 1. What WP-B6 to WP-B9 add

| Package | Planned scope | State now | Kept here |
|---|---|---|---|
| WP-B6 | Spec branch, plan commit, push, PR, follow. Spec gate. Code PRs stack on the spec branch. Fix on task branches. Build stats of task PR heads. | Build stats: built (ci-builds.md Layer A, pr_build). Fix on task branches: dropped (task-builder-v2.md section 12; the PS6 comment flow covers it). The rest: not built. OPEN_SPEC_PR has no sender (machine.ts:337-341). | Spec part, spec gate, stack on the spec branch, plan edits from comments |
| WP-B7 | Medium UI: Spec PR tab, spec rows, Apply dialog task mode, e2e | Not built. Apply task mode dropped. | Medium radio, spec part row and primaries, e2e |
| WP-B8 | Large wiring: stack engine, max open, retarget, three-step merge, replan after merges, spec PR radio, OPEN_SPEC_PR sender, part 1 on the spec branch | Engine built (WP-ST3 to WP-ST5, SA-2). Replan dropped (task-builder-v2.md section 8). | The spec branch of a large plan |
| WP-B9 | Large UI: parts list, ForceDialog | Built by SA-3 | The spec part row only |

What the spec path adds over a self-approved plan:

1. Colleagues approve the plan in Bitbucket before Claude writes code.
2. No build run starts before that approval. A rejected plan costs no build run.
3. The full plan merges into the target as its own reviewed PR. A self plan never commits the full plan (SA D3).
4. Comments on the plan go to a plan-edit run that changes only files in the spec folder.
5. Medium gets the choice too (task-builder-v2.md D2).
6. The "spec approved" notification (BRIEF.md:509) gets a sender.

Everything else reuses the self-approved stack engine.

## 2. Who chooses, and the default

| Task | Choice | Self | Spec PR |
|---|---|---|---|
| small | none | 1 PR | not offered: the plan is in the one PR |
| medium | radios on the plan screen | 1 PR (SA-1) | spec PR, then 1 code PR on the spec branch |
| large | radios on the plan screen | stacked part PRs (SA-2) | spec PR, then stacked part PRs, part 1 on the spec branch |
| with sub-tasks | none (400, as today) | one PR per sub-task | not offered |

- The user chooses on the plan screen at the approval. The Build form is too early, because the plan and the size do not exist yet. There is no repository rule in this version (Q4).
- Radio default: the stored planReview, else "self" (SA D2).
- API default without `review`: large gives "spec-pr" (unchanged, SA section 3.2). Medium gives "self" (unchanged since SA-1).
- POST /plan stores planReview for medium and large. Review with small gives 400: "Only a medium or large plan takes a plan review choice."
- Large with spec-pr keeps the one-repository rule (largeRepoProblem, plan.ts:51-60; design.md Q51). Medium with spec-pr keeps several repositories (WP-B6), see Q6.

## 3. State machines

### 3.1 Track

- Chosen: the spec PR is a task_part row with kind spec. The task stays in implementing while colleagues review. Code parts wait in the scheduler for the spec part gate.
- Rejected: the task states spec_pr_open and spec_approved. The part engine runs only for a task in implementing (startPart, loop.ts:2514; startable, gates.ts:106-110). Follow-ups, the move, and the update from a lower branch would need a second engine. The task state would also copy the spec part state (part-session.md 9.2, R1 and R4).

### 3.2 Task machine

Context after the change: `{ size, stoppedFrom, openChecklist?, closedFrom? }`. Guards: `sized` (size is not null), `stoppedFrom`, `closedFrom`, `checklistDone` (now `nothingLeft`, add-repo.md section 4.5). These go: the context facts `gate` and `selfReview`, and the guards `noSpecPr`, `specPr`, and `gate`. RESUMABLE becomes interview, spec_draft, implementing, ready. CLOSABLE becomes ready, stopped. RESERVED keeps FAIL only.

Delta against self-approved-plans.md section 4.2:

| State | Event | Guard | Target | Sender | Change |
|---|---|---|---|---|---|
| spec_draft | APPROVE | sized | implementing | route plan | CHANGED: one row replaces noSpecPr (to implementing) and specPr (to spec_draft) |
| spec_draft | OPEN_SPEC_PR | specPr | spec_pr_open | none (reserved) | REMOVED |
| spec_pr_open | SPEC_GATE_PASSED, OVERRIDE, CLOSE, STOP, FAIL | as before | as before | no edge reaches the state | REMOVED with the state |
| spec_approved | START_BUILDING, STOP, FAIL | none | as before | no edge reaches the state | REMOVED with the state |
| stopped | RESUME | stoppedFrom spec_pr_open or spec_approved | that state | none | REMOVED |
| done | REOPEN | closedFrom spec_pr_open | spec_pr_open | none | REMOVED |
| implementing | PART_READY | none | implementing | loop runPart | The sender also runs for the spec part |

Full table after the change:

| State | Event | Guard | Target | Sender | Side effects |
|---|---|---|---|---|---|
| (none) | BUILD | none | interview | route POST /tasks (initialTransition) | interview run |
| interview | ASKED | none | interview | tasks | question reason |
| interview | ANSWERED | none | spec_draft | route answers; tasks | spec run |
| interview | STOP | none | stopped | route stop; tasks | part-session.md 9.3.1 |
| interview | FAIL | none | failed | reserved | none |
| spec_draft | APPROVE | sized | implementing | route plan | One transaction: repository row, settings (planReview, maxOpen), size, docs approved, APPROVE, external rows, part rows (section 4.1). After the commit: loop.build |
| spec_draft | STOP | none | stopped | route stop | as 9.3.1 |
| spec_draft | FAIL | none | failed | reserved | none |
| implementing | PART_READY | none | implementing | loop runPart after REVIEWED | base check |
| implementing | LAST_PR_OPEN | none | ready | sync, route drop, approval with tracked PRs | clear waiting part rows |
| implementing | STOP | none | stopped | route stop | as 9.3.1 |
| implementing | FAIL | none | failed | reserved | none |
| ready | ALL_MERGED | nothingLeft | done | sync, route drop | delete transcripts; end CI mode |
| ready | CLOSE | none | done | route close | closed_from ready |
| ready | START_BUILDING | none | implementing | tasks.ts:2951 (a part added to the plan) | loop.build |
| ready | STOP | none | stopped | route stop | as 9.3.1 |
| ready | FAIL | none | failed | reserved | none |
| stopped | RESUME | stoppedFrom X, X in interview, spec_draft, implementing, ready | X | route resume | Continue rule, then GO per building part |
| stopped | CLOSE | none | done | route close | closed_from stopped |
| stopped | FAIL | none | failed | reserved | none |
| done | CLOSE | none | done | route close | closed_at only |
| done | REOPEN | closedFrom X, X in ready, stopped | X | route reopen | as spec.md 6.35 |
| failed | none | none | final | none | none |

- The machine refuses every other pair and writes nothing.
- A task that waits for its spec PR is in implementing. implementing takes no CLOSE, as for a self stack today (Q8).
- TASK_STATES loses spec_pr_open and spec_approved, because the machine test compares the two lists (machine.test.ts:243). The CHECK lists of 033_task.sql:13 and 063_task_closed_from.sql:3 keep the values. No migration is needed, because no row can hold them (invariant 2).

### 3.3 Part machine

No change (machine.ts:129-158). The spec part takes the normal path:

| State | Event | Guard | Target | Sender for a spec part |
|---|---|---|---|---|
| planned | START | none | implementing | startPart: the scheduler picks the spec part first after the approval |
| planned | ABANDON | none | abandoned | route drop ("Build without a spec PR") |
| planned | ADOPT_OPEN, ADOPT_MERGED | none | pr_open, merged | never: a spec part has no found PR |
| implementing | REVIEWED | none | self_reviewed | runPart, after the plan commit; phases() ends at once (section 3.4) |
| implementing | RESTART | unpushed | implementing | route restart; the plan files are written again |
| implementing | ABANDON | none | abandoned | route skip ("Build without a spec PR") |
| self_reviewed | PR_OPENED | none | pr_open | PR route, on the user's click "Open the spec PR" |
| self_reviewed | RESTART | unpushed | implementing | route restart |
| self_reviewed | ABANDON | none | abandoned | route skip ("Build without a spec PR") |
| pr_open | CHANGES_REQUESTED | none | changes_requested | sync: a NEEDS_WORK reviewer |
| pr_open, changes_requested | GATE_PASSED | gate | approved | sync: the spec gate passes (section 3.5) |
| pr_open, changes_requested, approved | MERGED, DECLINED | none | merged, declined | sync |
| changes_requested, approved | GATE_FAILED | none | pr_open | sync |
| approved | CHANGES_REQUESTED | none | changes_requested | sync |
| declined | REOPENED | none | pr_open | "Open the PR again" |
| declined | ABANDON | none | abandoned | route drop ("Build without a spec PR") |
| merged, abandoned | none | none | final | none |

- An open spec PR (pr_open, changes_requested, approved) takes no ABANDON. The user has three ways out. "Start without approval" builds on the spec branch. A decline in Bitbucket, then Drop, builds without the plan review. Stop, then Close, ends the task.
- task-builder-v2.md section 11.2 has the row `planned PR_OPENED [spec] pr_open`. This design does not need it. TB-6 drops that row and the `spec` guard.

Effect of the spec part state on code part 1 (start stack, after the spec part; startOf, schedule.ts:31-39):

| Spec part | Code part 1 |
|---|---|
| planned, implementing, self_reviewed | waits: "Waits for a review of ABC-10 (plan)." |
| pr_open, changes_requested | waits; "Start without approval" (the override) starts it on the pushed spec head |
| approved | starts on the pushed spec head; its PR targets the spec branch |
| merged | starts from the task target, which now holds the plan |
| declined | waits: "Waits for ABC-10 (plan), which is declined." |
| abandoned | after_part re-points to null (SA section 5.8); it starts from the target |

### 3.4 Phase machine

No change (machine.ts:275-334). factsOf (loop.ts:2707-2724) gives a spec part `{ ...NO_FACTS, follow }`. So setup, baseline, run, checks, critic, review, and repair are false.

| From | Event | Guard | To | When for a spec part |
|---|---|---|---|---|
| idle | GO | no guard holds | refused; phases() returns (loop.ts:2735) | runPart after the plan commit; then REVIEWED |
| idle | GO | follow | following | a waiting follow-up row (PR comments or a message) |
| idle | UPDATE | none | updating | "Update from <target>" |
| following | RUN_DONE | unchanged | idle | the plan-edit run changed nothing |
| following | RUN_DONE | else | checking | checkGate takes the spec branch: plan check, one commit, docs sync, CHECKS_GREEN. No command runs. |
| following | RUN_CUT | firstCut, else none | following, idle | as today |
| following | WAIT, STOPPED | none | idle | as today |
| checking | CHECKS_GREEN | none | idle | always for a spec part |
| updating | CLEAN | none | checking | The update driver (loop.ts:3558-3575) runs setup and the checks itself. A spec part skips both and sends CHECKS_GREEN. |
| updating | CONFLICT | none | resolving | resolve run |
| resolving | RUN_DONE | none | updating | as today |

- A spec part never reaches setup, baseline, building, fixing, critic, judging, or reviewing. CHECKS_RED never comes.

### 3.5 Scheduler and gate (pure functions, no XState)

- nextPart (schedule.ts:44-61): SchedulePart gains `spec: boolean`. `open` counts only parts that are not spec parts (BRIEF.md:87: "At most 2 code PRs").
- partGate (gates.ts:45-59) takes the part kind. A spec part passes on enough approvals and no NEEDS_WORK reviewer. It reads no build (spec.md 6.10). A merge sends MERGED anyway (gates.ts:63).
- syncParts SQL.linked selects p.kind (gates.ts:28).

### 3.6 Machine tests (tests/tasks/machine.test.ts)

- TASK_TABLE follows section 3.2. In the APPROVE grid, small, medium, and large go to implementing, and size null is refused.
- No test asks for OPEN_SPEC_PR, SPEC_GATE_PASSED, OVERRIDE, spec_pr_open, or spec_approved.
- Reachability, dead ends, senders, RESERVED (FAIL only), purity, and the Mermaid snapshot pass. The README.md diagram equals machineMermaid(taskMachine) (readme.test.ts).
- The REOPEN table has only ready and stopped.

## 4. Build details

### 4.1 Approval and part rows

- POST /plan with review "spec-pr" writes rows from the new `specParts(t, plan, prefix, size)` in subtasks.ts, inside the approval transaction:
  - Spec part: n 0 (so ord 0), kind spec, branch `branchName(prefix, key, { kind: "spec" })`, base the target, start base, after null, specDir null.
  - Medium: one code part, n 1, kind single, branch `<prefix><KEY>-<slug>` from the task title, base the spec branch, start stack, after "0", specDir null.
  - Large: stackParts (subtasks.ts:381-402), with part 1 on the spec part: base the spec branch, start stack, after "0".
- PlannedPart (subtasks.ts:367-377) gains `kind`. Q.insertPart takes `$kind`; today it writes 'single' (tasks.ts:595-597).
- maxOpen is the repository max_open, as for a self stack.
- partsPlan (tasks.ts:1228-1230) becomes true for three cases: sub-tasks, large with planReview self or spec-pr, and medium with spec-pr. The web mirror is model.ts:289.
- New `sliced(t, part)`: partsPlan holds, the part is not a spec part, and the task is not medium. It replaces partsPlan in partDocsOf, the size of context(), and liveTaskPart. The spec part and the medium code part get the full plan. Large code parts keep their slice.

### 4.2 Spec part build

- The scheduler starts the spec part right after the approval. startPart runs the pre-flight first (loop.ts:2546), so a missing push right shows before any PR click.
- runPart of a spec part skips the NO_TEST check and the size note. It writes every plan file of the task level into spec_dir, not only the missing ones. It commits "ABC-10 (plan): Add the plan". Then it calls phases(), which ends at once, and sends REVIEWED and PART_READY.
- Plan files: the level files of the task. After PS9, medium writes brief.md, and large writes design.md, spec.md, and tasks.md.
- No Claude run, no command, and no push happen.
- notify.ts today leaves the spec part out of part_ready (notify.ts:22-23). SP-1 adds one notice per spec head: "The plan of ABC-10 is ready for its spec PR."

### 4.3 Spec PR open

- The focus picks the self_reviewed spec part. The primary is "Open the spec PR". It opens the existing PR dialog (reviewers, title, description) and posts to POST /parts/:part/pr. There is no new route. POST /api/tasks/:id/spec-pr of spec.md 6.11 is not built.
- open() (pr.ts) needs a task in implementing with no reason, a self_reviewed part, part.head, and docs. The plan commit is assumed to set part.head (unverified, section 8).
- PR text: subtaskParts (pr.ts) with the full docs. Title "ABC-10 (plan): <task title>". The description holds the goal, the plan link, the part lines, and "Please keep this branch until ABC-10 (1 of 3) moves to the new target." (Gate G5).
- The push uses pushTaskBranch with lease null, for a new branch. The guard accepts the name (push.ts:60-74).

### 4.4 Gate, wait, override, drop

- The sync sends GATE_PASSED when the spec gate passes. Code part 1 then starts by itself (Q3).
- "Start without approval" is the existing "Start now" of code part 1 (POST /parts/:part/start, override true). Its confirm text: "Colleagues have not approved the spec yet. Start building anyway?" (spec.md 6.10).
- "Build without a spec PR" is Skip or Drop of the spec part, with a confirm. It shows only in the states of section 3.3. The SA re-point rule moves part 1 to the target. A medium code part then commits the plan files itself (runPart, loop.ts:3007-3015).
- notify.ts sends spec_approved once per spec head when the spec part enters approved. eventText reads the spec part state, not task.state.

### 4.5 Plan edits from comments (SP-2)

- A PR comment or a message on the spec part becomes a follow-up row, as for any part (PS6).
- The run has no Bash: shellOf gives null for a spec part. A new prompt line says: "This part is the spec PR of the task. Change only the plan files in <spec_dir>. Keep each part with its number and title, and keep the Outside Claude list."
- Path rule: the new CheckOptions.only. A changed path outside spec_dir fails the run with "A plan edit may change only files in specs/ABC-10/."
- checkGate of a spec part parses each changed plan file with the PUT /docs logic (tasks.ts:2721-2738). Both use one shared helper.
- A changed part list (n and title) or a changed Outside Claude list fails the step before the commit. The app saves the patch, undoes the files, and waits with "Needs you: the plan edit changes the parts of the plan. A spec PR keeps the approved parts."
- Otherwise one commit follows. Then task.docs_json takes the new texts and the parsed tasks, and the docs version goes up by 1.
- refreshPlan (loop.ts:1144) reads the tick file of each part into c.plan only. It does not write docs_json, so the sync has no second writer in the loop.
- The push stays a click ("Push"). A started code part 1 then shows "Update from <spec branch>" (spec.md 6.20.10).

### 4.6 Merge and move

- If the spec PR merges with a merge commit, "Move ABC-10 (1 of 3) to <target>" sends one PUT after one confirm.
- If it merges with a squash, the app runs the three-step merge, then "Push and move". No force push happens (spec.md 6.20.10; push.ts).
- The task reaches ready and done through LAST_PR_OPEN and ALL_MERGED, as today.

### 4.7 Names and counts

- partNames (tasks.ts:1280-1297) names the spec part "ABC-10 (plan)" and leaves it out of the twin count. Code parts stay "ABC-10 (1 of 3)".
- Every part count that the user sees leaves out the spec part: rowDto progress, readyText, and the header "Parts: n, one PR each". stepStrip already does this (shared/task.ts:402).
- Step strip: medium and large with spec-pr show "Spec review". It is the current step while the spec part is not approved, merged, or abandoned, and no code part has started.

### 4.8 Old tasks

- A large plan approved with spec-pr before this change waits in spec_draft with no part rows. It shows "Approve the plan" with spec-pr picked. The second approval writes the spec part.
- The status line "The plan waits for a spec PR, which this version cannot open." (model.ts:1058) goes.

### 4.9 Acceptance criteria

1. AC-SP1. The task machine follows section 3.2. The README diagram equals machineMermaid(taskMachine).
2. AC-SP2. The radios show for medium and large only, with spec-pr enabled. The defaults and the 400 rules follow section 2.
3. AC-SP3. A medium spec-pr approval writes the spec part and one code part as section 4.1 describes. The fake write counter stays 0.
4. AC-SP4. A large spec-pr approval writes the spec part and n stacked code parts, with part 1 on the spec part.
5. AC-SP5. The spec part commits only the plan files, runs no Claude run and no command, and reaches self_reviewed with one ready notice.
6. AC-SP6. "Open the spec PR" gives one push and one PR create on that click. The text has the part lines and the keep-branch sentence.
7. AC-SP7. The spec gate counts approvals and NEEDS_WORK and reads no build. A merge passes. The spec PR does not count toward maxOpen.
8. AC-SP8. Code part 1 waits, takes the override, and starts on the pushed spec head. Its PR targets the spec branch. One spec_approved notice is sent.
9. AC-SP9. A merge commit of the spec PR gives one PUT. A squash gives the three merges. No push has a force flag or a `+` refspec.
10. AC-SP10. Drop or Skip of the spec part re-points code part 1 to the target.
11. AC-SP11. A plan-edit run changes only spec_dir. It has no Bash, runs no command and no own review, and docs_json follows its commit. A part list change is refused.
12. AC-SP12. The SP-3 model tests and the e2e test pass.

## 5. Work packages

Run them one at a time. They are not file-disjoint: SP-1 and SP-2 share loop.ts and tasks.ts, and SP-1 and SP-3 share shared/task.ts and model.ts. Each package ends green on `bun run check`. SP-3 also runs `bun run test:e2e` on its own ports and prints the `E2E code:` line. Push main after SP-3.

| WP | Tier | Files | Starts after |
|---|---|---|---|
| SP-D Docs | implementer | BRIEF.md :87, :294, :509 (approved wording); spec.md 6.1, 6.2 (also :1255), 6.10, 6.11, 6.12, 6.16 (:2143), 6.32.1, 6.32.2, 6.35 (rows and AC-B470, AC-B471), new 6.36 with section 4.9; tasks.md (WP-B6 to WP-B9 status, SP rows, TB-8 and TB-8W replaced); task-builder-v2.md sections 8 and 11.2 notes; self-approved-plans.md status; CLAUDE.md status; docs/smoke-task.md part SP | the user answers Q1 to Q10 |
| SP-1 Machine, approval, spec part | implementer-xhigh | machine.ts; shared/task.ts (TASK_STATES, TASK_STATE_TEXT, stepStrip keys); tasks.ts (advance context, partsPlan, sliced, partDocsOf, partNames, scheduleOf, Q.insertPart, plan route); subtasks.ts (PlannedPart.kind, specParts); schedule.ts; gates.ts; notify.ts; loop.ts (runPart, context, factsOf, the update driver branch, a 409 for a send to a spec part); task-pr.ts; web type fallout (model.ts, task-status.ts); README diagram; tests | SP-D, with PS7a and PS9 on main |
| SP-2 Plan edits | implementer-xhigh | loop.ts (checkGate spec branch, shellOf, lift the 409); implement.ts (CheckOptions.only, prompt line); tasks.ts (docs helper shared with PUT /docs); tests/support/fake-claude.ts (plan-edit result); tests | SP-1 |
| SP-3 Web, e2e, docs | implementer (skills shadcn, vercel-react-best-practices, web-design-guidelines) | src/web/tasks/{PlanTab.tsx, model.ts, TaskView.tsx, OpenPrDialog.tsx}; shared/task.ts stepStrip index; task-status.ts; tests/web; tests/e2e/task-spec-pr.e2e.ts; a fake medium plan if missing; demo data if a screenshot needs it; docs/screenshots; README prose; CHANGELOG | SP-2 |
| SP-4 Changed parts from the target | implementer | loop.ts (syncPlan, planMoved, the update driver, drive, formOf, drop); shared/task.ts (cause plan_parts, REASON_EXITS); shared/task-status.ts; web model.ts specView; tests; demo task and README image | SP-3, user answers 2026-12-12 |
| SP-5 Early start and merged plan | implementer | loop.ts (upperOf, repoint, Q.repoint, syncPlan, planMoved); tests; spec.md 6.36; tasks.md; CHANGELOG | SP-4, user answers 4 and 5 of 2026-12-12 |
| SP-6 Move of an early code PR, merged reason text | implementer | pr.ts (moveSpecPr); loop.ts (drop, upperOf, prOnSpec, repoint, Q.repoint, planMoved, formOf); routes.ts and dto.ts (taskDropInput); web model.ts (withoutSpecConfirm), TaskView.tsx, data.ts; tests; e2e and serve.ts; spec.md 6.36; tasks.md; CHANGELOG | SP-5, user answers 6 and 7 of 2026-12-12 |
| Gate US-P | user | docs/smoke-task.md part SP on the real server: a medium task with a spec PR, one colleague comment, a plan edit, the approval, the code PR on the spec branch, a merge commit, then Move; a large run with 2 parts | SP-3 |

Main risk per package:

- SP-D: the wording drifts between BRIEF, spec.md, and the code.
- SP-1: the ord-0 spec part leaks into counts or names that the user sees. The removal of two TaskState values can break a Record or a zod parse that a test does not cover.
- SP-2: the docs sync diverges from the spec branch, for example after a colleague pushes to the spec branch (section 8).
- SP-3: a wrong primary in one of the spec part states.

### SP-1 tests and control mutations

- Update machine.test.ts as section 3.6 says. Also update readme.test.ts, notify.test.ts (spec_approved and the ready notice from the spec part), and the tasks-model and plan stepStrip tests, so they no longer use the removed states.
- New tests/tasks/spec-pr.test.ts (temp remote, fake Bitbucket, fixtures of stack.test.ts and large.test.ts):
  1. Medium spec-pr approval writes the spec part (ord 0, kind spec, `<prefix><KEY>-spec`, base target) and one code part (ord 1, stack, after the spec part, base the spec branch, `<prefix><KEY>-<slug>`). The fake write counter stays 0.
  2. Large spec-pr writes the spec part and n code parts. Part 1 is after the spec part, and part k is after part k-1.
  3. runPart of the spec part commits only the plan files under spec_dir. The fake claude call count and the command spy stay 0. The part is self_reviewed.
  4. Code part 1 waits with the scheduler sentence, and Start now overrides. After GATE_PASSED it branches from the pushed spec head, and its PR targets the spec branch.
  5. Spec gate: 1 of 1 approvals passes. A NEEDS_WORK reviewer fails. A failed build passes. A merge passes.
  6. maxOpen 1: an open spec PR does not block code part 1.
  7. A merge commit of the spec PR gives one PUT. A squash gives the three merges. No push argv after the first push has a force flag or a `+` refspec.
  8. Drop of the spec part: code part 1 starts from the target. A medium code part then commits the plan files.
  9. Route: review with small gives 400, and review with a sub-task task gives 400. Medium without review builds one single part. Large without review writes the spec part.
  10. Medium spec-pr with a submodule: the spec part changes only the main repository. The main code PR targets the spec branch, and the submodule PR targets its base (Q6).
  11. An update from the target on the spec part runs no setup and no command.
  12. A send to the spec part gives 409 until SP-2.
- Control mutation 1: count a NEEDS_WORK reviewer as approval in the spec gate. Test 5 fails (the WP-B6 control).
- Control mutation 2: count the spec part in `open`. Test 6 fails.
- Control mutation 3: put back the specPr row of APPROVE to spec_draft. The machine table test fails.

### SP-1 as built (2026-12-12)

- Task machine, removed rows: spec_draft APPROVE specPr to spec_draft; spec_draft OPEN_SPEC_PR; each row of spec_pr_open (SPEC_GATE_PASSED gate, OVERRIDE, CLOSE, STOP, FAIL); each row of spec_approved (START_BUILDING, STOP, FAIL); stopped RESUME with stoppedFrom spec_pr_open or spec_approved; done REOPEN with closedFrom spec_pr_open.
- Task machine, changed row: spec_draft APPROVE, guard sized (noSpecPr before), target implementing. All other rows of the section 3.2 full table stay as they were.
- TASK_EVENTS loses OPEN_SPEC_PR, SPEC_GATE_PASSED, and OVERRIDE. TaskContext is `{ size, stoppedFrom, openChecklist?, closedFrom? }`. RESERVED keeps FAIL only. advance() keeps its facts argument for the callers and reads no fact.
- machine.test.ts tests each row of the full table, the APPROVE grid of small, medium, large, and null, the RESUME and REOPEN lists, and the Mermaid snapshot. README.md shows machineMermaid(taskMachine).
- Part machine: no change. Phase machine: factsOf gives a spec part the follow fact only. The update driver of a spec part runs no setup, no check, and no own review, and counts as green.
- Scheduler and gate: SchedulePart.spec; `open` counts code parts only. partGate takes the part kind. A spec part passes on its approvals without NEEDS_WORK, reads no build, and gives "Approved.".
- Approval: specParts in subtasks.ts, PlannedPart.kind, and $kind in Q.insertPart. POST /plan gives 400 "Only a medium or large plan takes a plan review choice." for small with review. Medium defaults to self and stores planReview.
- partsPlan: sub-tasks, large with planReview self or spec-pr, and medium with spec-pr. sliced(t, part) replaces partsPlan in partDocsOf and liveTaskPart. The web model mirrors partsPlan, and plannedTasks follows sliced.
- PS9 mapping: the spec part writes levelDocs(docsLevel(docs)) without the card, so brief.md for medium, and design.md, spec.md, and tasks.md for large. PS9 removed the size field of context(), so "the size of context()" in section 4.1 needs no change. A large code part takes the card of its slice and commits no plan file. The medium code part gets the full docs and finds brief.md on the spec branch. Its commits tick the task lines of brief.md, as every medium build does. After a Skip or Drop of the spec part, it commits brief.md itself.
- runPart of a spec part: no NO_TEST check, every level file, the commit "ABC-10 (plan): Add the plan", and no size note. testNote reads no plan commit, so the spec part gets no test note. Then REVIEWED and PART_READY. No Claude run and no command runs. The commit sets task_part.head (section 8 item 1, test 3).
- Names: partNames gives "ABC-10 (plan)" and leaves the spec part out of the twin count. Each caller selects task_part.kind, pr.ts Q.list too.
- Notify: the part_ready text of the spec part is "The plan of ABC-10 is ready for its spec PR.". spec_approved goes in once per head of the approved spec part with "Colleagues approved the plan of ABC-10. Part 1 starts.". eventText reads the spec part state.
- Sends: instructTarget refuses the spec part with 409 "This version cannot send a message to the spec PR.". This covers Tell Claude, Send to Claude, Let Claude fix the build, and canInstruct. SP-2 lifts it.
- Q6, test 10: the scheduler builds the spec part of a medium task with a submodule, and the spec part changes only the main repository. With the code part row set on the spec head by hand, the main code PR targets the spec branch, and the submodule PR targets its base. Unverified: no test starts a code part with a submodule change on the spec head through the scheduler.
- Web model: the status line for spec_pr_open and spec_approved goes. partsHeader shows the size while a plan for a spec PR has no part rows. "The plan waits for a spec PR, which this version cannot open." stays for SP-3, because PlanTab still sends review self.

### SP-2 tests and control mutations

- New tests/tasks/spec-edit.test.ts:
  - A run that changes src/x.ts fails, keeps a patch, and undoes the file.
  - A run that changes specs/<KEY>/tasks.md commits, and docs_json follows (version + 1, parsed tasks).
  - A run that adds a part is refused, and docs_json stays as it was.
  - The run argv has no Bash. No setup or check command runs, and no own review runs.
  - A started code part 1 then shows "Update from <spec branch>".
- Control mutation 1: drop the `only` rule. The src/x.ts test fails.
- Control mutation 2: skip the docs sync. The docs test fails.

### SP-2 as built (2026-12-12)

- Machines: machine.ts has no change. A spec part now uses these phase rows of section 3.4: idle GO follow to following; following RUN_DONE unchanged to idle; following RUN_DONE to checking; checking CHECKS_GREEN to idle; following WAIT to idle (a path outside the plan folder); checking WAIT to idle (planGate refuses the edit). The part machine and the task machine have no change.
- Tests per row, in tests/tasks/spec-edit.test.ts: GO follow, RUN_DONE, and CHECKS_GREEN in the commit tests (message, comments, base check, colleague push, no test note). following WAIT in the src/x.ts test. checking WAIT in the part, Outside Claude, parse, and deleted file tests. RUN_DONE unchanged is the existing follow-up rule and has no spec test.
- Sends: instructTarget accepts the spec part again. A message and the PR comments run as plan edits. "Let Claude fix the build" on the spec part gives 409 "Claude changes only the plan of a spec PR, so it does not fix its build." (SPEC_CI). Section 4.5 names comments and messages only.
- The run: only an instruct run of a spec part is a plan edit. shellOf gives null, so the run has no Bash. StepInput.only holds the plan folder. The prompt gets the role "You edit the approved plan of a task in ./repo." and the spec line of section 4.5. It gets no tick line, no command line, and no line that sends a plan change to the user. planChanges and ticksOf skip a spec part. A resolve run of a spec update keeps the full rules, because it takes the merge of the target.
- Path rule: CheckOptions.only. pathRules fails a path outside the folder with "A plan edit may change only files in specs/ABC-10/.". treeCheck fails each change in a submodule. keepCut applies the rule to a cut instruct run of a spec part. A failed plan edit goes back as a whole (undoTrees, undoStep), because a spec part has no check phase for kept work. When the bad paths were the only changes, only they go back. The reason: "Needs you: Claude changed src/x.ts. A plan edit may change only files in specs/ABC-10/. The app undid the run and saved a patch."
- planGate replaces checkGate for a spec part. It reads each plan file of the task level from disk and parses it with editDocs, which PUT /docs also uses. It compares the part numbers, the part titles, and the Outside Claude list of the tick file with the stored text. A refusal saves the patch of the run row, resets the worktree, and waits with kind denied_path, cause commit, and the run row. So Continue does not run the message again, and the Tell Claude box stays open. Texts: "Needs you: the plan edit changes the parts of the plan. A spec PR keeps the approved parts.", "Needs you: the plan edit breaks the plan. <parse error>", and "Needs you: the plan edit deletes design.md. A spec PR keeps every plan file.". The reset closes the comment runs of the part (AC-B392), so a refused comment edit gets no Fixed-in draft.
- Commit subjects: "ABC-10 (plan): <first line of the message>" and "ABC-10 (plan): Address the PR comments". The text of the comment row is "Address the PR comments of the plan".
- Docs sync: after the commit, syncPlan reads the plan files of HEAD. syncDocs (tasks.ts) applies editDocs in one write transaction, and the docs version goes up by 1. HEAD is the only source, so a lost sync comes back with the next commit.
- Section 8 item 7: a colleague commit on the spec branch stays out of HEAD and out of docs_json. The push then fails with "Someone else pushed to <spec branch>. The status of the task says what to do.", with no force push. A test pins it.
- testNote returns for a spec part. A test builds an implementing spec part with a plan edit and no test command: no test note, no reason.
- Section 8 item 2: when the target already holds the same plan files, HEAD equals the base after the plan commit. The spec part then waits in implementing with the reason error/app of its own part: "Needs you: main already holds the plan files of ABC-10 (plan), so a spec PR has no change. Build without a spec PR, or stop the task.". Skip clears the reason, and part 1 builds on the target. The app does not skip by itself, because Skip starts the code part builds. Continue gives the same reason again.
- Texts of the spec part: the failed run and the cut-twice reasons name "ABC-10 (plan)" in place of "part 0".
- Open for SP-3: the web shows Continue and Stop for error/app, so the empty plan reason needs "Build without a spec PR" in the web. The web offers "Let Claude fix the build" for a failed build of the spec PR, and the server answers 409.
- Docs writers: PUT /docs runs in spec_draft only (loadPlan), so it cannot overwrite docs_json while a spec part exists.
- Not covered: an update of the spec part that merges plan changes of the target does not sync docs_json. "Add to plan" (spec.md section 6.20.14) adds parts to docs_json.parsed and not to the texts, so a later plan edit would drop them from parsed. Not checked whether a task with a spec part can reach "Add to plan". keepCut with `only` has no test. A plan edit can tick a task, and docs_json takes the tick. The spec gate can pass on a remote head with colleague commits that the app does not hold (gates.ts has no change). Skip and Start again texts still say "part 0".

### SP-3 tests and control mutation

- Model tests: the radios show for medium and large only (AC-TB22), with spec-pr enabled. The spec part row and its primaries are right in each state. The step strip is right for medium spec-pr. The Start now confirm text is right when the lower part is the spec part.
- e2e task-spec-pr: approve a medium task with the spec PR. The spec part gets ready, and the user opens the spec PR in the dialog. Approve it on the fake server. The code part builds, and its PR dialog names the spec branch as the target.
- The AC-UX2 word scan covers the new strings. Check the screenshots for real names.
- Control mutation: show the radios for small. The model test fails.

### SP-3 as built (2026-12-12)

- Plan screen: the "Plan review" radios show for medium and large without sub-tasks, both enabled. The pick starts at the stored planReview, else self, and the approval sends it. A medium plan with spec-pr shows only the prefix chips, because specParts names the branches.
- Web model: the spec part is a part of the parts list, first by ord 0, and defaultFocus can pick it. taskView takes the focused spec part (option part), so its PR reads no build and has no "Let Claude fix the build". tellBox takes the focused part, so the Tell box works on the spec PR.
- Spec part per state: planned "The app adds the plan files next." with "Build without a spec PR" (drop). implementing: the app work, and with a reason "Build without a spec PR" (skip) in More before Stop. Continue stays the primary of the empty plan reason. self_reviewed: "The plan is ready for colleagues." with "Open the spec PR…" and the skip in More. pr_open: "Colleagues review the plan as a PR." with the gate sentence, "Go to the spec PR", and "Start without approval" (start-now of code part 1) before Stop. declined: "Build without a spec PR" (drop) is the primary, and Stop stays.
- "Open the PR again" of a declined spec PR is not built: no route reopens a part. A PR that colleagues reopen on the server leaves the part declined.
- Names: partLabel and prTitle give "ABC-10 (plan)" and "ABC-10 (plan): <title>". The one code part of a medium plan is "ABC-10", as partNames gives. The step, session, and update sentences name the spec part. The server texts of Hold, Skip, Start again, the restart reason, and the cost limit name "ABC-10 (plan)" in place of "part 0".
- Step strip: "Spec review" for medium and large with spec-pr. Build is the current step only after the spec part is approved, merged, or dropped, or a code part started.
- Tasks row: rowDto progress gets spec (the state of the spec part), and ready covers a ready spec part. rowStatus: "Working on the plan", "Waiting for a review of the plan", and "Needs you: the spec PR is declined", while no code part builds.
- Section 8 item 7, update: a green update of the spec part syncs docs_json from HEAD. It syncs only when the parts and the Outside Claude list of the tick file stay. A merge that changes them leaves docs_json. Later plan edits then fail with the parts text, because the disk and docs_json differ. A probe run confirmed it for an edit of design.md. SP-4 makes the spec part wait with a reason of its own in that case.
- "Add to plan" cannot reach a task with a spec part. The plan route refuses review for a task with sub-tasks. Only a task with sub-tasks gets new sub-task rows (tasks.ts newSubtasks, markKeys).
- Tests: tests/web/tasks-model.test.ts (the spec part block, AC-SA4, section 4.8), tests/tasks/spec-edit.test.ts (the update sync), tests/e2e/task-spec-pr.e2e.ts, and tests/e2e/task-large.e2e.ts (the enabled radio).

### SP-4 as built (2026-12-12)

The user answer 1 of 2026-12-12 (section 10): an update that merges other parts from the target makes the spec part wait with a clear reason. Before SP-4, the update left docs_json as it was, and each later plan edit failed with the parts text.

- Reason: kind error, cause plan_parts (new), part the spec part, step the update row. Text: "Needs you: <target> changed the parts of the plan of <KEY>. Stop the task, or build without a spec PR.". Tasks row: "Needs you: the parts of the plan changed".
- The check: the outline of the tick file (part numbers, part titles, and the Outside Claude list) at HEAD of the spec part differs from the outline in docs_json. One helper (loop.ts moved) serves planGate, syncPlan, and planMoved.
- Machines: no change. The reason is task.blocked_json, not a state. Build without a spec PR uses the existing part rows self_reviewed ABANDON (Skip) and declined ABANDON (Drop). An open spec PR keeps no ABANDON (section 3.3), so its view says to decline the PR first.
- Continue answers 409 "Continue cannot take the changed parts of the plan. Stop the task, or build without a spec PR." (formOf). Leave in ready answers the same. A plan edit (Tell Claude, PR comments) and an update answer 409 with the reason text, because an error reason opens no Tell box.
- A Stop clears every reason. So the build driver (drive) checks the spec part at its start, before the pre-flight, and sets the reason again with step null.
- Drop now clears the reasons and the open loop questions of the dropped part, as Skip does. This holds for every part, not only the spec part.
- A merged tick file that does not parse counts as changed parts and gets the same text.
- planMoved returns null when the worktree of the spec part does not open. The pre-flight and the build then report the git fault, as before SP-4.

| Spec part state | Event or click | Guard | Reason after | Code part 1 | Sender |
|---|---|---|---|---|---|
| self_reviewed, pr_open, changes_requested, approved | a green update merges the target | the HEAD outline differs from docs_json | error/plan_parts with the update row; docs_json stays | holds: the task has a reason | loop.ts driveUpdate |
| same, with the reason | Continue | none | unchanged; 409 | holds | route resume (formOf) |
| same, with the reason, task ready | Leave it | none | unchanged; 409 | holds | route resume, option leave (formOf) |
| same, with the reason | Tell Claude, Send the PR comments, Update from the target | none | unchanged; 409 with the reason text | holds | instructTarget, updateTarget |
| same, with the reason | Stop | none | cleared; the task is stopped | holds | route stop |
| same, task stopped | Resume | the HEAD outline still differs | error/plan_parts with step null | holds | loop.ts drive (planMoved) |
| self_reviewed, with the reason | Build without a spec PR: Skip, part ABANDON | no started part on top (upperOf) | cleared (dropReasons) | moves to the target and builds | route skip |
| pr_open, changes_requested, approved, with the reason | a decline on the server | none | unchanged | holds | sync, part DECLINED |
| declined, with the reason | Build without a spec PR: Drop, part ABANDON | no started part on top (upperOf) | cleared (dropReasons, new in SP-4) | moves to the target and builds | route drop |
| pr_open, changes_requested, approved, with the reason | a merge on the server | none | unchanged; Stop is the only exit | holds | sync, part MERGED |
| merged, with the reason | Stop, then Resume | the spec part is merged, so planMoved skips it | cleared; not set again | builds with the stored plan (not tested; SP-5 changes this row) | route stop, loop.ts drive |

- Web (model.ts specView): the reason of the spec part gives "Build without a spec PR" (skip or drop, as withoutSpec gives) as the primary, then See why and Stop. An open spec PR gives "Go to the spec PR" as the primary with the detail "Decline the spec PR in <forge> first. Then build without it.". A merged spec PR gives Stop only. Continue, "Start this part again", and "Start without approval" do not show. The row of the spec part (partRow) shows the reason text with the same first exit, never "Open the spec PR…".
- Tests: tests/tasks/spec-edit.test.ts (the update test: the reason, the 409 of a plan edit and of Continue, Stop and Resume, Skip; a new test: an open spec PR, a decline, and Drop), tests/web/tasks-model.test.ts (the SP-4 view test per state, the row of the spec part, the REASON_EXITS primary of error/plan_parts, the Tasks row), tests/shared/reasons.test.ts (the new cause has an entry).
- Control mutations, each red: no reason in the update driver; Continue through formOf; no check in drive; Drop without dropReasons; no plan_parts branch in specView; no plan_parts branch in partRow.
- Demo (user answer 3): scripts/demo.ts adds the medium task ABC-10740 with the fifth spec run. scripts/screenshots.ts picks the spec PR, approves, opens the spec PR, and saves docs/screenshots/task-spec-pr.webp: the plan part in review and the code part that waits for it.
- Not covered: a code part that started before the reason (Start without approval) makes Skip and Drop answer 409 with the upperOf text. Then Stop is the only exit. SP-5 changes this for a code part with no PR. "Start this part again" of an unpushed spec part also clears the reason and writes the stored plan files on the new base. The web hides it while the reason holds.

### SP-5 as built (2026-12-12)

The user answers 4 and 5 of 2026-12-12 (section 10): "Build without a spec PR" after "Start without approval", and Resume after a merge of the spec PR.

- Machines: no change in machine.ts. Drop uses the existing row declined ABANDON, and Skip uses self_reviewed ABANDON. An open spec PR keeps no ABANDON (section 3.3).
- Early start: "Start without approval" starts code part 1 on the pushed spec head while the spec PR is open (startNow needs pr_open, changes_requested, or approved). An update can then set error/plan_parts. Before SP-5, Skip answered "This part has a PR.", and Drop after a decline answered 409 with the upperOf text. So Stop was the only exit.
- upperOf: a started part on top of a spec part does not refuse the Drop or the Skip when it is self_reviewed (ready, no PR) and runs no step (partIdle). A running step gives 409 BUSY ("The build still ends its step. Try again when it ends."). The guard keys on the spec kind, not on the reason. A Stop and a Resume clear the reason of a declined spec part, because planMoved reads only built spec parts.
- repoint: Q.repoint takes $early. For a spec part it also moves a self_reviewed part: after_part becomes null, and base_branch becomes the target. Its base commit stays the pushed spec head, so the line budget and the own review count only its own commits. Its PR then targets the target and also holds the plan commit.
- Kept 409s: an open spec PR takes no Skip ("This part has a PR.") and no Drop. A code part with a PR on the spec branch keeps the upperOf 409 (pr_open, changes_requested, approved, declined). Only a change on the server moves that PR. An early code part in implementing keeps the upperOf 409 too, so a live build never moves. It can drop the spec part when it is ready. A started part on a part that is no spec part keeps the upperOf 409.
- Web: no change. specView and partRow already offer "Build without a spec PR" (Drop) for a declined spec part with the reason, and "Go to the spec PR" with the decline detail for an open spec PR. A new model test pins both with an early code part.
- Merge: planMoved also takes a merged spec part while a code part on top of it is planned. It fetches the target (fetchBase), and syncPlan reads the plan files of that head (new argument rev). When the parts and the Outside Claude list stay, docs_json takes the texts, and the docs version goes up by 1. Else the spec part waits with error/plan_parts and step null.
- Source: the fetched target head, not HEAD of the spec part. Code part 1 branches from that head (startPart). It also holds colleague commits of the spec branch, which HEAD lacks (section 8 item 7).
- The check runs at each start of the build driver (drive), not only at Resume. So it also runs when the sync of a merged spec PR starts the driver. It stops when code part 1 has started, so a later change on the target sets no reason. A failed fetch skips the check, and startPart then reports the fault.

Changed rows of the SP-4 table:

| Spec part state | Event or click | Guard | Reason after | Code part 1 | Sender |
|---|---|---|---|---|---|
| declined, code part 1 started early, self_reviewed, no running step | Build without a spec PR: Drop, part ABANDON | upperOf passes a self_reviewed idle part on a spec part | cleared (dropReasons) | moves to the target with its work (repoint, $early) | route drop |
| declined, code part 1 started early with a PR on the spec branch, or in implementing | Drop | upperOf | unchanged; 409 with the upperOf text | holds | route drop |
| declined, code part 1 self_reviewed with a running step | Drop | partIdle | unchanged; 409 BUSY | holds | route drop |
| merged, task stopped, with or without the reason before | Resume | code part 1 planned; the outline of the target head equals docs_json | none; docs_json takes the plan files of the target head | starts from the target | route resume, loop.ts drive (planMoved, syncPlan) |
| merged, task stopped | Resume | code part 1 planned; the outline of the target head differs | error/plan_parts with step null; docs_json stays | holds; Stop is the exit (the web shows Stop only) | route resume, loop.ts drive |
| merged, no reason | the sync of the merge starts the driver | as in the two rows above | as above | as above | sync (routes.ts kick, loop.build), loop.ts drive; no test |
| merged | a start of the build driver | code part 1 started | no check | builds on | loop.ts drive |

- The row self_reviewed Skip with an early code part has no path: startNow needs an open spec PR. The same upperOf rule covers it.
- Tests: tests/tasks/spec-edit.test.ts, describe "SP-5": (1) a medium early code part, the reason, Skip 409, a decline, Drop 409 while the code part has a PR or is in implementing, Drop 409 BUSY while it runs a step, Drop 200, the PR to the target, and the task in ready; (2) Stop, a colleague commit on the spec branch, a merge, and Resume: docs_json takes the target text, HEAD of the spec part lacks it, code part 1 builds on the target, and a later parts change on the target sets no reason; (3) the SP-4 row "merged, with the reason": Stop and Resume set the reason again, code part 1 stays planned, and Skip and Continue answer 409. tests/tasks/stack.test.ts: a started part with no PR still holds a declined lower part that is no spec part. tests/web/tasks-model.test.ts: the SP-5 view and row test.
- Control mutations, each red: no upperOf exemption (test 1); the exemption for every kind (the stack test); the exemption also for implementing (test 1); no partIdle check (test 1); repoint without $early (test 1); planMoved without the merged spec part (tests 2 and 3); syncPlan on HEAD in place of the target head (test 2); the merged check without the planned limit (test 2).
- Not covered (SP-6 builds the first two items): a code part with a PR on the spec branch still has no exit but Stop. Its row offers "Push and open the PR…", so this order is likely. A retarget PUT on the Drop click would give one. The reason text of a merged spec part still says "or build without a spec PR", as in SP-4, but only Stop works. A large plan with an early code part 1 merges the plan files into the target with that PR, while a self-approved large plan never commits the full plan (SA D3). The row of an early code part shows "Push and open the PR…" while the task holds the reason, and the PR route answers 409 then.

### SP-6 as built (2026-12-12)

The user answers 6 and 7 of 2026-12-12 (section 10): "Build without a spec PR" moves a code PR on the spec branch, and a merged spec part gets a reason text without that exit.

- Case: code part 1 started with "Start without approval" and opened its PR on the spec branch. Then colleagues declined the spec PR. Before SP-6, Drop answered 409 with the upperOf text, and Stop was the only exit.
- Confirm (web model.ts withoutSpecConfirm): code part 1 of a declined spec part has an open PR (pr_open, changes_requested, or approved) on the spec branch. The dialog is then "Build without the spec PR?" with "Move PR #<n> of <KEY> from <spec branch> to <target>? <forge> can remove its approvals. The PR then also holds the plan commit. Colleagues will not review the plan." and the button "Move to <target>". The drop sends move true. Each try, also after a failed move, opens the confirm again. Every other spec part keeps the SP-3 confirm.
- Route: POST /api/tasks/:id/parts/:part/drop takes `{ version, move?: true }` (taskDropInput). Without move, it answers 409 "Confirm the move of PR #<n> of <KEY> to <target> first." and sends nothing.
- Order: the local guards come first: the task state, the part state, upperOf without the moving part, and partIdle. Then moveSpecPr (pr.ts) runs under partWork of code part 1: one GET of the PR, then one PUT with its version, title, description, reviewers, and the toRef of the target. Then one transaction with the current task version: ABANDON of the spec part, repoint with $moved, dropReasons, and partsDone. After a 200, the route starts a sync, so the inbox row of the PR reads the new target.
- moveSpecPr outcomes: a PR that is not open gives 409 "PR #<n> of <KEY> is not open on Bitbucket. The app moved nothing.". A PR on another branch gives 409 "PR #<n> of <KEY> targets <branch> now. The app moved nothing.". A PR on the target already gets no PUT, and the drop continues in the app. A 409 of the PUT gives one more GET. When the version rose, the answer is 409 "PR #<n> of <KEY> changed on Bitbucket while the app moved it. It targets <branch>. Check the PR, then try again.". When the version stayed, or the GET fails, the answer is 409 "The app could not move PR #<n> of <KEY>: <error>". No second PUT goes. Any other fault gives 502 "The app could not move PR #<n> of <KEY>: <error>". A failed move writes nothing in the app.
- After the move: the spec part is abandoned. Code part 1 keeps its state, its PR, and its head. Its after_part is null, and its base_branch is the target. Its base commit stays the pushed spec head, as in SP-5. The reason clears, and LAST_PR_OPEN brings the task to ready when no part waits for its PR.
- Kept 409s: a declined code PR keeps the upperOf text, because the app does not move a declined PR. The user drops that code part first. An implementing code part keeps the upperOf text. A code part that runs a step gives BUSY. A started part on a part that is no spec part keeps the upperOf 409. The app never moves an adopted PR.
- Merged text: planMoved gives a merged spec part "Needs you: <target> changed the parts of the plan of <KEY> after the spec PR merged. Stop the task.". Continue (formOf) answers "Continue cannot take the changed parts of the plan. Stop the task." while the reason names a merged spec part. The SP-4 texts of a spec part that did not merge stay.

Bitbucket facts:

| Fact | Source | State |
|---|---|---|
| PUT .../pull-requests/{id} with version and toRef moves the target: HTTP 200, version + 1 | integration-check.md G4 and G19 | verified |
| A stale version gives HTTP 409 | the REST docs of the PUT; provider.ts | not verified on the server; the fake follows the docs |
| Other causes of a 409 on this PUT | no source | not verified; the app shows the error of the server when the version stayed |
| The PUT keeps the reviewers that its body lists | G4 had 0 reviewers | not verified |
| A new target at another commit removes the review statuses (Approved, Needs work) | Atlassian issue BSERV-12623 (reported on 6.10.1, fixed in 8.6.0) | not verified on Data Center 9.x; the confirm says "can remove" |
| The comments of the PR stay | no source | not verified; the confirm does not name them |

Machines: no change in machine.ts. Changed rows of the SP-5 table:

| Spec part state | Event or click | Guard | Reason after | Code part 1 | Sender |
|---|---|---|---|---|---|
| declined; code part 1 with an open PR on the spec branch, idle | Build without a spec PR: Drop with move true, spec part ABANDON | prOnSpec; upperOf without that part; the PUT gives 200, or the PR targets the target already | cleared (dropReasons) | keeps its state and PR; after_part null, base_branch the target (repoint, $moved); task LAST_PR_OPEN | route drop, pr.ts moveSpecPr |
| same | Drop without move | prOnSpec | unchanged; 409 "Confirm the move of ..." | holds | route drop |
| same | Drop with move | the PUT gives 409 | unchanged; one more GET, then 409 (changed PR, or the error of the server) | holds | route drop |
| same | Drop with move | the PR is not open or targets another branch; the GET or the PUT fails | unchanged; 409 or 502, no PUT after a refused GET | holds | route drop |
| declined; code part 1 with a declined PR, or implementing | Drop | upperOf | unchanged; 409 with the upperOf text | holds | route drop |
| declined; code part 1 runs a step | Drop | partIdle | unchanged; 409 BUSY | holds | route drop |
| merged, task stopped | Resume | code part 1 planned; the outline of the target head differs | error/plan_parts with the merged text and step null | holds; Stop is the exit | route resume, loop.ts drive |
| merged, with the reason | Continue | none | unchanged; 409 with the merged Continue text | holds | route resume (formOf) |

- Part machine rows that SP-6 uses: declined ABANDON of the spec part. Code part 1 takes no event at the move. approved GATE_FAILED and approved CHANGES_REQUESTED come from the sync when Bitbucket removes the approvals. Task machine: implementing LAST_PR_OPEN.
- Tests: tests/tasks/spec-edit.test.ts, describe "SP-6": an early code PR on the spec branch, a decline, Drop without move (409), a declined code PR and a running step (409, no PUT), a PR on another branch (409, no PUT), a stale version (one PUT, 409, nothing moved), a 409 with the same version (one PUT, the error of the server, nothing moved), a server fault (502, nothing moved), and the move (one PUT with the read version, the code part on the target with its PR and head, the task in ready, one sync). The SP-5 merged test expects the merged texts, and Drop of the merged spec part answers 409. tests/tasks/machine.test.ts, describe "SP-6": the machine rows above. tests/web/tasks-model.test.ts: the confirm per code part state, the plain confirm in the other cases, the drop primary with the reason, and Stop only for a merged spec part. tests/e2e/task-spec-pr.e2e.ts, steps 6 and 7: the code PR on the spec branch, a decline on the fake server, the confirm text, one PUT, and the PR on the target.
- Control mutations (2026-12-12), each red, then restored: no code PR found for the drop, no move flag needed, a second PUT after a 409, the stale text for a 409 with the same version, a failed move that goes on, the repoint without the moved part, no sync after the move, the SP-4 reason for a merged spec part, the SP-4 Continue answer for it, the plain confirm for a code PR on the spec branch, no ABANDON from declined, and a web drop call without the move flag (e2e step 7).
- Not covered: the PUT succeeds, and the task or the spec part changes state during the PUT. Then the PR targets the target, and the app refuses the drop with 409. A new click heals it while the spec part is declined, because a PR on the target gets no PUT. A spec PR that merges while the reason holds keeps the SP-4 text until Stop and Resume. The web shows Stop only then. The inbox row of the PR follows the target after the next sync. The route tests stub the sync and count its start. A large plan with a moved code PR merges the plan files into the target with that PR, as in SP-5.

### Collisions with work in progress

| Work | Where it collides | Rule |
|---|---|---|
| PS9 (worktree ps9, uncommitted) | loop.ts runPart plan block (:3007), context() size (:2607), commit() submodule block (:1852), tick-file reads (:1120-1137); tasks.ts partDocsOf (:1345-1367), PUT /docs parse (:2725); pr.ts prParts, subtaskParts, partsOf; task-pr.ts liveTaskPart; shared/task.ts TASK_DOCS; model.ts DOC_FILE, SIZE_LINE | SP-1 starts after PS9 lands. SP-1 uses PS9's docsLevel and levelDocs for the spec part files. |
| PS7a (worktree ps7a, uncommitted) | loop.ts followRun (:2768-2822), judgeComments (:1967), requeue (:3222), endFollow (:3403), the block after resumePart (:4731); implement.ts implementPrompt (:799-930); tasks.ts Q (:625), taskDto (:1624); shared/task.ts taskSettings (:809), instructDetail (:834), implementResult (:1329); routes.ts; dto.ts | SP-1 and SP-2 start after PS7a lands. SP-2 edits checkGate and implementPrompt next to PS7a hunks. |
| WP-B10 (worktree b10) | dto.ts, src/web/shell, inbox/queries.ts | SP-3 rebases on it if the Tasks list status changes. |
| TB-5, TB-6 (not started) | machine.ts, tasks.ts, loop.ts | TB-6 tables drop `planned PR_OPENED [spec]` and the `spec` guard. SP-1 to SP-3 replace TB-8 and TB-8W. |
| PS7b-A (not started) | machine.ts (ciMachine), migration 055 | text conflicts only |

## 6. Invariants with evidence

1. advance is the only writer of task.state and task_part.state. A refused event writes nothing (machine.ts:4-6; tasks.ts:296-312).
2. No row holds spec_pr_open or spec_approved. Their only entry, OPEN_SPEC_PR, never had a sender (machine.ts:337-341; machine.test.ts:777). So TASK_STATES can drop them with no migration.
3. task_part.kind allows spec (033_task.sql:104). notify.ts already reads the spec part (notify.ts:22-25). branchName gives `<prefix><KEY>-spec` (shared/task.ts:367). stepStrip leaves spec parts out of the count (shared/task.ts:402).
4. The push guard takes only branches of task parts, never the target, and accepts the suffix "spec" (push.ts:11-12, :60-74).
5. The approval writes every row in one transaction and pushes nothing (tasks.ts:2844-2878, :1782-1784).
6. approveParts uses n as ord and links after by number (tasks.ts:1795, :1813). So n 0 gives ord 0.
7. A stacked part waits for the PR and gate of its lower part, or for the override. A merged or abandoned lower part frees it to start from the base (schedule.ts:31-39). open counts BUILT_PARTS (schedule.ts:47).
8. partGate checks NEEDS_WORK, then approvals, then builds (gates.ts:45-59). The spec gate of spec.md 6.10 has no build term.
9. runPart writes the missing plan files and commits them before phases() (loop.ts:3007-3015). phases() returns when no GO guard holds (loop.ts:2735). factsOf is the only source of the GO facts (loop.ts:2707-2724).
10. followRun runs checkGate after a run that changed files, and checkGate runs the commands, then commits (loop.ts:2819-2828). The update driver runs setup and the checks itself (loop.ts:3558-3575).
11. The path check is one function with options (implement.ts:291-355).
12. The move, the three-step merge, and the keep-branch sentence work on part rows (lowerOf, tasks.ts:1304-1323; subtaskParts, pr.ts).
13. A large plan stays in one repository (plan.ts:51-60; loop.ts:1852).
14. The engine runs only for a task in implementing (startPart, loop.ts:2514; startable, gates.ts:106-110; open(), pr.ts).
15. refreshPlan reads tick files into c.plan and writes no docs_json (loop.ts:1144-1148).

## 7. Questions for the user

1. Q1. Build the spec PR as a part, and remove spec_pr_open, spec_approved, OPEN_SPEC_PR, SPEC_GATE_PASSED, and OVERRIDE now? This departs from the WP-B8 note and spec.md 6.2. Recommended: yes. It is the approved task-builder-v2.md D2 track, and TB-6 removes these states and events anyway.
2. Q2. One click or two? AC-TB20 says one push and one PR create on the approval click. Recommended: two clicks. The user approves, then clicks "Open the spec PR" in the PR dialog with reviewers and text, as for every other PR. A "ready for its spec PR" notice tells the user about the second click. TB-9 (PR grant) can open the PR on the approval later.
3. Q3. Start the code by itself after the spec gate? spec.md 6.12 has a "Start building" click. Recommended: by itself, as a stack part starts after its lower gate. The notification says "Colleagues approved the plan of ABC-10. Part 1 starts."
4. Q4. Who chooses? Recommended: the radios on the plan screen for medium and large. The default is the stored pick, else "I approve the plan myself". No Build-form switch and no repository rule now. Alternative: remember the last pick per repository.
5. Q5. What happens to a plan edit from a spec PR comment that changes the part list or the Outside Claude list? Recommended: refuse it in this version, with a clear reason. A later package can rewrite the planned code parts.
6. Q6. Several repositories with a spec PR? Recommended: yes for medium, as WP-B6 specified. The main code PR goes on the spec branch, and the others go on their bases (SP-1 test 10). Large stays in one repository (Q51). If test 10 shows an engine gap, refuse with a reason and report.
7. Q7. Should the spec gate ignore builds (spec.md 6.10)? Recommended: yes.
8. Q8. How does the user close a task that waits for its spec PR? The task is in implementing, which takes no CLOSE. Recommended: Stop, then Close, as for a self stack today. TB-6 Finish removes the extra click. Alternative: allow CLOSE in implementing when no part builds.
9. Q9. Order? The approved order puts TB-8 after Gate U2. Recommended: start after PS7a and PS9 land and Gate U1 passes, and before TB-5. The spec path does not touch asks.
10. Q10. A Spec PR tab (spec.md 6.12)? Recommended: no. The spec part row in the parts list links to the PR.

Wording for approval (SP-D):

- BRIEF.md:87: replace "Before a large build, I pick who reviews the plan. I approve it myself, or colleagues review it first in a spec PR. The spec PR comes in a later version." with "Before a medium or large build, I pick who reviews the plan. I approve it myself, or colleagues review it first in a spec PR. With a spec PR, the code PRs build on the spec branch and start after colleagues approve it."
- BRIEF.md:294 (US10): "I approve a medium or large plan myself, or colleagues review it first in a spec pull request."
- BRIEF.md:509: "spec_approved: one row per spec PR head when colleagues approve the spec PR."
- Radios: "I approve the plan myself. Colleagues review only the code PRs." and "Colleagues review the plan first, in a spec PR." No disabled note.
- Status lines: "The plan is ready for colleagues." Primary: "Open the spec PR". More: "Build without a spec PR". Then "Colleagues review the plan as a PR. Waiting for 1 approval." Primary: "Go to the spec PR". More: "Start without approval". After a decline: primary "Open the PR again". More: "Build without a spec PR".
- Confirm of "Build without a spec PR": "Colleagues will not review the plan. Build without the spec PR?"

## 8. Open items (unverified)

1. The plan commit sets part.head, which open() needs (pr.ts). Not checked.
2. Bitbucket refuses a PR with no diff. If the spec folder already holds the same files, the spec part has no commit. Not checked.
3. The PR route and "Push and open N PRs" for a medium parts-plan part with a submodule. SP-1 test 10 checks this.
4. Every part count that the user sees (rowDto progress, readyText, the header) with an ord-0 row. Not checked in full.
5. The fake claude CLI has a medium plan result. Not checked.
6. A send reaches a part only through the loop.ts send (:4654) and the comment send (:4721). The SP-1 409 goes there. Not checked in full.
7. A colleague pushes to the spec branch: the lease fails with "Someone else pushed", and docs_json does not follow those commits.
8. The exact states that loadPlan, and so PUT /docs, accepts. Not checked.
9. Section 6.36 of spec.md is free on main 720f8c7. Not checked against the open worktrees.
10. How many old large plans with spec-pr wait in spec_draft in the user's data. Not checked.

## 9. Scope cuts

- A rewrite of planned code parts after a plan edit (Q5).
- A Spec PR tab (Q10).
- Fix on task branches (dropped by task-builder-v2.md section 12).
- Replan after merges (dropped by task-builder-v2.md section 8).
- A spec PR after a self approval. A switch from spec-pr to self after the approval, other than "Build without a spec PR".
- Large stacks across repositories (design.md Q51).

## 10. User answers (2026-12-11)

- Q1: build the spec PR as a spec part. Remove spec_pr_open, spec_approved, OPEN_SPEC_PR, SPEC_GATE_PASSED, and OVERRIDE.
- Q2: two clicks. The approval writes the parts. "Open the spec PR" opens the normal PR dialog.
- Q3: code part 1 starts by itself after the spec gate passes.
- Q4 to Q10: the recommendations as written in section 7. The BRIEF wording of section 7 is approved.

### User answers 2026-12-12

1. A target change that adds or removes a part in the plan file makes the plan part wait with a clear reason. Later plan edits do not each fail. The exits are Stop and "Build without a spec PR", as in SP-3. Built as SP-4 (section 5).
2. Keep the SP-3 Tasks row texts "Working on the plan", "Waiting for a review of the plan", and "Needs you: the spec PR is declined". spec.md 6.36 records them.
3. Add a demo task with a spec PR, with synthetic names only, and a README screenshot of the plan part view.
4. Early start: code part 1 started with "Start without approval", and an update then set plan_parts. Allow "Build without a spec PR" in this case. The code part goes on from the stored plan, and the task can finish. Keep every other 409 that protects data. Built as SP-5.
5. Resume after a merge: sync the merged plan text first when the parts and the Outside Claude list stay (the SP-3 sync). When the parts changed, wait with plan_parts and the actions that SP-4 gives a merged spec PR. Built as SP-5.
6. Code part 1 started early and has its own PR on the spec branch, and the spec PR is declined. "Build without a spec PR" moves that PR to the target on Bitbucket after a confirm that names the PR and the new target. A 409 reads the PR again and asks the user again. A failed move changes nothing in the app. After the move, code part 1 builds on the target. Built as SP-6.
7. After a merged spec PR whose parts changed, the reason text offers Stop only: "Needs you: <target> changed the parts of the plan of <KEY> after the spec PR merged. Stop the task.". The SP-4 text stays for a spec PR that did not merge. Built as SP-6.
