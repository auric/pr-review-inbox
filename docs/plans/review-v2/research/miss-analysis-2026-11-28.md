# Miss analysis of the natural 10-case subset (2026-11-28)

Scope: why the review misses must-finds on the fixed 10-case natural subset. Source: one investigator report on the stored eval records. This file gives aggregates only. It names no case, path, or finding text.

## 1. Set

- The fixed 10-case natural subset of the lenses3 run holds 28 must-finds.
- Six labeled run-repeats: r6 rep1, r6 rep2, lenses3, style55, effort low, and the Sonnet arm.

## 2. Who found what

- 12 must-finds were shown and grounded by no run.
- 10 of the 12 matched no run in any group. 2 had a line match, but the matcher said that the finding was a different problem.
- 14 must-finds were shown by only some runs. 2 were shown by all 6 runs.
- 7 were shown by both r6 repeats. 13 were shown by either r6 repeat.

| Run | Shown | Matched in any group |
|---|---|---|
| r6 rep1 | 10 | 11 |
| r6 rep2 | 10 | 13 |
| lenses3 | 12 | 15 |
| style55 | 9 | 11 |
| effort low | 4 | 4 |
| Sonnet arm | 3 | 3 |

## 3. Documents and code

- 13 must-finds are on spec or design documents. Any run showed 5 of them.
- 15 must-finds are on code. Any run showed 11 of them.
- 8 of the 12 misses are on documents.

## 4. Causes of the 12 misses

| Cause | Misses | Note |
|---|---|---|
| Matcher miss | 1 | The finding sat in a helper file that the change touched. The truth sat in the test file. The label step compared only same-file pairs. |
| Found by the finder, folded by the verifier | 1 | Corrected on 2026-11-28 from 2. The first report gave two reasons: the proof was in another repository or a server; "spec wording" is on the do-not-flag list. The finder raised this one in one repeat only. |
| Not raised by the finder | 1 | Corrected on 2026-11-28. The first report called it a verifier fold. The labels show that the finder never raised it. A looser match is the likely cause of the wrong class. |
| Needs code outside the diff | 1 | The run read the file. The gap was judgment. |
| Context that the review cannot see | 0 | |
| Team convention or taste | 3 | One has a partly wrong premise. |
| Blocked by the do-not-flag item "missing test unless the Tests check is on" | 1 | |
| Truth wrong or vague | 0 | |
| Plainly visible and missed | 4 | See section 5. |

## 5. Patterns of the plain misses

- A spec contradicts itself: a table row disagrees with its header.
- Done boxes are ticked, but the PR text says that the code never ran.
- A lossy normalization breaks a uniqueness goal that the PR states.
- A new test uses a fragile substring assertion.

## 6. Context

- Every needed file and the task text were in the run.
- No miss needed Jira. The eval already gives the task text.

## 7. Levers, ranked

| Rank | Lever | Gain in must-finds |
|---|---|---|
| 1 | Verifier demotion rule | +2 for the union; about +1 to +3 per run (guess). Measured 2026-11-28: 0. |
| 2 | Matcher cross-file pairs | +1 for almost every run |
| 3 | Spec-PR focus | +1 to +2 (guess). Measured 2026-11-28: −1. |
| 4 | More repository reading | 0 to 1 |
| 5 | Jira context | 0 on this set |

- Truth cleanup changes the denominator from 28 to 24. It does not change the found count.

## 8. Actions taken

- The matcher now pairs findings and truth across files. This is eval tooling. It adds a crossRecall row, which does not count as grounded by default. From 2026-11-29, a cross-file match counts as grounded (docs/eval/results.md).
- Two opt-in variants are built: "verify-scope" (switch "Check scope") and "spec-focus" (switch "Spec checks").
- verify-scope and spec-focus tested levers 1 and 3 on 2026-11-28. Both failed: verify-scope gave no gain, and spec-focus gave 9 of 28 against 10 of 28.
- Results: [docs/eval/results.md](../../../eval/results.md).

## 9. Limits

- One agent read the records once.
- The set has only 10 cases.
- The gains of the verifier and spec levers are guesses.
