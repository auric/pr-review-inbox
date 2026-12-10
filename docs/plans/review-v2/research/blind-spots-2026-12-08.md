# Blind spots of the finder: a check of the 13 never-found must-finds (2026-12-08)

Scope: the 13 must-finds that [miss-analysis-2026-12-05.md](miss-analysis-2026-12-05.md) section 5 calls blind spots of the finder. This file checks each one against the case code. It also reads every stored finder run of each case. Source: one planner report. No paid run was made. This file gives aggregates only. It names no case, path, or finding text.

## 1. Sources

- Truth and labels: the private label store of the natural set. The set has 41 cases and 60 counted must-finds. The scope of measurement.md B7 leaves 51.
- Code: the case bundles. A script read the pack data directly. No git command ran.
- The runs are finder runs with prompt 2.9, the default lens, Opus, and effort medium or high.
- Each case has 9 of them. They are the wave-1 control (2), the Simplify+Tests arm (2), baseline r6 (2), callers (2), and twice-small (1).
- A holdout case has 2 more: the two what-else runs of the holdout. That gives 11.
- A design-subset case has 9 more: effort high, lenses3, git-history, second-look, spec-focus, style55, and what-else (3). That gives 18.
- Left out: the replays, the effort-low run, the Sonnet arm, and the focus run. Each focus run ended in an error.
- The callers and git-history files have no full labels. Their hits come from the line match.
- The prompt lines are those of src/server/review/catalog.ts. The file is the same at the wave-1 commit, at the Simplify+Tests commit, and today.

## 2. Count

- 23 must-finds were never shown in wave 1. The scope file takes 9 of them out. 14 stay.
- The 14 are the 13 targets and the one must-find that the finder wrote as a risk only.
- The 13 split as the earlier file says. 6 are plain misses, 4 are test-code defects, and 3 need code outside the diff.
- The earlier file names no ID. Two must-finds are about done boxes. Which one is the risk-only one is my reading of the risk texts.

## 3. Truth check

| Verdict | Count | Note |
|---|---|---|
| Truth right | 9 | The code at the case head shows the defect. The severity fits. |
| Truth right, rare trigger | 1 | Test code. The defect needs a failed assert and a slow worker thread. One check refuted a finding of it for this reason. |
| Truth wrong: the stated cause does not exist | 1 | Test code. The guard that the truth asks for only changes a flag of the test framework. The two tests raise no exception. |
| Truth wrong for the stored input | 1 | The truth says that the PR text reports no test run. The stored PR text reports a full pass. |
| Truth right, but out of the default scope | 1 | A document lacks a new API. The must-find has the module "docs". The default profile does not run the Docs check. |

- The risk-only must-find (the 14th) is right.
- Each right must-find is visible in the diff and the files of the bundle tree at the case head. The check did not build the sanitized snapshot.
- One needs an unchanged file that the changed code calls. One needs an unchanged build file.
- One right must-find has a part that the tree cannot show: which files a release package holds.

### 3.1 The PR text is not from the case head

- The set builder stores one PR description for each case: the newest one (scripts/eval/local.ts:1149). The head and the threads are those of the review time.
- All 9 PR groups with more than one head store one description for all heads.
- So a case can hold a PR text that describes other commits than its head. One target is wrong for this reason.
- The finder then reports that the PR text promises code that the head lacks.
- About 21 of the 169 shown control findings cite a claim of the PR text. I did not check them one by one.

## 4. Hit rate in all stored runs

"Never found in wave 1" is a small sample: 2 or 4 finder runs for each must-find. The stored files hold 11 or 18.

| Class | Targets | Hit rate in the stored runs |
|---|---|---|
| Not valid, or out of scope (section 3) | 3 | 0 of 11 each |
| Found by other runs: finder variance | 4 | 12 of 18, 6 of 18, 6 of 18, and 3 of 11. The control and baseline r6 alone: 1 of 4 each. |
| Raised once, and refuted with a do-not-flag item | 1 | 0 shown and 1 raised of 18 |
| Found once | 2 | 1 of 18 each. One of them has 2 more matcher hits for another defect on the same theme. |
| Never raised, valid, and in scope | 3 | 0 of 11, 0 of 11, and 0 of 18 |

- So 6 of the 13 are real blind spots. 3 are not valid targets, and 4 are variance.
- The variance rates pool runs of other variants, such as lenses3 and second-look. The default prompt alone has 4 runs.
- The risk-only must-find is a finding in 4 of 18 runs, and 3 of them show it. A risk names its ticked boxes in 8 runs.
- One variance target is a risk and no finding in 6 of 18 runs.

## 5. File read facts

- An event gives the path only, not the lines. The coverage list gives lines in some runs.
- 8 of the 13 had the file read in each wave-1 finder run.
- The 5 others sit in 3 test files and 1 document of a code PR. The control skipped each of these files in 1 or 2 of its 2 runs.
- Over all stored runs, the document was read in 2 of 11 runs.
- The two test files of the valid test targets were read in 14 of 18 runs each.
- The coverage reasons are "tests only", "Tests check off", and "documentation only".
- The valid test target with 0 hits had its file read in 14 runs. So a read is needed, but it is not enough.
- The control leaves a changed file unread in 46 of 82 runs (266 files).
- It lists a skipped test file in about 35 runs and a skipped document in about 32.
- The app already counts these files (unreadFiles in src/server/review/judge.ts:250). It only records the number.

## 6. Root causes

| Group | Targets | Evidence | Prompt line |
|---|---|---|---|
| G1. Truth not valid, or out of scope | 3 | Section 3 | Not applicable |
| G2. Finder variance | 4 | Section 4 | Not applicable |
| G3. Written as a risk, not as a finding | The 14th, and 1 target of G2 in part | The risk text states the defect. The check gives "unsure", because no file shows a test result. The two texts alone prove the defect. | The finder prompt only says "Give the findings, the risks, and your questions" (prompt.ts:142). No line says what a risk is. The schema field has no text (src/shared/review.ts:118). |
| G4. A do-not-flag item blocks it | 1 | The PR text asks for a lossy name mapping. It also states a goal that the mapping breaks. The what-else pass raised the defect once. The check refuted it with this item. | catalog.ts:716, and catalog.ts:595 |
| G5. Test code is not reviewed as code | 2 | Some runs skip the file with the reason "Tests check off". The runs that read it report only a mismatch with the PR text. | catalog.ts:94 to 96 names code problems only. catalog.ts:719 names "a missing test". The finder applies it to whole test files. catalog.ts:132 has no "tests" module. |
| G6. A user document in a code PR against the code or the build | 1, and 1 target of G1 | Runs skip the document as "documentation only". In the other case the finder read the build change. It reported another problem on the same lines. | catalog.ts:132 has no "docs" module. catalog.ts:939 asks only that a document matches the code. |
| G7. Two documents of one spec PR disagree | 1 | Each run read all documents. Each run compared the design with the existing code. No run compared the documents with each other. | catalog.ts:959 to 964 compares the change with the task goal only. |
| G8. A property that the change states does not hold in a function that it calls | 1 | New tests assert the property. A helper in an unchanged file breaks it. 1 of 18 runs opened that file. About 15 runs reported another defect on the same theme. | catalog.ts:96 asks for the callers of a changed function. It does not ask for the functions that it calls. |

- The Tests module does not fix G5. The Simplify+Tests arm shows 3 of 22 test-file slots. The control shows 8 of 22.
- The 4 test-code targets have 0 of 8 slots in that arm.
- In that arm, 8 coverage entries still say that the Tests check is off. No prompt line tells the finder which checks are on.

## 7. Proposals

One must-find is 1.96 points with 51 counted must-finds. The cost limit is 1.4 times the default review. Each gain is a guess.

| Proposal | Smallest change | Ceiling | Gain guess per run | Cost guess | Judge fp risk | Earlier attempts |
|---|---|---|---|---|---|---|
| P1. Mark the truth (G1) | Scope file: mark 1 must-find "docs". Let the scope schema take one value for void truth (scripts/eval/label.ts:287). Mark the 2 wrong must-finds with it. | No recall gain. 51 counted must-finds become 48. The control goes from 48.0% to 51.0%. | Not applicable | Free | None | The scope of 2026-12-07 did the same for 9 must-finds. |
| P2. Mark each case whose PR text is not from its head (section 3.1) | The set builder reads the newest PR head (scripts/eval/local.ts:182). Write a side file that lists each case with another head. | No recall gain. It shows which intent findings come from the text gap. | Not applicable | Free | None | None |
| P3. Risk or finding (G3) | One finder line after catalog.ts:687. A point that the code or two texts prove is a finding. A risk is a point that the finder could not check. | 2 here. The earlier file gives 3.5 must-finds per run for all risk-only slots. | +1.0 to +1.5 must-finds, +2 to +3 points | 1.0 to 1.05 | Medium to high. The control lists 3.5 risks per run. | The risk check ships since prompt 2.9. It found 5 of 289 risks. The replays confirmed 4 risk slots, none in both repeats. show-unsure: +4.2 points, inconclusive. |
| P4. Narrow the do-not-flag item (G4) | catalog.ts:716: add an exception for behavior that breaks a goal of the same text. The check reads the same list. | 1, 2.0 points | +0.1 to +0.3 must-finds | 1.0 | Low to medium. It opens design critique. | what-else item 3 raised it in 1 of 3 runs. The check refuted it. spec-focus line 3: 0 of 1. |
| P5. Test code is code (G5) | catalog.ts:719: add that a defect in a changed test is no missing test. Add one lens line with two test defects. One: an assert that can fail for a cause outside the tested code. Two: a failure path that leaves a thread waiting. | 2, 3.9 points | +0.2 to +0.5 must-finds | 1.02 to 1.08 | Medium. Test findings are often minor. | Tests module on: 3 of 22 against 8 of 22. what-else item 4 named the exact pattern: 0 of 3 on that case. Its pass raised another test point. lenses3 found one of the two once, at 4.7 times the cost. One check refuted a finding of the other. |
| P6. One more turn for unread changed files | Reuse unreadFiles (judge.ts:250) and the second turn of what-else. Send the unread paths when the count is above 0. | The unread slots. The earlier file gives at most 1.8 must-finds per run on the full set (lever 6). | +0.3 to +0.5 must-finds | 1.05 to 1.2 | Low to medium | Not measured. The what-else turn costs 1.16 times as an add-on on each run. |
| P7. Docs check for user documents (G6) | Probe the "docs" module as it is. Add one line: a document that lists the public functions also lists each new one. | 2, 3.9 points. One of them counts only with the module on. | +0.3 to +0.6 must-finds | 1.03 to 1.1 | Medium | The "docs" module was never measured. Simplify+Tests, also a module switch: -3.9 points, 1.03 times, no gain. |
| P8. Cross-document walk (G7) | One line for a change with two or more spec documents. List each mode, case, and requirement of one document. Check that the other documents cover it. | 1, 2.0 points | +0.2 to +0.4 must-finds | 1.05 on spec PRs (9 of 41 cases) | Medium | spec-focus: +1.8 points, inconclusive. It checks one document against itself. what-else item 2: 0 of 2 on this case. The obligations replay: 0 of 2. |
| P9. Called functions of a stated property (G8) | One lens line. It applies when the change, its tests, or its comments state a property of a path. The finder then opens each function that the path calls. | 1 (major), 2.0 points | +0.3 to +0.5 must-finds | 1.02 | Low | callers: -3.3 points at 1.24 times. It walked up to each user of each changed symbol. P9 walks down, and only for a stated property. The contract lens of lenses3 found it once. |

- G2 needs no new lever. More finder runs find these 4. "Run twice" is known: up to +10.8 points at 2.0 times the cost.
- The build half of G6 has no general rule. The finder read the lines and lacked the build knowledge. A rule for it would be a heuristic.
- P3 to P9 together: a guess of +1.5 to +3 must-finds per run, +3 to +6 points. The gains do not add up exactly.
- A full-set run of 2 against 2 repeats sees about 7 points. So the full set cannot confirm any single proposal.

## 8. Recommendation

1. Free: do P1, and rescore the stored files. The baseline is then 49 of 96 slots.
2. Free: do P2 as a side file. Then count the shown intent findings that sit in a marked case.
3. Free: give each never-found must-find its hit rate over all stored runs in the next miss analysis. Two runs do not show a blind spot.
4. Paid, small: one probe arm with P3, P4, P5, P8, and P9 together. Each proposal has its own target, so the arm reads out each one.
5. Probe cases: the 4 cases of the 5 blind-spot targets, and the case of the risk-only must-find. The build-knowledge target stays out.
6. Probe runs: 4 repeats of the arm, and 2 repeats of a fresh control on the same CLI version.
7. Probe cost: one repeat of the 5 cases costs about $13.40 (control mean). The arm is about $54, the control about $27, and the labels about $10.
8. Probe rule: a proposal works when its target shows in 3 or 4 of the 4 arm runs.
9. The stored hit rate of each blind-spot target is 0 or 1 in 11 or 18 runs. The risk-only target has 3 of 18.
10. Probe guard: compare the shown findings per run and the judge fp of the arm with the fresh control.
11. Only when 3 or more proposals work: one full-set run for noise, judge fp, and cost. It costs about $250 for 41 cases at 2 repeats.
12. The stored control ran CLI 2.1.333, and the Simplify+Tests arm ran 2.1.337. A full-set compare needs a fresh control (about $240 more), or it keeps this caveat.
13. P6 and P7 wait. P6 needs code, and P7 needs the scope mark of P1 first.
14. Item 4 is built as the hidden variant "blind-spots" (2026-12-08). It has no profile switch, and the probe has not run.

## 9. Limits

- One agent read the records and the code once. The verdicts are its judgment.
- The truth check read the code. It built nothing and ran no test.
- The probe uses the cases that the proposals come from. A pass shows that a rule can work. It does not show a gain on new PRs.
- "File read" is a path-level fact. A run can open a file and not reach the lines.
- A cross-file match can count another defect on the same theme. One target got 2 hits this way.
- The stored runs span four CLI versions. The targets with 0 hits have 0 hits on each version.
- A void mark keeps the must-find as gold. A finding that matches it then counts as no noise.
- The cost and gain numbers of section 7 are guesses, except where the table names a measured run.

## 10. Unverified

- That a release package lacks the two libraries that one must-find names.
- That each of the 21 control findings that cite the PR text comes from the text gap.
- That the PR text of the wrong-for-input target was different at the review time. The truth text says so, and the stored text contradicts it.
- That a finder line about risks moves the risk-only points to findings, and that the check then keeps them.
- That the check keeps a test-code finding. One check refuted the rare-trigger target.

## 11. Probe result (2026-12-09)

- The probe ran the first variant (commit 6ae46b0) on 5 cases: 4 arm repeats and 2 fresh control repeats, 30 runs.
- 2 of 7 targets met the 3-of-4 rule: the cross-document rule (3 of 4) and the test-hang line (4 of 4). The PR-goal rule showed 0 of 4.
- Paired d was +25.0 points (90% +17.9 to +38.9). The cases are the sources of the rules, so this d overstates the gain.
- Judge fp was 0.00 to 0.35 per run, over the limit of 0.07. 5 of the 7 judge fp came from test-file findings of the test-code rule.
- Decision (user, 2026-12-09): drop P4 and the fragile-assert line, keep P3, P5 (hang line only), P8, and P9. One measured full-set run with a fresh control follows.
- docs/eval/results.md, entry "2026-12-09: blind-spots probe", holds all numbers.

## 12. Full-run result (2026-12-10)

- The full run compared the narrowed variant (commit bbb4149) with a fresh control (commit 9749c11) on 41 cases, 2 repeats each. Model claude-opus-5-5, effort medium, CLI 2.1.339.
- Verdict inconclusive. d was +9.4 points (90% +0.0 to +18.2) on 48 counted must-finds in 18 PR groups. The lower bound is not above 0.
- Judge fp per run went from 0.220 to 0.256, a delta of +0.037 (90% -0.087 to +0.138). This is within the limit of 0.07.
- Shown findings per run went from 2.16 to 2.59. Cost per case was 1.25 times (90% 1.10 to 1.45, limit 1.4).
- At full scale 2 of the 7 probe targets showed. Most of the gain came from other must-finds.
- The rules came from misses on the same 41 cases, so d can overstate the gain.
- Decision (user, 2026-12-10): record the verdict, and ship "Blind-spot checks" as an Experimental opt-in switch, off by default.
- docs/eval/results.md, entry "2026-12-10: blind-spots full run", holds all numbers.
