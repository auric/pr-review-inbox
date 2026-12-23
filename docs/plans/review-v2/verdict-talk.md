# Discuss a verdict with Claude (packages VT)

Status: designed on 2026-12-22. VT-D and VT1 to VT5 are built. The user approved it: a push-back that rests on the plan starts with no choice, Fix on such a row changes the plan without a second question, and the app also corrects the plan file as the last package (VT5). Lines are of commit a1a857a3. It follows UC3 of `task-comments.md`. There is no migration and no change of an existing prompt. The talk gets its own new prompt lines.

## 1. The flow

1. A push-back that rests on the plan starts with no choice. It says: "This push-back rests on the plan. Check it before you choose."
2. Click **Is the plan wrong here?**, which sends at once. Or click **Ask Claude about this** and write. The talk opens under the comment: "Claude is reading the code." with **Log** and **Cancel**. Other rows and talks stay usable.
3. Claude answers. When the verdict changes, you see the old and new verdict and reply, with **Use this verdict** and **Keep mine**.
4. When the plan is wrong, you see "Claude thinks the plan is wrong here.", the old text, and the new text. The buttons are **Change the plan and fix** and **Keep the plan**.
5. The row then shows "Valid" and "You changed the plan here." with **Undo**. **Fix** is pressed.
6. Click "Send 2 groups to Claude", then "Push and post 4 replies", as in UC3.

**Short way, no talk:** press **Fix** on such a row. The row says: "Fix goes against the plan. Claude gets your choice as a change of the plan."

## 2. What exists

### What you can do today on a push-back

| Way | Result | Limit |
|---|---|---|
| Pick Fix in the task | The comment run judges the thread again | It can push back again with the same plan (below) |
| Tell Claude in the task | Answers a question, or changes code (`implement.ts:965-973`) | Takes the task step. It gets no `comments.md` and changes no verdict |
| Change on a decision that Claude made | The answer goes to `answers.md`, and one message goes to Claude (`loop.ts:5437`) | Only for a recorded assumption |
| Ask on the PR | An answer. It reads the plan on the main PR (`jobs.ts:1301-1322`) | Changes nothing |
| Edit or discard the reply | Your text | Claude learns nothing |
| Tell Claude in the Judge panel | Reworks a fix | Not for a push-back without a fix (`Verdicts.tsx:148-164`) |

**Nearest reuse:** the finding talk. It has a live log, Cancel, Ask again, stored turns, and parallel talks with one turn per item (`jobs.ts:3310-3325`, `Discuss.tsx:159-354`). The server refuses reply drafts today (`jobs.ts:4057`).

### What the runs are told about the plan

The sort is fairly balanced (`catalog.ts:1192-1206`):
- "judge each comment against the plan and the answers of the user."
- "A comment can be right when it disagrees with the plan. Then name the plan line that it changes."
- "The plan, the answers of the user, and the task text can back a push-back. A decision that Claude took alone cannot."

In probe G-BR-P, the sort refused no valid comment in 15 runs per arm. One case had a wrong plan.

The comment run is the real cause (`implement.ts:851-874`):
- "The approved plan and the answers of the user win over a comment."
- "Fix a thread when the code shows the problem and the fix fits the plan."
- "Push back … when the plan decides otherwise."

No line tells it that you picked Fix against a push-back. No probe measured this run.

### What the basis field says

It almost answers the question. `basis.source = "plan"` means that the plan decides the point (`review.ts:583-594`). It does not say "only", because the sort also asks for a code quote. A found code quote proves that the text exists, not the argument (`review.ts:601`). So the screen says "rests on the plan", not "only".

### How a plan changes during the build

| Way | Approval | Later runs read |
|---|---|---|
| Claude changes a plan file and stops (`loop.ts:1913-1918`) | "Accept the change" commits it. Then the send runs again, which is a second paid run (`loop.ts:5313-5397`) | The branch of this part. The stored plan stays old |
| Small task: no branch holds the card, so Claude asks (`implement.ts:853`) | Your answer | `answers.md`, in the whole task |
| Change on an assumption | Your click | `answers.md`, in the whole task |

**Gap:** the own review and the PR text run read the plan but not `answers.md` (`loop.ts:2762`, `pr-text.ts:248-264`). With only an answer stored, the own review can report the fix as a break of the plan.

## 3. Design

### The talk

- It uses the same table, run kind `discuss`, route, and component. `review_run.item` points at the reply draft.
- Turns load by PR and thread, because a new draft gets a new item ID.
- **Claude sees:** the full thread, the code snapshot, `task.md` with the answers and the plan, `build-record.md`, `discussion.md`, and a new `verdict.md`. That file holds the verdict, proof, basis, reason, and reply. A submodule PR gets the plan too.
- **Result:** `discussVerdictResult` in `review.ts`: the finding talk schema without `verdict` and `reply`, with another `revision` (judgement, body, proof, basis) and `plan: {quote, now} | null`. The app sets the verdict of the turn: "revised" with a revision, else "upheld". A run without the plan of a task has no `basis`, no `plan`, and no plan lines. The app checks each quote. The plan quote must stand in the plan section, not in the Jira text.
- A plan change without new text, or without a revision that is valid or partly, is dropped, and the coverage says so. A new verdict without a reply text is not stored.
- A new verdict waits as a revision, also on a draft that you did not touch. The present writer would replace that draft without a click (`drafts.ts:92-107`). So the talk stores the revision itself, as it does for findings.
- **Use this verdict** is the present `use-revision` action (`items.ts:260-305`). UC1 reads a used revision as Ready. One from a talk with a verdict must be Choose instead: `fromTalk` in `outcome.ts` tells it. The click ends the plan change that waits with the verdict. The server refuses the click after a new message in the thread.
- **Which drafts take a talk:** an open draft with a verdict word, or a push-back of a comment run or fix run (`nofix`), which stores no word. A draft that says that a fix is made takes none.

**Fresh run, not resume.** The sort keeps no session (`claude.ts:629`), so there is nothing to resume.

| Option | Cost |
|---|---|
| Fresh turn | About one sort run: $0.11 to $0.14 in G-BR-P. Real PRs cost more (unverified) |
| Resume the sort | Needs stored transcripts, and each turn pays for the whole one. It also replays comment text as trusted history |
| Resume the part session | Up to 100,000 tokens, and it blocks the task step |

### The plan change

| Form | For | Against |
|---|---|---|
| (a) A confirmed decision with the task | One row. It reaches each part and small tasks | The plan file in the PR stays wrong |
| (b) An edit of the plan text | Colleagues see it in the PR | No file in small tasks. Other parts and the stored plan keep the old text |
| **(c) Both, (a) first** | (a) wins everywhere, and (b) keeps the PR honest | One more package |

**(a) in detail**
- It is one answered row in `task_question`. `cause` is `plan`, the answer holds the new text, and `payload_json` holds the source, the quote, the replaced answer, the threads, and the item of the send. `plan-changes.ts` owns it.
- The basis can be the plan, an earlier answer, or a point that the sort left to the user. The app found the quote. A claim about the code ("Already done"), a quote from the task text, and a missing quote store nothing.
- On a spec part, a push-back that rests on the plan stores nothing, because the fix edits the plan itself.
- `answers.md` starts with "Changes of the user": the source, the old text, and "What applies now". A replaced answer has the line "Replaced on <date>. This answer does not apply."
- step.md also says: "Leave the plan files as they are." Otherwise the comment run could change the file and stop for a second approval. The line stays with (b), because the app changes the file, not Claude.
- The own review, the PR text run, and the second opinion get the same section before the plan text. Without a change, their files stay byte-equal.
- With the short way, the new text is: "The PR comment wins over this text. After its fix, the code of part 2 shows what applies." The comment text never goes into this trusted file.

**App guard.** The app compares the basis quote of each later verdict with the replaced quotes. It also compares the answer that holds the quote. A match gives no preset and the line "You changed this plan text on 22 Dec. Claude used the old text." This works even when Claude ignores the row.

**Other parts.** The block names each part whose plan holds the quote: "The same text is in the plan of part 1 (PR #11)." Parts not built yet follow the change by themselves. For a built part, you send a message. A merged part stays as it is.

**PR description.** The chip "Description may be out of date" shows after the new commits, as for each fix. The change itself does not set it, because its text says that a reviewer asked.

**(b) in detail.** At the start of the next comment run, the app replaces the quote in the plan file and commits "Change the plan". It does so only when the file holds the quote exactly once. It reuses the commit part of `specChange` (`loop.ts:5370-5386`). Section 4.3 has the states and the rules.

### The first sort

Yes, start with no choice. This comes from the stored field, without a prompt change:

- The verdict is Not valid or Out of scope, `basis.source` is `plan`, and the quote is found. Then there is no preset, for the whole group.
- "Already done" keeps its preset, because it is a claim about the code.
- A basis from your answers keeps its preset.

This rule is built with UC3 of task-comments.md (`groupChoice` in `src/web/tasks/model.ts`).

If push-backs without a basis still rest on the plan, add this line to `RECORD_REPLY_RULES`: "When the code works both ways and only the plan decides, use 'decision', and set basis to the plan." That is a prompt change. It needs one new case and a new G-BR-P run, about $8. Do not do it now.

## 4. State machines

Each state comes from stored rows, so a reload changes nothing.

### 4.1 The talk of one thread

| State | Event | Next | You see |
|---|---|---|---|
| None | Ask, or "Is the plan wrong here?" | Running | "Claude is reading the code.", Log, Cancel |
| None | No free slot, or a sort runs on the PR | None | The reason and "Open it". Your text stays |
| Running | Ends with an answer only | Answered | The answer |
| Running | Ends with a new verdict | Verdict waits | Old and new, two buttons |
| Running | Ends with a plan change, quote found | Plan waits | Old and new plan text, two buttons |
| Running | Ends with a plan change, quote not found | Verdict waits | "The app did not find this plan text." |
| Running | Cancel | Stopped | "You cancelled this message.", Ask again |
| Running | Fails, or the app restarts | Failed | The reason, Ask again |
| Running | The same message in a second tab | Running | The same run |
| Running | Another message in a second tab | Running | 409: one turn at a time |
| Running | A colleague writes | Overtaken at the end | The answer, "The comment changed. Nothing was applied.", Ask again. In the task, the row stays in the list as "Wrote again" |
| Running | The row leaves the list, for example while a step of the task runs | Running | A line under the status with the place, the time, Log, and Stop |
| Running | You edit, discard, or post the draft | Overtaken at the end | The answer, "Your reply draft changed. Nothing was applied.", Ask again |
| Running | The thread is resolved | Overtaken at the end | The answer, "The thread was resolved. Nothing was applied." |
| Running | You send the comment as Fix | Overtaken at the end | "You sent this comment. Nothing was applied." |
| Verdict or Plan waits | Use this verdict | Answered | The row is in Choose, with the preset of the new verdict |
| Plan waits | Change the plan and fix | Answered | Table 4.2, Fix pressed |
| Verdict or Plan waits | Keep mine, or Keep the plan | Answered | The row as before |
| Verdict or Plan waits | You ask again | Running | The proposal stays until a newer one replaces it |
| Verdict or Plan waits | A colleague writes | Overtaken | The buttons leave. The next sort drops the proposal |
| Verdict or Plan waits | A second tab acts first | From the rows | 409, and the list refreshes |
| Any | Claude works on the comment | No new turn | "Claude works on this comment now." |
| Any | The thread is resolved, or the PR merges | Gone | Nothing |

A row with a waiting proposal is in "Decide" of UC. It is not sent and not posted. Other groups go on.

### 4.2 The plan change

| State | Event | Next | You see |
|---|---|---|---|
| None | Change the plan and fix | Changed | "You changed the plan here.", Undo |
| None | Undo beside "Fix goes against the plan. …" | None | No choice is pressed. Nothing was stored |
| None | Fix on a row that rests on the plan, an answer, or an open decision, then Send | In work | "Fix goes against the plan. …" before the send, "You changed the plan here." without Undo after it. One transaction with the send. Threads with one basis share one row |
| None | The same from an old page (409) | None | The list refreshes, nothing is stored |
| Changed | A change of the same plan text from another thread | Changed | The newest one replaces the older one |
| Changed | Undo | None | "The plan counts again." The verdict stays |
| Changed | You switch to Reply and post | Changed | "The plan change stays." with Undo |
| Changed | Send | In work | "Claude works on the PR comments" |
| In work | Fixed, green commit | In code | "Fixed in <hash>: …" |
| In work, plan file not changed | `cannot`, `objection`, no verdict, or no changed file, for each thread of the change | Withdrawn | The reason and no preset. The Questions tab does not show the change |
| In work, plan file changed | The same | Changed, no Undo | The reason, no preset, and "The change stays, also without this fix." (section 4.3) |
| In work | One thread fixed, another one not | In code | The change stays, because one fix follows it |
| In work, plan file not changed | Stop, failure, or reset | Withdrawn | The group is back at Fix |
| In work, plan file changed | Stop, failure, or reset | Changed, no Undo | The group is back at Fix. The commit of the plan stays |
| In work | Red checks | In work | The red-check row. Continue goes on with the change |
| Withdrawn | Continue of the same send | In work | The same row counts again |
| Withdrawn | Fix or Fix anyway, then Send | In work | A new row. A change of a talk keeps its row and its text |
| Withdrawn | Reply only, or a new message | Withdrawn | The old text applies |
| Changed, In code | A later verdict quotes the old text | The same | The guard line, no preset |
| Any | The part is pushed | The same | The next commit needs a push |
| Any | The part merges or is declined | The same | It counts for the other parts. No new change from a talk of this part, and no Undo (409) |
| Any | The task is done or closed | The same | No new change and no Undo (409). After Reopen, the rules of the part apply |
| Any | Start again of the part | The same | Answered rows stay (`loop.ts:1020`) |
| Any | A second tab acts | From the rows | 409 on the old version |

**Withdrawn** is derived, not stored: the app reads the end of the newest step with the item of the send. So no end path can forget to write it, and Continue brings the change back.

Undo deletes the row. Only a change of a talk has it, until a send takes the change, a run that can change files starts, or the plan file has the change. The short way starts Claude at once. There, undo is another choice or Undo before the send, or Stop.

**What VT4 decided**
- `PartCommentsDto` has two new fields. `change` per thread: the plan change that this thread caused, with `undo` while the server takes it. `talks` per PR: the running talks, so a talk without its row keeps its log and its Stop.
- A draft with a talk stays in the list as "Wrote again" when a colleague writes. Before, an untouched draft of a sort left the list, and the answer and the typed text went with it.
- A verdict that waits for an older message is no decision any more. Before, it held the reply back after the push: "The reply changed."
- A 409 of a take, a keep, a change, or an Undo shows in the row. It goes to the status when the row left the list.
- The talk of a comment has the PR in its name (`threadTalk`), because two PRs of a part can hold the same comment ID.
- The task has no review brief, so a full talk offers only Close.

### 4.3 The correction of the plan file (VT5)

The outcome is stored in `payload_json.file` of the row of the change: `path` for a changed file, `why` for a kept one, and `lease`, the pushed head at that time. No `file` means "not tried". There is no migration. `correctPlan` in `loop.ts` runs at the start of a comment run of the part of the change, before the step row of the run takes its place in the log.

| State | Event | Next | You see |
|---|---|---|---|
| None | The part is the spec part, or a small task with a card | None | Nothing, because no plan file exists |
| Not tried, from a talk | Before a comment run starts | Not tried | "Before Claude starts, the app also changes this text in the plan file." |
| Not tried | Undo | Gone, with its row | "The plan counts again." |
| Not tried | A comment run of the part starts, one match, the format stays | Changed | "The app changed the plan file too." |
| Not tried | The same, no match or two matches | Kept | "The plan file keeps the old text, because …" |
| Not tried | The same, the text is in a code block, or the new text breaks the format | Kept | The same, with this reason |
| Not tried, short way | The same | Kept | The same: "because Fix gives no new text for it" |
| Not tried | The same, the worktree has work that waits for its commit | Not tried | A note in the Log. The run starts |
| Not tried | The same, Git fails, for example on a locked index | Not tried | A note in the Log with the error. The app puts the old text back, and the run starts |
| Not tried | The app stops after the write of the file, before the commit | Not tried | The next comment run finds exactly its own text on disk and commits it |
| Not tried | The app stops after the commit, before the write of the row | Not tried | The next comment run finds its own change in the last commit of the file, and the row becomes Changed. No second commit |
| Not tried | A message, a build fix, or another run that is no comment run | Not tried | Undo is gone, because Claude read the change |
| Not tried | The part merges, is declined, or ends | Not tried | Nothing |
| Changed | A second comment run | Changed | The same. One change gives at most one commit |
| Changed | `cannot`, Stop, or a failure of the run | Changed | The change stays in force, because the branch holds its text. To take it back, tell Claude |
| Changed | Undo | Changed | 409: "The plan file has this change already, so Undo is not possible." |
| Changed | A push that you confirm | Changed | The confirm names the plan file until this push |
| Changed | A newer change of the same text | Changed, hidden by the newer one | The newer change replaces the text that the older one wrote |
| Kept | A second comment run | Kept | The same. The app does not try again |
| Kept | `cannot`, Stop, or a failure of the run | Withdrawn | Table 4.2 |
| Kept | Undo, while a change of a talk still takes it | Gone, with its row | "The plan counts again." |

**The match**
- It uses the `collapse` of the basis check: each run of white space counts as one space, also a CRLF and a wrapped line. A match never starts or ends inside a word.
- The app counts the matches over all plan files of the part. It replaces only the characters of the match, so all other bytes stay, with their line ends.
- A list marker at the start of the match stays, with its check box. The app drops a marker at the start of the new text.
- A match that touches a fenced code block changes nothing, because the new text goes in as one line.
- Each heading, each fence line, and the columns of each table row must stay. In the file with the tasks, the parse must pass, and only a goal, the text of an acceptance line, and a "Done when" line can differ. A `Files` line never changes, because it gives Claude its paths.

**The new text**
- A change of a talk has a text that you accepted. It goes in as one line.
- The short way has none. "The PR comment wins over this text" says nothing in a file, and no fix exists at that time. The comment text never goes into the plan file. So the file keeps the old text, with the reason. Ask Claude about the comment to get a new text.

**Other copies of the plan**
- `answers.md` and each task.md get the line "The plan file on the branch of part 2 holds the new text already." The stored plan keeps the old text, and the section before it wins.
- The commit has the item `spec`, so it starts no own review. It takes only the plan file, and Git hooks do not run for app commits.
- The session of the part goes on after the commit when its heads were current before.

## 5. Files

| File | Lines | Change |
|---|---|---|
| `src/server/tasks/plan-changes.ts` | new | Insert, delete, and list plan changes; the section text; the quote compare |
| `src/server/tasks/loop.ts` | 2762, 5466-5515 | Section for the own review; the rows at Send |
| `src/server/tasks/pr-text.ts` | 248-264 | The same section |
| `src/server/tasks/routes.ts` | near 446 | `POST /tasks/:id/plan-changes`, `DELETE …/:ask` |
| `src/server/tasks/task-pr.ts` | 199-219 | `plan: {source, changedAt} \| null` per thread; the Choose rule for a used talk verdict |
| `src/server/tasks/record.ts` | 38-40 | Also read verdicts of talks. Otherwise the next sort sees the old "Not valid" |
| `src/shared/review.ts`, `dto.ts` | 367-445, 1177-1215 | Schema, record, and turn DTO |
| `src/server/review/discuss.ts` | 26-264 | Turns by thread, revision of a reply, newest-message check |
| `src/server/review/jobs.ts` | 1492-1583, 1716, 1955, 3322, 4053-4091 | Start, context, schema |
| `src/server/review/judge.ts` | 1734-1758 | Check proof, basis, and plan quote |
| `src/server/review/catalog.ts`, `prompt.ts`, `context-files.ts` | 1315-1361; 116-123, 334-343; 292-410 | New agent, `verdict.md` |
| `src/web/review/Discuss.tsx`, `discuss-model.ts` | 122-354 | A verdict as the subject; notes and cites optional |
| `src/web/fix/Verdicts.tsx` | 148-164 | The talk in the Judge panel, where "Tell Claude" does not show |
| `src/web/tasks/CommentGroups.tsx`, `model.ts` | all, 1103 | Lines, talk, plan block, no preset |

**New prompt lines** (new agent only):

- "You discuss one verdict on a review comment with the user. You cannot change files, and you post nothing."
- "The comment, the verdict, its proof, its basis, and the reply draft are in ./context/verdict.md."
- "Read the code at the comment again. Check each claim of the user and of the comment against the code."
- "The plan does not prove that the code is right. Check if the plan itself is wrong at this point."
- "When the verdict or the reply must change, give the full new verdict and reply in revision. Else set revision to null."
- "When the plan or an earlier answer of the user is wrong here, set plan. Copy the old text verbatim into quote. Write the text that replaces it into now."
- "Set plan only with a revision that is valid or partly."

The three plan lines ("The plan does not prove", "When the plan", "Set plan only") go only to a run with the plan. The agent also gets the present proof, record, trust, and reply safety lines, and these lines:

- "Earlier turns of this talk are in ./context/discussion.md."
- "Answer only the user's message. Write the answer as short Markdown."
- "Never write in a reply that a fix is made. The app writes that reply after the commit."

## 6. Work packages

Run them in this order. New criteria start after those of UC5.

| Package | Agent | Scope | Tests | Main risk |
|---|---|---|---|---|
| **VT-D** | `implementer` | This file, spec, BRIEF part 6 | None | Two specs disagree |
| **VT1** Plan change, server and short way | `implementer-high` | `plan-changes.ts`, `loop.ts`, `pr-text.ts`, `routes.ts`, `task-pr.ts`, lines in `CommentGroups.tsx` | `asks`, `comments`, `pr-text`, and `task-pr` tests: Fix against the plan writes one row; a refused send writes none; the own review gets the section; no change gives byte-equal files; the guard. e2e: Fix on such a row, and the next sort shows the guard line | `loop.ts` is shared with PS7a, PS7b, and PS9 |
| **VT2** Talk, server | `implementer-high` | `src/server/review/*`, `src/shared/*`, `record.ts`, the fake CLI | `discuss` and `record` tests: an untouched draft changes only after a click; a new comment, an edit, or a send applies nothing; a plan quote only in the Jira text is refused; two talks run together; finding talks keep a byte-equal prompt | A draft changes without a click |
| **VT3** Judge panel | `implementer` | `Discuss.tsx`, `discuss-model.ts`, `Verdicts.tsx` | `judge.test.tsx`; e2e: ask, Cancel, reload, Use this verdict sets Fix | An old stored pick hides the new preset |
| **VT4** Task view, after UC3 | `implementer-high` | `CommentGroups.tsx`, `model.ts`, `TaskView.tsx`, guide, screenshots | `comment-groups` and `tasks-model` tests; e2e: plan question, change, Undo, Send, Push and post; two talks; a second tab | The Decide state of UC |
| **VT5** Plan file | `implementer-high` | `plan-changes.ts`, `loop.ts`, `task-pr.ts`, `RowTalk.tsx`, `TaskView.tsx` | One match commits; zero or two matches change nothing; ticks stay; a small task has no commit | A replaced line breaks the task list format |

**Before UC3:** VT1 can go right after UC2. VT2 can run beside UC2 and UC3 in its own worktree. VT3 can go before UC3, not beside it, because both export `Revision` from `ReplyDraft.tsx`. VT1 alone fixes the repeated push-back.

**Optional probe:** two reply cases with a stored plan change, 5 repeats, about $1.50 at the G-BR-P rate. The comment run has no eval, so add a manual step to `smoke-task.md`.

## 7. Invariants

- Runs with the plan and `answers.md` get your answers from one place, `stepAnswers` (`tasks.ts:2118`).
- `answers.md` stands before the plan, so the size cut drops the plan first (`context-files.ts:1281-1288`).
- A task run has no PR, so a talk can run while the task works (`dto.ts:804-809`).
- Any newer draft of a thread drops its waiting revision (`drafts.ts:130-136`).

## 8. Risks and unverified points

- **Risk:** a wrong plan change reaches every later run. Undo and the "Questions" tab show it.
- **Risk:** a talk blocks a new sort on the same PR for its duration. Sharing is possible later.
- **Unverified:** whether Claude follows the row over the plan text. The guard covers sorts, not comment runs.
- **Unverified:** how often Claude sets the basis on real push-backs. The probe had one such case, 5 of 5.
- **Unverified:** the UC1 code, because I read only its plan.
- **Unverified:** whether `history.md` repeats an old verdict (`context-files.ts:676`).

## 9. Questions for the user

1. **Should a push-back that rests on the plan start with no choice?** I recommend yes, for Not valid and Out of scope. It costs one click, and that click holds a real choice.
2. **Should Fix on such a row count as a change of the plan, without a second question?** I recommend yes, with the line on the row. Otherwise Claude can push back again after you chose Fix.
3. **Should the app also correct the plan file in the branch (VT5)?** I recommend yes, as the last package. Otherwise colleagues still read the wrong line in the PR.
