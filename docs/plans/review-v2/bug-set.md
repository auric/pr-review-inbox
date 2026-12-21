# A stronger bug set

Status: designed on 2026-12-21 by two independent designs (Fable and Opus 5.6). The main session merged them. The user approved the recommendations of section 6 on 2026-12-22. The mined data is private and never enters this repository.

## 1. Cause

- One review run is unreliable, not blind. One control run finds about half of the 48 counted must-finds of r6, and ten runs together find 83%.
- With 2 control runs and 2 variant runs, a gain must be about 12 to 14 points to pass in 80% of the tests. Run-to-run luck gives about three quarters of the variance.
- All present must-finds come from findings that the app raised. A change that finds other bugs gets no credit.
- The check step hides about 2.4 of 48 per run, so a check change can gain at most about 5 points.

Approximate provable gain in points, at 80% power: 249 x sqrt((0.108 x (1/control runs + 1/variant runs) + 0.035) / bugs). The noise values come from Opus 5.5 runs. Calculate them again after two control runs on Opus 5.6.

## 2. Plan

| Step | Counted bugs | Provable gain |
|---|---|---|
| Before | 48 | 12 to 14 points |
| Control 6 runs, variant 4 runs | 48 | 9 to 10 |
| Add the r7 cases | 87 | 7 to 7.5 |
| Add mined bugs, 12 months (estimate 45) | about 130 | 6 |
| Add mined bugs, older history (estimate 40) | about 170 | 5 to 5.5 |
| Only if the yield is low: public bugs with a fix after the model cutoff | about 270 | 4 to 4.5 |

A change that acts only after the finder (check step, display) is tested on the stored finder output of the same runs. That proves 4 to 7 points today.

## 3. Mined bugs

A mined bug is a real bug that one change introduced and a later change fixed. The case is the introducing change.

1. Trace: read the introducing diff and the fix diff. Git blame alone proves nothing.
2. Check: a fresh agent that never sees the fix answers three times. The claim must be false at the base, true at the case head, and false at the fix.
3. Leak rule: the fix commit is not reachable from the case. The PR text is the text as of the case head.
4. Overlap: a case that shares history with a present PR group joins that group. The same bug drops out.
5. Split: each counted bug that no AI review found goes to the holdout. AI-found, low-confidence, and outside-knowledge bugs go to the dev set.
6. Audit: the user checks a random sample. Then the set is frozen.

Agents that design review changes, and the main session, never read the mined bugs. They see totals only.

## 4. Pass rule (approved)

- The lower bound of the gain is above 0, and the gain is at least +3 points (before: +4).
- The mined bugs alone show no loss, and no single repository carries the gain.
- Cost: an optional switch has no cost limit. Its report shows the extra cost beside the gain. A change of the default keeps the limit of 1.4 times.
- The reviewed language lists (`lists2`, language-checks.md) become the default unless the measurement shows harm: fewer bugs found, too many wrong findings, or too much cost.
- The two designs differ: +3 (Fable) and +2 (Opus). At about 170 bugs the lower bound already needs about +3.5, so the difference has almost no effect. +3 keeps out gains that are too small to matter.

## 5. Stop checks

| Check | Go on | Else |
|---|---|---|
| Mined total of all sources | 70 or more counted bugs | Ask the user about public bugs |
| Three-point check of the first 20 | 16 or more pass | Below 12: repair the rules |
| One control run on about 40 small mined cases | 20 to 80% found | Too easy, or not visible |

## 6. User answers of 2026-12-22

1. The pass rule of section 4: yes, +3 points with a lower bound above 0.
2. The control gets 6 runs on the cases that hold a counted bug, and 2 runs on the other cases: yes.
3. The user audits about 40 mined bugs, 60 to 80 minutes in several sittings: yes.
4. The cost rule and the `lists2` rule of section 4: yes.
5. Open: public bugs, only when the private sources give fewer than 70 counted bugs.

## 7. Packages

| Package | Scope |
|---|---|
| WP-BS1 | `scripts/eval/mined.ts`: check the mined lines and build cases, with the leak, overlap, and base rules |
| WP-BS2 | The three-point check with a blind agent, and the audit sheet |
| WP-BS3 | The pass rule in `verdict.ts`, after the user's answer |
| WP-BS4 | `measure.ts`: a stored control for later arms of the same prompt, model, and CLI; unequal runs; the subset with counted bugs |
