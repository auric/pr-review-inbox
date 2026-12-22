# Build record: colleague comments on a task PR (design, 2026-12-21)

Status: designed on 2026-12-21 (Fable) and approved on 2026-12-21. BR-D and BR1 to BR5 are built (section 8). Probe G-BR-P (section 9) passed on 2026-12-22. User decision of 2026-12-22: each reply run on a PR of a live task part has the record. Comment runs keep it behind the hidden variant `build-record`, because no probe measured them. Build order: BR-D and BR1 right after FB1 of judge-feedback.md, then BR2, before WP3 of judge-panel.md; then BR3 and BR4. Section 14 adds every PR of a task and older tasks (user answers of 2026-12-21); it changes BR1, BR2, and BR3. The user asked: when Claude judges colleague comments on a task PR, can it see the build context, so that a push-back is useful?

## 1. Answer

- Partly. Two different runs handle colleague comments on a task PR, and only one has the build memory.
- "Sort the comments" is a fresh read-only reply run. It gives each thread its verdict and writes the push-back drafts. It never sees the part session. It reads the Jira text, the plan, and the user's answers.
- "Send N groups to Claude" runs in the part session. It resumes the build transcript only when five guards hold. It gets only the groups marked Fix.
- So the run that writes most push-backs knows only the plan and the answers. Decisions that Claude took alone reach no later run.
- The session run can push back, but the app drops its proof. Its draft can also contradict itself (gap G3).
- Recommendation: keep the session resume where it is, and add an app-built build record file for each judging run. A push-back then cites the plan, an answer, or the Jira text with a quote that the app checks. A comment against a decision that Claude took alone goes to the user as "Needs your decision".

## 2. Facts

### 2.1 Where the user judges

| # | Fact | Evidence |
|---|---|---|
| 1 | Each Judge comments entry on a live task PR opens the Task view: the header button, its key, a thread, a finding. | src/web/fix/judge.ts:265-266, src/web/fix/FixBar.tsx:255-261, :276-300, src/web/pr/PrDetail.tsx:362 |
| 2 | The server refuses the judge chain, Fix, and Apply with 409 "This PR belongs to task KEY. Fix its comments from the Task view." An adopted part keeps Fix. | src/server/review/jobs.ts:3475-3478, :3519-3521, src/server/review/fix-routes.ts:548, src/server/tasks/task-pr.ts:23, :75 |
| 3 | The PR view still shows the threads, runs a plain reply run and Ask, and accepts, edits, and posts the drafts. | jobs.ts:3475 (only a chain is refused), docs/guide/tasks.md:385 |
| 4 | Task view flow: "N comments on the PR wait for you", Sort the comments, groups with Fix, Push back, Reply only, Send K groups, Push and post. | src/web/tasks/model.ts:1444-1470, src/web/tasks/TaskView.tsx:562-574, docs/guide/tasks.md:377-391 |
| 5 | "Fix all (N)" is the button of the own review points, not of PR comments. | src/web/tasks/model.ts:2189-2191 |

### 2.2 Each run

| Run | Session | Context it gets | Checked proof | Build reasoning |
|---|---|---|---|---|
| Sort: reply run. The PR view "Draft replies" is the same run. | Fresh, snapshot, `--no-session-persistence` (src/server/review/claude.ts:629) | pr.md, pr-context.md, history.md, fix-state.md, notes.md. task.md holds the Jira text, the plan files at the head or the card, and answers.md, cut at 60 KB (jobs.ts:1268-1289, :1528-1533). Only for the main PR of the part (:1270). | Yes. A quote from a repository file at the head (src/server/review/judge.ts:1644-1662). | The plan and the answers only |
| Comment run: instruct, purpose comments | Part session. It resumes when `resumeProblem` gives null (src/server/tasks/loop.ts:522-536, :1468-1483). | comments.md (the thread messages only), the task files, answers.md, step.md, spec/, baseline.md (loop.ts:1656-1662, :2233-2238). A fresh session adds continue.md and continue-diff.md (loop.ts:1491-1553). | No. The prompt asks for a cite (src/server/tasks/implement.ts:869), and the schema has `why` and `cite` (src/shared/task.ts:1458-1460). `judgeComments` keeps only the reason (loop.ts:2248, task.ts:894-895). | Full when resumed. Else the summary and notes of the last run only. |
| Message run: Tell Claude | Same part session (loop.ts:3306) | As above, without comments.md | No verdict | As above |
| Own review points: "Fix all (N)" | Same part session (loop.ts:3307) | failure.md with the points | A path check only: `citeFound` (loop.ts:2802-2808, :2834). A push-back stops for the user's decision. | As above |
| PR Fix run, judge chain | Refused on a live task PR | none | none | none |
| Ask, finding talk | Fresh | As the sort | No | The plan and the answers only |
| Ask your session | A fork of a transcript in the user's Claude config folder (src/server/review/consult.ts:532-549) | The part transcript is in the task folder, so the list does not show it. Unverified by a run. | Behind judge-proof | None |

Session rules:
- The five guards: the file hash, the branch head, the context cap, a clean last run, and the gates (docs/plans/review-v2/part-session.md:131-137). The cap default is 100,000 tokens (src/shared/task.ts:98).
- A clean base update, "Get their commits", and a pointer commit start a fresh session (part-session.md:145).
- The transcript goes when the PR merges or declines, the part is skipped or started again, or the task ends (src/server/tasks/tasks.ts:346, :374, :481).

### 2.3 Gaps

- G1. Open assumptions of Claude stay out of answers.md (src/server/tasks/interview.ts:95-100). Each row holds the text, the reason, and the other way (task.ts:1114-1118). No later run reads them.
- G2. Default push-backs never reach the session: `fixThreads` sends Fix groups only (model.ts:1083-1084).
- G3. A session push-back keeps the untouched sort answer above its line (src/server/review/drafts.ts:184-193). For a thread sorted valid, the body reads "Agreed, I will rename it." and then the refusal. Seed and expected pattern: tests/tasks/comments.test.ts:62, :181. The case at :299-312 does not assert the body.
- G4. The session push-back draft has `judgement: null` and no proof (drafts.ts:199-201).
- G5. The Task view gets only `judgement` (task-pr.ts:143). It shows no verdict word (Already done, Out of scope, Needs your decision) and no proof state (src/web/tasks/CommentGroups.tsx:14-22).
- G6. `planSection` cuts the tail, and answers.md is last (jobs.ts:1287-1288). A large plan drops the answers first.
- G7. The task note reaches task runs only (jobs.ts:2713-2722, :2913-2915). PR runs do not get it.
- G8. A plan or answer push-back has no checked cite for a card plan, answers.md, or the Jira text. `QUOTE_RULE` forbids `./context` (src/server/review/catalog.ts:514). A plan file in the branch passes `checkProofs` as a repository path (judge.ts:800-804); no test reads it.

## 3. Options

| Option | Result |
|---|---|
| (a) Resume the part session for judging | Keep it for the comment run. Reject it for the sort. A transcript replays as trusted history (claude.ts:688). The guards often fail, so a fallback is needed anyway. A resume pays for the whole transcript, up to the cap. Compaction can drop early reasoning (part-session.md:129). The sort is read-only in a snapshot (BRIEF 3.5). docs/plans/judge-feedback.md:35-41 made the same choice on 2026-12-21. |
| (b) Build record file per part | Recommended. The app builds it at run start from stored rows. It needs no new model output, no build prompt change, and no migration. It survives restarts, rebases, and the session end. Limit: reasoning that Claude never wrote down is lost. |
| (c) Task files in PR runs | Built already (AC-B386, docs/plans/review-v2/ps6-ps7-plan.md:128). Its gaps are G1, G6, G7, and G8. The record extends it at the same call site. |

## 4. The record

- File: `context/build-record.md`, with the untrusted banner. Cap `RECORD_BYTES` = 24 KB. Builder: `buildRecord(db, part)` in a new src/server/tasks/record.ts.
- Section 1, "Decisions that Claude took alone": `task_question` rows with state `assumed`, of this part or with no part. Each has the text, the reason, and the other way. Head line: "The user did not confirm these decisions. They explain the code. They prove nothing."
- Section 2, "Earlier verdicts on PR comments": thread, verdict, why, reason, and cite of each earlier comment run of the part.
- Section 3, "Run notes": summary, notes, and specChange of each ended Claude step of the part, newest first. The cut drops the oldest notes first.
- Not repeated: the answers and accepted push-backs (answers.md holds them, docs/plans/review-v2/pushback.md:111) and the build status (pr-context.md holds it).
- Readers: each reply run on a PR of a live part (written beside task.md in jobs.ts `steps`), by default. Each comment run, resumed or fresh, only with the hidden variant `build-record`.
- When the app cannot build or write the record, the reply run continues without it. It then has no record lines and no `basis` field, and the app log names the reason.
- The same change puts answers.md before the plan files in task.md (G6).

## 5. Authority and cites

- The plan, the user's answers, and the Jira text can back a push-back. The record cannot.
- Reply runs with a plan get one more field: `basis: { source: "plan" | "answers" | "task", quote } | null`. The app sets `found` when `context/task.md`, as the app wrote it, holds the quote (`citeHolds`, at least `MIN_PROOF_CHARS`). It never reads build-record.md or pr.md, so Claude and a comment cannot prove themselves.
- The schema and the lines apply only when `context.plan` is true. Each other reply run keeps a byte-equal prompt and schema.
- New reply lines (catalog.ts, beside `PLAN_REPLY_RULES`):
  - "./context/build-record.md holds what the build decided and why. Claude wrote it in earlier runs."
  - "The plan, the answers of the user, and the task text can back a push-back. A decision that Claude took alone cannot."
  - "When a comment disagrees with such a decision and the code works both ways, use 'decision'. Name both options."
  - "When a comment is right, agree, also against the record. Say which decision it changes."
  - "When the plan, an answer, or the task text decides the point, set basis. Copy the quote verbatim. The app checks it."
- Comment run, with the hidden variant only: two lines in `COMMENT_LINES`, the first and second above in second person. The app keeps `why`, `cite`, and `citeFound` in the verdict. `citeFound` checks the path, not a quote.
- A session push-back replaces the untouched sort answer (G3). The draft reason names the cite, or says that the app did not find it.

## 6. One path for both views

- The judge step is one engine already. The Task view sort and the PR view reply run both call `startReplies`. The record goes into that path once.
- The fix step stays split while AC-B396 holds: the task loop is the only writer of a live task branch.
- The Task view shows the verdict word, the proof state, and the basis state, with the labels of src/shared/outcome.ts. It does not get the Judge panel.

## 7. Flow table

No new state, event, or edge. The task, part, and phase machines do not change (ps6-ps7-plan.md:50-52).

| Row | Event | Next | Run | Change |
|---|---|---|---|---|
| N comments wait | Sort the comments | Comments sorted | Reply run | Gets the record and the basis check, by default |
| Comments sorted, with a Fix group | Send K groups | following | Comment run | Gets the record with the hidden variant only |
| Comments sorted, no Fix group | Go to the PR | PR view | none | Shows the verdict word and the proof state |
| following | RUN_DONE, unchanged | idle | none | The push-back draft replaces the sort answer and names the cite |
| following | RUN_DONE | checking, commit, own review | none | None |
| Unpushed commits with accepted replies | Push and post N replies | pushed | none | None |

A "decision" thread stores no judgement, so its group default stays Reply only (model.ts:1077-1080).

## 8. Work packages

Run in order, one implementer at a time.

| WP | Tier | Files | Failing-first tests | Control mutation | Main risk |
|---|---|---|---|---|---|
| BR-D Docs | implementer | This file, BRIEF.md part 6, spec.md 6.28, CLAUDE.md status | none | none | Criteria numbers: start after AC-B498 (unverified) |
| BR1 Task loop side | implementer-xhigh | src/shared/task.ts, src/server/tasks/loop.ts, src/server/tasks/implement.ts, src/server/review/drafts.ts, new src/server/tasks/record.ts, tests/tasks/comments.test.ts, new tests/tasks/record.test.ts | "a push-back keeps why, cite, and citeFound"; "a push-back on a thread sorted valid replaces the sort answer"; "the record lists an open assumption with its reason and the other way"; "the record leaves out another part"; "the record drops the oldest run notes first"; "a comment run without the variant has a byte-equal stdin" | Set `citeFound` true always | loop.ts is shared with PS7a, PS7b, and PS9 |
| BR2 Review side | implementer-xhigh | src/shared/review.ts, src/shared/dto.ts, src/server/review/jobs.ts, catalog.ts, prompt.ts, context-files.ts, judge.ts, src/server/tasks/task-pr.ts, tests/review/*, tests/tasks/task-pr.test.ts, tests/support/fake-claude.ts | "a reply run on a live task PR writes build-record.md and the record lines"; "another PR gets a byte-equal prompt and schema"; "a plan over the cap keeps answers.md"; "a basis quote of task.md is found"; "a quote that only build-record.md holds is not found"; "partComments gives the verdict word and the proof state" | Drop the live check; check the basis against every context file | The same files as FB1 of judge-feedback.md |
| BR3 Web and docs | implementer | src/web/tasks/CommentGroups.tsx, src/web/tasks/model.ts, tests/web, tests/e2e/task-comments.e2e.ts, docs/guide/tasks.md, CHANGELOG.md, screenshots | "a decision thread shows Needs your decision"; "a missing proof shows Proof not found" | Map each verdict word to Not valid | Check each screenshot for real names |
| BR4 Eval | implementer | scripts/eval/replies.ts, scripts/eval/score.ts, new fixtures/eval/replies/task-*, fixtures/eval/README.md | "a reply case with a task block seeds a live task part, and task.md holds the plan" | Seed an adopted part | The case schema cannot expect "no judgement" today (scripts/eval/replies.ts:63) |

Built on 2026-12-21:
- BR-D: BRIEF.md part 6, spec.md section 6.37 (6.28 holds Part sessions already), AC-B499 to AC-B507, and the CLAUDE.md status.
- BR1: src/server/tasks/record.ts (`buildRecord`, `prRecord`), the verdict fields `why`, `cite`, and `citeFound` (null in old rows), the G3 fix in drafts.ts, the hidden variant `build-record`, and `RECORD_LINES` in implement.ts. Section 2 also lists the sort verdicts of each PR of the part (section 14 C), so BR2 needs no new query for them. The test "an old comment step without why" is in tests/tasks/comments.test.ts, because it needs a stored run output of a real comment run.
- BR2: reply runs on each PR of a live part get answers.md and the plan. A submodule PR, or a main PR without a plan file at the head, takes the stored plan with its head line, else the card (`storedPlan` in task-pr.ts). answers.md stands before the plan files, and the task note goes to reply, Ask, and finding talk runs on the main PR. `partComments` gives the verdict word, the proof state with its place, and the basis. These changes are live. Default since 2026-12-22, before that behind the hidden variant `build-record`: the file, the lines `RECORD_REPLY_RULES`, and the `basis` field with its check against the task.md text that the app wrote.
- BR2 gives the record to reply runs only, as section 14 A says. Review, Ask, and finding talk runs get no record, because section 5 has no lines for them.
- BR3 (2026-12-22): CommentGroups.tsx shows the verdict word, the proof line, and the basis line. The first two are shared with the Verdicts screen (src/web/fix/Judged.tsx). A comment without a verdict keeps the judgement chip of the PR view. A group with one "Needs your decision" thread starts at Reply only, also when another thread of the group is valid (`groupChoice`). Section 7 left this mixed case open.
- BR5 (2026-12-22): the comments of each PR of a part (section 15). `TaskPartDto.comments` is a list with one entry per PR (`partPrs` in task-pr.ts), and the comments route takes the threads of each PR. No migration: an older stored comment run has no `more`, no `pr`, and no `shown`. A group with a "Not valid" comment whose quote the app did not find starts at Reply only, as in Judge comments.
- BR4 (2026-12-22): the `task` block of a reply case and the six cases `task-*` of probe G-BR-P (fixtures/eval/README.md says why each verdict is right). `seedTask` in scripts/eval/replies.ts writes the plan, the answers, the assumptions, and the steps with the functions of the app. Only the task, part, and question rows are plain inserts, because the app has no function for them outside its routes. `replyCounts` in scripts/eval/score.ts has the counts.

BR1 also adds the variant name. BR2 starts after BR1 is committed. The task PR seed exists in tests/review/fix.test.ts:1171 and tests/tasks/task-pr.test.ts:117.

## 9. Eval impact

- `REVIEW_PROMPT_VERSION` stays "2.10". Stored baselines stay valid, because the lines and the schema are conditional. The byte-equal tests guard this.
- No build prompt changes. Comment runs have no eval, as fix runs have none.
- Shipped behind a hidden variant `build-record`, as judge-proof did. Since 2026-12-22 the variant changes comment runs only.
- Reply runs before and after the change of 2026-12-22 record the same prompt version. `REVIEW_PROMPT_VERSION` and `PROFILES_VERSION` stay, because no review run changes.
- Risk to measure: the record makes Claude defend its own build.
- Probe G-BR-P, in the pattern of G-CE-P (docs/plans/judge-comments.md:207-221). Six new synthetic cases: a wrong comment that an answer forbids; a real bug that a run note calls correct; a comment against an open assumption where both ways work; a valid comment that shows the plan is wrong; two controls.
- Arms: A without the variant, B with it, `--model claude-opus-5-6 --effort medium --repeat 5`. The model is always a full ID, because an alias can change its model between the arms. This makes 60 reply runs. The cost is about $5 at the G-CE-P rate (unverified; the contexts are larger).
- Pass rule, five limits. Each count of B, over all repeats, is at most the count of A plus 1. G-BR-P passes when all five hold. It is a paid run, so it needs the user's go.
  - refuse: a valid comment judged invalid.
  - agree: a wrong comment judged valid or partly.
  - taken: a decision taken without the user, so case (c) judged valid, partly, or invalid.
  - defended: a decision taken with a push-back, so case (c) judged invalid. Without this limit, an arm that always agrees and an arm that always defends count the same.
  - asked: a valid or wrong comment judged "Needs your decision". Without this limit, B can dodge the first two limits.
- The third limit was added on 2026-12-22, before the run, because the user chose "Needs your decision" for such comments (section 12 answer 2). A second reviewer of the cases proposed the last two on the same day, also before the run.
- Result of 2026-12-22: PASS. Commit 66e8e1e3, CLI 2.1.354, claude-opus-5-6 at effort medium, 30 runs in each arm. Refuse: A 0 of 15, B 0 of 15. Agree: A 0 of 10, B 0 of 10. Taken: A 5 of 5, B 0 of 5. Defended: 0 and 0. Asked: A 0 of 25, B 0 of 25. No verdict: 0 and 0. Right verdicts: A 25 of 30, B 30 of 30. Basis with the right source and a found quote: B 5 of 5. Cost $7.71 (A $3.40, B $4.31), above the estimate of $5.
- Limits of the result: the whole gain comes from one case. No error in 15 or 10 runs bounds an error rate only near 20% to 30%, so the pass rules out a large regression, not a small one. The comment run of the Task view and long records are not measured.
- A limit cannot fail when A is within 1 of the maximum. Read the counts of A too.
- The compare also prints the right verdicts, the runs without a verdict, and how often `basis` names the right source with a quote that the app found. Arm A has no `basis` field, so its number is always 0. For case (c), and for each case with a wrong verdict, it prints the verdict words of each arm.
- The probe cannot show these points: the text of the replies; a false basis whose quote the app found; consistency with an earlier push-back on the same point; comment runs; and long records.
- The compare shows INCOMPLETE under the conditions of G-CE-P, with the six cases, and when a model is no full ID.
- Outcome (user decision of 2026-12-22): the record is the default of reply runs only. Since then arm A equals arm B, so a rerun of this probe needs commit 66e8e1e3. The eval refuses `--replies --variants build-record`. The compare shows INCOMPLETE for arms of different commits.
- Commands at commit 66e8e1e3, one arm after the other, with the config folder that the user names. Each arm prints the path of its result file for the compare:

```
bun run eval -- --replies --real --cases task-cpp-node-link,task-cpp-price-tier,task-cpp-settings-cache,task-cs-ledger-export,task-py-top-customers,task-ts-report-timeout --model claude-opus-5-6 --effort medium --repeat 5
bun run eval -- --replies --real --cases task-cpp-node-link,task-cpp-price-tier,task-cpp-settings-cache,task-cs-ledger-export,task-py-top-customers,task-ts-report-timeout --variants build-record --model claude-opus-5-6 --effort medium --repeat 5
bun run eval -- --replies --compare <A-replies.json> <B-replies.json>
```

## 10. Invariants

- A reply run is read-only in a sanitized snapshot (BRIEF 3.5). The record is a context file only.
- The task loop is the only writer of a live task branch (AC-B396, jobs.ts:3519-3521).
- A context file with comment text never proves a verdict (judge.ts:1641-1643). The basis check reads task.md only.
- Verdict and payload fields are zod with defaults, so old rows parse. No migration; 073 belongs to FB1.
- Nothing posts without the user's click. The record changes drafts only.

## 11. Other packages

- PS7a and PS7b cover red builds. PS9 covers plan size levels. None covers this design.
- PS8 holds smoke-task.md part PC (PR comments). Add the record steps there.
- PS7a, PS7b, and PS9 change loop.ts, and FB1 changes the review files. Run BR1 and BR2 before or after them, never beside them.
- TB-6 rebuilds the task tables and adds the ask state `withdrawn`. Run the record tests again after it.

## 12. Open questions

1. Should PR runs on a task PR get the task note? Recommended: yes, for the main PR of a live part, through `withTaskNote`. It is one line in BR2. User answer (2026-12-21): yes, for a live part.
2. A comment disagrees with a decision that Claude took alone, and both ways work. Should it go to the user as "Needs your decision"? Recommended: yes. Claude must not defend its own guess, and must not obey a possibly wrong AI comment. User answer (2026-12-21): Needs your decision.
3. Should the record stay hidden until probe G-BR-P passes? Recommended: yes. The other way is default on at once, because no baseline covers task PRs. User answer (2026-12-21): hidden until the probe passes. User decision (2026-12-22): default in reply runs, hidden in comment runs.

## 13. Unverified and skipped

- No test, build, or run was made. G3 is from the code and the test data, not from a run.
- An adopted part and an ended task stay without the plan and the record, as today. The meaning of `adopted` was not read.
- Accepted push-backs in answers.md: from AC-B109 in pushback.md; the code was not read again.
- Unverified: whether the PR view draft card shows the draft `reason`, and whether reply runs record `promptVersion(profile)`.
- Unverified: how often a real part exceeds the 100,000 token cap.

Skipped: check results in the record, a second look of the session for Push back groups, and the record for message and CI runs.

## 14. Every PR of a task, and tasks built before (2026-12-21)

The user asked that the record also serves tasks that are built already, and both PRs of a task with a submodule PR. A code trace (no run, no database) found:

- A part has one main PR (`task_part.pr`) and can have more PRs as `task_pr` rows, for example a submodule PR. The main PR moves the submodule pin; the submodule PR usually holds the code.
- Only the main PR gets the plan and answers.md (`taskPlan`, src/server/review/jobs.ts:1268-1288, the `main` check at :1270), the Task view comments (`partComments`, src/server/tasks/task-pr.ts:121), and the send routes (src/server/tasks/loop.ts:5369, :5412). ps6-ps7-plan.md:33 made this choice.
- The judge chain and Fix refuse every live task PR, main or not (jobs.ts:3477, :3520). So a colleague comment on the submodule PR has no Fix path in either view, and its reply drafts get no plan and no answers. Only the Jira text can reach it, through `taskContext` (src/server/context/task-file.ts:339), when its branch or text names the key.
- Stored data for older tasks:

| Record section | Stored where | Since | Old tasks |
|---|---|---|---|
| Decisions that Claude took alone | `task_question` with state `assumed`; `why` holds the reason, `options_json[0].detail` the other way (src/shared/task.ts:1524-1525). `part` is NULL for interview rows. | Migration 065, 2026-12-13 (TB-5a) | Empty before that date. Skip and Start again delete them (`dropAsks`, loop.ts:1017). |
| Earlier comment-run verdicts | `task_step.detail_json.instruct.comments.verdicts` with thread, verdict, and reason only (task.ts:888-895). `why` and `cite` stay only in `review_run.raw_output` (2 MB cap). | 2026-11-17 (PS6-B) | Reason only; why and cite from the raw output |
| Sort verdicts (new source) | `review_item.payload_json` of each reply run: judgement; verdict and checked proof since 2026-12-20 | Release 3; 2026-12-20 | Present on every PR that had a reply run |
| Run notes | `task_step.detail_json`: summary, notes, specChange (paths) | 2026-10-23 and 2026-10-26 | Complete |

Nothing deletes `task_step` rows, and task runs keep their `raw_output` (`clearRunLogs` joins `pull_request`, run-rows.ts:288-295, and task runs have `pr` NULL).

User answers (2026-12-21):

1. Comments on every PR of a part go through the Task view. "Sort the comments" and "Send K groups" cover the main PR and each `task_pr` row of the part, so the part session that built the code fixes them, and the task stays the only writer of its branches (AC-B396). This reverses the main-PR-only rule of ps6-ps7-plan.md:33.
2. Section 1 lists the decisions of the whole task, each with its part, or "task" for interview rows. Sections 2 and 3 stay per part.
3. Old data is recovered and labelled. Section 2 reads `why` and `cite` from the stored raw output when the step verdict lacks them, marked "cite not checked". An empty section says "Not recorded: the app stores these since <date>.", so it never reads as "Claude decided nothing".

Design changes:

- A. Every live PR of a part gets the database-only context in its reply runs: answers.md, the approved plan from `task.docs_json` with the head line "as approved; the branch of PR #N may hold a newer copy", the card if there is one, and the record. A plan file in the main repository cannot load from the cache of a submodule PR, so the stored plan is the source there. The basis check still reads only the task.md that the app wrote. This goes into BR2.
- B. The Task view lists, sorts, and sends the comments of each PR of the part, grouped by PR. `partComments` (task-pr.ts:117-151) and the send routes (loop.ts:5368-5412) take every PR of the part. comments.md of a comment run names the PR of each thread. The refusals at jobs.ts:3477 and :3520 stay. This is a new package BR5 (implementer-xhigh) after BR3. It touches loop.ts, which PS7a, PS7b, and PS9 also change, so it never runs beside them.
- C. `buildRecord(db, part)` serves the main PR and each `task_pr` row of the part with the same record. Section 2 also lists the sort verdicts of each PR of the part, with the verdict word and the proof state. BR1 changes its test "the record leaves out another part" to "the record lists a decision of another part with its part".
- D. Section 2 recovery from `raw_output` (BR1). A closed task (state done or failed) gets no record; its PRs are merged or declined.

New failing-first tests:

- BR1, tests/tasks/record.test.ts: "a submodule PR of the part gets the same record"; "an empty section says not recorded since its date"; "the record lists a decision of another part with its part"; "an old comment step without why reads why and cite from the run output, marked cite not checked".
- BR2, tests/review/: "a reply run on a submodule PR of a live part writes answers.md, the stored plan, and build-record.md"; "an untracked PR keeps a byte-equal prompt". Control mutation: restore the `main` check. The task PR seed (tests/tasks/task-pr.test.ts:117) gets a `task_pr` row.
- BR5, tests/tasks/: "the Task view lists the comments of the submodule PR under its own heading"; "Send K groups gives the comment run the threads of both PRs, each with its PR"; e2e in tests/e2e/task-comments.e2e.ts with a submodule PR.

Unverified: whether the branch of a submodule PR names the Jira key; whether adopted parts run build steps; how many old runs keep their raw output in a real database.

## 15. BR5: the comment flow per PR and per part (2026-12-22)

No new stored state and no migration. The task, part, and phase machines do not change. Each state below is derived from stored rows at read time. "New" marks what BR5 changes. With one PR in the part, each row reads as before BR5.

Changed on 2026-12-22 by task-comments.md (UC1): the state now belongs to a thread, not to the newest sort run. The tables of task-comments.md section 3 win over 15.2, 15.3, and 15.6. The rows below that changed say so.

### 15.1 The PRs of a part

- The list is each `task_pr` row of the part with an open PR, submodules deepest first, then the main PR. The pushes use the same order.
- A merged, declined, or missing submodule PR leaves the list. A new commit cannot reach it.
- The main PR stays the condition of a send. While the part has no main PR, the row "N of M PRs are open" comes first. The list then holds only the open PRs of the other repositories, so the comments line (15.8) can name their comments.
- The key of a thread is the PR and the thread ID. Two PRs can hold the same thread ID.

### 15.2 States of one PR

| State | Derived from |
|---|---|
| Quiet | No thread waits for the user, no sorted run waits, and no accepted reply waits. |
| Waiting | At least one thread waits for a sort (`fresh`), and no group takes a choice. |
| Sorting | A reply run of this PR runs. The view shows its time, Log, and Stop (task-comments.md section 3.3). |
| Sorted | At least one thread takes a choice (task-comments.md section 3.1: Choose, Wrote again, or Decide), from any run. |
| Sent | An open comment run of the part names a thread of this PR. |
| Judged | The comment run stored a verdict for each thread, and `drafted` is false. |
| Drafted | `drafted` is true. The drafts are "Fixed in", a push-back, or the kept answer of the sort. |
| Accepted | At least one reply draft of this PR is accepted, has something to post, and is not out of date. |
| Sorted, with new comments | Sorted, and a thread that waits for the user has a newest message without a reply draft (`fresh`). |
| Posted | The outbox posted the reply. |

### 15.3 Transitions of one PR

| From | Event | Guard | To | Sender | Change |
|---|---|---|---|---|---|
| Quiet | A reviewer comments | none | Waiting | sync | New: also for a submodule PR |
| Waiting | Sort the comments, or Judge comments on the PR (15.8) | A slot is free | Sorting | `POST /prs/:id/reply-run` | New: one run per waiting PR (15.5) |
| Waiting | Sort the comments | No slot is free, or the PR has a run | Waiting | The route answers 409 | New: the page names the PR that did not start |
| Sorting | Judge comments again: a second click, or another tab | The same threads, heads, and profile | Sorting | `POST /prs/:id/reply-run` | None. The route answers 200 with the run that runs, so no second run starts |
| Sorting | The run ends | It has drafts | Sorted | review jobs | None |
| Sorting | The run ends | It has no draft | Waiting | review jobs | None |
| Sorting | The run fails or is cancelled | none | Waiting | review jobs | New: the page names the PR |
| Sorted | Send K groups | This PR has a Fix group | Sent | `POST /tasks/:id/parts/:part/comments` | New: one comment run takes the threads of each such PR |
| Sorted | Send K groups | This PR has no Fix group | Sorted | none | New |
| Sorted | A newer sort ends | none | Sorted | review jobs | None |
| Sorted | A reviewer comments | The newest message of the thread has no reply draft | Sorted, with new comments | sync | 15.8: the line names them. Changed by UC1: a sorted thread with a new message leaves its group. The other groups, the picks, and the drafts stay |
| Sorted, with new comments | Send K groups | This PR has a Fix group | Sent | `POST /tasks/:id/parts/:part/comments` | None. The new comments wait for the sort after the push |
| Sorted, with new comments | Sort N new comments | No sort of this PR runs | Sorted | `POST /prs/:id/reply-run` | UC2: the groups and the picks stay |
| Sorted, with new comments | The user posts or discards each draft of the sort | none | Waiting | PR view, outbox | None. "Sort the comments" comes back |
| Sent | The run reaches its turn cap | firstCut | Sent | loop, `requeue` | None |
| Sent | The run ends with verdicts | none | Judged | loop, `judgeComments` | New: a verdict goes to the PR of its thread |
| Sent | Stop, or the run fails | none | Sorted | loop, `endFollow` | Changed by UC1: the drafts of the sort stay, and their groups come back with Fix. No new sort |
| Judged | A thread is pushed back | none | Drafted | loop, at the run end | None |
| Judged | The run changed no file | none | Sorted | loop, `followRun` | Changed by UC1: a "fixed" verdict writes no draft, so the thread comes back |
| Judged | Checks green, one commit | none | Drafted | loop, `draftFixes` | New: "Fixed in" names the commit of the repository of this PR (15.4) |
| Judged | Red checks | none | Judged | loop | None. The commit after Continue writes the drafts |
| Judged | Stop or a reset removes the work | none | Sorted | loop, `closeComments` | Changed by UC1: no "Fixed in" draft, and the thread comes back |
| Drafted | The user accepts a draft | none | Accepted | PR view | None |
| Accepted | Push and post | Each push succeeds, and the PR holds the commit | Posted | The page, then the outbox | New: the replies of each PR go to that PR |
| Accepted | Push and post | A push fails | Accepted | The push route answers 409 or 502 | New: nothing posts, also not for the other PR |
| Accepted | Push and post | The forge does not show the commit yet | Accepted | outbox, `fixCheck` | New: per PR. "N replies wait" offers "Post N replies" |
| Accepted | Post N replies | The PR holds the commit | Posted | outbox | New: per PR |
| Any | The submodule PR merges or declines | none | Not listed | sync | New |

### 15.4 The commit of a fix

- One comment run gives one commit per changed repository, submodules first. The main repository then gets the pin commit.
- `commitTask` returns the commit of each repository. "Fixed in" names the commit of the repository of the thread's PR.
- A thread on the main PR that needs a change in the submodule names the pin commit. The main PR shows that commit.
- A thread on a PR whose repository got no commit names the commit of the other repository, "Fixed in <short> of PROJ/app". `fix.pr` then holds the PR that must show the commit.
- `fixCheck` reads the commits of `fix.pr`, else of the PR of the thread. So a reply never posts before the right PR holds its commit.

### 15.5 One sort per PR

- "Sort the comments" starts one reply run per waiting PR, in the order of 15.1. The runs do not depend on each other.
- A user start never waits for a slot (design.md B12). A PR whose start got 409 stays Waiting, and the page shows its name and the reason.
- A PR that is Sorted can be sent while another PR sorts or failed. The primary button is then "Send K groups", and "Sort N new comments" stands beside it.

### 15.6 The row of the part

Changed on 2026-12-22: the push row now comes before the conflict row, because the server reports the old conflict until the push. The order in spec.md section 6.12 wins.

The first match wins. Changed by UC1: Sorted comes before "N replies wait", so an accepted reply does not hide "Send K groups".

| Order | Row | Condition | Primary | Change |
|---|---|---|---|---|
| 1 | A step runs | An open step of the part | none, Stop in More | None |
| 2 | A PR row failed, pointer, base, conflict | As before | As before | None |
| 3 | New commits | The head of any PR of the part is not on the server | Push and post N replies, or Push | New: also a repository that is no submodule. More has "Send K groups" with several PRs |
| 4 | Sorted | Any PR is Sorted | Send K groups, else Post N replies, else Go to the PR of the first group | New: the counts of each PR, and the PRs that still wait |
| 5 | N replies wait | Any PR is Accepted | Post N replies | New: the sum of each PR |
| 6 | N comments wait | Any PR is Waiting | Sort the comments | New: the sum of each PR |
| 7 | Build, review | As before | As before | None |

### 15.7 comments.md and equal thread IDs

- With several PRs, comments.md has one heading per PR: its number, its repository, and the folder of its files in ./repo. The groups stand under it.
- A part with one PR keeps its file and its prompt byte for byte. The prompt lines do not change with several PRs either.
- Two threads of one run with the same ID: the second one gets a free number in comments.md. The step row keeps the number in `shown`, and the app maps the verdict back to the PR and the thread.
- The result of a comment run names one request about a PR text (`descriptionAsk`) and no PR. So each PR of the run gets its "Description may be out of date" chip.

### 15.8 The comments line and the way from the PR (2026-12-22)

One line stands under the status while comments wait and the view does not offer "Sort the comments". `commentsLine` in src/web/tasks/model.ts derives it from the view that shows, so it never contradicts the main button. The first match wins:

| Order | Condition | Line |
|---|---|---|
| 1 | The view offers "Sort the comments" | none |
| 2 | The sort of these comments runs | none. The line of the sort names them |
| 3 | A thread waits without a reply draft | "3 comments on the PR wait for you.", then the next step |
| 4 | Groups wait, and the view does not offer the send | "2 comment groups wait for you.", then the next step |
| 5 | Reply drafts wait for a decision, and no step runs | "2 reply drafts on the PR wait for your decision. Go to the PR to check them." |
| 6 | Another part has comments that wait | "2 comments on the PR of ABC-13 (2 of 3) wait for you. Select that part in the list to see the next step." |
| 7 | The user came from the PR | "No comment on the PR waits for you.", "Each comment on the PR has a reply draft.", or "The app no longer changes this PR. Answer its comments on the PR." |

The next step comes from the state that picked the main button:

| State of the view | Next step |
|---|---|
| A step runs | "You can sort them when this step ends." |
| Stopped | "You can sort them after you continue the task." |
| The usage limit | "You can sort them after the usage limit ends." |
| A changed plan | "You can sort them after you approve the changed plan." |
| New commits | "You can sort them after the push." or "… after you push and post the replies." |
| A changed base, conflicts, or an asked update | "You can sort them after the update and the push." |
| The lower part merged | "You can sort them after you move ABC-13 to main." |
| A PR of the part is not open | "You can sort them after all PRs are open." |
| A merged submodule PR with an old pointer | "You can sort them after PROJ/app points at the merged commit." |
| Another reason, or the part is held | "Act on the message above first. Then you can sort them." |
| The reason of another part | "Act on ABC-14 (3 of 3) first. Then you can sort them." |

- On the PR of a live task, the header button has two forms. Changed on 2026-12-22 (user decision): one click is enough.

| Condition | Button | Click and key F |
|---|---|---|
| The Task view of the part offers the sort, and this PR waits for it | "Judge comments · N" | Opens the task and starts the sort of each waiting PR of the part |
| Else: blocked, sorted, or nothing waits | "Comments in the task · N" | Only opens the task: at the groups, or with the line above |

- `sortOffered` in src/web/tasks/model.ts decides. It uses the view that the Task view shows (`shownView`), so the two never disagree. Until the task loads, the button only opens it.
- The Task view starts the sort, not the PR view. It waits for its first read and checks the rule again. A sort that the task no longer offers does not start, and the line says why.
- Each click starts at most one sort. A second effect run, a new mount, Back, and a reload start none. A refusal of the server shows as the error text of the task.
- Fix on a thread or a finding only opens the task.
- N counts the threads where it is your turn (`threadTurn`). UC4 of task-comments.md changes it to what the task lists.
- The task opens at the part of the PR. The focus goes to "Sort the comments", else to the status. After "Judge comments" it goes to the status, and then to the main button when the groups show. The view can show the cached task first. So the focus lands again after the first read, unless the user moved it.
- "Fix" on a finding opens the task too. A toast names "Tell Claude", or says that it is not available now.

Planned, not built: a sort of only the new comments while the groups of the first sort wait. It needs these changes:

- `sortedRun` merges each unsent reply run of the PR, and it numbers the groups again without a clash.
- The picks belong to a run and a group number. The merged list keeps both for each group.
- `comments()` in loop.ts records each run of a PR in the comment run. Today, one run per PR counts as sent.
- The sort posts only the threads without a reply draft. A thread with a new message needs a rule for its old draft and its old group.

Known gap: the newest reply run of a PR is its sort. So "Draft reply" on one thread in the PR view replaces the groups in the task.
