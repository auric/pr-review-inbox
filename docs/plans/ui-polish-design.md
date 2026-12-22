# UI polish, December 2026: design

Status: design for the seven changes of docs/plans/ui-polish-2026-12.md. UP1, UP2, and UP3 (sections 1 to 4) and UP6 (section 7) are built. The code facts come from commit 3c31da6a. Line numbers move when the UX audit fixes land, so find each place by its symbol. No build, test, demo, or browser ran for this design. Each width in pixels below is an estimate and is marked "unverified".

## 0. Claims of the plan against the code

| Claim | Result | Evidence |
|---|---|---|
| The process details of a review are open by default. | Wrong. Refuted points, risks, read files, answered questions, and Details start closed. scripts/screenshots.ts:189-199 clicks them open for review.webp. Only "Not checked" opens by itself, once for each run. | src/web/review/RunLine.tsx `Refuted`, `RunRow`, `firstShow` |
| The findings are far from the summary. | True, but for other reasons. Description, Notes, and the rows of other run kinds sit between the record and the Drafts. | src/web/pr/PrDetail.tsx:754-770, RunLine.tsx `RunRecord` |
| The counts repeat. | True. Four places show them: the result words, the big ledger, the Drafts head, and the strip. | model.ts `countText`, RunLine.tsx `Ledger`, Drafts.tsx `Drafts`, Header.tsx `Strip` |
| The findings have equal weight. | True for Major, Minor, and Nit, which share one style. Blocker already has the error hue and an icon. | Drafts.tsx:59-69 `Severity` |
| The PR header has no main button. | Partly wrong. "Review" is always the filled button. It never follows the state. A pressed Approve is filled too, and the bottom bar adds filled Post and Apply buttons. | Brief.tsx `ReviewButton`, Header.tsx `ReviewButtons`, PostBar.tsx, FixBar.tsx |
| Ask and Explain take the space of the title. | True above 760 px. The one-pane layout already moves them into More. | Header.tsx `MovedItems` |
| The list repeats the task key. | True. | src/web/shell/ListPane.tsx `Row` |
| The Task view starts with settings. | True. The title row holds the profile, workflow, and commands. The note and the step strip also come before the status. | src/web/tasks/TaskView.tsx:719-860 |
| The commit shows as a full hash. | True. The server stores the text "Commit <40 hex>" as a step note. | src/server/tasks/implement.ts:1497-1498 |
| The bar shows Apply while Judge comments is open. | True. `free` does not look at `sheet`. | src/web/fix/FixBar.tsx `bar` |
| "Proof not found" looks like "Quote found". | Partly wrong. It has another icon and a medium weight. It has no color of its own. In the consult dialog both texts are the same. | src/web/fix/Judged.tsx `ProofLine`, src/web/consult/Consult.tsx `JudgedCell` |
| Settings leaves the list pane beside it. | True, by an earlier decision. | settings-redesign.md section 4 |

Two approved changes contradict an earlier decision. The approval of 2026-12-22 is newer, so it wins, and the documents must change:

- Change 7 contradicts settings-redesign.md section 4 ("The list pane stays open beside Settings, as BRIEF requires") and ux-review-2026-11-27.md:314.
- Change 3 contradicts pr-view-v4.md section 2.2 ("Every button keeps a text label"). Change 1 contradicts section 2.6 ("Not checked" starts open the first time) and section 2.5 (the ledger in the record).

## 1. Findings under the summary

### Present behavior

- PrDetail.tsx:754-770 renders: ArchiveNotice, the record, Description, Notes, Drafts, Threads, Files, Commits. Without a finished review the record comes after Notes.
- `RunRecord` lists the review row first, then the newest run of each other kind, in one list `#runline`.
- `RunRow` of a review shows the state line, warnings, the summary, the ledger, the refuted line, the answered questions, "Read N files", "Not checked: N", and the risks.

### New order

- With a finished review: ArchiveNotice, Review, Drafts, Other runs, Description, Notes, Threads, Files, Commits.
- Without a finished review: ArchiveNotice, Description, Notes, the runs, Drafts, Threads, Files, Commits. This is today's order.
- `review.reviewed` (useReview.tsx, `latest !== null`) selects the order, as today. It is true from the start of the first review, also while that review runs. A later review that runs or fails does not change the order.
- "Other runs" is a second `RunRecord` section with the rows of the other kinds. It exists only beside a review row. Without a review row, one section keeps its title "Last run" or "Last runs".
- Section IDs: the first section keeps `s-review`, `h-review`, and `#runline`. The second section gets `s-runs`, `h-runs`, and `#runs`, with the h2 "Other runs" and the same list label.
- `#runline-log` stays on the Log button of the newest run, in either section. Key 3 needs no change.
- j and k keep their order, because `step` reads Drafts, then Threads, then Files (PrDetail.tsx `step`).

### The closed line "How this review ran"

- Only a finished review row gets it. Rows of other kinds keep their present parts.
- It is one `Disc` button after the summary and the proposal parts. It always starts closed, for each run.
- The button text is "How this review ran". Its warning parts follow in the same button, so the name has them: "How this review ran · Incomplete · Not checked: 2 · 1 finding dropped".
- The parts "Incomplete", "Not checked: N", and "N findings dropped" use `text-warn`, `font-semibold`, and one TriangleAlert icon before them. The words are the sign. A part shows only when it applies.
- `--warn` on `--pane` has 5.61:1 (light) and 8.59:1 (dark).
- When `repeat` is true, the gap part stays in the line but is not amber, as today.
- Inside the open block, in this order: the "Not checked" list with the dropped lines and "Also not done, by design", the refuted points with Restore, the risks, the answered questions, and the read files.
- The "Not checked" list shows at once inside the block. It has no second button. The other parts keep their own `Disc`.
- Enter and Space work as on each button. The focus stays on the button. The block has `aria-controls` and `aria-expanded`, as each `Disc` has.
- A review with none of these parts shows no line.
- Remove `firstShow`, `decided`, and the store key `rl:gaps-seen`. For other run kinds "Not checked: N" keeps its amber button and starts closed.

### What must never hide

These stay outside the closed line, as today:

- The run state with its reason: running, failed, limit, cancelled, stopped.
- "Based on an older commit" and each other stale text.
- The result words, including "No findings in what it read" for a review that did not read everything (BRIEF G6, A11).
- "The check did not finish…" with Show log (`data-check-failed`).
- Instructions that did not load (`data-run-not-loaded`).
- Warnings about related pull requests (`data-run-related`).
- The text that a re-review read the full change.

These show in the closed line itself: an incomplete run, the number of gaps (skipped files and missing tools), and the number of dropped findings. Their details open with one click.

### One place for the counts

- The Drafts head is the one place for open drafts by severity.
- Its text stays, for example "1 blocker · 2 minors · 1 more · 1 question". Each part becomes a button that goes to the first draft of its kind. The hints come from the present `Ledger`.
- Delete the row of big numbers in the run record. The run record keeps only the resolve and withdraw parts of `proposalLedger`, because no Drafts row shows them.
- The result words of the run line stay, for example "4 findings, 1 question". They tell the result of the run. They do not change when the user triages.
- The strip hides "N drafts" while the header button says "Check N drafts" (change 3). Else it stays.
- `data-ledger` moves with the buttons into `[data-drafts-ledger]`. The parts `resolve` and `withdraw` keep it in the run row.

### Narrow widths

- Both sections keep `max-w-[86ch]`. The closed line is a `flex-wrap` text button, so its parts wrap at 320 px.
- The one-pane layout has the same order.

### Smallest implementation

- PrDetail.tsx: build an array of keyed fragments (`run`, `drafts`, `runs`, `about`, `notes`) in the two orders. React then moves the nodes and does not mount them again, so open draft editors keep their text. React 19.3.1 also restores the focus and the selection of a moved field after the commit (react-dom `priorFocusedElem`).
- RunLine.tsx: give `RunRecord` a prop `part: "review" | "rest"`. Compute `repeatedGaps` over all rows first, then filter.
- useReview.tsx: return `run` and `runs`.
- Move `Ledger` and `goTo` to Drafts.tsx, because RunLine.tsx imports Drafts.tsx.
- model.ts: add the pure function `howLine(run, repeat)`. It returns the warning parts, so a unit test covers each combination.

### Risk

- The page moves when the first review of an open PR finishes. The record does this today, and now the Drafts add height. A person who reads the Description at that moment loses the place. Check it in the e2e test. Do not add scroll code without a failed check.

### Tests

- New unit tests for `howLine`: complete run, incomplete run, gaps only, dropped only, all three, and a repeated gap.
- m2.e2e.ts:107 (section order), 109-146 (ledger, "Not checked: 0", risks): change.
- review-v2.e2e.ts:140-141, 155-200, 232, 280-300: open the closed line first.
- acceptance.e2e.ts:133-165 and 202-204: "Not checked: 2" shows in the closed line without a click, and the list shows after one click. The first and the second visit are the same.
- post-choices.e2e.ts:119-124 (risk buttons): open the closed line first.
- `#runline [data-run-kind='…']` for other kinds: drop the prefix `#runline `. Files: acceptance, ask, consult, discuss, explain, fix, header, history, instructions, jira, judge, replies, resolve, and scripts/screenshots.ts:129, 139, 198. fix.e2e.ts:237 (`#runline > li` first) needs a look.
- recheck.e2e.ts:110 (`[data-ledger='withdraw']` in the run row) stays green.
- Web tests: review-v2.test.ts, review.test.ts, run-related.test.tsx, risks.test.tsx.

## 2. Severity colors and quiet badges

### Severity

| Word | Present | New |
|---|---|---|
| Blocker | `text-destructive`, semibold, CircleAlert | No change |
| Major | `text-ink-2`, semibold | `text-major`, semibold |
| Minor | `text-ink-2`, semibold | `text-ink-2`, medium |
| Nit | `text-ink-2`, semibold | `text-muted-foreground`, normal |

- New token `--major` in index.css, with `--color-major` in `@theme inline`. Light `#75308a`, dark `#d3a6ea`.
- The word always shows, so the color is never the only sign. Screen reader names do not change.
- The hue rule comment above `:root` and pr-view-v4.md line 9 gain: "--major marks only Major findings."
- Orange is not possible: `--turn` marks "your turn" and `--warn` marks gaps.

| Text on | pane | sunken | hover | selected |
|---|---|---|---|---|
| Major, light | 8.11 | 7.22 | 6.62 | 5.76 |
| Major, dark | 8.17 | 8.98 | 7.52 | 6.25 |
| Nit, light | 6.58 | 5.85 | 5.37 | 4.67 |
| Nit, dark | 6.75 | 7.41 | 6.21 | 5.17 |

### Badge

- Present: `CheckChip` shows "Checked", "Low confidence", "Not checked", or "Refuted" on each finding row.
- New: `CheckChip` shows nothing for "Checked". The other three stay, because each says that the check did not confirm the finding. "From Explain" and "From Ask" stay too.
- "Checked" stays in the accessible name of the row and in the "Check:" line of the open row.
- `checkChip` in model.ts does not change. Only the component returns null for this label, so Files and the fix picker follow.
- A run from before review v2 has no check and no chip today. Without a badge such a row would now look checked. The Drafts head therefore adds the text "This run had no check." when `groups.checked` is false and the list holds findings of a run.
- A run with the check off in its profile already shows "Not checked" on each row (`uncheckedWhy`). It needs no change.

### Rules and tests

- spec.md:46 changes to: "A finding card shows its severity and, when the check did not confirm it, a chip: Low confidence, Not checked, or Refuted."
- AC-B481 ("Not checked" on an item from Explain) stays.
- review-v2.e2e.ts:144 (`[data-check]` "Checked"): expect no chip, and expect the word in the accessible name. tests/web/review-v2.test.ts:125-218 stays.

## 3. One primary button in the PR header

### Present behavior

- Header.tsx ActionBar: Approve and Needs work (reviewer, open PR), Ask, Explain this PR, then "Review changes since <hash>", Draft replies, Judge comments (own PR), Review, Full width, More.
- Review is always filled. Post and Apply are filled in the bottom bar.

### The rule

One pure function `leadOf` in src/web/pr/lead.ts selects the lead. It takes the first line that is true:

1. `check`: N open drafts, N > 0.
2. `post`: the post plan has at least one post.
3. `none`: a review runs or starts.
4. `apply`: own PR, and a finished fix run has ticked edits.
5. `judge`: own PR, and at least one comment has no current verdict.
6. `rereview`: the server takes a re-review (`"since" in rr`).
7. `review`: each other case.

- N counts items with the status `new` in the main Drafts list, the open questions, and the reply drafts. The folds "More" and "Pre-existing" do not count, because the profile says that they can wait.
- An accepted draft that cannot post never makes Post the lead.
- `none` lasts only while the review runs. The running row of the record is then the sign, and its Log button has the focus after a start.
- Only the lead has the filled `default` style. It has `data-pr-primary="<lead>"` for tests.

### State table

"Other actions" names the place of the actions that the row changes. In each row Ask, Explain, Draft replies, Judge comments, Full width, and More keep their place in the outline or ghost style. "Bar" is the bottom bar.

| Run state | Open drafts | Accepted, can post | PR | Lead | Other actions |
|---|---|---|---|---|---|
| No review yet | 0 | 0 | other | Review | Bar hidden |
| No review yet | 0 | 0 | own, comments wait | Judge comments N | Review outline |
| No review yet | N (Explain, Ask, or replies) | any | any | Check N drafts | Review outline. Post outline in the bar when it can post |
| Review runs | 0 | 0 | any | None | Review outline. It opens the brief, which says why Start is off |
| Review runs | N | any | any | Check N drafts | Review outline |
| Review runs | 0 | P | any | Post | Review outline |
| Done, complete or incomplete | N | 0 | any | Check N drafts | Review outline. Bar hidden |
| Done, complete or incomplete | N | P | any | Check N drafts | "Ready to post: …" and Post outline in the bar |
| Done, complete or incomplete | 0 | P | any | Post | "Ready to post: …" in the bar, without a second Post button |
| Done, complete or incomplete | 0 | 0 | other | Review | Approve and Needs work stay outline. The app never leads to an approval |
| Done, only folded drafts open | 0 | 0 | any | As with no open draft | The fold line of the Drafts stays |
| Done, new commits on the branch | 0 | 0 | any | Review changes | Review outline |
| Done, new commits on the branch | N | any | any | Check N drafts | Review changes outline. An older draft cannot post, and the bar says so |
| Failed, limit, or cancelled | 0 | 0 | any | Review changes or Review | The record row shows the reason and Log |
| Failed, limit, or cancelled | N or P from an earlier run | | any | Check N drafts, else Post | Review outline |
| Any, only blocked drafts | 0 | 0 | any | By rules 3 to 7 | The bar keeps the note, Discard for older drafts, and Post as outline. The confirm lists the way out for each draft |
| Any, reply drafts open | N | any | any | Check N drafts | Key 2 and the button go to the reply draft when no other draft is open |
| Any, threads wait for a reply without a draft | 0 | 0 | any | By rules 3 to 7 | Draft replies N stays outline, and the strip says "Your turn in N threads" |
| Any, proposed edits | 0 | 0 | own | Apply N edits, in the bar | The header has no filled button |
| Any, proposed edits | N or P | | own | Check N drafts, else Post | Apply outline in the bar |
| Judge or fix run works | 0 | 0 | own | Judge comments when comments wait, else Review | The bar shows the progress |
| Runner not ready | 0 | 0 | any | Review | The red note `#review-note` stays before it and describes it |
| Runner not ready | N or P | | any | Check N drafts, else Post | The note stays. Review outline |
| The post plan does not load | 0 | unknown | any | By rules 3 to 7 | Key p shows the error as today |
| A post failed | any | any | any | By the rule | The failed post keeps Retry in its row |
| PR merged, declined, or archived | any | any | any | By the rule | As today. Approve and Needs work do not show |

A merge conflict between two rows cannot occur, because the rule has one order and the table only spells it out. The unit test is a table of inputs for `leadOf`, one case for each row.

### Texts, keys, and names

| Button | Visible text | Accessible name | Key | Click |
|---|---|---|---|---|
| `#check-btn` | Check N drafts (1: Check 1 draft) | The same | 2 | `review.api.drafts()` |
| `#post-btn` | Post to <forge> | The same | p | `bar.api.open()`. The confirm opens in the bottom bar |
| `#rereview-btn` | Review changes since <hash> | The same | c | As today |
| `#fix-btn` | Judge comments N | As today | Shift+F | As today |
| `#review-btn` | Review | Review | r | As today |

- Post keeps its confirm and its exact text. A header click posts nothing.
- Each key keeps its meaning. One refinement: key 2 goes first to the first draft with the status `new`, then to the first open reply draft, then as today. The button and the key do the same.
- Product names come from meta, as tests/ui/names.test.ts needs.
- A pressed Approve must not look like a second primary. It becomes `outline` with `border-foreground bg-secondary font-semibold`, its icon, and `aria-pressed`. The ink border has more than 3:1. Needs work keeps `destructive`.
- Focus: `#review-btn` exists in each state of a wide layout, so `closeBrief` and TaskChips keep their focus target. In the one-pane layout they fall back to `#more-btn`, as `closeAsk` does.
- After the confirm closes, the focus goes to `#post-btn`, as today. Exactly one `#post-btn` exists: in the header when Post leads, else in the bar.
- While the confirm is open, the header button shows as outline, so the confirm has the one filled Post button.
- The change of the lead is not a live region. The bar keeps its `role="status"` text, and a triage action announces itself as today.

### The bottom bar

- It stays. It holds the judge and fix parts, "Ready to post: …", the blocked note, the older note with Discard, and the confirm.
- It loses the Post button only while the header has it.
- Its Post and Apply buttons are outline, except Apply when `apply` is the lead. Then the first run is filled.

### Space

| Width of the page (container `detail`) | Rule |
|---|---|
| Above 1100 px | All texts show |
| 521 to 1100 px | Ask and Explain show the icon only. The text stays as `sr-only`, and the tooltip names the action and the key. The hash of "Review changes since <hash>" is `sr-only`. The stuck bar hides the PR key, so the title gets the room |
| 520 px or less, for example 320 px beside a panel | The same, and the stuck title hides, as today. The buttons can wrap. "Check N" and "Post" keep the rest of their name as `sr-only` |
| One-pane layout (window 759 px or less) | Ask, Explain, and Draft replies stay in More. Review moves into More when it is not the lead. "Check N" and "Post" as above |

- Estimate (unverified): a 1440 px window gives a page of about 1012 px. A reviewer PR with a finished review then leaves about 220 px for the title.
- Estimate (unverified): at 390 px, Approve, Needs work, "Check 12", and More need less than the 358 px of one row. With "Review changes" the row can wrap, as it does today.
- Icon buttons are `size="icon-sm"` (28 px), which is more than 24 px.
- pr-view-v4.md section 2.2 changes to: "Ask and Explain can show an icon only. Each other button keeps a text label."

### Smallest implementation

- lead.ts: `leadOf` only, about 20 lines.
- useReview.tsx: return `open` (N), `rereview` (boolean), `reviewing` (boolean), and `action(lead)` as a function. `ReviewButton`, `RereviewButton`, and `JudgeButton` take a `variant`.
- FixBar.tsx: return `need`, `ready`, and `bar(lead: boolean)`.
- PostBar.tsx: take `inHeader: boolean`, return `count` and `button`.
- PrDetail.tsx: call `leadOf`, and give the action to Header. Pass `drafts={lead === "check" ? 0 : review.draftCount}` to Strip.

### Tests

- New: tests/web/lead.test.ts with one case for each table row.
- New e2e checks in header.e2e.ts: one `[data-pr-primary]` in each of the states review, check, and post. The confirm opens from the header, and Esc returns the focus to `#post-btn`.
- header.e2e.ts:52-95 and 307-395: `#ask-btn` keeps the text "Ask" in the DOM, so `toHaveText` stays green. The one-row checks at 390 px stay.
- panels.e2e.ts:262-271 (Review left of Full width, left of More) stays. The lead stands left of Review.
- `#post-btn` in consult:183, fix:324 and 1101, judge:232, m3:112-122, post-blocked:83 and 96, replies:405 and 418: the ID stays unique, so these should stay green. A check inside `[data-postbar]` needs the new place.
- m2:231, ask:144-148, acceptance:80-127, panels:216, m4:49: `#review-btn` stays.

## 4. No task key twice in the list

- Present: `Row` in ListPane.tsx shows the task key or `taskLineText` in line 1, and the full `p.title` in line 2.
- New: line 2 shows `rowTitle(p)`, a pure function in src/web/shell/model.ts. It calls `stripTitleKey(p.title, [key])` of src/shared/pr-title.ts with the key that line 1 shows: `p.taskLine?.key ?? p.tasks[0]?.key`.
- It returns the full title when line 1 shows no key, when nothing remains, or when the key was one of several. "[ABC-1, ABC-2] Fix" therefore stays complete.
- It also returns the full title when "(part 2 of 3)" or "(plan)" would go and line 1 does not show the part.
- Example: "[ABC-10145] Handle the timeout" shows as "Handle the timeout".
- The `title` attribute, the h1 of the PR, the filter, and the sort keep the full title. The accessible name of the row keeps the key, because line 1 is part of the row.
- No color, key, focus, or width change. The one-pane list uses the same row.
- Tests: add cases to tests/ui/model.test.ts: "[KEY] X", "KEY: X", "KEY X", two keys, only a key, another key, and no key. An e2e helper that finds a task row by "KEY: title" must use the title without the key. The fixture at tests/e2e/serve.ts:1186 has such a title.
- Screenshots: inbox-light, inbox-dark, narrow, task-pr-row.

## 5. Task view: status first

### Present order (TaskView.tsx header)

Title row (key, h2, size, repository, Profile, Workflow, commands, Repository settings), TaskNote, StepStrip, "Shown:", state, `#task-status`, detail, sort notes, build line, repositories, error, CommentGroups, BaseField, primary and More.

### New order

1. Title row: key, h2, size, "PROJ/repo into branch".
2. A warning row, only when the command mode is not the allowlist: `data-task-shell` with TriangleAlert, `text-warn`, and its text.
3. The status block, unchanged: "Shown:", `data-task-state`, `#task-status`, detail, notes, build line, repositories, and error.
4. CommentGroups and BaseField, when they show.
5. The primary button and More.
6. StepStrip.
7. A closed native `<details data-task-setup>` with the summary "Task setup".

- The fold holds, one line each: "Profile: …", "Workflow: …", the allowlist text (`data-task-shell`), the link "Repository settings", and TaskNote.
- The summary names a note: "Task setup · has a note". A closed fold must not hide that Claude gets an extra text.
- The fold starts closed for each task (`key={t.id}`). It stays open while the user edits the note, because the user opened it.
- Enter and Space open it (native). Tab goes from the primary to More, the step strip, and the fold. The focus rules of AC-UX10 do not change, because `#task-status` and the primary keep their IDs and refs.
- The summary is at least 24 px high. The chevron is the present `rl-chev`.
- At 320 px each line wraps. The one-pane layout is the same.
- The words "Task setup" pass the word list of AC-UX2.

### The commit note

- Present: the box "Your change" prints the stored note "Commit <40 hex>" or "Commit <40 hex> in PROJ/repo".
- New: the pure function `commitNote(note)` in tasks/model.ts matches `^Commit ([0-9a-f]{40})(?: in (.+))?$`. The box then shows a link button "Commit 1a2b3c4" and, when present, "in PROJ/repo".
- A click runs the present action `show-diff`, which opens the Diff tab and moves the focus to it.
- The accessible name is "Commit 1a2b3c4, show the diff". The `title` holds the full hash.
- Any other note stays plain text. The server text and the Log tab do not change, because old tasks hold stored text and tests/tasks/implement.test.ts pins it.

### Rules and tests

- spec.md section 6.12: the layout lines, "Profile: <name>" (:2369), the note in the header (:2410), the commands line (:2847), and WS-AC8 with AC-B71 (Workflow, :3607 and :3618) move to "in Task setup". A mode without limits stays outside.
- AC-UX1 (one `[data-primary]`), AC-UX2, and AC-UX10 stay.
- task-note.e2e.ts:78-112 and task-setup.e2e.ts:307: open the fold first. task-profile:73, task-workflow:152 and 165, and task-shell:191-430 check text, which also works in a closed fold. A check for visible text needs the open fold.
- New unit tests for `commitNote`: with and without a repository, a short hash, and other text.
- docs/smoke-task.md lines 205-306 name the header lines and must change.

## 6. Bottom bar beside Judge comments, and "Proof not found"

### The bar

- Present: `bar` in FixBar.tsx shows one `data-fixbar` part with Apply for each finished fix run, also beside the open panel. The panel has its own Apply button.
- New: the Apply parts do not show while `sheet !== null`. They come back when the panel closes. `free` itself does not change, so the selection logic stays.
- The running part and "Show verdicts" on the pick screen stay, because the panel does not show them there.
- Edits of findings and session fixes have no Apply in the panel. They wait until the panel closes. The panel is a temporary view, and Close is one key (Esc).
- "Ready to post" and Post stay in the bar. The approved text names only Apply.
- With the panel open, rule 4 of the lead (`apply`) is false.
- judge-panel.md:104 gains this sentence: "The bar shows no Apply while the panel is open."

### The proof line

- Present: "Quote found at <code>" is muted with CircleCheck. "Proof not found" is `font-medium text-ink-2` with CircleAlert.
- New: "Proof not found" is `font-semibold text-warn` with TriangleAlert. "Quote found" does not change.
- The words and the icon are the sign, not only the color. `--warn` has at least 4.58:1 on pane, sunken, and hover. The line never sits on a selected row.
- The hue rule text gains: "--warn also marks a proof that the app did not find."
- Consult.tsx `JudgedCell` has its own copy of both texts. Give its "Proof not found" the same style.
- Judged.tsx is shared with CommentGroups of the Task view, so the Task view changes too.
- Narrow widths: no change. The line wraps.

### Tests

- judge.test.tsx:170-191 and comment-groups.test.tsx:51-57 check the text and stay.
- judge.e2e.ts:184-206: add that `[data-fixbar]` with Apply is absent while the panel is open and back after Close. fix.e2e.ts checks the bar after the panel closes, so it should stay green (unverified).

## 7. Settings menu in the middle pane

### Present behavior

- Settings.tsx shows the h1, the save note, and a wrapped `nav` "Settings sections" (5 groups, 14 links) in the page header. The list pane stays beside it.
- The page is one scroll page. `useSectionSpy` marks the section in view.

### New behavior

- Above 759 px, while Settings shows and a server is set, the middle column shows the menu in place of the list.
- The menu has the same groups and links, one below the other. A group name is a small heading (`text-xs font-semibold text-muted-foreground`). A link is one row of at least 28 px.
- The active link has `bg-sel`, `font-semibold`, and `aria-current`. The weight is the sign beside the color.
- The menu has the width of the list, and the splitter still works. The rail does not change it.
- The page keeps the h1 "Settings", the save note, and Close. It stays one page with the present URLs `/settings/<section>`.
- The first-start form (`settings.baseUrl === null`) has no sections, so the list stays and no menu shows.
- One-pane layout: no change. The links stay in one row in the page header that scrolls sideways.
- A narrow page beside a panel does not occur, because no sheet opens over Settings.

### Keys, focus, and names

- The `nav` keeps the name "Settings sections". It is before the page in the Tab order.
- A click on a link scrolls the page and moves the focus to the section heading, as today.
- Esc and Close go back to the list, as today.
- Key `/` must close Settings, because the filter field is hidden: keys.ts sets `settings: false`. A locked Settings page ignores the key.
- j and k do nothing over Settings, because the focus state is `detail`. A focus in the menu also counts as `detail`: a React portal sends its events to the page.
- "Skip to the list" does not show while the menu shows.
- The banner of the list is hidden too. The sidebar still shows the check status.

### Smallest implementation

- App.tsx: `const [menu, setMenu] = useState<HTMLElement | null>(null)` and one box `<div ref={setMenu} className="rl-menu" />` before the detail section. Set `data-menu` on `.rl-app`.
- index.css: `.rl-menu` is absolute with `left: var(--side-w)` and `width: var(--list-w)`, as `.rl-split` is. `.rl-app[data-menu] .rl-list { visibility: hidden; }` is the present rule of the full width. The hidden list keeps its scroll position and leaves the Tab order.
- Settings.tsx: `menu ? createPortal(nav, menu) : nav`, with a column layout for the menu. The spy also keeps the active link in view vertically.
- Do not unmount the list. That would lose its scroll position and the filter focus.

### Rules and tests

- BRIEF section 5 UX and settings-redesign.md section 4 change to: "In a wide layout, Settings shows its menu in the list pane."
- m1.e2e.ts:412-485, back.e2e.ts:116-160, m4.e2e.ts:1144-1175, and task-setup.e2e.ts:312-330 find the `nav` by name and should stay green.
- keys.test.ts:52 and 176: add a case for `/` over Settings, open and locked.
- A scan of the e2e files found no click on a list row while Settings is open. m4.e2e.ts:953 closes Settings first.
- Add one e2e check: the menu shows, the list is not visible, and after Close the list has the same scroll position.

## 8. Documents and screenshots

- BRIEF.md:299: the scroll order, the ledger in the Drafts head, the closed line, the lead button, the icon-only Ask and Explain, and the Settings menu.
- pr-view-v4.md: a note at the top that sections 2.2, 2.3, 2.5, 2.6, 2.7, and 2.11 changed with this plan. The hue rule gains `--major`.
- spec.md: lines 44 and 46, and the lines of section 6.12 above. AC-R25 does not change here. UX fix 19 changes it.
- Guide: reviews.md (counts, chip, refuted, not checked, risks), troubleshooting.md:27-38, posting-and-replies.md (Post place), fix-and-consult.md:7 and 32, tasks.md:18-40, tasks-reference.md:198 and 216.
- keys.ts HELP_KEYS for `1`: "Go to the top, go to the drafts and then the reply drafts, open the run log".
- docs/smoke-v3.md:30 and smoke-task.md:205-306.
- CHANGELOG: one entry for each change that a user sees, under "Unreleased".
- Screenshots, wave 1: review, drafts, inbox-light, inbox-dark, narrow, discuss, discard-reason, judge-comments, judge-verdicts, fix-thread, describe, notes, reply-note, thread-history, pr-read-repos, run-log, brief, task-pr-row. scripts/screenshots.ts:189-199 must open "How this review ran" first.
- Screenshots, wave 2: each task-* image with the header, judge-comments, judge-verdicts.
- Screenshots, wave 3: settings-profiles. The other settings-* images are clips of one section.

## 9. Work packages

Start a package only on a commit that holds the UX fixes it depends on (column After).

| Package | Change | Files | After | Size | Agent |
|---|---|---|---|---|---|
| UP1 | 1 and 2 | review/RunLine.tsx, Drafts.tsx, useRunRecord.tsx, useReview.tsx, model.ts, pr/PrDetail.tsx, index.css, scripts/screenshots.ts, their tests | UX fixes 12, 13, 19 | Large: 8 source files, about 15 test files | implementer-high |
| UP3 | 4 | shell/ListPane.tsx, shell/model.ts, tests/ui/model.test.ts | None of the above | Small: 2 source files | implementer |
| UP2 | 3 | pr/lead.ts (new), pr/Header.tsx, pr/PrDetail.tsx, review/Brief.tsx, useStart.tsx, useReview.tsx, publish/PostBar.tsx, fix/Verdicts.tsx, fix/FixBar.tsx, their tests | UP1, UX fixes 1 and 5 | Large: 9 source files | implementer-high |
| UP4 | 5 | tasks/TaskView.tsx, tasks/model.ts, their tests | UX fixes 2, 3, 4, 6, 7, 9, and the comments of submodule PRs | Medium: 2 source files | implementer |
| UP5 | 6 | fix/FixBar.tsx, fix/Judged.tsx, consult/Consult.tsx, their tests | UP2 | Small: 3 source files | implementer |
| UP6 | 7 | settings/Settings.tsx, App.tsx, keys.ts, index.css, their tests | UP1, UX fixes 2 and 12 | Medium: 4 source files | implementer |

- Wave 1 is UP1 with UP3 beside it, then UP2. Wave 2 is UP4 and UP5 beside each other. Wave 3 is UP6.
- UP1 and UP3 share no file. UP4 and UP5 share no file. UP5 changes how CommentGroups in the Task view looks, through Judged.tsx.
- The last package of each wave writes CHANGELOG, the guide, the spec lines, and the screenshots of the wave. The others give their text in the report. So these shared files have one writer.
- Each parallel package uses its own worktree and its own e2e ports.

Overlaps with work in progress:

- RunLine.tsx, model.ts, and PrDetail.tsx: UX fixes 12, 13, and 19. UP1 moves the same code, so it must wait.
- FixBar.tsx: UX fix 1 changes the same `bar` and `sheet` code. UP2 and UP5 must wait.
- TaskView.tsx: UX fix 3 changes the focus effect, and the submodule comments change the CommentGroups part. UP4 moves both blocks.
- App.tsx: UX fixes 2 and 12. UP6 must wait.
- tasks/model.ts: UX fixes 7 and 9. task-status.ts: UX fixes 6 and 9. No package here changes task-status.ts.

## 10. Invariants

- The app posts only after the confirm: `usePostBar.open` loads a fresh plan and opens Confirm, and only `onPost` posts (PostBar.tsx).
- A review with gaps never reads as clean: `countText` gives "No findings in what it read" (model.ts), and the closed line shows the gaps.
- Each finding stays reachable: the order and the folds of `draftGroups` do not change.
- No single-letter key approves (Header.tsx, comment of `ReviewButtons`).
- One `[data-primary]` for each Task screen (AC-UX1). The PR header uses another attribute.

## 11. Decisions after the design

1. An own pull request leads with "Apply N edits" or "Judge comments N" when no draft waits: yes. The main session decided this on 2026-12-22, because the next step on an own PR is mostly to answer comments. The user can object. If no: delete rules 4 and 5 of `leadOf` and their table rows.

These defaults are decided here, and the user can object: "Low confidence" and "Refuted" keep their badge, Review stays the lead when nothing waits, and the app never makes Approve the lead.

## 12. Not verified

- All widths in section 3. Measure them in the first e2e run of UP2.
- The movement of the page when the first review finishes (section 1).
- That fix.e2e.ts needs no change for section 6.
- That each `/` test in keys.test.ts accepts the new state in section 7.
