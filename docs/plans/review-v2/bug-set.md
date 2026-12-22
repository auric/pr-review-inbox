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
2. Check: a fresh agent that never sees the fix answers three times. The claim must be false at the base, true at the case head, and false at the fix. Each mined bug gets this check, and only a bug that passes counts (section 8).
3. Leak rule: the fix commit is not reachable from the case. The PR text is the text as of the case head.
4. Overlap: a case that shares history with a present PR group joins that group. The same bug drops out.
5. Split: each counted bug that no AI review found goes to the holdout. AI-found, low-confidence, and outside-knowledge bugs go to the dev set.
6. Audit: the user checks a random sample. Then the set is frozen.
7. Base: when the target branch was rewritten after the review, the line takes the base from the pull request activity (`baseSource: "pr"`, docs/eval/local.md).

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

## 8. Facts of 2026-12-22

The first blind check passed 15 of 20 bugs, one below the mark. The checker was right on all 5 failures. The miners had shown that a fix changed the line, but not that the wrong result happens at the case head and not at the base. No automatic filter finds this, so each bug gets the check. Rules of the check:

1. The claim is false at the base when the defective code does not exist there, even if the same bad result occurs. The checker records that case as a gap.
2. Two questions per state: is the mechanism in the code, and can the result happen through code of that state? The answer names the caller or the input that reaches it.
3. Comments and commit messages are no evidence.
4. Git runs with `--git-dir` from an empty folder, so its errors do not show the present checkout.

What the present set can prove. An arm with a case of the design set never passes, and a decisive verdict needs 17 PR groups (C0):

| Cases | Counted bugs | PR groups with a counted bug |
|---|---|---|
| All | 87 | 25 |
| Design set (r6) | 48 | 18 |
| Can support a pass of a variant that was designed from r6 | 39 | 7 |

- A model or effort swap needs no design set (C2), so it can pass on all 87 bugs.
- `lists2` asks only for no harm, and harm needs no design rule.
- `blind-spots` was designed from r6 misses. It can pass only after the mined cases add at least 10 PR groups. Section 2 did not say this.
- Order: higher effort, `lists2`, then `blind-spots` and `twice` on the set with the mined cases.

## 9. The set with the mined cases

Built on 2026-12-22 from 588 mined lines. 210 of them had the blind check, and 169 passed (80%). The other lines are unchecked and count as neutral places.

| Set | Cases | Counted bugs |
|---|---|---|
| Base set (r7) | 63 | 87 |
| Mined | 119 | 155, in 106 PR groups |
| Together | 182 | 242 |

- 147 of the mined bugs are holdout bugs, in 101 PR groups. With the 39 of section 8, 186 counted bugs can support a pass of a variant that was designed from r6. Before, the limit was 7 PR groups, and 17 are necessary.
- The largest PR group holds 5% of the mined bugs, and the largest repository 28%.
- Mined cases by language: Python 67, C++ 21, Groovy 10, Rust 8, YAML 8, others 5.
- The mined changes have about the size of the old ones: median 503 changed lines against 610. So one repeat of the 119 cases costs about as much per case as the baseline does.
- Audit of 2026-12-22: the user gave the audit to Claude. Opus 5.6 auditors at xhigh effort tried to disprove each of the 40 random bugs, and a second round at max effort decided the doubtful ones. 34 of 40 are valid, which is the limit. The auditors accepted 0 of 10 hidden bugs that had failed the blind check.
- One repository gave 4 of the 6 rejected bugs, so its other 23 counted bugs got the same audit: 18 are valid. All 11 rejected bugs are now neutral.
- The frozen set has 110 mined cases with 144 counted bugs in 98 PR groups, and 136 of them are holdout bugs. Fingerprint 5e30ce4d196d. The table above shows the set before the audit.
- Limit: the same model family found, checked, and audited the bugs. About 90 bugs of the other repositories had no audit. In the sample, 30 of 32 bugs of these repositories were valid.
- Next check (section 5): one control run on about 40 small mined cases must find 20 to 80% of the bugs. A full control on all mined cases starts only after that and after the user's go.
