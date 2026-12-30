# Test pass: a cheap extra review of changed tests

Status: design of 2026-12-25. WP-TP1 (the hidden variant `test-pass`) and WP-TP2 (the eval) are built (2026-12-25). The first look on r7 ran on 2026-12-25 and says go on, at the edge of two of its three limits (section 5). The fair test on r10 ended on 2026-12-27 with the verdict pass (section 5). On 2026-12-28, the user made it a default: the shipped Review profile has it from PROFILES_VERSION 13. The switch "Extra pass over changed tests" turns it off. Measurements stay at profile version 10 without it.

- **What it is:** one short extra run after the normal review. It reads only the changed tests and the code that they call.
- **What it can bring:** the pilot found 5 more of 34 known test bugs, with no wrong finding. An ordinary second review found 3 more, so the proof is thin.
- **What it costs in use:** about $0.80 to $1.10 per large change (estimate). My limit is one third of the normal review.
- **What the test costs:** a first look on the old set, $45 to $65. Then the fair test on set r10, $165 to $205, with stops that can end it at about $60.
- **Recommendation:** do the two free counts, build it as a hidden variant, and pay for the first look only. Buy r10 only when the first look passes.

## 1. Facts that change the picture

- **The fair comparison is smaller than it looks.** From the same stored review (14 of 34 test bugs), the second stored full review reaches 17, and the pilot reaches 19. That second review ran with the advisor.
- **"3 of 87" holds in one direction only.** From the review with the advisor, the union goes from 49 to 52. From the review without it, it goes from 45 to 52.
- **The ranges overlap.** The pilot found 5 of the 20 missed test bugs (90% range 11% to 46%). The second review found 3 of 20 (4% to 34%).
- **r10 can lack room for a gain.** Normal reviews found 57 of 67 and 43 of 47 mined product bugs of set r9. When r10 is as easy, about 4 missed test bugs remain.
- **Most misses are small.** In tests and documents, 36 of 38 misses were minor (tests-and-docs.md).

## 2. Cost

**Why the pilot costs $2.87:** it is a complete normal review with a note that limits only what it reports.

- It has the full review prompt, with all check sections, risks, and thread answers.
- It gets subagents from 1,200 changed lines or 30 files (`catalog.ts:272`).
- It has its own check process. The check was about 26% of a review on Opus 5.5 (thorough-review.md), and here $0.96 of the $2.87.

| Option | Cost per change (normal: $3.55) | Evidence | Decision |
|---|---|---|---|
| Pilot | $2.87 (81%) | +5 of 34 | Too expensive |
| One more turn in the live finder session | about $0.55 (16%, measured for `what-else`) | +2.1 points on 31 cases | No, see below |
| **Fresh run, tests only, one shared check** | **$0.80 to $1.10 (estimate)** | not measured | **Yes** |
| Effort low | 0.38 times | 4 of 28 bugs against 10 of 28 | No |
| Sonnet 5.6 | half the price per token | not measured; Sonnet 5.5 found 3 of 28 | Only when cost is the one failed limit |
| Haiku 5.5 | 1/40 per token, 1/8 above 100,000 prompt tokens | not measured | No |

- **Estimate:** 60,000 new tokens, 15 calls, and 12,000 output tokens give $0.66 to $0.84. The larger shared check adds $0.10 to $0.30.
- **Prices per million tokens, Opus 5.6:** input $4, output $20, cache write $5 or $8, cache read $0.20. Source: the public pricing page, 2026-12-25. The repository holds no prices.
- **Same session:** a real resume is forbidden (`BRIEF.md:460`). The live second turn is allowed and cheaper. But that session already judged these tests, and its measured gain is small.
- **Same session, measurement:** it cannot use stored reviews, so its first look costs about $107.
- **Main saving:** keep the model and the effort, and cut the scope. Both earlier savings on model or effort lost most of the bugs.
- **Turn cap:** 40 (`DISCUSS_MAX_TURNS`). It is only a safety limit, because a run that hits it loses its findings.
- **Size rule:** count the changed lines in files of kind `test` (`file-kind.ts`). Take the largest limit that keeps 90% of the 34 test bugs of r7. Fix it before the first look.

## 3. Prompt

The agent gets these lines, plus the existing context, finder, do-not-flag, and severity rules. It gets no check sections, language lists, questions, thread answers, or subagents.

```
You review the changed tests of one change, read-only. Another review reads the whole change.
Call git_diff with stat_only to list the changed files. Then read each changed test file and its diff.
Read product code only when a changed test calls it or checks its result. Report no defect in product code.
For each changed test, name the behavior that it protects. Then name the assertion that fails when that behavior breaks.
Report a test with one of these defects:
- It cannot fail, or it ends before its assertion runs.
- It checks a mock, a fixture, or a copy of the logic, and not the product code.
- Its expected value or its setup is wrong, so it accepts a wrong result or rejects a right one.
- It hides a failure: a missing await, a swallowed error, or an ignored exit code.
- It never runs: a wrong name, a missing registration, or a skip condition that is always true.
- It can hang, or it leaves state, files, or processes behind when a step fails.
- It needs a port, path, locale, clock, or test order that it does not set. Name the supported setup that breaks it.
A missing test is no defect here. An assertion that is only weak or narrow is no defect.
In trigger, name the product change or the setup, and the wrong test result.
Set category to test and module to core. Set severity to minor.
Use major only when the defect stops the build or hides a wrong result of this change.
Return no findings when the changed tests have none of these defects.
```

- The kinds are general. They follow the public sources in tests-and-docs.md section 2. I read no bug and no case.
- Weak assertions stay out, because test-file findings gave 5 of 7 wrong findings in the probe of 2026-12-09.

## 4. How the findings join the review

The variant is `test-pass`, on by default since 2026-12-28. It runs after the finder and its salvage, and before the check. It does not see the first findings.

| Case | Result |
|---|---|
| Re-review, Explain, or `twice` is on | No test pass. With `twice`, the summary field `testPassOff` names it for "Details". A stored run can also name `what-else`, removed on 2026-12-30 |
| Finder failed or was cancelled | No test pass |
| Too few changed test lines | No test pass. The summary records the count and the limit |
| Test pass ends | Its findings join the one check as pass 2. The app drops everything else |
| Test pass fails or hits a cap | The first findings stay, one coverage line names the failure, and no salvage runs |
| Cancel | The run is cancelled, and its usage counts |

- **Duplicates:** `mergeFound` (`judge.ts:1390`) groups findings at one place, and the check marks duplicates. This matters: 9 of the 14 test bugs of the pilot were already in the first review.
- **Check rules:** unchanged. The pilot passed 14 test bugs through them.
- **Severity and marks:** minor by default, category `test`, no new chip. The run line says "The test pass found N more candidates before the check."
- **Waiting time:** about 1.5 to 2.5 minutes more (estimate; the pilot took 3.95 with its own check). If it ships, run it beside the finder with `twinWorkspace` from Thorough review.

## 5. Measurement

**Free counts (done on 2026-12-25, totals only):** r10 has test bugs in 22 PR groups, so it passes the rule of 17. A size limit of 200 changed test lines keeps 49 of 52 test bugs of r7, and 400 lines keep 44, so the limit is 200. It keeps 21 of 26 test bugs of r10.

The rules of these counts:

1. **r10:** the PR groups and repositories with a counted bug. The repository rule needs 17 PR groups for any decision (`verdict.ts:124`). With fewer, do not buy r10.
2. **r7:** test bugs by changed test lines, for the size rule. Also the find and check cost of the pilot.

**First look on r7 (26 changes, one repeat, $45 to $65 with labels):**

- The stored finder calls replay. Only the test pass and the shared check run live.
- Go on only when all three limits hold:
  - At least 3 of the 20 missed test bugs are new.
  - At most 1 wrong finding is added in tests.
  - The mean added cost is at most $1.18 per change.
- One change of the text is allowed after it. A second look costs the same.
- **Result of 2026-12-25 (one repeat, $64.50 with labels): go on.** The test pass ran in 14 of the 26 changes, and no run failed.

| Limit | Result |
|---|---|
| At least 3 of the 20 missed test bugs are new | 3, in 3 PR groups |
| At most 1 wrong finding is added in tests | 1 |
| The mean added cost is at most $1.18 per change | $0.82, which is 23% of a normal review |

- For information: d is +4.2 points (90% interval +1.1 to +8.9). j is +0.077, just above the limit of the fair test (+0.07). It compares two checks, so it holds the noise of the check too.
- **It can never prove a gain.** The idea "tests only" came from these results, so r7 is the design set.

**Why it missed the other 17 (stored data, 2026-12-25).** All 17 are minor. The run did not start for 2. It opened the file and raised nothing for 6, and 3 of these ask for more test coverage, which the text leaves out on purpose. The check dropped 1 as a duplicate. 4 need knowledge of the product or of a package. 4 are doubtful. So the text and the limit of 200 lines stay as they are for the fair test.

**What counts as a test bug (fixed on 2026-12-25, before the fair test).** The path rule also takes a program that only lies in a test folder. In the first look, 13 of the 34 test bugs were in such a program. The normal review found 10 of them, and the pass found none. In real test files, the normal review found 4 of 21, and the pass found 3 more. In r10, 25 of the 26 test bugs are in files with a test name. So the rule stays, and the report also gives the numbers for files with a test name.

**Fair test on r10 (29 changes, one repeat).** Same model, effort, CLI version, and no advisor. The order of the changes is random and fixed before the start.

| Step | Cost | Stop when |
|---|---|---|
| 1a. Normal review of 15 changes | $54 to $67 | It finds more than 80% of their test bugs: no room for a gain |
| 1b. Test pass on these 15 | $29 to $38 | No new test bug, 3 or more wrong findings, or more than half the cost of a normal review |
| 2. Both on the other 14 | $78 to $98 | End |

**Result of steps 1a and 1b (2026-12-26, 15 changes in 15 PR groups):**

| Question | Result | Limit |
|---|---|---|
| Test bugs that the review shows | 4 of 14 without the pass, 7 of 14 with it | 1a stops above 80% |
| New test bugs from the pass | 3, in 3 PR groups | At least 1 to go on |
| Wrong findings of the pass | 0 | 1b stops at 3 |
| Added cost per change | $1.37 (37.6%) | 1b stops above half. A pass needs at most one third |
| Judge false positives per run (j) | +0.067 | +0.07 |

No stop rule of 1b holds, so step 2 can run. The verdict is inconclusive, because a pass needs 17 PR groups. With this cost, step 2 would miss the cost limit of a pass. The user decides on that limit before step 2 starts. On 2026-12-27, before step 2, the user set the limit of the added cost to 40%, as for the other review changes.

**Result of the whole test (2026-12-27, 29 changes in 28 PR groups of 5 repositories): passed.**

| Question | Result | Limit |
|---|---|---|
| Counted bugs that the review shows | 11 of 33 without the pass, 16 of 33 with it | None |
| Test bugs that the review shows | 7 of 26 without the pass, 12 of 26 with it | None |
| Gain (d, add-on) | +18.2 points, 90% interval +6.5 to +30.3 | At least +3, with a lower bound above 0 |
| Gain without any one repository | +15.4 to +20.8 points | The gain stays |
| New test bugs from the pass | 5, in 4 PR groups | At least 3, in 3 PR groups |
| Wrong findings of the pass | 1 | None |
| Judge false positives per run (j) | +0.034 | +0.07 |
| Cost ratio (c) | 1.29, 90% interval 1.19 to 1.39 | 1.4 |
| Added cost per change | $1.22 (28.9%) | 40% |

The pass ran in 20 of the 29 changes, because the others change fewer than 200 test lines. Most of these changes have a known bug in a test, so the gain on an average PR is lower.

**Passed, when all hold:**

- The repository verdict is `pass` with class add-on, r7 as design set, and the final block. So d is at least +3 points with a lower bound above 0, and j is at most +0.07. The gain also stays without any one repository.
- At least 3 new test bugs come from at least 3 PR groups. The lower bound alone is weak here, because an add-on can never score below 0.
- The added cost is at most one third of the normal review. The user raised this limit to 40% on 2026-12-27, before step 2.

**Failed:** any stop above, or a repository state of harm, no-gain, or fail-fp. **All else is inconclusive:** it stays hidden, and no second try runs on r10.

Chance to pass the bug rule, by simulation (chances vary strongly per bug):

| Test bugs that the normal review misses | Test pass finds 25% of them | 10% | 5% |
|---|---|---|---|
| 15 | 72% | 17% | 3% |
| 10 | 45% | 6% | 1% |
| 5 | 9% | 1% | 0% |

- **r10 can show:** that the pass adds real test bugs at this price, and roughly how many wrong findings it adds.
- **r10 cannot show:** that the question beats an ordinary second look, or a gain below about 3 bugs. It also says nothing about product bugs, documents, or your normal mix of changes.
- **A second repeat is not worth it.** In the simulation, it lowers false passes only from 17% to 11% and adds no power.

## 6. When to drop it

- You discard most test findings today. "Review quality" now splits your decisions by file kind, so this check is free.
- The first look misses the bug limit or the wrong-finding limit twice. When only the cost fails, try Sonnet 5.6 once.
- r10 has fewer than 17 PR groups, or the normal review already finds more than 80% of its test bugs.
- A new test bug costs more than about $15. That is the pilot price ($74.62 for 5).

## 7. Work packages, in order

1. **WP-TP1, `implementer`: the hidden variant.** Built on 2026-12-25.
   - Files: `dto.ts` (variant, `testPass` summary field), `review.ts` (schema with findings and coverage only), `catalog.ts` (gate, lines, agent), `prompt.ts`, `jobs.ts`, `src/web/review/{model.ts,RunLine.tsx}`, `verdicts.json`, and the ledger block.
   - Reuse: the second-turn block (`jobs.ts:2055-2094`) and the removed second run of commit 1eda09c5.
   - Tests: a new `tests/review/test-pass.test.ts` with one test per row of section 4. `prompt.test.ts` proves that all default prompts keep their bytes.
   - Risk: more than 12 candidates switch the check to subagents. Record how often.
2. **WP-TP2, `implementer`, after TP1: the eval.** Built on 2026-12-25. `verdict.ts` prints the numbers and the state of each limit of section 5 for this variant. A new test bug is one that the control misses and that no finding of the first pass raised.
   - Files: `scripts/eval/run.ts` (the variant keeps the finder replay, and the new schema runs live), `score.ts`, `verdict.ts` (`ADD_ON`, pass-2 cost).
   - Tests: `tests/eval/{ab,harness,verdict}.test.ts`. One control mutation must fail: a replay that also changes the finder prompt.
   - Risk: a wrong call number replays the wrong recording. The test pass must run after the salvage.
3. **Main session:** the free counts, the size limit, then the first look after your go.

## 8. Relies on

- The finder prompt does not change, so stored finder calls stay valid. Replay compares the prompt version and the profile (`run.ts:409-430`), and main still has prompt 2.11.
- `callKind` (`run.ts:794`) tells calls apart by their schema, so the test pass needs its own.
- The add-on estimator credits a bug only when no finding of the first pass raised it (`verdict.ts:218`).

## 9. Unverified

- All costs of the test pass and its check. No existing script prints the cost split or the tokens of the pilot.
- That main accepts the stored r7 review for a replay. A dry run shows it.
- The number of PR groups and the difficulty of r10.
- The quality of Sonnet 5.6 and Haiku 5.5 as finders, and how each model counts against the plan limits.
