# Tell Claude what is wrong with a fix (design, 2026-12-21)

Status: approved on 2026-12-21 (Fable design). FB-D and FB1 to FB4 are built. The screenshots of FB4 and smoke-r3.md part Q are open. The per-PR worktree is docs/plans/pr-worktree.md. The user reported: "after judging comments and implementing fixes there is no way to give the claude feedback, about something is not working". This plan extends docs/plans/judge-panel.md.

## 1. Answer

- Add one action, "Tell Claude…", on each fix result: the panel row, the fix card under the thread, and one box for all fixes of the panel.
- It starts a normal fix run with three new inputs: the user's text, optional pasted output, and the earlier results of each point as a context file.
- The run starts fresh. No session resumes.
- Each fix run reads the code with the fix commits that the PR does not hold yet. So "the build fails now" works before a push.
- Per point, the result is new edits, "kept" with an answer and evidence, or a no-fix note.
- New edits replace a free proposal. On a commit, they go on top as a second commit.
- Apply and Undo keep their steps. The clone gets no new write sequence.

## 2. Today

| Path | Where | Free text | Context of the earlier fix |
|---|---|---|---|
| Undo of the commit | src/server/review/fix-routes.ts:588-616. It refuses a moved HEAD (:556) and a pushed commit (:595) | No | The row returns to "Fix proposed" with the same edits (src/shared/outcome.ts:529-530) |
| Untick single edits | Fix card check boxes (src/web/fix/FixBar.tsx:96) | No | None |
| "Don't fix…" | src/web/fix/FixCard.tsx:363-375, fix-routes.ts:370-409 | Yes, but it goes into the "Won't fix" reply draft for the colleague | Refused while a commit holds the fix (:379-380) |
| "Fix anyway" | FixCard.tsx:345-349, src/web/fix/judge.ts:252-256, src/server/review/prompt.ts:534-547 | No | None. The prompt says only that an earlier run gave no fix |
| "Fix again" | FixCard.tsx:351-356, only for dropped edits | No | None |
| "Propose fixes for K" | src/web/fix/Verdicts.tsx:256-261, only rows without a proposal (outcome.ts:519-520). Screen 1 can send a judged row again (FixBar.tsx:244, :381) | No | None. A fix run gets an empty note (src/server/review/jobs.ts:3587) and no fix-state.md (:1437-1444) |
| "Judge again" | Only Not judged, Out of date, Code changed (outcome.ts:541-544) | No | The reply run gets fix-state.md (src/server/review/context-files.ts:613). It gives a verdict, no edits |
| Ask | jobs.ts:3798, 4,000 characters (src/shared/review.ts:870) | Yes | Answer only, no edits. It reads the PR head. Refused while another run holds the PR (src/shared/dto.ts:794) |
| Finding talk | jobs.ts:3984-3989 | Yes | Only for findings and questions of a review, not for a comment or a fix |
| "Ask your session" | jobs.ts:4046, a fork with read tools in a snapshot of the PR head (docs/plans/session-consult.md:84-85) | No text field in src/web/consult/Consult.tsx | The session memory, not the fix run |
| "Copy prompt" | src/web/fix/handoff.ts:4, FixCard.tsx:357-362, only for dropped edits | In the user's own session | The result does not return to the app |
| PR notes | notes.md reaches fix runs (prompt.ts:114) | Yes | Not bound to a fix |
| Tasks: "Tell Claude", "Fix these too" | dto.ts:2032, src/server/tasks/loop.ts:3266-3268, src/server/tasks/tasks.ts:1088 | Tell Claude yes, Fix these too no | The part session resumes. Task PRs only; a live task PR refuses Fix (jobs.ts:3565-3566) |

Gaps: no path sends the user's text to a run that can change the fix; no fix run sees an earlier fix; after Apply, the run reads a head without the commit (src/server/review/workspace.ts:505); a second run on a thread hides the Undo of the first commit (outcome.ts:126-132).

## 3. Sessions

- Fix runs store the session ID (jobs.ts:976) but pass `--no-session-persistence` (src/server/review/claude.ts:629). No transcript exists, so `--resume` cannot run.
- Ask: a fresh run. The last 3 turns go in stdin with 1 KB and 2 KB caps; older turns are in history.md (context-files.ts:534-599, docs/plans/review-v2/spec.md:862).
- Finding talk: a fresh run. finding.md and discussion.md are built again each turn (jobs.ts:1450, context-files.ts:391).
- Task part: a kept transcript, `--resume --fork-session`, and five guards (docs/plans/review-v2/part-session.md:115-140). Guard 2 needs HEAD equal to the session head.
- Choice: the finding talk pattern. The fix result is structured data in SQLite, so a context file loses nothing. A transcript replays PR text as trusted history. After a commit, the files that the session read are old. A resume pays for the whole transcript again. It needs no new CLI gate.

## 4. Design

### 4.1 Where the user writes

All three places, with one component.
- `TellField`, modeled on `DeclineField` (FixCard.tsx:183). Text of 1 to 4,000 characters (`MAX_QUESTION`). A folded field "Paste output" keeps the last 32 KB (`FAILURE_TAIL`, src/shared/task.ts:287). Ctrl+Enter sends. Esc closes and keeps the text.
- Fix card (FixCard.tsx:325-377): "Tell Claude…" on each card with a note. This covers a proposal, a commit, a no-fix note, own threads, and findings.
- Panel row (Verdicts.tsx:133-145): the same button, for the states of the `tell` event (4.7).
- Panel box "Something does not work…" above the rows. Its targets are all rows in "Fix proposed" or "Fixed in X". The button reads "Tell Claude about K fixes".

### 4.2 What the run gets

- `fixRunInput` (dto.ts:1417) gets `tell: { text, output? }`. It needs explicit targets. Each target needs an earlier fix note or a current reply verdict, else 400.
- A new column `review_run.fix_input_json` stores text, output, threads, findings, anyway, and base from the run start. The run key adds a hash of the text and output (pattern at jobs.ts:3999). `Job.question` stays null (jobs.ts:1601-1605).
- A new context file `fix-follow.md`: per target, the judge verdict and reason; then each earlier fix run, oldest first (the user's text, the note, each edit with old and new text, the commit line, and a kept answer); then "Pasted output", as untrusted data. Cap 40 KB plus the output. The oldest turns leave first (pattern at context-files.ts:419-434).
- The user's text is the only content of "Your instructions" (the `question` argument, prompt.ts:131), as in Ask. It gets no "Follow it" line.
- `buildFixPrompt` gets conditional lines, as `anyway` does (prompt.ts:534): "For a point without a fix commit, give the full edits again. They replace the earlier edits." and "For a point with a fix commit, ./repo holds the commit. Give only the edits on top."
- `fixAgent` gets conditional rules, as `FOLLOW_UP_RULE` does (src/server/review/catalog.ts:1334): "Check each claim of the user against the code and the pasted output.", "Change the fix only when they support the claim.", "Else set kept to true and give the evidence in answer."
- The comment and the current code come as today (pr.md, ./repo, the git tools).

### 4.3 The code that the run reads

| Row at the start | Snapshot head | Patch base | Clone check base | Undo |
|---|---|---|---|---|
| Free proposal | PR head S | S | S | Not applicable |
| Clone commit, not pushed, exact copy | Copy B in the cache | B | The clone commit hash | As today |
| Clone commit, not pushed, no copy | Refused: "Push commit X or undo it first. The app has no exact copy of it." | - | - | As today |
| App-branch commit, not pushed | That cache commit | Same | Same (`no_base` when the clone lacks it, src/server/review/clone.ts:92) | As today |
| Pushed commit | New PR head | Same | Same | Refused, as today (:595) |

- Apply in the clone adds one read: `rev-parse HEAD^{tree}`. When it equals the app tree, the app writes a copy commit to `fixRef` with the helpers of fix-routes.ts:508-509.
- The copy stands on `before_head`: on the copy of the fix commit there, or on the same commit when the cache holds it. The app applies the same patch there with `git apply --cached` and compares the trees. So a second batch, and a second commit of one run, get a copy too. A local commit under the fix gives no copy, because the cache lacks it.
- Rule for every fix run: the base is the newest committed fix commit that `pr_commit` does not list, when `before_head` leads from it to the PR head over fix commits with a copy. A commit without a copy on the same PR head is refused. When the PR moved to a commit outside that chain, the base is the PR head: the user can have rebased and pushed.
- `prepareWorkspace` gets `head`. `syncCache` still pins S (workspace.ts:375). The uses of `pr.sourceHead` at :484-513 take `head`. Validation follows `ws.sourceHead` (src/server/review/judge.ts:2009).
- fix-routes.ts splits `run.source`. `checkClone` (:464) takes the clone hash. `buildPatch`, `cacheCommit`, and `before` (:468, :502-508, :568) take the copy.
- Undo of a clone commit deletes its copy ref (as :597). The commit route refuses edits whose base commit is undone.
- `fix_commit` keeps the clone hash in `commit_hash` and the copy in `copy_hash`. `review_run.fix_base` names the fix commit that the run read. `source_head` stays the PR head.
- Undo of a commit is refused while another fix commit stands on it. Undo of a commit that the user reset away only closes the row.
- An app-branch commit on top of a copy is refused: its parent is not in the clone (`git merge --ff-only`, src/web/fix/model.ts:301).

### 4.4 What comes back

- A follow-up run uses `tellFixResult`, an extension as at review.ts:727. Each note adds `kept` and `answer` (to the user). The plain schema stays.
- New edits, no commit on the point: the newest run wins, as today (outcome.ts:126). The reply draft does not change.
- New edits on a commit: the row reads "Fixed in X" with the marker "Follow-up proposed". Apply makes commit Y on top. `finish` (fix-routes.ts:336) then writes "Fixed in X and Y: …". A touched draft gets a revision, as today. Undo of Y brings the old draft back (:606-611).
- Kept: no edits and no draft. `judgeFix` skips the no-fix draft (judge.ts:2088-2092). The earlier result stays.
- Claude can push back on the user: kept with evidence. With `judge-proof`, `checkProofs` checks the quote (judge.ts:2076). "Change it anyway" sends the same text with `anyway`.
- A no-fix note on a point with a commit is stored as kept. A follow-up never changes "Fixed in X" to another outcome.
- `fixState` changes: a kept note or a running follow-up keeps the earlier card. The card lists the commits of earlier runs with Undo.
- GET fixes keeps each run with a commit that is not undone, beside the newest 10. The follow-ups do not count toward the 10, so they never push out the fix that they are about.
- "Apply K fixes…" still takes one run per commit (FixBar.tsx:604-606).

### 4.5 History per row

- `ThreadHistoryDto.fixes[]` (dto.ts:1473) adds `tell` and the note fields. src/server/review/history.ts:16 selects the new column. No new table.
- The row details and the fix card show "Conversation": "You: text · pasted output 12 KB", then "Claude: 2 new edits", "Claude kept its fix: answer", or "No answer: reason".
- Thread history shows the same lines (src/web/pr/history.ts). The user can send again; turns have no cap.

### 4.6 Progress

- A follow-up is a fix run without a chain, so `flowOf` gives Fixing.
- `ChainProgress` (judge-panel.md WP3) shows one step, "Rework", with the state line "Reworking K fixes…", counters, Log, and Cancel.
- The panel stays open. Today `runFor` closes it (FixBar.tsx:367).
- Target rows read "Reworking…" from `fix_input_json`, also after a reload.

### 4.7 State machine rows

New rows for the transition table of judge-panel.md section 4:

| From | Event | To | Effect |
|---|---|---|---|
| Ready, Done | Tell Claude taken (row, card, box) | Fixing | A fix run with the text, no chain. Target rows read "Reworking…". Focus goes to the state line |
| Ready, Done | Tell Claude refused | Same | The 400 or 409 text under the field. The field keeps the text |
| Fixing (follow-up) | result | Ready | Per row: new proposal, "Follow-up proposed", kept with the answer, or a no-fix note |
| Fixing (follow-up) | cut, failure, cancel, restart | The state before | Proposals and commits stay. The turn reads "No answer: reason". "Send again" keeps the text |
| Ready | Apply with follow-up edits | Applying | The commit goes on top of the fix commit |
| Applying | Commit made on top | Ready or Done | "Fixed in X and Y". The "Fixed in" draft is renewed |
| Ready, Done | Undo of Y | Ready | "Fixed in X", marker Follow-up proposed |
| Ready | Undo of X under a free follow-up | Ready | The follow-up edits leave. "Fix proposed" with the edits of X |
| Ready, Done | Change it anyway | Fixing | The same text with `anyway` |

New rows for the item table (docs/plans/judge-comments.md section 5; `rowNext` events `tell` and `kept`; markers Reworking and Follow-up proposed):

| State | Event | Next |
|---|---|---|
| Fix proposed, Fixed in X, Not valid, Already done, Out of scope, Needs your decision, unclear, risk, dropped | Tell Claude | Same, marker Reworking |
| Not judged, Judging, Valid, Partly valid, Question, Won't fix, Ready to post, Waiting on them, Resolved; or marker Out of date or Reworking | Tell Claude | Does not apply. No button |
| Any, Reworking | Kept, cut, failure, cancel | Same, marker removed |
| Fix proposed or a no-fix state, Reworking | New edits | Fix proposed. The new edits replace the old |
| Fix proposed or a no-fix state, Reworking | No-fix note | The state of that note |
| Fixed in X, Reworking | New edits | Fixed in X, marker Follow-up proposed |
| Fixed in X, Reworking | No-fix note | Fixed in X (stored as kept) |
| Fixed in X, Follow-up proposed | Apply | Fixed in X and Y, marker Waiting for push |
| Fixed in X and Y | Undo of Y | Fixed in X, marker Follow-up proposed |
| Fixed in X, Follow-up proposed | Undo of X | Fix proposed |

Rows without the button have another path: a fix card of a Ready, Waiting, or Resolved thread still takes the text.

## 5. Work packages

Run order: WP2, FB-D, FB1, WP3, FB2, FB3, WP5, then WP4 with FB4. FB1 and FB2 share no file with WP3.

- FB-D, docs: this file, BRIEF.md:477 and :544, and the rows of 4.7 in judge-panel.md and judge-comments.md. Built on 2026-12-21.
- FB1, follow-up run (implementer-xhigh), after WP2. A fix run takes the text and the output, gets fix-follow.md, and can keep its fix. Files: new src/server/storage/migrations/073_fix_input.sql, src/server/storage/db.ts, run-rows.ts, dto.ts, review.ts, jobs.ts (`startFix`, `launch`, `steps`), prompt.ts, catalog.ts, context-files.ts, judge.ts (`judgeFix`), src/server/review/routes.ts, history.ts, tests/support/fake-claude.ts. Failing first in tests/review/fix.test.ts: "a fix run with tell writes fix-follow.md with the earlier edits" and "a kept note writes no reply draft". Guards in tests/review/prompt.test.ts: the plain fix prompt, agent prompt, and schema are byte-equal. Risk: a kept note reaches fix-state.md or pr-context.md; `fixStateFile` must skip it. Built on 2026-12-21. Until FB2, a target with a live fix commit that `pr_commit` does not list gives 409 "Push commit X or undo it first." A staged fix gives "Undo the staged fix first." So ./repo holds each commit that the prompt names. `RunDto.tell` gives the text, the output size, and the targets. `ThreadHistoryDto.tells` lists the follow-up runs of a thread with their status; `fixes[].note` holds `kept` and `answer`. contextThreads (pr-context.ts) drops kept notes before `threadOutcome`. A follow-up also takes a finding that a fix commit closed. `fixThreads` still refuses a resolved thread.
- FB2, base commit (implementer-xhigh), after FB1. Section 4.3: a plain fix run after an unpushed commit also reads the commit. Files: fix-routes.ts, clone.ts, workspace.ts, jobs.ts (`steps` picks the base), run-rows.ts (`fixes`). Failing first in tests/review/fix.test.ts: "a fix run after an unpushed fix commit reads the commit"; in tests/review/clone.test.ts: "Apply writes the copy only when the trees are equal"; and "the commit route refuses edits on an undone base". Risk: two base hashes in fix-routes.ts. Built on 2026-12-21 with migration 074_fix_base.sql, which this plan did not name. `FixDto.base` is the ID of the fix commit that the run read. FB3 needs it for "The follow-up edits leave" after Undo of X. The judge step with fixes on gives the same refusal as the fix step. "Fixed in X and Y" names the earlier commits of the thread for a follow-up, and for a run on an unpushed commit. Like today, the new "Fixed in" draft does not keep the answer text above an earlier "Fixed in" line. Apply and Undo wait up to 3 s for the index.lock of another program, then give the git error. The app never deletes the lock file.
- FB3, model and UI (implementer), after WP3 and FB1. Files: outcome.ts (`fixState`, `rowNext`, markers), src/web/fix/judge.ts (`rowOf`, `judgeBatch`, `flowOf`), model.ts, FixCard.tsx, Verdicts.tsx, FixBar.tsx, src/web/fix/data.ts, src/web/pr/history.ts. Failing first in tests/web/outcome.test.ts: "a kept follow-up keeps the card and the Undo of the earlier commit"; tests/shared/judge-tables.test.ts: "tell applies in exactly nine states"; tests/web/judge.test.tsx: "a fixed row with follow-up edits joins Apply". e2e in tests/e2e/judge.e2e.ts: a second commit after pasted output. Risk: `rowOf` puts fixed before edits (judge.ts:150-173). Built on 2026-12-22. The field and the conversation are in src/web/fix/Tell.tsx. "Change it anyway" has its own prompt lines, agent rules, and kept description, so no text asks for evidence. "Send again" repeats a failed run for all its targets. After a reload, "Send again" and "Change it anyway" send the text without the pasted output, and the page says so.
- FB4, docs and screenshots (implementer), with WP4: docs/guide/fix-and-consult.md, CHANGELOG.md, a new part in docs/smoke-r3.md, `bun run screenshots`.

Conflicts with WP2: jobs.ts (`launch` :3309 and the insert), dto.ts (`RunDto` :796-862), run-rows.ts (the column list :181 and `toRunDto`), db.ts (the migration list). WP2 owns migration 072; this plan takes 073. `chainStep` does not change.

## 6. Eval

- Only review runs and reply runs are measured (scripts/eval/replies.ts:186). Fix runs are not (judge-comments.md:207, :256).
- No review or reply prompt, schema, or context file changes for stored inputs. The plain fix prompt stays byte-equal, because the new lines are conditional; the FB1 guard tests prove it.
- After FB2, a plain fix run with an unpushed fix commit reads another head and gets one prompt line. No stored baseline holds this case.
- `REVIEW_PROMPT_VERSION` stays "2.10" (review.ts:16-28). Stored baselines stay valid. No hidden switch is needed: a follow-up runs only on the user's click, and `fix_input_json` marks it for a later measurement.

## 7. Invariants

- A fix run is read-only and returns text replacements. It uses the sanitized snapshot (BRIEF.md:150, :152).
- Git runs in the clone only on a clone check, Apply, and Undo, with no network (BRIEF.md:179). The plan adds one `rev-parse` inside Apply.
- One commit holds the edits of one run (fix-routes.ts:525-526). Apply refuses a patch that does not apply (fix-routes.ts:470). One run holds a PR (dto.ts:794). "Fixed in" is a draft; only the confirm posts (fix-routes.ts:350).

## 8. Open questions

1. A commit hook that changes files, or local commits under the fix, give no exact copy. The follow-up then waits for a push or an Undo. Should Apply read the commit from the clone into the app cache with one local `git fetch`? Recommended: no for now; add it when the refusal shows in real use, because it copies unpushed commits and needs a BRIEF 3.6 wording change. User answer (2026-12-21): show "push or undo first". The user also asked for a worktree per PR: the app uses one clone folder per repository today, but the user works in several git worktrees, one per change. Design it before FB2.
2. Feedback on an applied fix: a second commit on top, or a replaced commit (Undo plus a new commit)? Recommended: on top. One commit holds K threads, Undo refuses a moved HEAD, and the clone gets no new write sequence. User answer (2026-12-21): on top.
3. Should every fix run read the unpushed fix commits, or only a follow-up? Recommended: every fix run. It is one rule, and a second batch of fixes then applies cleanly on the first. User answer (2026-12-21): every fix run.

## 9. Unverified and skipped

Unverified: tree equality under `core.autocrlf` and clean filters (`undoStaged` compares the same way, fix-routes.ts:576-579); the UI entry of "Fix these too"; whether screen 1 lets the user tick a row that a commit fixed (model.ts:102 sets the default only); the quality of follow-up runs; how an e2e test holds a run open.

Skipped: a follow-up through "Your session", feedback per edit, file attachments, a copy for fix commits made before FB2 (they get the refusal text of 4.3), and a WP5 notification at the end of a follow-up (built on 2026-12-22, ux-audit-2026-12-22.md finding 14).
