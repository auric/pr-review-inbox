# One place for the comments of a task PR

Status: designed on 2026-12-22. UC-D and UC1 to UC5 are built. Questions 1 to 3 of section 11 are answered with the recommendation (user, 2026-12-22; question 3 follows the earlier rule that "Push back" is preset only when the app finds the quote).

This design needs no migration. Only FB2 (section 3.6, built) changes a prompt, the one of the comment run. Line numbers are of commit a1a857a3.

## 1. The flow

1. Click "Judge comments · 3" on the PR, or "Sort the comments" in the task. The task opens and the sort starts, as today.
2. The task shows "Claude sorts 3 comments · 0:42" with **Log** and **Stop**.
3. Each comment shows its verdict and reply. **Fix** or **Reply** is already pressed. You can switch it, or edit or discard the reply.
4. Click "Send 2 groups to Claude". Claude fixes, the app checks and commits.
5. The same list shows the final replies, such as "Fixed in abc1234: …". You can still edit or discard each one.
6. Click "Push and post 4 replies". One confirm lists each text, pushes, then posts.

Without a Fix group, steps 4 and 5 drop out and the button is "Post 3 replies". New comments show "Sort 2 new comments" beside the groups, at any point where no task step runs.

**The confirm is the acceptance.** The task has no Accept button.

## 2. What goes away

- In the task: "Go to the PR" as a main button, and the line "Go to the PR to check them".
- "Push back" and "Reply only" as two choices. In the task both only keep the draft (`src/web/tasks/model.ts:1093`), so they become **Reply**. The Judge panel keeps three choices.
- On the PR of a live task: "Check N drafts" for replies, "Draft replies", "Draft reply", and Accept, Edit, and Discard on reply cards. Reply posts also leave the post bar and Ready to post.
- The second paid sort after Stop or a failed send.
- `sortedRun`, `useSortRuns`, `acceptedReplies`, and the page-local sort state.

Defects in the present code that this design removes:

| Defect | Cause |
|---|---|
| One accepted reply hides "Send N groups" on a part with one PR | `partWait` puts replies before sorted (`src/shared/task-status.ts:115`). "Send" is in More only with several PRs (`model.ts:1499`) |
| An accepted draft that is out of date keeps "Post N replies" up for good, with a wrong reason | `accepted` counts by status only (`src/server/tasks/task-pr.ts:195`). The text always blames the push (`src/web/tasks/data.ts:602`) |
| A discarded draft brings "Sort the comments" back again and again | `unsorted` reads `turn`, not `fresh` (`task-status.ts:77`) |
| A stopped send needs a new paid sort | `SORT.sent` ignores the step state (`task-pr.ts:127`) |
| "Draft reply" on one thread replaces all groups | `SORT.newest` takes one run (`task-pr.ts:126`) |
| The post sends every reply of the plan, not only the listed ones | `data.ts:595-600` |
| A comment that arrives while Claude works looks answered | `writeThreadDraft` sets `replyTo` to the newest message at write time (`src/server/review/drafts.ts:208`) |

## 3. State machines

Every state is derived from stored rows at read time. The key of a thread is the PR plus the thread ID. "Current draft" is `currentDrafts` (`drafts.ts:33`).

### 3.1 States of one thread

| State | Derived from | The user sees |
|---|---|---|
| Fresh | It is your turn. There is no draft for the newest message, or only an untouched sort answer or a discarded draft for an older one | Counted in "Sort N comments" |
| Sorting | Fresh, and the running reply run of the PR holds the thread | Counted in the sort line |
| Choose | An open sort draft answers the newest message | Verdict, reply, Fix or Reply |
| Wrote again | A colleague wrote after a "Fixed in" or edited draft, or after a comment run got the draft (then Claude read the thread), or after a talk about the draft (verdict-talk.md) | The same row, no choice pressed, "Ada wrote again after this draft." |
| Decide | A revision waits on a draft that you edited, or a verdict of a talk waits | "Use revision" ("Use this verdict" after a talk) or "Keep mine". No choice for the group |
| With Claude | An open comment step names the thread, or its verdict is "fixed" and `drafted` is false | Hidden while the step runs, then "The reply comes with the commit" |
| Ready | A "Fixed in", edited, or accepted draft, a used revision, or a resolve proposal answers the newest message | The final reply with Edit and Discard |
| No reply | You discarded the draft, or the sort found that no reply is needed. No newer message | One folded line with Restore. It never counts as waiting |
| Posting | The draft is in the outbox, and its post is pending or sent | The text that posts, and "The reply is on its way." |
| Failed | The post is failed or unknown | The text, the error, and "Back to the draft" after a failure. It counts in K. An unknown post says that the next post checks first |
| Late | The post is failed, and a colleague wrote again. Or the post is unknown, and the thread has a newer message of anyone | The text, the reason, and "Back to the draft". It never counts in K. For an unknown post, the button checks the server first |
| Not resolved | The reply went out, or the draft only had the resolve tick, and the resolve failed | "The reply went out. Only the resolve of the thread failed: <reason>" and "Resolve again". It never counts in K |
| Gone | The thread is posted, resolved, or deleted, or you answered it yourself | Nothing |

The preset choice in Choose:

| Verdict or history | Preset |
|---|---|
| Valid, partly valid | Fix |
| Not valid, already done, or out of scope, with the quote found; question | Reply |
| Needs your decision, or quote not found (of the proof or the basis) | None (question 3) |
| Not valid or out of scope, and the basis is the plan | None (verdict-talk.md section 3) |
| A reply without text and without the resolve tick | None |
| Wrote again, or Decide | None. In Decide the choice is hidden |
| Returned from a stopped or failed send | Fix, because you sent it as Fix |
| Returned because Claude could not fix it, changed no file, or gave no verdict | None, with one line that says so |

### 3.2 Transitions of one thread

| State | Event | Next | The user sees |
|---|---|---|---|
| Fresh | Sort starts | Sorting | The sort line |
| Fresh | No free slot, or the PR has another run (409) | Fresh | Error text that names the PR |
| Sorting | The run ends with a reply | Choose | A new group. Older groups and choices stay |
| Sorting | The run ends with "no reply needed" | No reply | The folded line |
| Sorting | The run ends without an answer for this thread | Fresh | "Sort 1 comment" |
| Sorting | The run fails, or Stop | Fresh | After a failure its reason, after Stop only the button |
| Sorting | A colleague writes in the thread | Fresh at the run end | "Sort 1 new comment" |
| Choose | Switch Fix or Reply | Choose | The main button follows |
| Choose | Edit, then Save | Ready | Your text. The row moves to Reply |
| Choose, Ready | Discard | No reply | The folded line with Restore |
| Choose, Wrote again, Ready | Edit, discard, or restore, and another tab changed the draft (409) | From the rows | The error under the status, and the list with the new text. The editor keeps your text |
| Wrote again | Edit, then Save | Ready | The draft moves to the newest message first. A newer message than the one on the page gives 409 |
| No reply | Restore | Choose or Ready | The row |
| Choose (Fix) | Send | With Claude | "Claude works on the PR comments" |
| Choose (Fix) | Send from an old page (409) | Choose | The list refreshes with the server text |
| Choose (Reply), Wrote again (Reply), Ready | The confirm finds a change: draft, comment, PR head, or commits of the part | The same | "<place>: <reason> Nothing was pushed or posted. Check the replies again." The list shows the new state |
| Choose (Reply), Wrote again (Reply) | The confirm accepts the draft | Ready | A send of another tab gets 409 from now on |
| Ready | The push fails | Ready | "<error> No reply was posted." The same button tries again |
| Ready | The reply changes during the push | From the rows | "2 of 3 replies went out: <places>. <place>: <reason>" |
| Ready | The outbox takes the post | Posting | "The reply is on its way." |
| Posting | The server confirms it | Gone | The row leaves |
| Posting | The server refuses it, or gives no clear answer | Failed | The reason in the row, and "Post 1 reply" |
| Failed | Post | Posting, or Gone | The retry of the outbox. After no clear answer it looks for the reply first, so nothing posts twice |
| Failed (refused) | Back to the draft | Ready | The final reply with Edit and Discard |
| Failed | A colleague writes | Late and Fresh | "This reply did not go out: <reason> The thread has a newer message, so the reply cannot post.", and "Sort 1 new comment" |
| Failed (refused) | You answer the thread yourself | Gone | The row leaves |
| Failed (unknown) | The thread gets a newer message of yours. It can be this reply | Late | "The app does not know if this reply went out." The check finds the reply, or the draft comes back |
| Failed | Post from an old page, after a newer message (409) | From the rows | "The thread has newer messages. Drop this post, then answer the newest message." The PR view gets the same refusal. An unknown post is checked first, so a reply that arrived is confirmed |
| Late, Failed | Back to the draft, and the post is unknown by now | Gone, the same, or as below | The server has the reply: "This reply went out already." The check cannot run: an error, and nothing changes |
| Late | Back to the draft | Wrote again. Gone when you answered | The draft with Edit and Discard, or nothing |
| Posting | The reply goes out, and its resolve fails | Not resolved | The reason and "Resolve again" |
| Not resolved | Resolve again | Gone, or Not resolved | The app sends only the resolve, never the text |
| Not resolved | A colleague writes | Fresh | "Sort 1 new comment" |
| Choose, never sent | A colleague writes | Fresh | The thread leaves its group. The other threads stay |
| Choose or Decide, with a talk about the draft | A colleague writes | Wrote again | The talk and its text stay. A proposal that waits loses its buttons |
| Choose, returned from a run | A colleague writes | Wrote again | No paid sort. The rows cannot tell if the message came during the run |
| Ready | A colleague writes | Wrote again | No paid sort, and the commit hash stays in the text |
| Wrote again | Fix | With Claude | Claude reads the new comment |
| Wrote again | Reply, then post | Gone | The present text answers the newest comment |
| Wrote again | Discard | Fresh | "Sort 1 new comment" |
| With Claude | Verdict "cannot", or "pushback" against the choice | Choose (none) | "Claude could not fix this: <reason>", with the draft of the sort |
| With Claude | Verdict "objection" | Choose (none) | "Claude found a reason against this fix: <reason>", the quote, Fix anyway, and Use the reply or Draft reply |
| Choose, after an objection | Fix anyway | With Claude | The run may answer only fixed or cannot. An objection counts as cannot |
| Choose, after an objection | A colleague writes | Wrote again | The objection is over. Claude can object again |
| With Claude | Verdict "fixed", checks green | Ready | "Fixed in <hash>: …" |
| With Claude | Verdict "fixed", red checks | With Claude | The red-check row, then Continue |
| With Claude | Continue, then a green commit | Ready | "Fixed in <hash>: …" |
| With Claude | The work is reset, Stop, or the run fails | Choose (Fix) | The draft is back. No new sort |
| With Claude | "fixed" but no file changed, or no verdict | Choose (none) | "The last run changed no file." or "The last run gave no answer for this comment." |
| With Claude | A colleague writes | Wrote again after the run | The line with the name |
| With Claude | You had edited the draft | Decide | The revision |
| Decide | Use revision, or Keep mine | Ready | The chosen text |
| Decide | Use this verdict | Choose | The new verdict with its preset |
| Any | Resolved, deleted, or you reply by hand | Gone | The row leaves. A running step still ends |
| Any | The submodule PR merges or is declined | Gone | Its heading leaves |
| Choose, Wrote again, Ready | Tick or untick "Resolve after posting" | From the rows | The box, and the line in the confirm. The same rules as Edit: another tab gives 409 |
| Any listed or fresh thread | The task closes or fails, or the part merges, is declined, or is dropped | Gone from the task | The PR view has its normal card back. The draft keeps its text and state |
| Any draft on the PR | The task opens again | From the rows | The card is read-only again |
| Any | Reload | The same | Choices come back from sessionStorage, edit text from localStorage |
| Any | A second tab acts | From the rows | SSE refreshes both tabs. An old click gets 409 |

### 3.3 The sort of one PR

| State | Event | Next | The user sees |
|---|---|---|---|
| Idle | Sort | Running | The line with the time, Log, Stop |
| Running | The same click in a second tab | Running | The server returns the running run (200). No second run starts |
| Running | Reload | Running | The same line, because it now comes from the server |
| Running | Ends | Idle | The groups, and the "sorted" notification |
| Running | Stop | Idle | The button is back |
| Running | Fails | Failed | The error with the PR name, Log, and the Sort button |
| Failed | Sort | Running | The line |
| Failed | No fresh thread is left | Idle | The error leaves |

A part with a submodule PR and a main PR has one sort per PR. One can run while the other failed or is sorted. One send takes the Fix groups of both.

### 3.4 The main button of the part

The first match counts. K is the number of replies that the confirm lists: Ready and Failed rows, and Choose or Wrote again rows with the choice Reply. A row without text and without the resolve tick does not count. A Wrote again row needs a text: with only the tick it has no Edit, and it says "No reply text. Discard it, then sort the comment again.".

| Condition | Main button | Beside it (outline) or in More |
|---|---|---|
| A task step runs, or the part is blocked | As today | Blocked: "Post K replies" in More |
| Commits are not pushed, K > 0 | Push and post K replies | Send N groups, else Sort N new comments |
| Commits are not pushed, K = 0 | Push to <branch> | The same |
| A group has the choice Fix | Send N groups to Claude | Sort N new comments; "Post K replies" in More |
| K > 0 | Post K replies | Sort N new comments |
| Fresh threads, no sort runs | Sort the comments | None |
| Only a sort runs | None | Log and Stop in the line |
| Only rows without a choice | None. "1 comment needs your decision." | Sort N new comments |

`partWait` on the server does not know the choices. Its order becomes push, sorted, replies, comments. "Sorted" counts the groups in Choose, Wrote again, and Decide. "Replies" counts the Ready and Failed rows that can post.

### 3.5 Push and post

| Step | Failure | Result |
|---|---|---|
| 1. The confirm lists each reply with its PR, author, and place, the exact text with the AI mark, and any thread that it resolves | Cancel | Nothing changes |
| 2. Read the task again and compare it with the confirm: draft, comment, newest message, PR head, and the commits of the part | A difference | Stop. Nothing is accepted, pushed, or posted. The list refreshes |
| 3. Accept each listed draft with its shown revision. "Wrote again" first moves to the newest message, if that is the message on the page | 409, another tab changed it | Stop. Nothing is pushed or posted. The drafts accepted so far stay Ready |
| 4. Push, submodules first | A push fails | Nothing posts on any PR. The same button tries again |
| 5. Read the task again. Each reply must still be Ready with the accepted revision, and the PR head must be the shown or the pushed one | A run, a reviewer, or another tab changed it | That reply does not post, and the text gives the reason. The others post |
| 6. Read the post plan of each PR and confirm only the listed items whose text is the text of the confirm | The server does not show the commit yet | Other replies post. "Post 1 reply" stays, and the text names the commit |
| 6. The same | A colleague wrote, or resolved the thread | That reply does not post, and the text gives that reason |
| 6. The same | One PR fails | The other PR posts. The text names the replies of the failed one |
| 7. The outbox posts each reply | The server refuses one, or gives no clear answer | The others post. The row is Failed and shows why |
| Any | Reload after step 3 or 4 | The drafts stay Ready. The same button goes on |

Why accept comes before the push: an accepted draft takes no Fix. So a send from another tab either comes first, and step 5 sees it, or it gets 409. An old page of the PR view can still accept or edit. Both places change one draft row with one revision, so the second click gets 409. It cannot post (section 3.8).

### 3.6 Fix wins over the plan and older answers (FB2)

User rule of 2026-12-22: "i selected fix, it should fix". Fix is the newest decision of the user. It wins over the plan, older answers, decisions of Claude, and the verdict of the sort.

- **Prompt:** `COMMENT_ORDER` and `COMMENT_PLAN` in `implement.ts` stand in the stdin, because comments.md is untrusted data. Claude still checks each claim, so that it fixes the real problem. The choice covers only the problem that the comment names, inside the task.
- **comments.md:** each thread has "Choice of the user: Fix. The sort said: <verdict>." in place of its state. The draft of the sort itself made that state "Answered".
- **Against the plan:** Claude fixes the code, leaves the plan files as they are, asks nothing, and names the plan text in its summary. The send stores the plan change (verdict-talk.md section 4.2). The plan edit of a spec part changes the plan, so it does not get this line.
- **Verdicts:** fixed, cannot, or objection (section 3.7). The app stores a pushback of a new run as cannot. A stored pushback of an older run keeps its reply, and its thread stays Ready.
- **Red checks:** the fix runs before the commit get `ORDER_KEPT` in step.md, also after Continue. A repeated or stopped step sends the same choice again.
- **Reply:** "Fixed in" replaces a sort draft that argues against the fix.
- **Group key:** a group that came back gets the step ID in its key. So a Fix that the page still holds does not press again.
- **Own review:** it gets the plan change before the plan text, so it does not report the fix as a break of the plan. A fix that names no basis stores no change, so the review can still report it.

### 3.7 A reason against a fix (VT1)

User question of 2026-12-22: "maybe i was wrong, and claude understood better requirements then me?" Fix stays the decision of the user. Claude warns, and it never overrules silently.

- **Verdict `objection`:** Claude found new proof in the code or in the task text. It changes nothing for the thread and gives a reason, a cite, and a quote. The other fixes are committed.
- **New:** not under "What the user saw" of the thread in comments.md. That block holds the reason, the proof, the basis, and the draft of the sort, and the reason of the last run. It is untrusted text, so the choice line of the app stands apart.
- **A known concern:** Claude makes the fix and names the concern in its summary. Only the prompt says so. The app cannot compare two reasons.
- **No proof:** the plan, an answer, and an earlier decision. A quote from these files counts as not found.
- **Quote not found:** the row says so. It is still a warning.
- **Fix anyway:** step.md gets the section "Fix anyway" with the thread numbers. The state comes from the rows: an ended run has an objection for the thread and for its newest message.
- **Use the reply:** shown only when each draft of the group has text and does not agree with its comment. Else the row offers "Draft reply", which sorts these threads again.
- **Plan change:** an objection withdraws it, and Fix anyway stores it again (verdict-talk.md section 4.2).

### 3.8 The PR view of a live task (UC4)

- **One rule:** the task takes a thread exactly when it lists or sorts it (`takenThreads` in `task-pr.ts`: the rows and `fresh` of `prThreads`). `PrDetail.task.takes` has these threads. It is null when the task is done or failed, or when the part or its PR ended.
- **No draft without a place:** a thread that the task does not list keeps its normal card. Examples are a resolved thread, and a proposal of the app on a thread that waits for the reviewer. The task no longer lists such a proposal after its accept, so it posts from the PR.
- **The card:** text, state, notes, and "Open in the task". No Accept, Edit, Discard, Restore, resolve box, or "Draft again". The keys `a`, `e`, and `d` name the task. `TaskAt.thread` lands on the row of the comment.
- **Counts:** the row and the header of the PR both leave out these drafts. The number of "Judge comments" and "Comments in the task" is `waits`: the listed threads that wait for you, plus `fresh`.
- **Post:** without `task`, the post plan leaves out the replies of these threads, and the confirm gives 409 for them. Only `postReplies` sends `task`. The state is read at the request, so an old page has no way around it. Accept and Edit of an old page post nothing: they change the revision, and the confirm of the task compares it.
- **Both ways:** nothing is stored, so Close and Reopen need no migration and change no draft. A task event refetches the open PR, its reply drafts, and its post plan.

## 4. Section 15 of build-record.md against the code

| Planned item | Decision |
|---|---|
| `sortedRun` merges each unsent run | Replace it with the current draft of each thread. This also closes the known gap |
| Picks belong to a run and a group number | Reuse `src/web/fix/picks.ts`. It already stores choices per PR and thread, and drops one when a colleague writes |
| `comments()` records each run of a PR | Not needed, because "sent" is now read per thread. Two entries for one PR would write each draft twice (`src/server/tasks/loop.ts:2217` and `:2351`). Record one run per PR: the newest among the picked drafts |
| Sort only threads without a draft | Send `{threads: fresh, bulk: true}`. The route has it (`src/server/review/jobs.ts:3575`) and keeps the rules of a run without a list |
| A rule for a thread with a new message | "Fresh" or "Wrote again" in 3.2 |

## 5. Server and data

- **Migration:** none. Old runs and drafts read the same way.
- **Prompts:** no change. For one sort run, `comments.md` stays byte-equal. A thread without a group keeps its null group in the step row. With two merged runs, only the group numbers of the second run move up. A test pins this.
- **`PartCommentsDto`** loses `turn`, `sorted`, and `drafts`, and in UC3 `accepted`. No reader of `turn` was left. `fresh` becomes a list of thread IDs. New fields:
  - `sort: {run, state, threads, startedAt, error} | null`. `threads` is the count from the key of the run
  - `TaskDto.sorts`: the newest 20 reply runs on the PRs of the task, for the Log tab
  - `groups: [{key, n, threads}]`, where each thread adds `draft` (`ReviewItemDto` with its revision), `state`, and `back`. A thread in Ready or With Claude stands alone after the groups. A thread in No reply, Posting, or Failed is in the list too. `last` is the newest message, and `post` is the post of the outbox. `head` of the PR and `last` are for the check of the confirm
- **`POST /tasks/:id/parts/:part/comments`** keeps its input. It checks each thread against the new list and stores the newest message as `replyTo`. A thread that takes no choice gives 409. The "Fixed in" drafts of the run answer that message when a colleague wrote later, so they cannot post under the new one.
- **More than 25 fresh threads:** the sort takes the first 25, as the Judge panel does. Today the route refuses.

## 6. Files

| File | Lines | Change |
|---|---|---|
| `src/server/tasks/task-pr.ts` | 125-222 | List per thread, sort state, states and `back` from the comment steps |
| `src/shared/dto.ts` | 2236-2263 | The DTO of section 5 |
| `src/shared/task-status.ts` | 74-84, 100-122 | `unsorted` uses `fresh`; the wait order |
| `src/server/tasks/loop.ts` | 5466-5515 | The route reads the new list |
| `src/web/tasks/model.ts` | 1093-1116, 1468-1527, 1573-1679 | Choices, rows, `second`, comments line, `TaskAt.thread` |
| `src/web/tasks/TaskView.tsx` | 215-220, 414-484, 685-703, 847-893 | Sort line, post flow, landing on a thread |
| `src/web/tasks/CommentGroups.tsx` | all | Edit, Discard, Restore, Revision, `data-task-item` for `j` and `k` |
| `src/web/tasks/data.ts` | 565-612 | Accept, push, post; remove two helpers |
| `src/web/components/ChoiceToggle.tsx` | 11-15 | Optional list of choices |
| `src/web/review/Triage.tsx` | 209-268 | Optional label "Save" for `Editor` |
| `src/web/review/ReplyDraft.tsx` | 75, 320, 605-609, 700 | Export `Revision`; read-only card with "Open in the task" |
| `src/web/review/useReview.tsx` | 432-450, 500, 524-543 | No reply drafts in the count, no "Draft replies" |
| `src/web/review/useTriage.ts` | 226-259 | `a`, `e`, `d` on such a card say where to go |
| `src/web/review/useThreadCards.tsx` | 104-149 | No "Draft reply" in the footer |
| `src/web/pr/PrDetail.tsx` | 192-195, 376, 410-436 | Pass the count and the thread |
| `src/web/fix/FixBar.tsx` | 324-329 | N is what the task lists, not every your-turn thread |
| `src/web/publish/PostBar.tsx`, `data.ts` | 86-341, 80-93 | Leave out reply posts of a live task PR |

Reused as they are: `ClampText`, `JudgedBadge`, `ProofLine`, `ConfirmDialog`, `RunLog`, `Elapsed`, `useCancelRun`, `useRun`, and the `second` button.

**Accessibility.** The sort text is a `role="status"` line, and the clock stays outside it. After Stop, the focus goes to the status, because the button leaves. Save, Discard, and Restore keep the focus in the row. All buttons wrap, and the page has no side scroll at 320 px.

**What stays on the PR.** Your own replies, Ask, Resolve, and findings stay. So a blocked task never stops you from answering by hand.

## 7. Work packages

Run them in this order, one at a time. UC1 to UC3 share `model.ts` and `TaskView.tsx`, so they cannot run in parallel. New criteria start at AC-B521.

| Package | Agent | Scope | Tests that prove it | Main risk |
|---|---|---|---|---|
| **UC-D** Documents | `implementer` | This plan as a file, spec.md 1867-1870 and 3633-3639, build-record.md section 15, BRIEF part 6, CLAUDE.md status | None | Two specs that disagree |
| **UC1** List per thread | `implementer-high` | Server, DTO, wait table, route, and the smallest web change that compiles. `accepted` stays until UC3, but counts only drafts that can post | `comments.test.ts` (line 189 changes), `comments-prs.test.ts`, `row-waits.test.ts`, `tasks-model.test.ts`; e2e: after Stop the groups are back without a sort | The derived states |
| **UC2** Sort line | `implementer` | Log, Stop, reload, sort beside the groups | `tasks-model.test.ts`; e2e: Stop, reload while it sorts, a second sort keeps the choices | Focus after Stop |
| **UC3** Replies in the task | `implementer-high` | Fix or Reply, Edit, Discard, Restore, Revision, stored choices, confirm with accept, push, post | `post-replies.test.ts`, `comment-groups.test.tsx`; both e2e tests without the PR view, with a failed push and a submodule PR | A reply posts that you did not see |
| **UC4** PR view | `implementer` | Read-only cards, header, post bar, Ready to post, keys | `fix-bar.test.tsx`, `names.test.ts`; e2e: "Open in the task" lands on the comment; a PR without a task is unchanged | Must come after UC3, else no place can accept |
| **UC5** Guide | `implementer` | Section 8, changelog, screenshots | `bun run screenshots`, image check | None |

What UC1 leaves for later packages:
- `fresh` holds the threads of a running sort too, so the page can keep its sort line. `sort.threads` gives their count.

What UC2 decided:
- While only a sort runs, the part has no wait: the row in the lists says "Working on the PR", and the status says "Nothing to do while Claude sorts the comments.". A failed build or a "Needs work" shows again after the sort.
- A Stop brings the last wait back and gives no notification. The new groups give one.
- The Log button uses `GET /api/runs/:id`, because the task route refuses a run of a PR. Live events of the run refresh it.
- The Log tab lists each sort as "Sort of 3 comments", with its result and "Run log".
- The sort of new comments stands beside "Send N groups" and "Post N replies". Since UC3 it stands beside the push too.

What UC3 decided:
- No new route. The page accepts, pushes, and confirms through the routes of the PR view (`postReplies` in `src/web/tasks/data.ts`). `reply-to-newest` takes the optional field `seen`, the newest message on the page.
- The choices are in sessionStorage per task (`comment-picks.ts`), not in `src/web/fix/picks.ts`, because a choice belongs to a group. The key of a group is its sort run and its thread IDs. It also gets the step that gave the group back, and the newest message when a colleague wrote again. So an old choice does not press again, also when one thread of a group comes back later than the others.
- The AI mark moved to `src/shared/mark.ts`, so the confirm shows the text with it.
- "Go to the PR" is only in More. The Judge panel keeps its three choices.
- A blocked part shows the comments too when it offers "Post K replies".
- The resolve tick shows in the row and in the confirm. UC4 moved its box into the row.
- A "Fixed in" reply of a commit that left its branch still counts in K, because that check needs git. The post names the commit, and Discard ends it.

What UC4 decided:
- "Read-only" follows the list of the task, not the PR (section 3.8). So no draft gets stuck between the two places.
- The routes of the PR view stay. The confirm and the post plan take the optional field `task`.
- "Draft replies" and "Draft reply" leave the PR while the task takes its comments. A thread that the task does not list keeps "Draft again" on its card.
- "Try again" and "Drop" of a post that the user confirmed stay on the PR. The outbox sends each post once, from both places.
- A group with the choice Fix shows no resolve box, because the new reply of Claude brings its own tick.

UC1 starts with these failing tests:
- A "Draft reply" run keeps the other groups.
- A stopped send brings its groups back.
- A new message moves only its own thread.
- A discarded draft asks for no sort.
- An accepted draft that is out of date counts as no reply.
- A comment that arrives during the run gives "Wrote again".
- A draft from a review run can be sent.

## 8. Guide and screenshots

- `docs/guide/tasks.md`: table 363-368, section "Comments of colleagues" 411-438. Step 5 "in the pull request as usual" goes.
- `docs/guide/reviews.md` 32 and 36-37, `fix-and-consult.md` 85, `posting-and-replies.md` 37 and 80-97, `keyboard.md` 27.
- `docs/smoke-task.md` 126-131.
- `docs/screenshots/task-comments.webp`, `task-comment-talk.webp`, `task-post-replies.webp`, and `task-pr-reply.webp`, made in `scripts/screenshots.ts`.

## 9. What the plan relies on

- One confirm posts only listed items: `confirmPosts` takes IDs with revisions (`src/web/publish/data.ts:33`).
- "Fixed in" cannot post early: `fixCheck` needs the commit in the stored PR commits (`src/server/publish/outbox.ts:184`).
- A failed push posts nothing, because the push throws first (`data.ts:591`).
- A second sort click starts no second run: `taken` returns the running run (`jobs.ts:3313`).

## 10. Risks

- `loop.ts` is also the file of the task session packages PS7a, PS7b, and PS9. Do not run them beside UC1.
- Notifications change order, because "sorted" now comes before "replies".
- A failure between accept and post leaves accepted drafts. The same button finishes them, and they show as Ready.
- Fix on a "Wrote again" row replaces the old "Fixed in" line with the new commit only.

Unverified:
- Whether a draft that only resolves a thread comes as a "reply" post in the plan: yes, `plan.ts:141-151`, when its tick is on.
- How a reply run reports a thread that it skipped.
- The exact text of the PR footer and More menu at 280 px.

## 11. Questions for the user

1. **Should the reply cards on the PR of a live task be read-only, with "Open in the task"?** I recommend yes. With two places to edit, "Check N drafts" comes back. Your own replies on the PR stay.
2. **Should push-backs and answers wait for the fix, so that one confirm posts everything?** I recommend yes. "Post N replies" stays in More when you want to answer earlier.
3. **Should "Needs your decision" and "Quote not found" start with no choice?** I recommend yes. Today they start at Reply only, and with one confirm for all, such a reply could post without a real decision. It costs one click, and that click holds a choice.
