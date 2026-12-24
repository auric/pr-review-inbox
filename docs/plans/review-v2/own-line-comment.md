# Your own comment on a line

Status: designed, on hold since 2026-12-24 (user data shows little need).

Line numbers are of main at 43cea93b.

## 1. Problem

The diff shows threads and drafts, but the user cannot write a new comment on a line. The user must open Bitbucket for that. The user then has two places for one review.

User data shows that the user rarely writes line comments by hand on reviewed PRs.

"Ask Claude about this line" does not exist in the diff. The Ask panel takes a question about the PR, and its answer can become a draft. That does not replace an own comment.

## 2. Decisions

| # | Decision | Reason |
|---|---|---|
| OC1 | An own comment is a `review_item` of kind finding with an `own` mark. One holder run row of kind `consult` per PR and head holds it. | The plan, confirm, outbox, head check, and retry then work without changes. A `consult` row already exists without a process (consult.ts:71). No migration is necessary. |
| OC2 | The body posts as the user wrote it: no AI mark, no severity, no lead text. | The user is the author. `buildPlan` adds these texts to each finding today (plan.ts:113-199). |
| OC3 | Added line: inline comment. Unchanged line in the diff: inline comment. | integration-check.md confirms both forms (rows 50 and 141). |
| OC4 | Removed line: one general comment with the file and line. The confirm says so before the post. | integration-check.md says "NOT TRIED" for an inline comment on a removed line (row 142). |
| OC5 | No range in the first version. | Only the read form of a range is confirmed. No range was ever posted (row 139). |
| OC6 | Unsent text stays in localStorage. A saved comment goes into SQLite. | `ReplyComposer` uses the same draft store. Both survive a PR switch and a restart. |
| OC7 | The server refuses to save when the head on screen is not the current head. | Else the line number can name other code. |

## 3. States

| State | Event | Next state |
|---|---|---|
| unsent text | Add to review | accepted |
| unsent text | Post now | accepted, and the confirm opens with only this comment |
| accepted | Edit | accepted |
| accepted | Discard | discarded |
| accepted | the PR gets a new head | blocked, `older-commit` |
| blocked | Discard | discarded |
| accepted | the user confirms the post | the current outbox states |

Cancel in the confirm of "Post now" keeps the comment as accepted.

## 4. Smallest version

- A row shows a "Comment" button on hover and on focus. The composer opens under the row, in the slot that holds the cards today.
- Buttons: "Add to review", "Post now", Cancel. Ctrl+Enter is "Add to review". Esc closes the box and keeps the text.
- The card in the diff and in Drafts has the badge "Your comment". It shows no AI avatar, severity, check chip, Fix, or talk link.
- Blocked text: "You wrote this on an older commit. Copy the text to the new line, or discard it."
- Keyboard: one row per open file is in the tab order. ↑ and ↓ move between rows, and `m` opens the composer. The key `m` is free, and `c` is not (keys.ts:113-137).
- Screen reader: the button name is "Comment on added line 42 of <path>". The app announces "Added to your review."
- At 390 px, a tap on the line number focuses the row and shows the button. The composer takes the pane width, as the diff cards do now (index.css `.rl-dcard`).
- Three places must skip own comments: the re-check of posted findings (run-rows.ts:248), the Fix list, and the grouping of general comments in `buildPlan`.
- Size: one server package (`implementer-high`), then one UI package (`implementer-high`).
- First tests: the exact body and anchor for each line kind, a moved head, and a retry that does not post twice.

Left out: ranges, suggestion blocks, comments on a whole file, automatic placement on a new head, and "Ask Claude about this line".

## 5. Risks

- An own comment enters code that expects a finding of Claude. A missed place can show a wrong label or offer Fix. Search all uses of kind `finding` before the build.
- Focus and buttons on many rows can slow a large diff. Render the button only on the active row.
- The user can expect a comment on a removed line to sit on that line. The confirm must name the general comment clearly.

## 6. When to build it

Proposed limit: 10 line comments by hand on reviewed PRs within 30 days. This number is a judgment. No data gives it.

A direct request from the user also counts, because the app cannot see a comment that the user did not write.

## 7. Question for the user, when the work starts

1. May a probe post one inline comment on a removed line and one on a range, on a test PR? Recommendation: yes, before the build. It decides OC4 and OC5.

## 8. Not verified

- An inline comment on a removed line, and a post with a range.
- An inline comment in a renamed file. integration-check.md marks `srcPath` as not verified (row 199).
- The user data comes from the main session. The design did not count it again.
