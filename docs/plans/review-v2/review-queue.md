# Review all waiting, and a hint on your own PRs (design, 2026-12-24)

Status: designed on 2026-12-24 against main 43cea93b. The user approved the idea. Both questions of section 15 follow the recommendation. Build order: RQ1 first and alone, then RQ2 with RQ3. RQ1 to RQ4 are built, and RQ0 is done (spec.md section 6.39). The user runs docs/smoke-r3.md part S. Push RQ2 only together with RQ3. No paid run and no probe ran. Section 14 lists what is not verified.

## 1. Answer

- One line above the PR list says how many PRs have no Claude review of their newest commit. Its button opens one confirm with two groups: PRs that wait for your review, and your own open PRs.
- One quiet hint on an own PR without a review says "Review it before your colleagues do". One click starts the review. You can dismiss the hint for that PR.
- A small waiting list in memory serves the button. A single Start that finds every slot in use joins the same list.
- No migration. The list lives in a new file, src/server/review/queue.ts. In jobs.ts only one comment changes.

## 2. Problem

- Most own PRs get no review in the app before colleagues comment on them. This is the biggest gap.
- PRs of others are in good shape: their review starts soon after they arrive.
- The slots are almost never full. So the waiting list alone is worth little, and it stays as small as possible.
- Today a start with every slot in use gets 409 (jobs.ts:3338-3374). Only task steps wait, through `onFree` (loop.ts:1458-1506).

## 3. Decisions

- D1, what waits: review and re-review only. Ask, talks, reply drafts, Fix, Explain, Write description, and session runs keep their 409. D4 keeps a slot free for them.
- D2, memory only: the list is an array in the server process. A `queued` status needs a rebuild of `review_run`, because its CHECK allows five states (007_review.sql:23). A restart must not start runs by itself, so a stored list would only save one click. The button finds the same PRs again from the stored data.
- D3, one tick: while something waits, the server tries the next start every 2 seconds, and at once after each click. The tick needs no hook in jobs.ts. It runs only while the list is not empty.
- D4, one slot stays free: waiting reviews hold at most `max(1, limit - 1)` slots. With the default of 3, two reviews run and one slot stays free. A direct click can take the free slot, as today.
- D5, task steps go first: when a task waited for a slot (`task.blocked_json` kind `slot`) and a slot frees, the list waits up to 30 seconds for that step. The wake clears the reason at once, so the list keeps the step ID and reads its `waiting` state. The step reads git before it starts (loop.ts:1683-1728), so it cannot take the slot at once. This matters only with the limit 1.
- D6, order: first in, first out. The confirm starts from top to bottom: first the PRs that wait for you, then your own, each group in inbox order. No move up and no priority.
- D7, one entry per PR: a second click on a waiting PR keeps its place and takes the new profile and choices. When a slot is free, it starts at once and leaves the list.
- D8, the run uses the state at its start: the newest synced head, your newest note, and the profile as it is then. The run line names the commit, as today. The entry keeps the profile ID of the click, so a later pick in the brief does not change it.
- D9, a changed situation ends the wait: the PR merged or was declined, you archived it, you approved it, or you marked it Needs work. The app says why. An own approval that the server removes after a push does not count.
- D10, usage limit or lost login: when any run ends with `usage_limit` or `auth` after the click, every waiting review leaves the list. Nothing retries by itself (BRIEF.md:252). There is no Pause and no Resume. The button offers the same PRs again. A run that failed because Claude Code is missing or too old ends the wait in the same way, or each waiting review fails in its turn.
- D11, limits: at most 50 PRs wait. The confirm cannot tick more.
- D12, notifications: one per PR, as today (`run_finished`, `run_failed`). Each one opens the findings of its PR. A batch notification needs a new event kind and leads nowhere. The hint and the list send none.
- D13, Jira wait: the wait of up to 100 seconds happens inside the slot, as today (jobs.ts:1359-1382). A PR without its task text fails alone, and the next one starts. The confirm says so.
- D14, which PRs count: the PR is open, its heads are synced, and Claude has no review result at the current head and no running review. For PRs of others, your review must also be due: the groups "review" and "commits" of `groupOf` (queries.ts:226-227), also when a thread puts the PR in "your turn".
- D15, ticks: every listed PR is ticked, with two exceptions. An own PR is not ticked when the own review of its task ended at the same commit, or when you dismissed its hint.
- D16, the hint shows only on an own open PR that Claude never reviewed. After new commits, the header already offers "Review changes since".

## 4. States

Each PR has one of three states in the list. A run that started follows the run states of BRIEF.md:517.

| State | Event | Condition | Next state | Effect |
|---|---|---|---|---|
| None | Start click | A slot is free and no run holds the PR | None | The run starts, as today |
| None | Start click | Every slot is in use, and no run holds the PR | Waiting, last place | 202 with the place |
| None | Start click | A run holds the PR | None | 409, as today |
| None | Start click | 50 PRs wait, and every slot is in use | None | 409 with T12 |
| None | Confirm click | The PR is ticked, and no review of it runs | Waiting, in list order | A tick runs at once |
| None | Confirm click | A review of the PR runs | Left out | "Claude reviews it now" |
| None | Confirm click | The page is old: the PR is not open, you archived it, your status covers its head, or Claude reviewed its head | Left out | The reason |
| None | Confirm click | 50 PRs wait | Left out | T12 |
| Waiting | Start or confirm click | A slot is free, and it was a Start | None | The run starts, and the entry goes |
| Waiting | Start or confirm click | Else | Waiting, same place | New profile and choices |
| Waiting | Start click | An Explain profile, or another 409 text than "busy" | Waiting, same place | The answer as today. The entry keeps its own click |
| Waiting | Start click | The app stops | None | 409, as today |
| Waiting | Tick | A condition of D9 holds | Left out | The reason |
| Waiting | Tick | The profile is gone, or it is now an Explain profile | Left out | The reason |
| Waiting | Tick | A run ended with `usage_limit` or `auth` after the click, or it failed and the runner check says that the CLI is unavailable | Left out | The reason, for every entry |
| Waiting | Tick | The start throws | Left out | "The start failed. Start it again." |
| Waiting | Tick | Another run holds the PR | Waiting, same place | The next entry gets its turn |
| Waiting | Tick | No free slot, D4 is reached, or D5 holds | Waiting | None |
| Waiting | Tick | Else, and the start gives 202 or 200 | None | The run works |
| Waiting | Tick | Else, and the start gives a 409 text | Left out | That text, for example "The last review already covers the newest commit. No new commits." |
| Waiting | The head moves, the note changes, or the profile is edited | — | Waiting | The run reads the new state (D8) |
| Waiting | Cancel, or Cancel all | — | None | Nothing starts |
| Waiting | The Bitbucket URL or user changes, the app stops, or it restarts | — | None | Section 5, T10 |
| Left out | OK (all lines, or the line of one PR), a Start on that PR, or the next confirm | — | None | The line goes |

No run starts twice:

- The tick, the route, and `review()` run without an await from the check to `active.add` (jobs.ts:3377-3387, 3414-3481). The entry goes in the same tick as the start.
- A direct start of a PR removes its entry. A PR has at most one entry.
- `taken` refuses a second review while one runs (jobs.ts:3362-3374). The index `review_run_running` guards the same key (007_review.sql:37).
- The app stop empties the list through `onStop`, which runs before the runs are cancelled (jobs.ts:3836-3840).

## 5. Texts

`<runner>` is the short runner name, and `<forge>` is the product name of the server.

| ID | Where | Text |
|---|---|---|
| T1 | Line above the list | "3 pull requests wait for your review. 5 of yours have no review of the newest commit." Button: "Review them…" |
| T2 | The same line while reviews wait | "2 reviews run, 6 wait." Button: "Cancel all" |
| T3 | The same line after a stop | "6 reviews did not start: your <runner> usage limit is reached." or "PROJ/repo #12 did not start: it merged." Button: "OK" |
| T4 | Confirm, title and note | "Review pull requests". "<runner> reviews them from top to bottom, at most 2 at a time. They leave one run slot free for your fixes. Questions have their own slots. A review that you start yourself can take that slot. Nothing posts to <forge>." |
| T5 | Confirm, limit 1 | "<runner> reviews them one after the other. Runs at once is 1, so a fix that you start waits for the running review, then it goes before the others. Cancel all ends the wait of the reviews that did not start. Nothing posts to <forge>." |
| T6 | Confirm, group heads | "Wait for your review" and "Your pull requests" |
| T7 | Confirm, row notes | "First review", "New commits", "Its task reviewed this commit", "You dismissed the hint" |
| T8 | Confirm, usage | "Rough usage: about 11M tokens and 31 minutes. Your last 14 reviews with this profile used about 1.4M tokens and 8 minutes each." Without data: "No review with this profile in your last 50 runs, so there is no estimate." |
| T9 | Confirm, Jira wait on | "This profile waits for the Jira task. A pull request without its task text gets no review." |
| T10 | Banner after a restart | "The service restarted. Reload the page. 6 waiting reviews are gone. Start them again." |
| T11 | PR page, waiting | "The review waits, place 3 of 6. It starts when a run ends." Button: "Cancel" |
| T12 | 409 | "50 runs wait already. Start this one later." |
| T13 | PR page, left out | "The review did not start: you approved this pull request." Button: "OK" |
| T14 | List row | "Waits 3 of 6" and "Reviewing" |
| T15 | Hint | "Review it before your colleagues do." After a comment or a status of another person: "<runner> has not reviewed this pull request." Second line: "Profile: Review." Buttons: "Review now" and "Dismiss for this pull request" |
| T16 | Brief, every slot in use | "<runner> runs 3 runs at once, your limit. This review waits for a free slot." Start stays on |

Reasons for T3 and T13: it merged; it was declined; you archived it; you approved it; you marked it Needs work; the profile <name> no longer exists; the profile <name> is now an Explain profile; your <runner> usage limit is reached; <runner> is not signed in; <runner> is not available; <runner> reviews it now; <runner> already reviewed its newest commit; the 409 text of the start; T12. The server sends each reason as the end of a sentence with its period, for example "it merged.". The web writes it after "did not start: ".

After a restart, an open tab shows T10 from its cached list. A closed tab loses the list without a note. T1 then counts the same PRs again. A waiting second review at the same head does not come back.

## 6. UI

- The line is the first element in the scroll box of the list (`#rows`), and it scrolls away with the rows. So the list keeps its height in a low window. The rows keep their place when the line comes, changes, or goes. The sticky group heads start below the line. The sync and restart banners stay above the scroll box. T1 shows in Needs you, Reviewing, and My PRs, without a repository filter and without filter text. T2 and T3 show in every PR list and in Tasks.
- T1 counts only the PRs that the confirm ticks. With none, the line hides.
- The confirm is a new dialog with the existing `Dialog` and `dialogKeys` (CloneDialog.tsx:104-130). It has a tick per PR, a tick per group, and the profile radios of the brief when there are two or more review profiles. The first pick is the last used profile.
- The estimate needs no route. It takes the median of `tokenTotal` and of the run time over the review runs of that profile in `GET /api/runs` (the 50 newest runs). The time is `ceil(n / slots) × median`.
- The list row shows T14 as a quiet badge before the why-line. The why-line truncates, the badge does not.
- The PR page shows T11, T13, or T15 in one place, above the first section. The three never show together.
- The header strip gets one more jump, "Review waits", beside "Answering…". While a review waits, Review is not the filled main button.
- The run record does not change, because no run exists yet.
- The hint takes the profile that the brief would preselect (`briefProfile`, model.ts:640). When that is an Explain profile, it takes the first review profile. It sends the profile with the click, so the run matches the text.
- Dismiss writes `rl:review-hint:<pr>` to localStorage, so it is per browser. The hint stays away for that PR, also after new commits.

Keyboard and screen reader:

- No new shell key. The line comes before the rows in the Tab order. `r` and `c` work as today.
- In the confirm, Space ticks, Ctrl+Enter starts, and Esc closes. The start button names the count: "Review 8 pull requests". With no tick it is off.
- The line and T11 are status regions for the change between waiting, running, and stopped. A new place number is not announced.
- After Start, the focus goes to the run line, or to the waiting line when the review waits.

390 px: the button of the line wraps under the text. The confirm fills the width, only its list scrolls, and each row has two lines. The hint buttons wrap under the text.

## 7. Data and API

- `PrRow.toReview: { kind: "review" | "rereview"; taskReviewed: boolean } | null` (src/shared/dto.ts, src/server/inbox/queries.ts). `groupOf` and this field share one helper for "your review is due". The row SQL already joins the newest review run as `lr` (queries.ts:62-63).
- `taskReviewed`: a `task_step` of kind and item `review` whose run ended with a result and has `source_head` equal to the head of the PR. `taskReviewHeads` stores the part commit there (run-rows.ts:297). A critic run does not count.
- `POST /api/prs/:id/review` and `/rereview`: the same request. A full pool now gives 202 with `{ waiting: { place, of } }` instead of 409.
- `POST /api/runs/queue`, body `{ profile, prs: [{ pr, rereview }] }`, 1 to 50 different PRs, gives 202 and the body of `GET /api/runs/slots`. An Explain or unknown profile gives 400.
- `POST /api/runs/queue/cancel`, body `{ pr }` for the wait or the left-out line of one PR, `{ left: true }` for every left-out line, `{}` for every wait. It gives 200 and the body of `GET /api/runs/slots`. Register it before `/runs/:id/cancel`, which refuses a name that is not a number.
- `GET /api/runs/slots` gains `queue?: { waiting: { pr, rereview, profile }[]; left: { pr, why }[] }`, in start order. Absent: nothing waits and nothing was left out.
- SSE `changed` gains `queue: true`. The web then refetches only `["runs", "slots"]`.
- One entry holds: PR, kind, profile ID, the choices of the brief, the click time, and your status and last reviewed commit at the click.

## 8. Files

- New: src/server/review/queue.ts, src/web/shell/ReviewAll.tsx (line and confirm), src/web/shell/review-all.ts (pure rules), src/web/review/ReviewNote.tsx (T11, T13, T15), tests/review/queue.test.ts, tests/web/review-all.test.ts, tests/e2e/review-all.e2e.ts.
- Changed on the server: review/routes.ts (two starts, slots, two routes), app.ts (creates the queue), inbox/queries.ts, src/shared/dto.ts.
- Changed in the web: App.tsx, live.ts, keys.ts (help text of `r`), shell/ListPane.tsx, review/data.ts, review/useSlots.ts, review/useStart.tsx, review/useReview.tsx, pr/PrDetail.tsx, pr/Header.tsx.
- jobs.ts: only the comment at :3343, "A user start never waits".

What the queue uses from jobs.ts, so other packages must keep it: `review()` and `rereview()` (:3883-3931) with their result shapes, `RunConflict.full` for a full pool, `slots()` (:4332), `brief()`, `open()`, and `onStop()` (:3848).

Packages in work, read from their worktrees on 2026-12-24: "Start again" changes the reply key and the fix input in jobs.ts, and useStart.tsx and RunLine.tsx. The re-review fixes change the carry step and the history files in jobs.ts. Neither touches the start path or the pool. "Start again" of a cancelled review uses the same two routes, so it can wait too. dto.ts changes in several worktrees, so expect small merges there.

## 9. Rule texts to change

- BRIEF.md:252: add "A review that the user clicked waits in memory for a free slot. Waiting reviews leave one slot free. A usage limit or a restart ends the wait."
- BRIEF.md:517: "There is no queued state" becomes "No run has a queued state: a review that waits has no run row." A review start no longer gets 409 for a full pool.
- spec.md 6.26: "A user start never waits", AC-B188, AC-B196, and AC-B222. New section 6.39 with this design. AC-B543 is the next free number in this checkout.
- design.md:520: "pre-review queue: Reject" gets a note. Each run here still comes from a click, so the reason for the rejection holds.
- docs/guide/reviews.md ("A review starts only from the brief") and docs/guide/tasks-reference.md (the busy notes).

## 10. Tests

Server, with the fake CLI and a short tick:

1. A start with a full pool waits. It starts after a run ends, and one run row exists.
2. Limit 3 and four ticked PRs: two run, two wait, and an Ask gets 202. Control mutation: without D4 the Ask gets 409.
3. The same PR in two confirms and one Start gives one run. Control mutation: keep the entry after the start.
4. Each reason of D9 and each profile reason leaves the entry out. A removed approval does not.
5. A moved head: the run reads the new head. An edited profile: the run has the new revision.
6. A `usage_limit` or `auth` end leaves every entry out, and no run starts after it.
7. An Ask holds the first PR: the second one starts, and the first one starts after the answer.
8. Limit 1 and a waiting task step: the step starts before the next review.
9. After `stop()` and after an account change, nothing starts.
10. 51 PRs, a PR twice, and an Explain profile give 400.

Inbox: a table test of `toReview` over role, state, your status, and the newest run. It covers an Explain run, a failed run after a result, and an own review of a task at the same and at an older commit.

Web: the counts, the default ticks, the estimate with and without data, and the two hint texts.

E2E: confirm, two runs, cancel one, and Cancel all. The hint starts a review with one click, and its dismiss survives a reload. Keyboard only, and 390 px. Change the full pool test in tests/e2e/m2.e2e.ts:370-385, because Start stays on.

## 11. Work packages

| Package | Content | Files | Agent, size | After |
|---|---|---|---|---|
| RQ0 | Rule texts of section 9 without the guide | BRIEF.md, spec.md, design.md | `implementer`, S | — |
| RQ1 | `toReview` and the hint. It ships alone and closes the biggest gap | queries.ts, dto.ts, ReviewNote.tsx, useReview.tsx, PrDetail.tsx, tests, guide, changelog | `implementer`, M | RQ0 and "Start again" |
| RQ2 | The waiting list and its routes | queue.ts, routes.ts, app.ts, dto.ts, the jobs.ts comment, queue.test.ts | `implementer`, M; retry with `implementer-high` | RQ1 |
| RQ3 | The line, the confirm, the row, the PR page, and the brief text | the web files of section 8, web tests | `implementer`, L | RQ2 |
| RQ4 | E2E, guide, changelog, screenshots, a new part in docs/smoke-r3.md | tests/e2e, docs | `implementer`, M | RQ3 |

- Push RQ2 only together with RQ3: today's page does not know the `waiting` answer.
- Each package that changes src/web also runs tests/ui/names.test.ts.

## 12. Risks

- With the limit 1, a fix waits for the running review and then goes before the reviews of the list. Questions have slots of their own (wait-for-slot.md, 2026-12-31). T5 says so.
- When Bitbucket does not answer, each waiting review fails in its turn, without Claude usage. T1 then offers the same PRs again. If this happens often, hold the tick while the sync is offline.
- A push that the app did not sync yet fails the run with "The source head moved" (workspace.ts:377), as today.
- The first confirm can hold many old own PRs. The usage line and the ticks are the guard.
- design.md:418 calls long unattended loops a grey zone of the usage terms. The limit of 50 and the click keep this bounded.
- T1 can become noise. If the user ignores it, move it to My PRs only.

## 13. Left out

Pause and Resume, a new order by drag, priority of single clicks, waiting for other run kinds, a stored list, a batch notification, a shell key, a server estimate, a profile per PR, a hint in the list row, a hint after new commits, and the count of waiting reviews in the Settings save note.

## 14. Not verified

- Whether Claude finds the points that colleagues raised on own PRs. After some weeks, compare the colleague comments on own PRs with and without a review.
- When Bitbucket sets the last reviewed commit, and that its push rule removes an approval.
- That `source_head` of an own task review equals the PR head after a normal push. A squash or a base merge gives another commit, so the PR is then ticked.
- That the 2-second tick and the 30 seconds of D5 are enough on a slow disk.

## 15. Questions for the user

1. After a restart, may the waiting reviews be gone? Recommended: yes. The alternative is a small table, and the list comes back stopped with a Resume button. It costs one migration and about half a package more.
2. Should the hint also return when an own PR that Claude reviewed gets new commits? Recommended: no. The header offers "Review changes since", and the confirm lists the PR.
