# Extra pass over changed tests in more places

Status: design of 2026-12-30, the idea is approved by the user on 2026-12-30. Part (b), the own review of a task part, is built (TM0, TM1, TM2) and on by default without a paid test (user decision of 2026-12-31). Part (a), the re-review, is closed after the free count of 2026-12-31. Line numbers are of a66f76df. It extends test-pass.md.

## Summary

1. (a) "Review changes since" gets the pass for the test lines after the last reviewed commit.
2. (b) The own review of a task part gets the pass for the tests that Claude wrote.
3. Neither adds a switch, a migration, or a default prompt change.
4. (b) can go on at once: it is the same whole-change review that passed on r10.
5. (a) stays off until a small test. The stored sets can show harm and cost, but they cannot prove a gain.

## 1. Facts

| Fact | Evidence |
|---|---|
| The pass runs only in a full review (`finder && !carry`). | `jobs.ts:2077` |
| The own review has its own code path and no pass. | `jobs.ts:3096` |
| A re-review reads `rangeBase..HEAD`, but `ws.diff` holds the whole change. | `jobs.ts:1850`, `workspace.ts:528` |
| When git cannot split off the new commits, the range is the full change. | `workspace.ts:399` |
| `mergeFound` sets `from: null` and drops `checked`. In a re-review, that would lose the earlier findings. | `judge.ts:1395`, `judge.ts:444` |
| A failed pass makes the run "incomplete", and the PR grant then waits for the user. | `judge.ts:287`, `grant.ts:291` |
| The task loop fixes confirmed blocker and major points. Minor points wait under the part for "Fix all". | `tasks.ts:1220`, `tasks.ts:1281` |
| Thorough review runs only in full PR reviews. | `jobs.ts:1776` |

## 2. Decisions for both

| # | Decision | Reason |
|---|---|---|
| T1 | No new switch. "Extra pass over changed tests" covers all three places. | One question, one switch. |
| T2 | Keep the limit of 200 changed test lines. (a) counts only new lines. | It is the only measured limit. |
| T3 | Keep the order: finder, salvage, pass, one shared check. | This is what r10 measured. |
| T4 | Keep 40 turns, no subagent, no salvage, and the "Review run" time limit. | No run has shown a need for another cap. |
| T5 | Thorough review blocks the pass only in full PR reviews. | It does not run elsewhere, so it cannot replace the pass there. |
| T6 | A failed pass never fails the review. | The review without the pass is what the user has today. |

## 3. (a) "Review changes since"

- **Count:** `prepareWorkspace` also returns `rangeDiff`, the diff of `rangeBase..head`. It is null when the range is the full change.
- **Null means no pass.** The pass would read all tests again and repeat old points.
- **Range rule in the app:** a new-side finding stays only when its line or its cause is an added line of `rangeDiff`. Reuse `anchorer(...).changed` (`validate.ts:179`). An old-side finding stays only when the range removes lines in that file, because its line numbers count from the merge base.
- **Carry:** `mergeFound` keeps `from` and `checked` of the first pass.
- **Repeats:** when the check calls an earlier finding the duplicate of a pass finding, the app swaps the two. The earlier finding stays, with the user's edits.
- **Posted findings:** the re-check phase stays as it is and runs first.
- **Gate:** a constant `TEST_PASS_RANGE = false` and an option of the job runner, as for `RECHECK_POSTED` (`jobs.ts:478`). After the gate, one line turns it on.

| State | When | Run line |
|---|---|---|
| off | Switch off, or gate closed | None |
| no range | `rangeDiff` is null | "No test pass ran. The app could not split off the new commits." |
| too small | Fewer than 200 new test lines | "No test pass ran. The new commits have 40 changed test lines, and the limit is 200." |
| done | The pass ended | "The test pass found 2 more candidates before the check." |
| failed | Error, turn cap, or time limit | "The test pass failed (max_turns). The findings of the review stay." |
| cancelled | Cancel | The run is cancelled, and its usage counts |

A failed pass marks the re-review as incomplete, as in a full review.

Prompt: the task line of `buildTestPassPrompt` changes only when a range exists. The agent rules keep their bytes.

```
An earlier run reviewed this change at <since>. Review the changed tests of <rangeBase>..<head> in ./repo. The range holds only the new commits. Give the findings.
Report a defect only when a line of this range adds it or makes it reachable.
./context/findings.md holds the findings of the earlier run. Do not report one of them again.
```

The last line appears only when earlier findings exist.

## 4. (b) The own review of a task part

- **Where:** `taskReviewSteps`, between `judge` and `verifyPhase`. The quick critic review gets no pass.
- **What:** the whole `base..head` of the repository. Each submodule and each added repository has its own review, so each counts its own test lines.
- **Each own review gets the pass**, also after a fix round. The part shows only the points of its newest review, so a skipped pass would lose its points.
- **Price:** a build has at most two fix rounds, so at most three passes per repository. At the r10 price that is up to $3.70. The share per review stays near 29%.
- **Results:** a confirmed major point goes into the normal fix round. A minor point waits under the part. The loop fixes no minor point without a click.
- **Failure:** the app writes the line to `notChecked`, not to the gaps. The same is true for each other line that only the pass adds, such as an MCP server that did not connect. The review stays complete, so a failed extra pass does not stop the PR grant.

| State | Effect on the part |
|---|---|
| off, or too small | As today |
| done, no confirmed major point | Minor points are listed, and the part goes on |
| done, confirmed major point | One more fix round, inside the limit of two |
| failed | The part goes on, and the Log shows the reason |
| Stop | The part stops, as today |

- **Side effect:** an unconfirmed major test point holds the PR grant, as any other point does (`grant.ts:300`).
- **Prompt:** no change.
- **Page:** while the pass works, the Task view and the Log say that Claude reads the changed tests (`RunDto.phase` "testing", `TaskStepDto.testPass`). Later the step "Own review" and the run log of the task show `testPassText`. The step shows no line for a change below the limit.

## Result of step 0 (2026-12-31): part (a) is closed

The free count of section 5 ran on 2026-12-31. It found fewer than 8 eligible cases, so by the rule of this plan no paid test runs. No stored re-review had 200 new test lines, and most had far fewer. So the pass would almost never run in "Review changes since". Part (a) is not built, and question 1 of section 8 is closed with it. Open it again only when real re-reviews with 200 or more new test lines turn up.

## 5. Measurement of (a)

**What fits:**

| Set | Totals | Use |
|---|---|---|
| Stored re-reviews (r6) | 17 cases, 5 must-finds of all kinds, 34 posted findings | Repeats only. Too few bugs for a gain |
| r10 | 29 changes, 28 PR groups, 26 test bugs, 21 of them above the 200-line limit | Usable after a split |
| r7 | 34 test bugs | No. The idea was designed from it |
| Seeds | 33 seeds, 91% already found | No room for a gain |

**Split cases:** for each r10 test bug, git blame gives the commit that added its line. The re-review then starts at the commit before it. A case counts only when that commit is after the base and the rest has 200 or more changed test lines.

**Honest answer: these sets cannot prove a gain.**

- A verdict needs 17 PR groups. The split will likely leave fewer, but I do not know the count.
- With about 10 missed bugs, a pass that finds 25% has a 45% chance to show it (table in test-pass.md section 5).
- r10 already chose this pass, so a good result there is partly the same luck.

So this is a guard test: the gain comes from r10, and the test looks for harm, repeats, and cost.

**Step 0, free:** count the eligible split cases and the eligible stored re-reviews. Print totals only. With fewer than 8 together, buy nothing.

**Step 1, paid, one repeat:** same model, effort, and CLI version as r10, no advisor, random order fixed before the start. The control is a live re-review. The variant replays its finder and runs the pass and the check live.

| Rule, fixed before the run | Limit |
|---|---|
| New test bugs | At least 2, in 2 PR groups |
| Wrong findings of the pass | At most 1 |
| Judge false positives per run (j) | At most +0.07 |
| Repeats of an earlier finding | 0 |
| Failed passes | At most 1 |
| Added cost per pass | At most $1.30 on average (question 1) |

- All hold: turn it on.
- Rule 2, 3, 4, or 5 fails: it stays off. One repair and one new run are allowed.
- Only the bug rule or the cost rule fails: inconclusive. It stays off, and the user decides.
- Stop after 6 cases with 2 wrong findings or 1 repeat.

**Cost for 17 cases (12 split, 5 stored; both numbers are assumptions):**

| Part | Per case | 17 cases |
|---|---|---|
| Control re-review: $0.88 (measured, Opus 5.5) to $4.22 (r10 full review, $1.22 / 28.9%) | about $2.50 | $15 to $72 |
| Pass, new check, and labels: the planned r10 price of $29 to $38 for 15 | $1.90 to $2.50 | $32 to $43 |
| **Total** | about $4.70 | **$47 to $115, expected about $80** |

The first 6 cases cost about $28.

**If step 0 gives fewer than 8 cases:** I would not mine a new set for this. I would show you the r10 result and the free counts, and you decide.

**(b):** no fair measurement is possible today. No set holds known bugs in tests that Claude wrote through this app. The r10 result is the best evidence, because the finder, pass, check, and range are the same. The author and the task context differ. After about 10 builds, count for free the pass points that were confirmed, fixed, pushed back, and discarded. "Review quality" leaves out task runs (`stats.ts:35`), so this needs a small read-only query.

## 6. Storage, routes, files

- No migration and no route. (b) stores the existing `summary.testPass`. For (a), it gets the optional fields `range` and `noRange`.

| Package | Tier | Files | Order |
|---|---|---|---|
| TM0 Contract | `implementer` | `dto.ts` (two fields) | First |
| TM1 Own review (b) | `implementer-high` | `jobs.ts`, `tests/review/test-pass.test.ts`, one loop test | After TM0 |
| TM2 Page and guide | `implementer` | `review/model.ts`, `RunLog.tsx`, `profiles.ts`, `docs/guide/{review-profiles,tasks}.md`, CHANGELOG | Parallel with TM1 |
| TM3 Eval | `implementer` | `scripts/eval/{run,cases,verdict}.ts`, new `split.ts`, `tests/eval/rereview.test.ts` | Parallel with TM1 |
| TM4 Re-review (a) | `implementer-high` | `jobs.ts`, `judge.ts`, `workspace.ts`, `prompt.ts`, tests | After TM1 (same file) |
| TM5 Gate | Main session | Step 0, then step 1 after the user's go | After TM3 and TM4 |

**Main risks:** TM4 loses carried findings in `mergeFound`. TM1 holds a grant after a failed pass. TM3 replays the wrong call number.

## 7. Acceptance criteria

1. Each row of both state tables has a test with the fake CLI.
2. A re-review with a pass keeps each open, fixed, and outdated earlier finding, with its edits. Control mutation: `from: null` turns this test red.
3. A pass finding on a test line from before `since` is dropped.
4. With the full range as fallback, no pass starts.
5. A swapped duplicate keeps the earlier finding.
6. With `TEST_PASS_RANGE` off, a re-review makes the same calls and prompts as today.
7. The critic run never starts a pass.
8. A failed pass in an own review leaves the run "completed", and the grant goes on.
9. With Thorough review on, a full review has no pass. A re-review and an own review have it.
10. All default prompts keep their bytes.

## 8. Open questions (asked on 2026-12-30)

1. Open. Which cost limit applies to (a)? Proposal: at most $1.30 per pass on average, with the share only reported.
2. May (b) go on at once, without a paid test? Answer of 2026-12-31: yes. It is on by default, and the switch "Extra pass over changed tests" turns it off for tasks too.

**Unverified:** the number of split cases, how often a re-review has 200 new test lines, the cost of a large re-review, and the waiting time of the pass in a build.
