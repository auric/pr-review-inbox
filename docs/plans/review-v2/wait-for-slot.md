# Wait instead of refuse, and slots for questions (design, 2026-12-30)

Status: designed against main a66f76df. The user approved the idea on 2026-12-30. WS-0 to WS-3 are built (spec.md sections 6.26.2 to 6.26.4). No paid run and no probe ran.

## 1. Summary

1. Ask, Explain, and Write description run beside every other run of the same pull request (PR). Nothing real stops them.
2. Questions and talks get 3 slots of their own. "Runs at once" counts only the other runs, so a question never waits for a build or a review.
3. Every other refused start of the user waits in the list of queue.ts. The page says what it waits for, and it has Cancel.
4. The text of the user stays in its box until the run exists. A restart starts nothing and loses no text.
5. No migration and no new route. Four packages: WS-0 first, then WS-1 and WS-2 in parallel, then WS-3.

## 2. Facts

- `taken` (jobs.ts:3447-3459) refuses when a run holds the PR, or when the pool is full. `sharesPr` (dto.ts:857) lets only asks and talks share a PR.
- The old reason for one run per PR was the forced refs `refs/rl/<id>/*`. Fetch, head check, and merge base now run in one lock (workspace.ts:380-394). Each run then uses commit hashes and its own folder `runs/<id>`.
- An Ask, an Explain, or a description run writes only its own run row and its own items at its end (jobs.ts:1100-1129).
- A re-review replaces each finding with a copy at its end and moves the talks to the copies. It relies on "No talk runs then" (rereview.ts:83-93).
- Reply runs, talks about a verdict, and the re-check of a review all write reply drafts (jobs.ts:1083-1156).
- Task checks take no slot. Steps of a task that builds two or more parts at once run beside the pool (jobs.ts:788-790).
- The step of a Judge comments chain starts in the tick of the end write (jobs.ts:2792-2795). No waiting start can come between.
- Ask, talk, and "Tell Claude" texts are already in localStorage (`rl:ask`, `rl:talk`, `rl:tell`).

## 3. What may run beside what

"Beside" still needs a free slot.

### On the same pull request

| Start | Running run | Today | Real reason | New rule |
|---|---|---|---|---|
| Ask | Ask, talk | Beside | None | Beside |
| Ask | Any other run | 409 | None: own folder, own row | Beside |
| Explain, Write description | Any run of another kind | 409 | None | Beside |
| Explain, Write description | The same kind with another profile | 409 | The page shows only one run of each of these kinds | Waits |
| Any start | Explain, Write description | 409 | None | Beside |
| Any start except a talk | Ask | 409 | None | Beside |
| Talk | Talk about another item | Beside | None | Beside |
| Talk | Review, re-review | 409 | Same state: the re-review moves the talk to the copy | Waits |
| Talk | Reply drafts, Judge comments, Fix, session | 409 | Same state: the finding or the reply draft | Waits |
| Review, re-review | Talk, reply drafts, Judge comments, Fix, session, review | 409 | Same state: findings and reply drafts | Waits |
| Reply drafts, Judge comments, Fix | Review, talk, session, each other | 409 | Same state: findings, verdicts, and drafts | Waits |
| The same start again | Itself | 200, the running run | A14 | As today |
| Second message of a talk | Its own running turn | 409 | The message needs the answer | Refuses, and the box keeps the text |
| Follow-up of an Ask | The question above it | 409 | The same | Refuses, as today |
| "Ask the session" | A run that holds the PR | 409 | Its text and item list are made at the click | Refuses, as today |

### On another pull request

| Start | Today | Real reason | New rule |
|---|---|---|---|
| Ask, talk | 409 when 3 runs work | Memory and usage only | Waits only when 3 questions run |
| Fix, reply drafts, Judge comments, Explain, Write description | 409 when the pool is full | Usage and memory | Waits |
| Review, re-review | Waits when the pool is full | The same | Waits, as today |

## 4. Slots

What limits the runs:

- Usage limit: more slots do not use more in total. They reach the limit sooner. The app sees the limit only when the CLI reports it.
- Memory: one interactive Claude Code process on one development computer used 296 MB (423 MB private) after 152 minutes. The computer has 31 GB and 16 logical CPUs. This is one sample, and it is no review run.
- CPU: that process used 630 CPU seconds in 152 minutes, so a run mostly waits for the network. Builds and tests of tasks use the CPU, and no slot counts them.
- Not measured: a review run with its MCP servers, and several CLI processes that write the same global files. Smoke part O (docs/smoke-r3.md) asks for these numbers, and integration-check.md has none.

Decision: `QUESTION_SLOTS = 3`, a constant for Ask and talks. The default of "Runs at once" stays 3 (question 1). The highest number of runs goes from 3 to 6 by default. Two runs are not counted here, as today: the second process of a Thorough review, and the parts beside the pool.

Reply drafts keep a normal slot. They write drafts, and one run can cover many threads.

## 5. Decisions

- D1, one list: queue.ts keeps its array and gets more kinds. Each start still goes through the function of its kind in jobs.ts, so no rule exists twice.
- D2, order: click order. A single click goes before the reviews of "Review all waiting" that did not start.
- D3, blocked entry: an entry that waits for its PR keeps its place. It does not block entries of other PRs.
- D4, free slot: only reviews of the confirm leave one slot free. Today a single waiting review does too. Now a single click may take the last slot.
- D5, task steps: the waiting step and the single start compare their wait times, and the older one goes first. The step row keeps `started_at` when it loses a race, so it keeps its age. Reviews of the confirm always let steps go first, as today.
- D6, no starvation: a step waits only for clicks that are older than it. A click waits for at most the runs, steps, and clicks before it. A direct click can still take a free slot, as today.
- D7, hook: `wake()` in jobs.ts calls the list first, before its early return and before the step waiters. An entry then starts in the tick of the run end. The 2-second timer stays for the other conditions.
- D8, checked at the start: the function of the kind reads the head, the threads, the findings, and the profile again. New commits do not end a wait. The run uses the new head, and its run line names the commit.
- D9, carried findings: a Fix or a talk that waited for a re-review follows each finding to its copy. A finding that the re-review closed leaves the Fix, and the page says so. A talk takes the current revision of the item.
- D10, closed PR: a merge or a decline after the click ends the wait of a review, a Fix, Judge comments, and Write description. Ask, Explain, talks, and reply drafts go on, because they work on a closed PR today.
- D11, your status: an approval, "Needs work", or an archive ends only the wait of a review, as today.
- D12, usage limit, lost login, or missing CLI: every entry leaves the list with the reason. Nothing retries by itself.
- D13, restart: the list is gone, as today. A restart must not start runs. The texts stay in the browser, so a stored list would save only the click.
- D14, text: a start with text never replaces another text. One question per PR and one message per talk can wait. Another text gets 409, and its box keeps it.
- D15, start without text: a second click keeps its place and takes the new choices, as reviews do today.
- D16, limit: 50 entries, all kinds together, as today.

## 6. States of one start

| State | Event | Condition | Next | Effect |
|---|---|---|---|---|
| None | Click | The PR and a slot are free | None | The run starts (202 with the run) |
| None | Click | A run holds the PR, or its slots are full | Waiting | 202 with `waiting` |
| None | Click | The same start runs | None | 200 with the running run |
| None | Click | The start is not valid | None | 400, 404, or 409 with the reason, as today |
| None | Click | 50 entries wait | None | 409. The box keeps the text. |
| Waiting | The same click again, or a double click | — | Waiting, same place | 202. One entry exists. |
| Waiting | Click with another text for the same box | — | Waiting | 409. Each text stays in its box. |
| Waiting | Click without text, other choices | — | Waiting, same place | The new choices |
| Waiting | A run ends, or the timer | PR and slot are free, and D2, D4, and D5 allow it | None | The run starts, and the entry goes in the same tick |
| Waiting | A run ends, or the timer | Another run still holds the PR | Waiting | The next entry gets its turn |
| Waiting | A run ends, or the timer | The start gives an error | Did not start | The reason and the text |
| Waiting | A run ends, or the timer | The start throws | Did not start | "The start failed. Start it again." |
| Waiting | New commits, a new note, or an edited profile | — | Waiting | The start reads the new state |
| Waiting | The picked profile is gone | — | Did not start | The reason |
| Waiting | Merge or decline | The kind is in D10 | Did not start | The reason |
| Waiting | A run ends with a usage limit or a login error | The click is older | Did not start | The reason, for every entry |
| Waiting | Cancel | — | None | The text is in the box again |
| Waiting | Cancel after the start | The entry is gone | None | Nothing. The run has its own Cancel. |
| Waiting | Restart, or another Bitbucket account | — | None | The banner of today. The text stays in the box. |
| Did not start | OK, or a new start of the same thing | — | None | The line goes, and the text stays |

No start runs twice. The check, the start, and the removal of the entry run without an await (invariant I1 of parallel-runs.md).

## 7. The page

- A start button stays on while its start would wait. Its note says what happens: "Claude is reviewing this pull request. Your fix starts when the review ends."
- The button stays off while the same kind already runs on this PR, as today. This covers the review, Explain, and Write description.
- Waiting for the PR: "The fix waits. It starts when the review ends."
- Waiting for a slot: "The fix waits, place 2 of 3. It starts when a run ends. Claude runs 3 runs at once, your limit."
- Did not start: "The fix did not start: finding 12 is fixed." with OK.
- The note of today above the first section (ReviewNote.tsx) becomes a list with one line and one Cancel per entry of the PR.
- A question or a message that waits stays in its box. The box is read-only, and the line and Cancel stand below it.
- The nouns come from `cancelled` in src/web/review/model.ts:369-445, for example "the review".
- The list badge "Waits 3 of 6" stays for reviews only.

Text in the browser: a waiting answer does not clear the stored draft. The page also stores the time of the click. When the entry is gone, a run with the same text and a later start clears the draft. Without such a run, the draft stays and the box opens again. The answer of the server also holds the text, so another browser can show it.

## 8. Data and routes

- No migration. No new route. `sharesPr(a, b)` becomes: two asks or two talks, or two different kinds of which one is Ask, Explain, or Write description.
- `RunSlotsDto` gets `questions: { limit, running }`. `limit` and `running` then count only the other runs.
- `ReviewQueueDto.waiting[]` becomes `{ id, pr, kind, rereview?, profile?, item?, text?, at, holds? }`. `holds` is the kind of the run that holds the PR. `left[]` becomes `{ id, pr, kind, item?, text?, why }`.
- The start routes for ask, explain, describe, reply-run, fix-run, and discuss can answer 202 with `{ waiting: { id, place, of, at } }`.
- `POST /api/runs/queue/cancel` also takes `{ id }`.

## 9. Work packages

| Package | Content | Files | Tests | Main risk | Tier |
|---|---|---|---|---|---|
| WS-0 | The beside rule, the question slots, and all DTO shapes. It ships alone. | src/shared/dto.ts, server/review/jobs.ts (`taken`, `poolFull(kind)`, `slots`, the `wake` hook), web/review/model.ts (`slotBusy`), tests/review/slots.test.ts, discuss.test.ts, tests/web/review.test.ts | A1 to A4 | A write that two runs share | implementer-high |
| WS-1 | The list for all kinds | server/review/queue.ts, routes.ts, rereview.ts (`copyOf`), tests/review/queue.test.ts | A5 to A14 | Order against task steps | implementer-high |
| WS-2 | Notes, boxes, and kept text | src/web/** except review/model.ts, tests/web/** except review.test.ts | A15 to A18 | A text that clears too early | implementer |
| WS-3 | Rule texts, guide, changelog, E2E, screenshots, smoke part | BRIEF.md:252 and 517, spec.md 6.26, 6.39, and a new section, docs/guide (tasks-reference, reviews, troubleshooting), CHANGELOG.md, docs/smoke-r3.md, tests/e2e (m2, ask, discuss, review-all) | E2E of A5, A12, and A15 | Old texts in E2E | implementer |

WS-1 and WS-2 share no file. Push them together, because the page of today does not know `waiting` for these kinds. TS-1 of task-stops.md also edits jobs.ts and dto.ts, so merge it first.

## 10. Acceptance criteria

1. A1. An Ask, an Explain, and a description start beside a running review of the same PR. Each gets its own result. The review writes the same items as without them.
2. A2. A talk does not start while a review, a Fix, or a reply run of its PR works. Control mutation: let them share, and a re-review test turns red.
3. A3. With "Runs at once" 1 and a build step that runs, an Ask starts. A fourth question waits for a question slot.
4. A4. Three questions that run do not stop a review from starting.
5. A5. A Fix during a review of its PR waits, and it starts in the tick of the review end. One run row exists.
6. A6. The same start twice gives one entry and one run, also when the first one starts between the clicks.
7. A7. A Fix that waited for a re-review runs on the copies. A closed finding leaves the Fix with a line. With no finding left, nothing starts.
8. A8. A talk that waited for a re-review starts on the copy.
9. A9. New commits during the wait: the run has the new head.
10. A10. Each end of the wait in section 6 gives its reason and keeps the text in the answer.
11. A11. A usage limit empties the list for every kind.
12. A12. An older Fix goes before a younger task step, and an older step goes before a younger Fix. Limit 1.
13. A13. A single Fix goes before 10 reviews of the confirm that wait.
14. A14. No entry starts between two steps of a Judge comments chain.
15. A15. A reload during the wait shows the text and the reason. After a server restart, the box holds the text and nothing starts.
16. A16. A page that was closed during the wait shows an empty box after the run started, and the full text when it did not start.
17. A17. The user can type the same question again after its answer, and the box keeps it.
18. A18. Each waiting line has a Cancel that the keyboard reaches. A new place number is not announced.

## 11. Left out

A stored list with Resume, a time estimate, a new order by drag, and a waiting "Ask the session". Also a queue for follow-ups of a running answer, a merge of two waiting reply runs, and a setting for the question slots. Task actions that need a slot at the click (new task, answers, plan again) keep their 409.

## 12. Not verified

- Memory and CPU of real review runs, and the CLI global files with 6 processes.
- User MCP servers that refuse a second instance.
- A user who keeps opening talks on one PR can delay a waiting Fix of that PR. Only his own clicks do this.

## 13. Decisions of 2026-12-30

1. The default of "Runs at once" stays 3. Questions and talks get 3 slots of their own at once. Smoke part O measures the real load before a higher default.
2. After a restart, the waiting starts are gone, and each text is back in its box.
3. The rule of 2026-12-10, "only asks and talks run beside each other", no longer holds. Section 3 replaces it.
