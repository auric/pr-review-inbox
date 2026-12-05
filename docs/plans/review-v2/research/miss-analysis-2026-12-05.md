# Miss analysis of wave 1 on the natural set (2026-12-05)

Scope: which must-finds the wave-1 runs miss on the full natural set, and which levers can still raise recall. Source: one planner report on the stored wave-1 result files and the existing labels. No paid run was made. This file gives aggregates only. It names no case, path, or finding text. It follows the categories of [miss-analysis-2026-11-28.md](miss-analysis-2026-11-28.md).

## 1. Set and runs

- The natural set holds 41 cases in 25 PR groups. 60 must-finds count under the volume "balanced". They are in 33 cases and 20 PR groups.
- 54 must-finds are minor and 6 are major. 27 are in code files, 21 in documents, and 12 in test files.
- 9 cases are spec or doc PRs: each changed file is a document. They hold 17 must-finds.
- All runs used prompt 2.9, the default profile, model claude-opus-5-5, and effort medium.
- The control ran 2 repeats (82 case runs). show-unsure is a rescore of the same runs.
- verify-scope and obligations replay the finder output of the control. Only the check step ran again.
- what-else ran 2 repeats on the 31 holdout cases (32 must-finds). The second repeat is the extra run of 2026-12-04.
- So only the control repeats and the what-else repeats are independent finder runs.
- A must-find of the 10-case design subset (28) has 8 run slots from 2 finder runs. A holdout must-find (32) has 10 run slots from 4 finder runs.
- All counts are grounded matches by the stored labels. A cross-file match counts.

| Run | Shown must-finds per repeat | Share |
|---|---|---|
| Control | 24, 25 of 60 | 40.8% |
| show-unsure (rescore) | 26, 28 of 60 | 45.0% |
| verify-scope (replay) | 27, 23 of 60 | 41.7% |
| obligations (replay) | 25, 26 of 60 | 42.5% |
| what-else (holdout) | 13, 14 of 32 | 42.2% |
| Control on the holdout cases | 14, 16 of 32 | 46.9% |

- The numbers agree with the recorded deltas: +4.2, +0.8, and +1.7 points.
- The judge labels 50 and 53 other shown findings of the control repeats as true. They match no must-find. So the must-find list is not complete.

## 2. Who found what

| Scope | Never | Sometimes | Always |
|---|---|---|---|
| Control only (2 runs) | 29 | 13 | 18 |
| Independent finder runs (control, and what-else on the holdout) | 27 | 19 | 14 |
| All wave-1 runs (8 or 10 slots) | 23 | 24 | 13 |
| All wave-1 runs, raised as a finding in any group | 23 | 16 | 21 |
| With baseline r6 added (reference, not wave 1) | 19 | 29 | 12 |

- 231 of the 544 wave-1 run slots show their must-find (42.5%).
- No finder run raised any of the 23 never-found must-finds as a finding. So the check step hid none of them in every run.
- Baseline r6 showed 4 of the 23 at least once. They are finder variance over more runs.
- No must-find in a test file is always found.

## 3. Kinds of the 23 never-found must-finds

| Kind | Count | Note |
|---|---|---|
| Matcher miss | 0 | 2 had a finding at the same lines. Each finding is a different problem. |
| Found by the finder, folded or demoted by the check | 0 | See section 4 for the sometimes-found ones. |
| Written as a risk only | 1 | New kind. The finder wrote it as a risk in 1 of 2 control runs. The check left the risk open. |
| Simplification truth | 8 | New kind. Dead code, duplication, a platform feature in place of own code, YAGNI, and delete. The default profile has no Simplify check. |
| Blocked by the do-not-flag item "missing test unless the Tests check is on" | 1 | |
| Plain miss in test code | 4 | New sub-kind. The Tests check is off, but no rule blocks a test defect. The control shows 8 of 24 test-file slots. |
| Needs code outside the diff | 3 | |
| Needs Jira | 0 | Each case has its task text. |
| Truth wrong | 0 | None seen. The truth was not checked against the code. |
| Plain miss in other files | 6 | See the patterns below. |

- By file: 9 are in documents, 8 in code, and 6 in test files. 5 are in spec or doc PRs and 18 in code PRs.
- The 8 simplification must-finds have the categories of the Simplify check: delete, reuse, native, yagni, and similar.
- The 4 test-code defects: a missing isolation guard, a possible hang, a wrong failure message, and a fragile substring assertion.
- Patterns of the 6 plain misses:
  - Two spec documents disagree.
  - A done box is ticked against the PR text.
  - A document lacks a new API.
  - A lossy normalization breaks a uniqueness goal.
  - A platform API is not safe for threads.
  - A design misses an edge-case input.
- Three patterns of 2026-11-28 are again never found: the done box, the lossy normalization, and the fragile substring assertion.
- 2 must-finds cite a PR reply. The defect is visible in the code without the reply.

## 4. The 24 sometimes-found must-finds

| Main cause of the missed runs | Count |
|---|---|
| The finder did not raise it in the other runs (variance) | 11 |
| The finder raised it, and the check folded it as unsure | 5 |
| The finder raised it, and the check refuted it | 3 |
| The finder wrote it as a risk only | 5 |

In 25 slots of the independent check passes, a run raised a must-find and did not show it. Their reason classes:

| Check verdict | Reason class | Slots |
|---|---|---|
| unsure | The proof is in another repository or service that the snapshot lacks | 10 |
| unsure | Runtime behavior | 2 |
| unsure | The trigger depends on the environment | 2 |
| unsure | The trigger needs facts outside the repository | 2 |
| refuted | The check disputes the stated trigger | 4 |
| refuted | Small impact that other code handles | 2 |
| refuted | Not a new harm | 1 |
| refuted | The document already says it | 1 |
| refuted | The do-not-flag item "a risk with no trigger" | 1 |

- No must-find was hidden by a cut of the severity to nit, and none by a duplicate verdict.
- One must-find was raised by all 4 finder runs, and 3 checks refuted it.
- A replay changed the check verdict of a raised must-find in 8 of 110 cases (7%).

## 5. One control run, by cause

One control run shows 24.5 of 60 must-finds and misses 35.5.

| Cause | Must-finds per run | Points |
|---|---|---|
| The finder raised it, and the check folded it as unsure | 2.5 | 4.2 |
| The finder raised it, and the check refuted it | 0.5 | 0.8 |
| Written as a risk only: the check cleared the risk | 2.0 | 3.3 |
| Written as a risk only: the risk stayed open | 1.5 | 2.5 |
| Not raised, but another wave-1 run shows it | 6.5 | 10.8 |
| Never found: simplification truth | 8.0 | 13.3 |
| Never found: plain miss in test code | 4.0 | 6.7 |
| Never found: blocked by the missing-test item | 1.0 | 1.7 |
| Never found: plain miss in other files | 6.0 | 10.0 |
| Never found: needs code outside the diff | 3.0 | 5.0 |
| Never found: weak risk text only | 0.5 | 0.8 |

- The finder raised 3.0 of the 35.5 missed must-finds per run as findings, and the check hid them.
- By a manual read, the finder wrote 3.5 more as risks only. No matcher saw the risks, so this count is unverified.
- 6.5 are run-to-run variance of the finder.
- 9 are out of the scope of the default profile: 8 simplification must-finds and 1 missing test.
- 13 are blind spots of the finder: 6 plain misses, 4 test-code defects, and 3 with code outside the diff.
- The control lists 289 risks in 82 runs: 203 cleared, 50 open, 31 covered, 5 found. 3 open and 4 cleared risks match a must-find.

## 6. File read facts

- The source is the tool events of the find phase and its coverage list.
- The find phase read the file of the must-find in 172 of 184 finder run slots.
- The 12 unread slots belong to 7 never-found must-finds. 5 of the 7 are in large PRs. 4 are in test files and 2 in documents.
- Shown rate: 76 of 172 slots when the file was read, and 0 of 12 when it was not.
- Each sometimes-found and each always-found must-find had its file read in every finder run.

## 7. Arms against the control

| Arm | Gains, repeat 1 and 2 | Losses, repeat 1 and 2 | Net per run | Stable |
|---|---|---|---|---|
| show-unsure (rescore) | 2, 3 | 0, 0 | +2.5 | 2 must-finds in both repeats; 1 in one repeat |
| verify-scope (replay) | 3, 0 | 0, 2 | +0.5 | No gain in both repeats |
| obligations (replay) | 3, 1 | 2, 0 | +1.0 | No gain in both repeats |
| what-else (add-on, holdout) | credits 0, 1 | - | +0.5 credit | One-off |

- The show-unsure gains are the unsure folds of section 5. It loses nothing, because it only changes the display.
- 4 of the 7 replay gain slots are finder risks that the new check confirmed. 2 are unsure verdicts that became confirmed. 1 is a refuted verdict that became confirmed.
- The 4 replay loss slots are confirmed verdicts that became unsure (2) or refuted (2).
- So the replay gains and losses are check noise. No replay gain repeats.
- what-else: pass 2 has an item in 16 of 62 runs. It adds 1 must-find in 2 repeats.
- what-else against the control on the holdout: what-else shows 2 must-finds that the control never shows. The control shows 4 that what-else never shows. This is finder variance.
- The what-else runs lose 3.0 raised must-finds per run to the check. The control loses 0.5 on the same cases.

## 8. Union ceiling

| Runs | Must-finds shown at least once | Share |
|---|---|---|
| One control run (mean) | 24.5 of 60 | 40.8% |
| Two control runs | 31 of 60 | 51.7% |
| One finder run with the best of 3 checks and show-unsure (mean) | 28.5 of 60 | 47.5% |
| One finder run with the best of 3 checks (mean) | 27.0 of 60 | 45.0% |
| Two finder runs with all check arms | 35 of 60 | 58.3% |
| All wave-1 runs | 37 of 60 | 61.7% |
| Holdout, 1, 2, 3, and 4 finder runs (mean) | 14.25, 17.33, 18.75, 20 of 32 | 44.5%, 54.2%, 58.6%, 62.5% |
| Reference: control and r6, 1, 2, 3, and 4 runs (mean) | 24.75, 29.83, 32.75, 35 of 60 | 41.3%, 49.7%, 54.6%, 58.3% |

- "Run twice and merge" gives +6.5 must-finds (+10.8 points) in the best case. Baseline r6 gave +10.0 points.
- A third run adds about 2.9 must-finds, and a fourth about 2.3.
- eval:union on the two control repeats gives noise 2.44 per case against 1.46 for one run.
- Judge fp is 0.37 per case against 0.21, and the cost is 2.0 times.
- The find phase is 76% of the control cost, and the check is 24%.

## 9. Size and kind of case

| Slice | Must-finds | Control recall | Never found | Sometimes | Always |
|---|---|---|---|---|---|
| Must-find in a code file | 27 | 50.0% | 8 | 11 | 8 |
| Must-find in a document | 21 | 33.3% | 9 | 7 | 5 |
| Must-find in a test file | 12 | 33.3% | 6 | 6 | 0 |
| Spec or doc PR (9 cases) | 17 | 41.2% | 5 | 7 | 5 |
| Code PR (24 cases) | 43 | 40.7% | 18 | 17 | 8 |
| Document inside a code PR | 4 | 0.0% | 4 | 0 | 0 |
| Up to 400 changed lines (15 cases) | 21 | 54.8% | 5 | 9 | 7 |
| 401 to 1000 lines (8 cases) | 16 | 31.3% | 7 | 6 | 3 |
| 1001 to 2000 lines (7 cases) | 16 | 43.8% | 6 | 8 | 2 |
| Over 6000 lines (3 cases of one PR) | 7 | 14.3% | 5 | 1 | 1 |
| Large flag on | 22 | 34.1% | 11 | 8 | 3 |
| Large flag off | 38 | 44.7% | 12 | 16 | 10 |
| Major | 6 | 58.3% | 1 | 2 | 3 |
| Minor | 54 | 38.9% | 22 | 22 | 10 |

- The case counts are the 33 cases with a counted must-find.
- Spec PRs and code PRs have the same recall. The weak slices are test files, documents inside code PRs, and the PR with over 6000 lines.
- 4 of the 5 never-found must-finds of the largest PR are simplification truth.

## 10. Doubtful truth

| Reason class | Count |
|---|---|
| Out of the scope of the measured profile: simplification truth | 9 (8 never found, 1 found once by a loose match) |
| Blocked by the do-not-flag item "missing test" | 1 |
| Premise or impact partly refuted by the check with code evidence | 2 (both sometimes found) |
| Partly the same problem at two heads of one PR | 1 pair (both always found) |
| Wrong truth | 0 seen |
| Not findable from the diff and the repository | 0 seen |

- Without the first two classes the set has 50 must-finds. The control then shows 48 of 100 slots: 48.0% against 40.8%.
- Without the two partly refuted must-finds too: 45 of 96 slots, 46.9%.
- The cleanup changes no reviewer behavior. One must-find is then worth 2.0 points. Gain and noise rescale together.

## 11. Levers, ranked by the gain that they can give

One must-find per run is 1.67 points. The set detects about 4 points, which is 2.4 must-finds per run.

| Rank | Lever | Targets | Gain per run | Evidence | Cost class | Can the set detect it |
|---|---|---|---|---|---|---|
| 1 | Run twice and merge (Thorough review, twice-small) | The 13 must-finds that one of two control runs shows | +6.5 must-finds, +10.8 points in the best case. twice-small: +3.3 to +5.0 points. | Free union of stored runs, two times. twice-small was measured on 2026-11-29 and is inconclusive. | 2.0 times, above the limit 1.4. twice-small 1.23 to 1.42 times. More noise and judge fp. | Yes, as an add-on arm |
| 2 | Show unsure findings (show-unsure) | The 5 unsure slots of the control | +2.5 must-finds, +4.2 points, measured | Wave-1 rescore: +4.2 points, range +0.8 to +7.8. The verdict is inconclusive: judge fp +0.073 against the limit 0.07. | 1.0 times | Yes, as a rescore. It is measured. |
| 3 | Scope: Simplify and Tests checks on in the measured profile | 9 out-of-scope must-finds and the 4 test-code defects. Ceiling 13 must-finds, 21.7 points. | Guess: +2 to +5 must-finds, +3 to +8 points. Truth cleanup alone: +7.2 points on paper. | Guess. No run measured it. | Guess: 1.1 to 1.4 times, and more minor findings | No, unless the gain is about 7 points or more. It changes the finder. |
| 4 | Risks: count an open risk, and check a cleared risk again | The 7 risk-only slots of the control: 3 open, 4 cleared | Ceiling +3.5 must-finds, +5.8 points. Unverified. | Manual match of risk text and truth. The replays confirmed 2 open risks in one repeat. | About 1.0 times. An open risk hits a must-find in 3 of 50 cases, so the noise can be high. | Only with labels for risks |
| 5 | One more check pass | The verdicts that flip between two checks | +1.5 must-finds, +2.5 points (with verify-scope). +2.0 must-finds, +3.3 points (with obligations). | Union of the control and one replay. Each replay also holds its variant. About half of the gain is confirmed risks. | About 1.24 times. Two more checks cost 1.48 times, above the limit. | At the limit, as a replay arm |
| 6 | Read each changed test file and document, also in large PRs | 8 unread control slots, 7 never-found must-finds | At most +1.8 must-finds, +2.9 points. Guess: +0.5 to +1.0. | Read rate and shown rate of section 6 | Guess: 1.05 to 1.2 times | No |
| 7 | Spec and doc checks (what-else list, spec-focus) | The plain misses in documents | +0.5 must-finds, +0.8 points | what-else on the holdout: 0 and 1 credits. spec-focus: +1.8 points on 10 cases. | 1.16 times | No |
| 8 | Check refute rule (verify-scope) | 1 refuted control slot | +0.5 must-finds, +0.8 points | verify-scope replay: +0.8 points, range -2.1 to +4.3 | 1.0 times | No |
| 9 | More reading outside the diff | 3 never-found must-finds and 1 more in the control | 0 to +0.5 must-finds | Guess. "callers" gave -3.3 points on 2026-11-25. | 1.24 times | No |
| 10 | Jira context | 0 | 0 | Each case has its task text. | - | No |

- Levers 1, 2, 4, and 5 share targets: the sometimes-found must-finds. Their gains do not add up.
- Per unit of cost, lever 2 is first. Its open point is the judge fp limit, not recall.
- Lever 3 has the largest target group, and no run measured it.
- A finder-changing arm has a half-width of about 7.2 points at 2 against 2 repeats (measurement.md, section D).
- show-unsure adds 17 shown items in 82 runs. 5 hit a must-find, and the judge calls 6 false.

## 12. Compare with the 2026-11-28 analysis

| Kind | 2026-11-28 (10 cases, 12 misses) | Wave 1 (41 cases, 23 never found) |
|---|---|---|
| Matcher miss | 1 | 0 |
| Found, folded by the check | 1 | 0 never found; 8 of the 24 sometimes found |
| Not raised (wrong class before) | 1 | - |
| Needs code outside the diff | 1 | 3 |
| Team convention or taste | 3 | 8 (simplification truth) |
| Blocked by the missing-test item | 1 | 1 |
| Written as a risk only | - | 1 |
| Plainly visible and missed | 4 | 10 (4 of them in test code) |
| Needs Jira | 0 | 0 |

- No matcher miss was seen. The matcher pairs findings and truth across files since 2026-11-28.
- The what-else list mirrors the four plain patterns of 2026-11-28. On the holdout it adds 1 must-find in 2 repeats.

## 13. Limits

- One agent read the records once. The kinds are its judgment.
- The agent did not read the diffs. The run snapshots are gone, and unpacking a bundle needs a git write.
- The risk rows are a manual match of risk text and truth. The labels hold no risk.
- A cross-file pair exists only for a shown item. So "raised and folded" counts same-file matches only.
- "File read" means a Read or git diff event of the find phase, or an entry of its coverage list.
- The design subset has only 2 finder runs, and what-else did not run on it in wave 1.
- Baseline r6 ran with the default model and another CLI version. It is a reference only.
- The probe runs (obligations, stack, submodules) have no labels. This analysis leaves them out.
- The gains of levers 3, 4, 6, and 9 are guesses or manual counts.

## 14. Unverified

- That the simplification must-finds come from reviews with the Simplify check or the retired Over-engineering profile. Their categories suggest it.
- That the Simplify and Tests checks find their target must-finds at the rate of the core review.
- That the user wants simplification findings in the default review. If not, the cleanup of section 10 is the right step.
- That a run gives the PR replies to the finder.
- The model of baseline r6.
