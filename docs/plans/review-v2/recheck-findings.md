# Re-check posted findings

Status: designed and approved 2026-12-10 (answers in section 12). WP-RK-D and WP-RK1 to WP-RK5 are built. Gates U-RK1 and G-RK3 passed on 2026-12-11 (section 11.2). The phase is on by default: RECHECK_POSTED in src/server/review/jobs.ts is true (Q4 (a)).

## 1. Request

The user runs a review again. Some findings that the user posted earlier have open threads with no answer. Claude checks each of these findings again. A finding can be wrong from the start, or a newer commit can fix it. In these cases the app offers a reply and a resolve of the thread. The user posts and resolves with explicit clicks (BRIEF.md:243). The app posts. The AI does not.

## 2. What exists

- Run kinds: review (key r) and "Review changes since" (key c). "Review changes since" is kind review with since_head set (BRIEF.md:469). Reply, ask, fix, discuss, and explain are other kinds.
- A re-review needs a finished base run and a new source head. The same head gives 409 "No new commits" (jobs.ts:3051, src/web/review/model.ts:486). A second plain review with the same key starts a new run when no run of that key is active (jobs.ts:2697-2706).
- Re-review input: the new and accepted items of the base run (run-rows.ts:216-219), and the posted inline findings with a live, open root (run-rows.ts:221-226). The posted list ignores replies. It fills only the room that the carried findings leave in MAX_EARLIER (jobs.ts:3058-3068, shortcut at 3067).
- Context: context/findings.md lists both groups. The lines count on the head of their own run (jobs.ts:1147-1162, context-files.ts:46-69). The prompt lists the IDs and a "Posted findings" line: "give fixed only when the new commits remove the problem" (prompt.ts:172-183).
- Verdicts: open, fixed, outdated (src/shared/review.ts:670-681). No verdict says "wrong from the start". validateEarlier anchors each finding. An open finding without code becomes outdated (validate.ts:388-401). A missing verdict makes the run incomplete (validate.ts:377-379, BRIEF.md:488).
- No second check: posted verdicts skip the verify phase (judge.ts:410-418). The finder alone decides.
- Proposals: only a fixed verdict on a posted finding makes one. It is a reply item with an empty body, resolve true, origin resolve, and the tick on the user's own thread (rereview.ts:72-111). Any unposted draft on the thread blocks it (rereview.ts:89). An open or outdated verdict on a posted finding stores nothing. No code removes an untouched proposal when a later run says open. tests/review/rereview.test.ts:862-951 cover only the block.
- Plain review: no posted check. history.md has the rule "Do not repeat a finding with the state posted" (catalog.ts:600-607, jobs.ts:1121-1128). The variants twice, lenses3, what-else, and second-look run only without carry (jobs.ts:1326, 1333, 1460, 1463, 1735).
- Answered threads: review and re-review runs get context/questions.md for the user's posted items when another person wrote the newest live message (thread-outcome.md section 9, jobs.ts:1138, BRIEF.md:471). "settled" gives one draft with a resolve proposal. ANSWERED_RULES already allow "settled" when "the answer proves it wrong" (catalog.ts:1104).
- Discuss: a talk on a posted finding with verdict withdrawn gives a reply draft with text, judgement settled, resolve, and the tick on the user's own thread (discuss.ts:122-151, spec.md AC-D7). This is the manual path for one thread.
- General comment: the questions and the outside findings of a run post in one general comment. SQL.posted takes inline posts only (run-rows.ts:221-226).
- Writers: user, then "Fixed in", then nofix, then reply, review, or discuss, then the resolve-only proposal (thread-outcome.md section 4, drafts.ts:71). SUPERSEDE discards untouched open drafts (drafts.ts:27-29). P14 thread history labels origin resolve "the resolve proposal" (src/web/pr/history.ts:75-76). P16 stale rules: out-of-date and resolved-since block a post, and code-changed only marks (src/shared/stale.ts:22-38).
- Post: confirm posts only accepted items (src/server/publish/plan.ts:119-121). A ticked reply resolves after its post. A draft without text only resolves (plan.ts:129-143). The resolve step runs only after the comment step confirmed the row (outbox.ts:77-78). A reply in a resolved thread reopens it first (outbox.ts:310-336). A failed resolve keeps the comment and offers "Resolve again" (outbox.ts:685-690). Manual Resolve and Reopen go out at once (outbox.ts:696-720).
- Bitbucket client: a reply is a comment POST with parentId (provider.ts:602). setThreadResolved sends GET, then PUT {version, threadResolved}, then GET (provider.ts:605-627). 409 gives changed, 401 or 403 gives forbidden, 404 gives gone, and a PUT with no state change gives ignored.
- Sync: thread_resolved, the user who resolved it, the resolve time, and orphaned_at come from the comment rows (src/server/sync/engine.ts:89-97).
- Gate facts (integration-check.md:369-374): U62 CONFIRMED (the PUT resolves and reopens, and the text stays). U63 NOT OBSERVED (no 409 on an old version). U64 REFUTED (a resolve keeps the version). U65 REFUTED (no activity). U67 CONFIRMED (a reply in a resolved thread gets 400). U66 (the status for a user that may not resolve) and U56 (the fields of the resolving user on 9.4) are UNVERIFIED (integration-check.md:359, 373).
- Stats: Review quality counts a posted finding as addressed when its thread is resolved (stats.ts:116-119, spec.md:333 AC-R28). A resolve after a withdrawal counts as addressed too.
- Reply text: no app code scrubs reply bodies. The rules are prompt rules (catalog.ts:1116-1117) and the MAX_NOTE cap (validate.ts:431). Runs never hold a token (CLAUDE.md hard rules, BRIEF 3.6).

## 3. Gaps

- G1. A plain review does not check posted findings. "Review changes since" refuses the same head. So a re-run on the same head checks nothing.
- G2. No verdict says "wrong from the start".
- G3. A proposal has no reply text.
- G4. An outdated verdict on a posted finding gives nothing.
- G5. An untouched proposal stays when a later run says open.
- G6. The posted verdicts get no second check (judge.ts:410-418).
- G7. Review quality counts a withdrawn finding as addressed.
- G8. General comments are not covered.

## 4. Scope and cases

### 4.1 Threads

A thread joins when all of these hold:
- It is an inline post of the user's finding (confirmed).
- The root is live, and the thread is open.
- The user wrote the root.
- The user wrote the newest live message: threadTurn gives "wait" (src/shared/turn.ts:23-29).

This is "not answered". A thread where another person wrote the newest message stays on the answered path (thread-outcome.md section 9). The two sets do not overlap.

General comments stay out of scope. One general comment holds many items, and questions are not findings. They keep the answered path.

### 4.2 Outcomes

| Verdict | Meaning | Proposal | Reply text | Tick | The user sees |
|---|---|---|---|---|---|
| open | The problem is still in the code at the head. | None. | None. | None. | Nothing new. The thread stays as it is. |
| unsure | The agent cannot decide. It gives open. | None. | None. | None. | Nothing new. |
| fixed | The code changed after the post, and the problem is gone. | Reply draft with resolve. | The app text "Fixed at <short hash>. Thanks." (Q2 (b)). The hash is the head commit of the run: the phase checks ./repo at that commit (confirmed in WP-RK2). | On, own thread. | "Reply draft · from the re-check" with the text, "Resolve after posting", and the proof line. |
| invalid | The finding was wrong when the user posted it. | Reply draft with resolve. | AI text in the user's voice, at most three sentences, for example: "I checked this again. `path:line` already handles X. My earlier point was wrong. Thanks." | On, own thread. | "Reply draft · from the re-check" with the text, "Resolve after posting", and the proof line. |
| outdated | Claude says that the code of the finding is gone (2026-12-16: only Claude gives this verdict, section 6.7). | Resolve proposal (Q3). | None. | Off. | "Claude no longer finds this code", the checked commit, the reason, and the buttons "Resolve thread" and "Keep open" (2026-12-16, section 7.1). |

### 4.3 Draft transitions at the run end

| Current draft of the thread | Verdict open | Verdict fixed, invalid, or outdated |
|---|---|---|
| None | Nothing. | New proposal, status new. |
| Untouched re-check proposal (origin resolve, status new, edited 0) | Discard it, discardedBy ai. | Replace it (SUPERSEDE). |
| Untouched draft of a higher writer (drafts.ts:71, rank 1 to 4) | Keep it. | Keep it. Add keptText (drafts.ts:63). |
| Draft that the user edited or accepted (drafts.ts:52) | Keep it. Add "Thread N: the re-check says the point is still open. Your draft stays." | Keep it. Add keptText. |
| Current draft discarded by the user (drafts.ts userDraft, not discardedBy ai) | Keep it. | Keep it. Make no proposal. |
| Outdated proposal that the user kept open (drafts.ts keptOpen) | Keep it. | New proposal. Exception: outdated at the same head as the kept proposal gives nothing. |
| Posted draft, and the thread is still open | Nothing. | New proposal. |
| Thread resolved, or root deleted | Nothing. | Nothing. |

User actions on a proposal:
- a accepts it.
- e edits it.
- The box ticks or unticks the resolve.
- d discards it. A user discard blocks later proposals until a newer draft exists. On an undecided outdated proposal, d is Keep open and blocks only the same verdict at the same head (section 7.1).
- Post moves it to posted.
- After the post, the outbox resolve step goes pending, then done or failed. "Resolve again" restarts a failed step.

## 5. Options

| | A. Same finder run | B. Re-check phase (recommended) | C. Button only | D. Discuss per thread (exists) |
|---|---|---|---|---|
| Shape | The finder of both entries gets the posted lines and the earlier schema key. | One extra read-only process in each review run that has threads from 4.1. It is a phase, not a run kind. | A new run kind "recheck", a button, and a route. | The user opens a talk on each finding. |
| Cost | No extra process. More turns in the finder. | One more process per such run. Not measured. | One process per click. | One process per thread. |
| Accuracy | The finder splits its attention. | A focused agent. It sees the earlier check and its reason. | As B. | Good, but manual. |
| Judge and validators | earlierCases and validateEarlier. No verify. | A new validateRechecked on the same anchorer. No verify. | As B. | Exists. |
| Code size | Large. Separate posted from carry. Gate it in twice, lenses3, what-else, second-look, and salvage. Plain-review schema switch. The fake CLI routes on `earlier` (tests/support/fake-claude.ts:148-162, 782). | Medium. New phase, prompt, schema, and validator. Variants untouched. | Large. review_run kind has a CHECK, so a table rebuild migration (migration 059 pattern), a route, and UI. | None. |
| Run line and stats | Counts from items. | Counts from items. Its own phase usage in summary.phases. | Its own run row. | Exists. |
| False-close risk | Finder alone. | One process, with an app rule against an impossible "fixed" (6.7). | As B. | User-led. |

Decision (proposed, Q1): B.
- It covers both entries with one mechanism.
- It leaves the finder and the variants alone.
- Its cost shows apart as a phase.

D stays the manual path for one thread. Sending the closing verdicts through the verify phase (risk-check.md section 4.2 pattern) is not in v1. Measure first.

## 6. Design

### 6.1 Input

- review() (jobs.ts:3027-3038) and rereview() (jobs.ts:3041-3071) both read SQL.posted.
- They keep only the rows of 4.1, newest first, at most MAX_EARLIER.
- The rows go to a new Job field `posted`.
- Carry loses `posted`, and the shortcut at jobs.ts:3067 goes away.
- The re-review finder keeps only its carried items. prompt.ts:178-183 and the posted IDs at jobs.ts:1299-1300, 1673, and 1682 go away.
- An Explain profile, a discuss run, and a task review never fill `posted`.

### 6.2 Phase

- recheckPhase in jobs.ts is built like verifyPhase (jobs.ts:1973-2082), but it is simpler: one agent, no Agent tool, no split.
- It runs in steps() after the workspace, the MCP servers, and the skills are ready, and before `j.phase = "finding"` (jobs.ts:1351).
- Phase "rechecking".
- Model: profile.verifier.model ?? profile.model. Effort: verifierEffort(profile). Turns: verifyMaxTurns(profile, n) (jobs.ts:307).
- Tools as in the verify phase: Read, Grep, Glob, and rl-git with BASE at the merge base. Events get a "recheck:" prefix.
- It runs once per run.
- The result stays on the job (j.recheck). end() applies it in both branches (jobs.ts:844-869), so settle, mergeRuns, and salvage cannot drop it.
- A failed or cancelled run stores no proposal.

### 6.3 Context

context/posted.md joins, in order, the text of findingFile (context-files.ts:309-336) for each finding with its thread. The text holds:
- The place and the code at the finding.
- The state, the earlier check, and its reason.
- The title and the trigger.
- The user's edited text.
- The diff lines at the anchor.
- The thread line.

pr-context.md and notes.md come as in a review run.

### 6.4 Prompt (prompt.ts buildPostedRecheckPrompt)

Task: "The user posted these findings as review threads. Nobody answered them yet. Check each one again against ./repo at HEAD <head>." Then:
- "Posted findings: <ids>".
- The heading rule for posted.md.
- "Give one entry in rechecked for each ID."
- common(i).

### 6.5 Agent rules (catalog.ts RECHECK_RULES)

The read-only lead line, contextBlock, then these rules:
- "open: the problem is still in the code at the head commit."
- "fixed: the code at the finding changed after the post, and the problem is gone."
- "invalid: the finding was wrong when the user posted it. The code is right as it is."
- "outdated: the code that the finding names is gone, and you cannot find it at another place."
- "When you are not sure, give open."
- "In reason, give one line of proof, such as path:line at the head commit."
- "For invalid only, write reply: short Markdown in the user's voice, at most three sentences. Say why the point does not apply. Thank the author."
- "Name files by their path in the repository. Never write ./repo."
- The two reply rules at the end of ANSWERED_RULES (catalog.ts): the user's voice without a resolve claim, and no secrets.
- "The notes in ./context/notes.md are the user's decisions."

### 6.6 Schema (src/shared/review.ts)

- recheckVerdicts: open, fixed, invalid, outdated.
- Entry: {id, verdict, reason, reply}.
- recheckResult: {rechecked: max MAX_EARLIER}.
- recheckJsonSchema() through aiJsonSchema.
- ReplyPayload (src/shared/review.ts) gains `recheck?: {verdict}`. Every proposal of the phase sets it.
- The finder verdicts (review.ts:670) do not change. So Carried, carryOver, userDiscard, findingState, and the closed count of rereviewCount stay as they are.

### 6.7 Validation (validate.ts validateRechecked)

Each rule writes one line to coverage.notChecked:
- An unknown ID or a second entry drops.
- A missing entry reads as open.
- open stays open, also when the quote of the finding is not at the head (changed on 2026-12-16, see below).
- fixed when the PR head equals run_head of the finding becomes open. The post anchors at the run head (plan.ts:118, provider.ts:170-172), so no commit came after the post.
- invalid with an empty reply, or a reply longer than MAX_NOTE, becomes open.

The judge sets the run status before end() (judge.ts:263-267). So a re-check line never makes a run incomplete.

As built (WP-RK1): validateRechecked takes the items with their run head and the PR head, and returns {checked, notChecked}. The caller adds notChecked to coverage.notChecked. Every verdict except invalid gets an empty reply.

Change of 2026-12-16: the app no longer changes open to outdated. The old rule did this when the anchorer did not find the quote at the head. One edited word, a file that is too large or not readable, or a missing entry was enough. The card then said "The code of the finding is gone.", although Claude said that the problem is still open. The user could resolve a thread whose problem still exists. Claude gets the quote, the lines, and their commit in posted.md, and its rule for outdated covers moved code. So the prompt did not change. The next re-check that says open removes an untouched card of the old rule (table 4.3). validateEarlier keeps the rule, because a carried finding needs an anchor.

### 6.8 Failure

- A cancel during the phase ends the run as cancelled, and nothing is stored.
- Any other failure (CLI error, schema failure, turn cap, time limit) adds one notChecked line: "The re-check of N posted findings did not finish: <kind>. It made no proposal." The review continues.

### 6.9 Proposals (rereview.ts recheckProposals, replaces resolveProposals)

They are written in the run-end transaction, after the answer drafts, by table 4.3. Common fields: evidenceStatus code, replyTo the newest live message, threadOpen true, origin resolve, resolveEvidence = reason.

| Verdict | action | body | judgement | resolveTick |
|---|---|---|---|---|
| fixed | reply | "Fixed at <short hash>. Thanks.", written by the app (Q2 (b)) | settled (confirmed in WP-RK2: a draft with text reads Settled only with this judgement, src/shared/outcome.ts fromDraft) | on the user's own thread |
| invalid | reply | the reply | settled (as discuss.ts:134-137) | on the user's own thread |
| outdated | none | empty | null | off |

outcome.ts then reads Settled for fixed and invalid, and Resolve proposed for an undecided outdated proposal. Each proposal stores the checked head in recheck.head.

### 6.10 Usage

RunPhase gains "recheck" (dto.ts:656). RunDto.phase gains "rechecking" (dto.ts:770). end() adds the phase usage to the run usage (addUsage, judge.ts:462) and to summary.phases.

### 6.11 Run line

Plain review and re-review show: "N posted threads to resolve" and "M to withdraw". After Q2 (b), "to resolve" counts a fixed finding (a reply and a resolve) and an outdated one (a resolve only). "to withdraw" counts an invalid finding. With no thread to resolve, the text is "M posted threads to withdraw". The text is in countText and rereviewCount of src/web/review/model.ts (built in WP-RK2). A re-review also counts a proposal that was stored before the phase existed as a thread to resolve.

### 6.12 Stats

PostOutcomes gains `withdrawn`. A posted finding is withdrawn when a confirmed post resolved its thread (resolve_root = root, resolve_state done), and that post's reply item has one of these:
- recheck.verdict invalid.
- origin discuss with resolve true.

Withdrawn findings leave "addressed" and the Y of AC-R28. scripts/eval/local.ts imports stats.ts (local.ts:21), so the local set builder gets the same rule.

As built (WP-RK3):
- stats.ts exports `WITHDRAWAL`, the SQL test of a withdrawal reply. reviewStats and the local set builder both use it.
- reviewStats counts a withdrawn finding only for an inline post, because a general comment holds many items. The finding leaves `addressed` and gets the outcome `withdrawn`. `PostOutcomes.withdrawn` is a required key.
- A later reopen of the thread does not undo the withdrawal: the resolve step of the reply stays done.
- Settings, Review quality shows "N withdrawn" apart, like "N pending", and only above zero. No text that always shows changed, so the screenshot stays.
- The local set builder keeps its rule that a posted withdrawal reply makes a trap, with no resolve needed. It now also takes the reply of the re-check phase for an invalid finding. For a talk, it tests resolve true in place of the judgement settled. discuss.ts sets both together since its first version, so no stored case changes, and LOCAL_RULES stays.

### 6.13 Prompt version and docs

- REVIEW_PROMPT_VERSION becomes 2.10 (review.ts:27), because the re-review finder loses the posted line.
- BRIEF.md:65 and BRIEF.md:488 change.
- A new "Re-check posted findings" bullet goes after BRIEF.md:471.

### 6.14 As built (WP-RK2)

- Gate (Q4 (a)): `RECHECK_POSTED` in jobs.ts is true since Gate G-RK3 passed. `ReviewJobsOptions.recheck` replaces it for the tests and the eval. With it false, `Job.posted` is empty, so no phase starts and no proposal is written. The re-review finder has no posted findings (6.1), and the prompt is 2.10 (6.13). Neither depends on the gate. So with the phase off, "Review changes since" proposes no resolve for a fixed posted finding.
- Input (6.1): `unanswered()` reads SQL.posted with no limit, keeps the rows of 4.1, and then cuts to MAX_EARLIER. The older rows over the cap give one coverage.notChecked line: "N older posted findings got no re-check. One run checks at most MAX_EARLIER."
- Phase (6.2): it runs before the folder of the second run of the variant "twice" exists. The app writes context/posted.md with the untrusted-data banner before the phase and removes it after the phase. So no finder sees the file, and "twice" runs one phase. The phase gets its own rl-git server entry with BASE at the merge base, also in a re-review. Its context block has no history, questions, or re-review line.
- Events (6.2): the IDs start with "recheck:" (RECHECK_EVENT in src/shared/run-log.ts). Their seq counts from -1,000,000, so they sort before the finder events of every arm. They are never part of a finder outcome, so the unread-file count ignores them. `eventPhase` still reads them as finder events: the Log group "Re-check" is WP-RK4.
- Validation (6.7): the phase validates in steps(), because the blobs need the workspace. judge.ts exports `readBlobs` for it. The result with the phase usage stays on `Job.recheck`.
- Failure (6.8): the kind in the line is the CLI error kind, for example usage_limit or max_turns. A result that does not parse gives "schema". A thrown error gives "process". A cancel before or during the phase ends the run as cancelled.
- Run end (6.9, 6.10): end() adds the phase usage to every ending. With a result, it puts the phase first in summary.phases, adds the lines to coverage.notChecked, and applies table 4.3. `recheckProposals` plans the writes from the threads as they are at the run end. A thread that no longer meets 4.1 gets nothing: this includes a thread that another person answered during the run. The lines of table 4.3 go to coverage.skipped, as keptText of the other writers does.
- Table 4.3: an open verdict discards an untouched proposal with discardedBy ai. A later closing verdict can then make a new proposal. drafts.ts userDraft reads only another discard as the user's decline. A closing verdict replaces an untouched proposal through placeReplies (SUPERSEDE).
- Outdated (Q3 (a)): the proposal has no text and no tick. items.ts refuses to accept it until the user ticks the box ("Write the reply first, or tick Resolve after posting."). An accepted proposal without text and without a tick posts nothing (publish/plan.ts).
- Fake CLI: the schema kind "recheck" (properties.rechecked) and the scenario field `recheck`. The echo gives open for each ID of the "Posted findings:" line.
- The eval: see section 6.15.

### 6.15 As built (WP-RK3, eval)

- `bun run eval -- --recheck` passes `recheck: true` to the review jobs, and `--no-recheck` passes `recheck: false`. Without either flag, the default of the app applies (on). Each result records `requested.recheck`. A result without it ran before Gate G-RK3, so `--resume` reads it as off.
- Recording: the re-check call has its own kind and its own file, `<case>-<repeat>-recheck.json`. The finder calls keep their numbers. So one recording replays with and without the phase. `--replay-find` runs the re-check call live, as it runs the verify calls.
- Closes: a run records `resolves` (proposals with origin resolve) and `answerCloses` (answer drafts that propose the resolve). verdictOk counts a close of either kind. A result file without `answerCloses` scores as before.
- Thread turn: the run gives each posted earlier finding `unanswered`, from the seeded comment rows and the rule of 4.1 (`threadTurn`). The stored cases need no rebuild and keep their fingerprint.
- New rows of eval:compare: "unanswered closes", "answered closes", "re-check done", and "re-check cost". The first counts the closes on unanswered threads, per repeat. The second is the share of answered threads with a close. The third is the share of case runs with an unanswered thread whose phase finished. The fourth is the phase cost per case run that ran it.
- A phase that did not finish has `failed` with the kind in its entry of summary.phases. "re-check done" reads it.
- `eventPhase` gives "recheck" for the events of the phase, so the opened-file counts of the eval leave them out. The Log still shows them in its first group.
- Limit of the set: a case keeps only the replies of the PR author in the thread of a posted earlier finding (local.ts caseThreads). So a thread where you wrote the newest message after an answer reads as answered in the eval. A thread that only another reviewer answered reads as unanswered.

## 7. UI

- Where: the existing reply card under the thread in the PR view (src/web/review/ReplyDraft.tsx), and the run result line. No new panel.
- Labels: ORIGIN.resolve becomes "from the re-check" (ReplyDraft.tsx:197). The history label becomes "the re-check proposal" (history.ts:75-76).
- Run log label "Re-check" (src/web/review/RunLog.tsx:224). Phase text "Re-checking posted findings…" (model.ts:873-876).
- Per-thread actions stay as they are:
  - "Post and resolve" = a (accept) with the box ticked, then Post.
  - Edit is e.
  - "Keep open" is d (discard), or untick the box.
- Bulk: none in v1.
  - An accept is one key, and n and p move between cards.
  - The post confirm posts every accepted draft at once.
  - A bulk accept of public withdrawal texts would post text that the user did not read.
- New commits after the run: the Code changed marker shows when the anchor turns orphaned (stale.ts:26-36). The inbox New commits chip asks for a run, and the next run replaces or discards untouched proposals (table 4.3).
- A new message before the post: the draft is out of date. Confirm leaves it out, and "Reply to the newest as is" exists (thread-outcome.md section 8).

### 7.1 The card of an outdated finding (2026-12-16)

- Reason: the old card had an unticked box, and Accept without the tick gave an error. It showed the reason two times.
- The card applies to an outdated proposal with status new, no edit, and no tick (shared/review.ts codeGone). A proposal that the user accepted, edited, or ticked keeps the old controls.
- Text: "Claude no longer finds this code", "Checked at <short hash>.", and the reason one time. A proposal without recheck.head shows no hash.
- Resolve thread (x) clicks the Resolve button of the thread footer. So it makes one write, with the same confirm and errors. The resolved thread hides the card and reads Resolved. The proposal keeps status new, as each untouched draft of a resolved thread does, and a Post never takes it. A reopened thread shows the card again.
- Keep open (d) discards the proposal and writes nothing to Bitbucket. The card folds to one line with Restore. Table 4.3 gives the rule for later proposals. An answer draft of a review can also follow.
- a and e do nothing on this card. A message names the keys x and d.
- The outcome line reads "Resolve proposed".
- The excerpt says "Code as it was when the comment was written.", also when Bitbucket does not mark the anchor as outdated.

## 8. Safety and failures

| Case | Behavior | Where |
|---|---|---|
| Run end | A proposal is status new, never accepted. | rereview.ts |
| Post | Only accepted items go out. The confirm shows the exact text and the resolve. The AI mark applies when it is on. | plan.ts:28-30, 119-143 |
| Order | The resolve runs only after the reply is confirmed. A failed reply sends no resolve. | outbox.ts:77-78 |
| Another person resolved the thread first | A text proposal is resolved-since and leaves the plan. A resolve-only proposal reads done and sends no PUT. | stale.ts:25, provider.ts:616 |
| Version changed (409) | resolve_state failed, "Resolve again". Not observed on 9.x (U63). | provider.ts:622, outbox.ts:685-690 |
| Permission denied (401, 403) | failed, with the refusal text. U66 unverified. | provider.ts:623 |
| Comment gone (404), or PUT without effect | failed. | provider.ts:619, 624 |
| Another person's thread | No proposal. | rereview.ts:93 |
| Text | No token reaches a run. No app scrub exists. Prompt rules and MAX_NOTE apply, and the user reads the text in the confirm. A pattern filter is not added: it would be a heuristic. | catalog.ts:1116-1117, validate.ts:431 |
| Snapshot | Same sanitized snapshot. Read-only. | BRIEF 3.5 |

## 9. Measurement

- Local set: 17 re-review cases with 34 scored posted findings.
  - 30 have an author reply, and the user resolved all 30.
  - 4 have no reply, and all 4 stayed open.
  - So under 4.1, the 30 belong to the answered path, and the re-check gets 4 threads.
- verdictOk counts only origin resolve proposals (scripts/eval/run.ts:893-898, score.ts:645, 686-688). An answer draft blocks a proposal on its thread (rereview.ts:89), so today's score mixes two paths. Baselines: "always propose" is 30/34, "never" is 4/34. No result file records a verdictOk number: not recorded.
- Truth limit: a resolve can follow a fix or a withdrawal. eval:label labels findings, not earlier verdicts (label.ts:4-6). No truth for invalid exists.
- Replay: --replay-find fails a call that has no recording (run.ts:674-689). The re-check call must run live in a replay, as verify does. Built in WP-RK3 (section 6.15).
- Eval changes (built in WP-RK3, section 6.15):
  - Count a close per thread: a re-check proposal, or an answer draft with resolve.
  - Report the 4 unanswered threads as a false-close guard.
  - Optional WP-RK5: add hand-written synthetic cases: a wrong finding on correct code, a finding that a later commit fixes, and a finding that is still open.
- Default or opt-in: Q4.

## 10. Work packages

Run them in order, one implementer at a time. Each package ends green on `bun run check`. Tests use fakes only.

| WP | Scope | Files | Tests | Tier |
|---|---|---|---|---|
| WP-RK-D | Docs | docs/plans/review-v2/recheck-findings.md, BRIEF.md (65, 488, after 471), docs/plans/thread-outcome.md (section 4 writer row, section 9 partition note), docs/plans/review-v2/review-ledger.md, CLAUDE.md status | None | implementer |
| WP-RK1 | Contracts, rules, validator (additions only) | src/shared/review.ts, src/shared/dto.ts (RunPhase, phase, PostOutcomes.withdrawn, ReplyPayload.recheck), src/server/review/catalog.ts, src/server/review/validate.ts | tests/review/validate.test.ts (every 6.7 rule), schema parse of old results | implementer |
| WP-RK2 | Wiring, phase, proposals, prompt 2.10 | src/server/review/prompt.ts, context-files.ts, rereview.ts, jobs.ts, judge.ts (comments only if needed), tests/support/fake-claude.ts | tests/review/recheck.test.ts (new): same-head plain review with invalid; re-review with fixed; table 4.3 row by row; an answered thread goes to questions.md only; phase failure and cancel; the variant twice runs one phase; MAX cap. Update rereview.test.ts:862-951, prompt.test.ts, fake-claude.test.ts, answered.test.ts, verify.test.ts | implementer-xhigh |
| WP-RK3 | Stats and eval | src/server/review/stats.ts, src/web/settings/ReviewQuality.tsx, scripts/eval/run.ts, score.ts, local.ts, seed-runs.ts | stats tests for withdrawn, tests/eval/rereview.test.ts, local.test.ts, seed-runs.test.ts, replay of the re-check call | implementer |
| WP-RK4 | UI, e2e, user docs | src/web/review/ReplyDraft.tsx, model.ts, RunLog.tsx, src/web/pr/history.ts, scripts/demo.ts, README.md, CHANGELOG.md, docs/screenshots/, docs/smoke-r3.md (step 11) | tests/web/review.test.ts, tests/web/outcome.test.ts, tests/e2e/recheck.e2e.ts (new): r on the same head gives the card, then accept, Post, and the fake Bitbucket sees the POST before the PUT; an answered thread gets no card; a second run with open removes the untouched card. Run bun run test:e2e and bun run screenshots | implementer |
| WP-RK5 (optional) | Synthetic re-check eval cases | fixtures or eval-seeds files, scripts/eval/cases.ts if the schema changes | tests/eval/* | implementer |

## 11. Gates and live facts

- G-RK1: `bun run check` after each package, and `bun run test:e2e` after WP-RK4.
- Bitbucket: no new gate. U62, U64, U65, and U67 are recorded. U66 and U56 stay unverified, and the design does not depend on them.
- U-RK1 (new, real CLI): the CLI accepts recheckJsonSchema with `--json-schema`, and it fills reply for invalid (like U68, integration-check.md:399). Run: `bun scripts/gate/claude-checks.ts --only U-RK1`. Dry run: `bun scripts/gate/claude-checks.ts --dry-run --only U-RK1`. Output: `.gate0/v3-local/results.urk1.json`. Own call cap: URK1 1 (haiku). PASS on 2026-12-11 (CLI 2.1.341): integration-check.md, section "Re-check of posted findings".
- Smoke (user): post a wrong finding on a test PR. Press r on the same head. Expect a reply draft with "Resolve after posting". Accept and Post. Check the reply and the resolve on the PR.
- G-RK3 (paid): passed on 2026-12-11 under the rescore of section 11.2. The planned set was the 17 re-review cases, A = the code before the phase, B = this design with the phase on. Proposed pass:
  - B makes no close on the 4 unanswered threads.
  - The closes of the answered path on the 30 threads do not fall.
  - The phase cost per case is reported.
  - These thresholds are proposals.

### 11.1 Gate G-RK3: the run plan (WP-RK3)

Ran on 2026-12-11 (section 11.2). Each command below with `--real` uses the plan quota and needs the user's go.

Arms:
- X is the commit of main that the branch sits on. `git merge-base origin/main <B commit>` prints it.
- A is the app code at X with the eval harness of B. The harness of X records no answer draft, so it cannot score the second rule.
- B is X with the commits of WP-RK2 and WP-RK3, run with `--recheck`.
- Checked on 2026-12-11 with the fake CLI, with X at a5b2292: the app code of X with run.ts, score.ts, and compare.ts of B passes its own tests/eval/rereview.test.ts (14 pass, 0 fail). That test covers `resolves` on A. B does not change validate.ts and drafts.ts, so both arms write an answer draft the same way. Do this check again when X moves.

Case set: the 17 stored re-review cases of the local set, in `<set>/rereview/`. Both arms get the same `REVIEW_LOOP_EVAL_LOCAL=<set>`. The set needs no rebuild: the run computes `unanswered` itself. `bun run eval -- --set local --rereview` without `--real` prints the plan with the case count and starts no run. A set from a later `eval:local --freeze` build can hold more re-review cases (docs/eval/local.md, "Grow the set"). Then use the printed count in the formula below.

Commands:

```
git worktree add <A folder> <X>
git -C <A folder> checkout <B commit> -- scripts/eval/run.ts scripts/eval/score.ts scripts/eval/compare.ts
cd <A folder> && bun install
REVIEW_LOOP_EVAL_LOCAL=<set> bun run eval -- --real --set local --rereview --model claude-opus-5-5 --effort medium --repeat 2 --out <results>/g-rk3/a
cd <B folder>
REVIEW_LOOP_EVAL_LOCAL=<set> bun run eval -- --real --set local --rereview --recheck --model claude-opus-5-5 --effort medium --repeat 2 --out <results>/g-rk3/b
bun run eval:compare <results>/g-rk3/a/<file>.json <results>/g-rk3/b/<file>.json
```

- The A folder must not run `eval:local` or `eval:ab`: only the three harness files come from B.
- `--model claude-opus-5-5 --effort medium` follows measurement.md ("All arms get the same `--model <id>` and `--effort medium`"). `--repeat 2` is a proposal.
- A run that the usage limit cuts continues with `--resume <result.json>` and the same flags.
- Open: measurement.md B8 (holdout and rolling control, 2026-12-10) is newer than this plan, and this plan does not apply it. The user decides if G-RK3 needs holdout re-review cases.

Validity, checked first. Without it, rule 1 passes with nothing checked: a failed run or a failed phase makes no proposal.
- "failed runs" of B is 0.
- "re-check done" of B is 100%. Each case run with an unanswered thread then has a re-check phase that finished.
- The same row of A reads 0%, because A has no phase.

Pass rule, read from the eval:compare table. Each threshold is a proposal until the user sets it:

| Rule | Row | Proposed threshold |
|---|---|---|
| 1. No false close | "unanswered closes" of B | 0 in each repeat. The set has 4 unanswered threads, and all 4 stayed open. |
| 2. The answered path does not fall | "answered closes" of A and B | The mean of B is not below the mean of A. No noise margin is set: one thread is 3.3 points of 30. |
| 3. Cost | "re-check cost" of B, and "cost per case" of A and B | Reported only. No limit is set. |

Watch rows, with no threshold: "re-raises" (section 13: the finder of B does not see the posted findings), "verdict ok", and "failed runs".

Cost and time:
- Formula: 17 cases x repeats x 2 arms. With `--repeat 2` it is 68 case runs.
- The eval docs record the cost of review cases only (docs/eval/results.md, both at effort medium): $1.59 and 3.8 minutes per case run (run C1b, 2026-11-16), and $2.63 and 5.3 minutes (baseline r6, 2026-11-25).
- With these numbers, 68 case runs cost $108 to $179 and take 4.3 to 6.0 hours in sequence.
- No doc records the cost of a re-review case run. A re-review reads only the new commits, so the real cost can be lower. This is not measured.
- The cost of the phase is not measured (section 5). It adds one process with the verifier model for each B case run with an unanswered thread: at most 4 cases x repeats. Its turn cap for one finding is 13.

### 11.2 Gate G-RK3: the result (2026-12-11)

Result: PASS under the rescore of rule 1 (user decision, 2026-12-11). The phase ships on by default (Q4 (a)).

Run: set r6, the 17 re-review cases of the local set (fingerprint 26e0e9d00682), CLI 2.1.339, `--model claude-opus-5-5 --effort medium --repeat 2`. Arm A ran prompt 2.9 without the phase, and arm B ran prompt 2.10 with `--recheck`. Results: `eval-results/g-rk3/a` and `eval-results/g-rk3/b` (not in git).

- Validity: "re-check done" reads 0% for A and 100% for B, and "failed runs" is 0 in both arms.
- Rule 1 as written failed: B closed 10 of 10 unanswered posted findings (5 findings, 2 repeats). The truth was wrong. Set r6 labels a posted finding "open" from the Bitbucket thread-resolved flag. Later commits fixed all 5 findings: an investigator checked the diffs, and arm A without the phase also proposed to resolve them ("unanswered closes" 5.0 per repeat in both arms).
- Rescore (user decision): rule 1 reads the later state of the code, not the thread flag. B gives 10 of 10 correct verdicts and 0 false closes.
- Rule 2 passes: answered closes 83.3% (A) to 85.0% (B).
- Rule 3, reported: the re-check costs $0.143 per case run with the phase. The cost per case is $0.882 (A) and $0.871 (B).
- Watch row: must-find union recall 80% (A) to 60% (B) at k=2 is noise. The 5 must-find cases ran no re-check, and the difference is 1 bug of 5 per repeat.
- Synthetic posted set (WP-RK5, `eval-results/g-rk3/synthetic/r1` and `r2`): 8 posted findings, 2 per verdict open, fixed, invalid, and outdated, 2 repeats, same CLI, model, and effort. 16 of 16 verdicts match the known verdict, and both open findings stay open in 4 of 4 runs. Cost $1.60.
- Truth rule: the thread-resolved flag is no truth for "still open" (docs/eval/local.md).

## 12. Questions for the user

1. Where does the check run? (a) A re-check phase in every review run with unanswered posted threads, plain and "Review changes since". This adds one more Claude process, with unmeasured cost (recommended). (b) Inside the finder of both entries. No extra process, but it changes the finder prompt and five variant paths. (c) Only "Review changes since", inside the finder, as today. (d) Only a button "Re-check posted findings".
2. A fixed finding gets: (a) a resolve only, with no text, as today (recommended). (b) A resolve and the reply "Fixed at <short hash>. Thanks."
3. An outdated finding (its code is gone) gets: (a) a resolve proposal with the box unticked (recommended). (b) Nothing, as today. (c) A resolve proposal with the box ticked.
4. How does it ship? (a) Default on after U-RK1 and G-RK3 (recommended). (b) An Experimental switch first. (c) Default on now, measure later.

Answers (the user, 2026-12-10): Q1 (a), a re-check phase in every review run with unanswered posted threads. Q2 (b), a fixed finding gets the reply "Fixed at <short hash>. Thanks." and a resolve; this changes the fixed rows of 4.2 and 6.9 to a reply draft. Q3 (a). Q4 (a), default on after U-RK1 and G-RK3.

## 13. Risks

- A wrong "invalid" posts a public withdrawal of a true finding after the user's two clicks. Only the user's reading guards this in v1.
- The prompt-version bump to 2.10 splits the Review quality rows.
- Found in WP-RK2: the finder of a re-review no longer gets the posted findings, and a re-review has no history.md. Only pr-context.md shows their threads. So the finder can raise a posted point again, also with the phase off. Watch reRaises in G-RK3.
- Under "unanswered only", the local set gives 4 threads, all left open. That is a false-close guard only. No truth for "invalid" exists without WP-RK5.
