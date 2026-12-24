# Don't raise this again in this repository

Status: designed, on hold since 2026-12-24 (user data shows little need).

Line numbers are of main at 43cea93b.

## 1. Problem

The user rejects a finding as "Intended" or "Not worth fixing". The reason goes only into counts (items.ts:129, stats.ts). Later reviews of the same PR see the discard through `history.md` (catalog.ts:2107). Reviews of other PRs do not see it.

User data shows almost no rejected point that came back.

Today the user can already write such a line in "Extra text" of the project instructions. The finder and the check both read that text. The app then cannot show what the finder left out.

## 2. Decisions

| # | Decision | Reason |
|---|---|---|
| RR1 | Store the lines in one new column of `repo_instructions`: `settled_json`, a list of `{id, text, at}`. | The table holds each setting per repository. `title_format` and `read_json` use the same pattern (instructions.ts:466-471). |
| RR2 | Only the check gets the lines. The finder does not. | The finder still reports the point, so the app can always show it. A finder that skips a point leaves no trace. |
| RR3 | Add the lines in `verifyRules` (catalog.ts:2089), through an optional key of `ReviewContext`. | All four check agents use this function. Without lines, the key is absent and the prompt keeps its bytes. |
| RR4 | The verdict schema gets the key `settled` (a line number or null) only when the run has lines. | `verifyJsonSchema(obligations)` does the same for the obligations key (review.ts:226). |
| RR5 | The check judges the code first. `settled` changes neither the verdict nor the severity. | The card then shows the true verdict and the user's decision side by side. |
| RR6 | The app ignores `settled` when the finder or the check says blocker. | The rubric defines blocker as data loss, a security hole, or a crash on a normal path (catalog.ts:945). |
| RR7 | A covered finding goes to the fold "More", or last in the list at Thorough. It is never hidden. | A refuted finding that stays in the list already works this way (review.ts:310). |
| RR8 | The cap is 20 lines of 300 characters. Each line is a single line. | This keeps the added check text at about 6,000 characters. |
| RR9 | The field starts with "In <path>: <finding title>". The user can edit it. | The narrow form is the default. The user widens it on purpose. No AI writes it. |

## 3. What Claude gets

- "The user settled these points for this repository:", then the numbered lines.
- "Judge each candidate first, as if the decisions did not exist. Give the verdict and the severity that the code supports."
- "Then set settled to the number of the decision that covers the same kind of point, else null."
- "A decision that names a file or a folder covers only that place."
- "A decision never covers data loss, a security hole, or a crash on a normal path."
- "When you are not sure, set settled to null."

## 4. Where a finding shows

| The check says | Finder or check severity | Place |
|---|---|---|
| no line covers it | any | its normal place |
| a line covers it | blocker | its normal place |
| a line covers it, verdict confirmed, unsure, or question | major, minor, nit | "More", with the chip "Your decision" |
| refuted or duplicate | any | as today |
| no verdict, or the check is off | any | its normal place |

A covered finding with the verdict "question" stays a finding. It does not become a question to the author.

## 5. Smallest version

- After the chip "Intended" or "Not worth fixing", the row shows "Don't raise this again in <repo>". The button opens the field with Save and Cancel.
- Help text: "Later reviews of this repository get this line as your decision. It never covers a blocker. A short, narrow line is safer."
- Text on a covered card: "Your decision for this repository: <line>", with the link "Change it". Accept, Edit, and Discard work as today.
- Settings, "Instructions and linked repositories": the list of the repository, with Add, Edit, and Delete.
- The run record shows a copy of the lines that the run had, and how many findings each line covered.
- When the profile has no check, the run record says: "Your lines did not apply. This profile has no check."
- Size: one server package (`implementer-high`), then one UI package (`implementer`).
- First test: without lines, the agent prompts and the schema stay equal to the current bytes. Second test: each row of section 4.

Left out: lines written by AI, automatic learning, lines for several repositories, statistics, and lines for task builds and their own review.

## 6. Risks

- A broad line moves a real major bug into "More". The fold count, the chip, and the narrow start text reduce this risk. They do not remove it.
- The check can match a line to the wrong finding. No run has measured this wording.
- Thorough review has two arms, and only one arm can set `settled`. The merged finding can then show in the main list. That is the safe side.

## 7. When to build it

Proposed limit: 5 rejected points come back in other PRs of the same repository within 30 days. This number is a judgment. No data gives it.

Until then, use "Extra text" for a known case.

## 8. Question for the user, when the work starts

1. Can a line cover a major finding? Recommendation: yes, because the finding stays visible in "More". The other choice covers only minor and nit.

## 9. Not verified

- How well Claude matches a line to a finding.
- The user data comes from the main session. The design did not count it again.
