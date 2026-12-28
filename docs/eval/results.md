# Eval results

Aggregate numbers only. The local set holds company code, so no case names, paths, or finding text go here.

Method note: from 2026-11-29, grounded metrics include cross-file matches (a finding that matches a must-find in another changed file of the case). Earlier sections report same-file grounded numbers. The row "grounded recall (same file)" keeps that number.

## 2026-10-31: U-V1 (eval:ab on the local set)

- Local set: 16 cases, 40 must-find (26 counted at balanced), 0 must-not-raise. Effort medium, repeat 1, verifier on. Baseline (prompt 2.3): recall 30.8% (8/26), precision 34.8%, noise 0.94 per case, $29.6, 71 min.
- Candidate signal+order+rules2+failures: recall 11.5% (3/26), precision 37.5%, noise 0.31, $25.9, 53 min. Without signal: recall 26.9% (7/26), precision 25.0%, noise 1.50, $34.1, 71 min. Decision: keep 2.3, and no variant ships.
- Re-review set: 6 cases with 1 must-find. The baseline found it. Both candidates with rereview-strict missed it. The set is too small for a decision.
- Weak spot: the 4 cases with rl-reviewer (three heads of one 56-59-file PR, plus one 24-file PR) found 2 of 9 counted bugs at 15% precision and used 71% of the cost. The other 12 cases: recall 35%, precision 60%.
- Precision is a lower bound. The set has no must-not-raise items, so an unmatched finding counts as noise, also when it is a real bug.

## 2026-11-01: U-V4 step 1 (variant parts, `--large`, 4 cases)

- Mechanism: pass. Each part got an rl-reviewer call that read it, and the finder opened the file of each counted bug (bug opened 100%).
- Result: recall 22.2% (2/9) for A and B. Precision 15.4% (A) and 6.7% (B). Unmatched findings 2.75 (A) and 7.0 (B) per case. Cost $5.2 (A) and $12.2 (B) per case.
- Analysis of the stored results: no run in any variant raised a finding within 20 lines of 6 of the 7 missed items. Nothing was hidden or refuted near them. Tolerance 10, tolerance 20, and file-level matching give the same recall.
- Cause: each must-find item is a finding of one earlier app run that the user posted. Runs on a 6,000-line PR raise different subsets, so recall on the large cases measures the overlap between runs, not missed bugs. One item is 11 points of recall.
- The 28 unmatched findings of B all passed the verify step, and most look like plausible minor issues. The set has no must-not-raise items, so precision cannot tell real issues from noise.
- Decision: parts stays opt-in and does not ship. Wave 5 stops. The next step is better ground truth for the local set, not another variant.

## 2026-11-15: item 5 (fold refuted findings, zero cost)

- Run: `eval:rescore --fold-refuted` on the W1 baseline. No new review runs.
- No must-find left the main list. Noise per case run 2.15 to 1.73. Judge false positives 0.43 to 0.25. Augmented precision 83.4% to 88.4%.
- Decision: the ship rule passed, and the user approved it. The fold shipped on 2026-11-15 (review-quality-2026.md item 5).

## 2026-11-16: W2 (review-quality-2026.md items 1, 2, and 4)

- Baseline: W1, the shipped profile at effort high (rl-main and rl-reviewer high, verifier medium), 42 cases. Ship rules: section 2 of docs/plans/review-v2/review-quality-2026.md.
- verify2 replay (item 4): false findings kept in the main list went from 14 to 17. The rule needs a drop, so it failed. verify2 stays opt-in.
- C1 (items 1 and 2 together: effort medium and no rl-reviewer): it passed "not worse, on all cases" only at the boundary, and it halved the recall on the large cases. So the next runs split the two items.
- C1a (item 1 alone: reviewer mode off at effort high, 12 large cases, repeat 2): 1 and 1 of 24 bugs against 5 and 3 for the baseline. It failed. The reviewer mode stays "auto".
- C1b (item 2 alone: effort medium for rl-main and rl-reviewer, 42 cases, repeat 2): grounded recall 26.4% (21 and 16 bugs) to 23.6% (17 and 16). Mean 16.5 bugs against the floor 18.5 - S_R 5 = 13.5. Paired delta -2.9 points (90% interval -6.1 to 0.0). Large cases 8/48 to 7/48.
- C1b noise per case run 2.15 to 1.44, judge false positives 0.43 to 0.26, augmented precision 83.4% to 85.7%, severityOk 100%. Cost per case run $2.67 to $1.59, minutes 6.3 to 3.8.
- C1b with the shipped fold of refuted findings (item 5): recall 22.1%, noise 0.99, precision 93.7%.
- Decision: C1b passed "not worse, on all cases". The user approved it on 2026-11-16, and Review now runs at effort medium (PROFILES_VERSION 8).

## 2026-11-17: W3 (review-quality-2026.md item 3, variant "broad")

- Run: C2 (`--candidate-variants broad --candidate-repeat 2 --clean 8`), 42 cases, repeat 2, effort medium, commit 54335bd. Baseline A: the C1b result, reused. Labels from eval:label, numbers from eval:compare.
- Grounded recall 23.6% (17 and 16 bugs) to 24.3% (18 and 16). Paired delta +0.7 points (90% interval -5.8 to +7.1), over 14 PR groups and 70 must-finds. Raised recall, with hidden findings, 26.4% to 29.3%.
- Union recall at k=2: shown 27.1% to 30.0%, raised 30.0% to 37.1%.
- Grounded precision 100% in both. Grounded noise per case 1.44 to 1.33. severityOk 100% to 93.5%. Failed runs 0 in both.
- Cost per case $1.59 to $1.96 (+23%), minutes 3.8 to 4.4.
- The coverage-gap row is not comparable. C1b ran before runs were marked incomplete only for gaps of the app.
- Probe set (synthetic, 8 cases, repeat 2, line match, no labels): recall 7/8 to 8/8, paired delta +12.5 points (90% interval 0 to +37.5). Precision 100%, trap rate 0, and noise 0 in both. severityOk 100% to 87.5%. Cost per case $0.16 to $0.15. The comment-thread case has no counted must-find, so the probe does not measure the thread-line rule.
- Decision: "not worse" holds, but "better" fails. "Better" needs a mean of 18 or more bugs and a paired 90% interval that excludes zero. The mean is 17, and the interval includes zero. "broad" does not ship and stays opt-in. C1b stays the baseline, and REVIEW_PROMPT_VERSION does not change.

## 2026-11-20: Joint Gate A (prompt 2.8, PROFILES_VERSION 9)

- Baseline: the shipped profile of prompt 2.8 at PROFILES_VERSION 9, recorded on 2026-11-20. Ship rules: section 2 of docs/plans/review-v2/review-quality-2026.md, with the noise rule of 2026-11-21.
- "preexisting" (full run): noise +0.10 per case against the limit 0.127 (10% of mean(A)). Judge fp -0.04 per case run. Recall 17.5 to 18.5 bugs. Cost per case -2%. It passed the noise rule.
- Risk check, Gate RC-A (verify-only replay of the Gate A recording, 50 case runs per repeat, 2 repeats): only rule 4 (question items) failed. Under the fallback (cascade step 2: the asked risk questions drop), all five rules pass. Recall +1.3 points. Noise +0.06 per case (limit 0.08). Judge fp +0.03 per case run (limit 0.05). Question items 27 against 27 per 100 case runs. Cost per case +11.8%. Step 1 of the cascade alone is not measured (docs/plans/review-v2/risk-check.md section 7).
- "obligations": not measured on current code, because its fix commit is not in the run commit. The user decided on 2026-11-21 not to re-measure it before prompt 2.9.
- Decision: the user approved both on 2026-11-21. Prompt 2.9 ships "preexisting" and the risk check (cascade step 2) as the default. Prompt 2.9 voids this baseline for new candidates. The next baseline is SG-A on the seeded set.

## 2026-11-21: VR-0 and VR-A (variant "refute-issue")

- VR-0 (zero cost, on the Gate A baseline against the Gate A control replay, 50 cases x 2 repeats, 78 counted must-finds per repeat): go, narrowly. The verifier hides no must-find. 2.5 must-finds per repeat go to the fold as refuted. Headroom: 3.2 points of shown recall.
- VR-A (verify-only replay, 100 case runs against the Gate A control replay, 0 failed runs): recall rule pass at the floor. Must-finds demoted 2.5 to 1.5 per repeat. Grounded recall 21.8% to 23.1% (paired interval +0.0 to +2.7 points).
- Noise rule: grounded noise 1.29 to 1.39 per case, paired delta +0.10 against the limit 0.08: fail. Judge fp 0.08 to 0.09 per case run (limit 0.05): pass. The judge is not calibrated on this set, so the truth of the extra findings is not verified.
- severityOk 89.7% to 93.8%: pass. Failed runs 0 to 0. Incomplete runs 1 to 2: fail by the letter (an MCP server did not start). Cost per case $2.500 to $2.484 (-0.6%): pass.
- Decision: "refute-issue" does not ship and stays opt-in (docs/plans/review-v2/verifier-rule.md section 6). The seeded set can measure it later.

## 2026-11-21: MF-A probe (variant "minor-fold")

- Only the probe step ran: two synthetic probe cases, one polish bug each.
- Rule 1 (judge calibration gives tp to both polish bugs): fail. The judge gives fp to one of the two bugs ("not a merge blocker").
- Rule 2 (polish recall at least 75%): 100%, pass. Rule 3 (polish traps 0): 0, pass. Rule 4 (probe recall and trap rate not below the control): recall 87.5% to 91.7%, trap rate 0 on both sides, pass.
- Decision: rule 1 fails, so the gate stops at the probe. The user paused minor-fold on 2026-11-21. It stays opt-in, and no local-set run follows (docs/plans/review-v2/minor-fold.md section 6.7).

## 2026-11-21 to 2026-11-22: U-SG1 (seeding of the seeded set)

- Runs: four seeding rounds and one validate step of 9 seeds. Total cost about $57.
- Rounds 1 to 3 and the 9-seed validate: $41.67 (docs/plans/review-v2/seeded-truth.md section 9). Round 4: $15.52 (security propose $1.30, propose $9.16, validate $5.06).
- Review: an AI review (xhigh with an advisor) checked every confirmed seed one by one under the middle rule (seeded-truth.md section 14 row 24).
- The built set: 16 cases, 33 seeds, fingerprint 756c4e2f53e3. Spares: 11. Security seeds: 0. Kinds under the floor of 4: omission, leak, security, architecture.
- The set is under the floor of 48 seeds. SG-A measures its fitness (MDE at most 18 points).

## 2026-11-22: SG-P (seeded set pilot)

- Run: 2 cases of the built set, repeat 1, then labels and the leaks check.
- 2 of 2 runs finished. Seeds found: 2 of 2. Leaks: 0. Judge calibration on seeds: 2 of 2. Cost $1.51.
- Decision: SG-P passed. The pilot is never a baseline.

## 2026-11-23: SG-A (seeded baseline, prompt 2.9)

- Run: the default profile, prompt 2.9, the seeded set of 16 cases and 33 seeds, repeat 3, then labels and the leaks check.
- Runs: 48 of 48 finished. 1 run is incomplete (coverage gaps). 0 runs failed.
- Cost: $100.30 for the runs plus $2.11 for labels. One case run costs $2.089 and takes 4.2 min.
- Leaks: 0 of 137 findings.
- Recall: 90.9% per run (30, 28, and 32 of 33 seeds). unionRecall(2) 98.0%, unionRecall(3) 100%.
- Seed hits: 26 seeds found 3 of 3 times, 5 found 2 of 3, 2 found 1 of 3, and 0 never found. The measured mean p(1-p) is 0.047. The plan assumed 0.23.
- Recall by kind: architecture 3/3, concurrency 12/12, contract 18/18, entry 11/12, error 11/12, leak 3/3, lifetime 8/9, local 23/27, omission 1/3.
- Noise: grounded noise 0.54 per case (large cases 1.25, small cases 0.31). Judge fp 0.00 per case run. Unlabeled items 0. Question items 0.13 to 0.19 per case run.
- S_R: 4 seeds (12.1 points), as eval:compare prints it.
- Fitness: the MDE is about 9 to 11 points by the formula of seeded-truth.md section 4.3 with the measured hit rates. It passes the bar of 18 points.
- G-L0 (focused-passes.md section 5.3): Δu is 3 seeds (9.1 points). That is not more than S_R (4 seeds), so G-L0 fails and runs3 does not run.
- Ceiling: the mean recall of 90.9% leaves at most 3 seeds of gain. That is less than S_R, so no recall raiser can pass the "better" rule on this set. The set is a noise and regression guard only.
- Why the seeds are easy (free checks): line match and the matcher agree on 90 of 99 seed results, and the matcher was right on all 9 disagreements. About 8 of 33 seeds fail a test that the PR itself adds or changes. 3 seeds sit in test code. The natural known issues on the same cases (25 extras) were found in 11 of 75 runs by the matcher (14.7%, 25 issues x 3 runs), against 91% for seeds. The earlier figure of 8 of 75 was a line match with one false hit.
- Decision: pending with the user (2026-11-23). The proposal: stop seeding for recall, and keep the seeded set as a guard for noise, regressions, and verify-only candidates such as obligations. Measure the recall raisers (lenses3, callers, codegraph) on the natural local set against a new prompt 2.9 baseline. The seeded runs of callers+codegraph and lenses3 are held.
- Superseded on 2026-11-24 for codegraph: CodeGraph stays opt-in, and no full run of it is planned. See the 2026-11-24 pilot subsection.

### SG-A natural-issue analysis (2026-11-23, free, from stored records)

- Known issues: 25, all inside changed lines. Classes by the judgment of one agent (medium confidence): 15 real bugs that the diff shows (class a, the duplicate gold pair counted once), 8 nits, simplifications, test gaps, or docs, 1 not findable from the snapshot (it depends on another PR), and 1 duplicate gold pair.
- Missed class (a) issues: 12. The finder never raised 10 of them in any run (33 of 36 runs never raised the 12). It raised 1 and folded it as "unsure". Verify and the judge refuted 0. So the loss is in the finder, not in verify, the matcher, or the fold.
- Kinds of the 12: 5 logic inside one function, 5 need a caller or another file, 2 concurrency or resource, 0 architecture, 0 security.
- Re-roll floor: Gate A (prompt 2.8, 2 runs per case) found 1 of the 10 never-found issues in 1 of 20 runs. 9 of the 10 were missed in all 5 runs.
- Natural recall per run (matcher): SG-A 14.7% (11 of 75), unionRecall(3) 20.0%. Gate A on the same issues: 20.0% per run. The drop mixes prompt 2.9 and the seeds, and the sample is small.
- Full natural set (Joint Gate A): 78 must-finds, matcher recall 22.4% per run, unionRecall(2) 29.5%. About 75% are class (a), by a sample of 20 (a guess).
- A full natural-set gate costs about $830 to $1,150 and has about 27% power at +3 bugs. The pilot below replaced the proposed screen.

### 2026-11-23: pilot P-LC (lenses3,codegraph) and the never-found issues

- Pilot P-LC: 2 seeded cases that hold 4 of the 10 never-found issues, repeat 1, prompt 2.9. Cost $16.15 ($15.91 eval, $0.24 labels).
- Cost factor against SG-A on the same cases: 4.25x (3.8x and 5.7x). Time factor: 3.7x. The P-L1 cost limit is 3.2x, so the pilot fails on cost.
- Seeds found: 4 of 4, the same as SG-A. Never-found issues raised: 0 of 4. This is weak evidence: at the old hit rate, 0 of 4 is likely with no change.
- Shown findings: 3.0 per case run, against 2.0 in SG-A. The extras were judged 1 tp and 1 fp. lenses3 ran 3 passes.
- codegraph was not tested. The runs made 3 successful explore calls in 298 tool calls. 1 call failed with "No such tool" on the bare tool name. review-ledger.md records this usage problem in the codegraph row.
- The screen on 7 cases (about $79 to $118) does not run.
- Coverage: in 34 of 34 issue-runs (30 SG-A, 4 pilot), a tool result held the issue hunk. 27 read the whole file. 0 hit a cap. So the misses are judgment, not coverage. A coverage pass, a diff order change, or a cap raise will not help.
- Origin: all 10 come from findings that the app raised and the user posted (prompts 2.3 to 2.8, Opus at medium effort). For each issue, exactly 1 app run produced a finding in that file. The PRs had 1 to 9 runs.
- Every posting run had the user's per-PR note. The eval stores an empty note (scripts/eval/run.ts:797). In 3 of 10, the note names the issue file. So these 10 are rare one-off finds, partly helped by the note. They are weak gold for a recall gate.
- Superseded on 2026-11-24: at least part of these misses is stale gold from carry; see the 2026-11-24 subsection.
- Position: never-found issues sit later in the diff (median 0.85 of files) than found seeds (0.63). The permutation p is about 0.045, but the items are not independent, so the evidence is weak.
- Decision (2026-11-23): option 2 stands. The seeded set is a guard. No paid recall gate runs now.
- Open ideas, not approved: (a) eval fidelity: carry the PR note into the local set, so the eval matches the app. (b) An "oracle look" script (about $3 to $7) gives a fresh run only the file and hunk of each issue. It tests whether focused attention finds them. (c) Fix the codegraph tool-name problem before any codegraph measurement.
- Superseded on 2026-11-24: the tool-name fix landed on 2026-11-23 (review-ledger.md). CodeGraph stays opt-in, and no full run of it is planned.

### 2026-11-24: oracle look, stale gold from carry, and probe gates SK-P and SM-P

Oracle look (scripts/eval/oracle.ts; not on main yet, it lands with `eval:oracle`):

- Setup: Claude (Opus 5.5, medium) looks at each of the 10 natural issues that no SG-A run found. Two hint levels: the file only, and the file with its lines. Each call repeats 3 times. 10 decoy spots (changed lines with no gold place) test for false claims.
- Run 1 (2026-11-23, $18.17) used the seeded snapshot. Its decoy rule counted any major finding anywhere in the case.
- Run 1 re-scored: decoy false claims 0 of 30. All 20 old "false claims" were seeded bugs found elsewhere. The file level is confounded: seeds took 15 of 30 calls.
- Run 2 (2026-11-24, $20.31) used the natural head without seeds and the fixed decoy rule.
- Run 2, file level: 3 of 10 issues found in at least 1 of 3 calls, 0 in a majority, 3 of 30 calls.
- Run 2, lines level: 3 of 10 issues found 3 of 3 times. The other 7 were never found (9 of 30 calls).
- Run 2, decoys: 0 of 30 calls made a false claim.
- Judged (one agent's analysis, not mechanical): 5 of the 10 issues are absent at the case head. A later commit in the same PR fixed 4. A spec decision settled 1. On these 5, "no defect" is the correct answer.
- So 5 misses are live. Exact lines find 3 of them reliably. 2 stay missed: one design judgment that the model made the other way, and one link across files.
- Reading: exact lines help on 3 of 5 live misses, and they do not make the model invent defects. The file alone helps little. The sample is small, so this is a signal, not a gate.

Stale gold from carry:

- Mechanism: carry() in scripts/eval/local.ts copies a must-find to later heads of the same PR when its anchor lines are unchanged. It does not see fixes in nearby lines or in other files.
- Mechanical: the natural local set holds 26 carried copies from 13 findings.
- Mechanical: in the three arms of Joint Gate A, review runs hit the carried copies in 0 of 138 issue-runs. The same findings score 20.8% per run at their origin head.
- Mechanical: the later case context never holds the posted thread of the origin (0 of 26). So "already posted, so not repeated" does not explain the misses.
- Mechanical: native-only recall in Gate A (must-finds without carriedFrom) is 31.8% on 55 must-finds in the baseline arm. The recorded figure is 22.4% on 78.
- Judged (one agent's reading, not verified): 22 of 26 copies sit on code that is already fixed or settled.
- Judged: live-gold recall for Gate A would be about 31.3% per run (unionRecall(2) 41.1%). For the SG-A natural issues it would be 21.6% per run (recorded 14.7%).
- A fix exists on a local branch: carry makes extras, the builder gets rule 6, and score and compare get a "native recall" row.
- The fix is not pushed. It changes the set fingerprint, so a rebuilt set does not compare with the stored Gate A and SG-A results. The user decides.

Probe gates SK-P and SM-P (synthetic cases, commit e4c2764, about $6 in total):

- SK-P (variant "stack") passes on traps (0 over 9 runs), the "relies" must-find (3 of 3 in both arms), and failed runs (0).
- SK-P cost per case: +1.6% over all cases. On the "relies" case alone it is +27%, because one run cost double. Settled: on 2026-11-24 the user set the 25% cap on the total of the runs, so this run also passes.
- SK-P does not discriminate: the control already passes. The case title leaks the child PR into the task summary of the control (scripts/eval/run.ts, about line 837).
- With the variant, 2 of 3 runs raised an open risk that names the child PR.
- SM-P (variant "submodules") fails on probe-sub-caller: 0 of 3 in both arms. An app bug causes this, not the model.
- In all 3 variant runs, the finder raised the must-find with a gitlink cause and an empty quote. The validator dropped it as "unchanged".
- A fix is built: the judge fills the gitlink quote with "Subproject commit <hash>". A rerun of that case follows after the push.
- probe-sub-signature: control 2 of 3, variant 3 of 3. Without the variant, runs asked 14 questions over 9 runs and cost twice as much.
- Rerun after 2232671: probe-sub-caller with the variant found the must-find in 3 of 3 runs, 0 trap hits. SM-P passes.

### 2026-11-24: Gate SK-P rerun with the sharper probe

Code f7d354c, cases probe-stack-relies, -unreached, -child-fills, and -meaning, repeat 3, control and variant "stack", 24 runs, about $6.50 in total.

- Traps: control 26.7% per trap, all on probe-stack-child-fills (2 of 3 runs flagged the partial line). Stack: 0 over 12 runs.
- Must-finds of probe-stack-relies and probe-stack-meaning: 100% in both arms. probe-stack-meaning does not discriminate: the control found the flip without the parent diff.
- Failed runs: 0 in both arms. One stack run of probe-stack-unreached had a coverage gap (incomplete).
- Cost per case: control $0.281, stack $0.262 (-6.5% total). Per case: relies +8%, unreached +23%, child-fills -19%, meaning -22%. Minutes per case: 1.0 and 0.9.
- Precision: 43.3% and 55.6% (+12.2 points). Noise: 0.33 and 0.42 per case. False positives: 0.67 and 0.42 per case.
- expectMention on probe-stack-child-fills: the control names the child PR in 0 of 3 runs, the stack arm in 2 of 3.
- Verdict: SK-P passes on all clauses. The trap clause now discriminates, because `taskSummary` keeps the child PR out of the control's task summary.

### 2026-11-24: pilot of callers, codegraph, and lenses3 on the natural set

Code a84610d, 2 natural cases, repeat 1, three arms. Total cost $16.12.

- codegraph: 2 of 2 runs complete. The MCP server started in both runs. 4 of 9 must-finds shown. Cost against the callers arm: +11% and +42% on the two cases. These are single runs, not a reliable cost estimate.
- lenses3: 3 passes ran. Cost about 7x a baseline run on the same case ($5.13 against $0.74). 3 of 9 must-finds shown.
- callers: cost about the same as a baseline run. 2 of 9 must-finds shown. The callers arm uses a prompt near the baseline.
- Two cases cannot show a quality difference.
- Decision (user, 2026-11-24): CodeGraph stays opt-in and does not become a default, because some users do not need it. No full eval run of "codegraph" is planned. The full runs of callers and lenses3 ran on 2026-11-25 (next section).

### 2026-11-25: baseline r6, callers, and lenses3 on the natural set

Code a84610d, prompt 2.9, local natural set r6: 41 cases, 60 shown must-finds. Effort medium.

Baseline r6, repeat 2, 82 case runs (81 complete, 1 incomplete, 0 failed):

| Metric | Value |
|---|---|
| Cost | $215.34 total; $2.63 and 5.3 min per case run |
| Shown recall | 35.8% (23/60 and 20/60, spread 3) |
| Grounded recall | 38.3% (23 and 23, by judge labels) |
| Candidate recall | 39.2% |
| Union shown recall, k=2 | 48.3% |
| Recall by size | large 29.5%, small 39.5% |
| Precision | 25.7% |
| Line noise, grounded noise | 1.56 and 1.55 per case |
| Judge fp per case run | 0.16 |
| Severity ok | 100% |
| Cost spread between repeats | 35% per case on average |
| Judge labels | $6.01; must-finds labelled tp 58/82, agreement 70.7% |

- The set has no traps, so judge fp on traps cannot be measured.

Variant "callers" (D2), full set, repeat 2, 82 case runs (82 complete, 0 failed):

| Metric | Baseline | callers |
|---|---|---|
| Cost per case run | $2.63 | $3.25 (+24%), $266.84 total |
| Minutes per case run | 5.3 | 6.0 |
| Grounded recall | 38.3% | 35.0% (23 and 19 of 60) |
| Grounded recall, small cases | 42.1% | 34.2% |
| Grounded recall, large cases | 31.8% | 36.4% |
| Grounded noise per case | 1.55 | 1.68 (limit +0.155: pass) |
| Judge fp per case run | 0.159 | 0.232 (limit +0.070: FAIL) |
| Severity ok | 100% | 91.9% |

- Paired delta of grounded recall: −3.3 points, 90% interval −10.4 to +4.0 (not significant). Labels $5.03.
- Verdict: "callers" does not ship and stays opt-in. It gives no recall gain and costs 24% more. The judge fp noise rule fails by a small margin (+0.073 against +0.070), so that fail alone is weak evidence.

Variant "lenses3", a fixed 10-case subset chosen before the run, repeat 1, 10 runs (0 failed, 0 incomplete). The control is the same 10 cases of baseline r6 (20 runs):

| Metric | Baseline | lenses3 |
|---|---|---|
| Cost per case run | $1.59 | $7.55 (4.8x), $75.52 total |
| Minutes per case run | 4.2 | 15.0 |
| Grounded recall | 35.7% | 42.9% |
| Candidate recall | 39.3% | 53.6% |
| Precision | 40.9% | 34.2% |
| Grounded noise per case | 1.25 | 2.70 (limit +0.125: FAIL) |
| Judge fp per case run | 0.30 | 0.50 (limit +0.07: FAIL) |
| Severity ok | 100% | 100% |

- Paired delta of grounded recall: +7.1 points, 90% interval −4.9 to +26.3 (not significant; 8 PR groups, 28 must-finds).
- Most extra noise is findings that the judge labels true (+1.25 per case), not false (+0.20 per case).
- Labels $2.03; must-finds labelled tp 22/29, agreement 75.9%.
- Verdict: lenses3 does not ship and stays opt-in. It costs about 5x and doubles the noise, and the recall gain is not significant.
- Guess, not measured: many extra findings are judged true, so the must-find list can miss real issues.
- eval:ab has no command to compare a subset run with the full baseline. A scratch script trimmed the baseline to the subset cases and loaded the baseline labels under the full-set key.
- eval:compare warns that the profile revisions differ for both variants. The variant alone changes the revision (run.ts profileRevision hashes the variants). The prompts and modules are the same, so the numbers compare.

### 2026-11-25: run the review twice and merge (free analysis of baseline r6)

The two repeats of baseline r6 act as two runs on the same PR. The analysis used the existing judge labels and made no paid run.

| Metric, per case | One run (mean of 2) | Two runs merged, raw | Two runs merged, deduplicated |
|---|---|---|---|
| Grounded recall, shown | 38.3% (23/60) | 48.3% (29/60) | 48.3% |
| Noise | 1.55 | 3.10 | 2.37 |
| Judge fp | 0.16 | 0.32 | 0.24 |
| Cost | $2.63 | $5.25 | $5.25 |
| Minutes, runs in parallel | 5.3 | 6.0 | 6.0 |

- Gain: +10.0 points of grounded recall, 90% case bootstrap interval +5.0 to +15.0. The gain comes from 10 of 41 cases. 11 of the 12 one-run-only must-finds are minor, 1 is major, none is a blocker.
- Dedup rule: same item hash, same gold key, same must-find, a copied judge label, or a stored matcher match. "Same file, same side, lines within 3" gives about the same result (noise 2.29).
- Findings that both runs raise match a must-find 2.5 times as often (37.8% against 14.8%). The judge labels both groups true at about the same rate (93% and 91%), so a one-run-only finding is not less trustworthy.
- Limits: 48.3% is an upper bound, because it assumes a perfect merge. Both runs use the same prompt, so the gain comes from run-to-run variance, not from a better method. A union also lifts any variant.
- Per dollar, this beats lenses3 (+7.1 points for 4.8x) and callers (−3.3 points for 1.24x).

### 2026-11-26: pilot of git-history on the natural set

Variant "git-history" (prompt 2.9+git-history, code d3cda25), the fixed 10-case natural subset of the lenses3 run, repeat 1, effort medium, 10 runs (all completed). A Claude usage limit cut the run after 2 runs, and --resume finished it. The control is the same 10 cases of baseline r6 (20 runs):

| Metric | Baseline | git-history |
|---|---|---|
| Cost per case run | $1.59 | $2.42 (1.52x), $24.20 total |
| Minutes per case run | 4.2 | 4.7 (1.12x) |
| Grounded recall | 35.7% (10/28) | 25.0% (7/28) |
| Candidate recall | 39.3% | 28.6% |
| Precision | 40.9% | 23.5% |
| Grounded noise per case | 1.25 | 1.00 (pass) |
| Judge fp per case run | 0.30 | 0.30 (pass) |
| Severity ok | 100% | 100% |

- Paired delta of grounded recall: −10.7 points, 90% interval −28.1 to +6.7 (not significant; 8 PR groups, 28 must-finds).
- GH-0 part b: PASS. The find phase made 4 ok git_blame calls (lead 2, subagent 2) in 3 of 10 case runs, against 0 in the baseline runs. Ok git_log calls: 16 against 2. Ok git_show calls: 2 against 0.
- 4 of 25 findings cite an earlier commit: 3 confirmed, 1 refuted.
- Verdict: FAIL per git-history.md section 5, because grounded recall is below the subset baseline. git-history stays opt-in, and no full run follows.
- Guess, not measured: the history reads take turns from the bug search.

### 2026-11-27: pilot of effort low on the natural set (E-LOW)

Shipped prompt 2.9 with --effort low and --reviewer-effort low (code a8e0ca3), the fixed 10-case natural subset of the lenses3 run, repeat 1, 10 runs (9 complete, 1 incomplete, 0 failed). Verify stayed at medium. The control is the same 10 cases of baseline r6 (20 runs, effort medium):

| Metric | Baseline | effort low |
|---|---|---|
| Cost per case run | $1.59 | $0.60 (0.38x), $5.96 total |
| Minutes per case run | 4.2 | 1.4 (0.33x) |
| Grounded recall | 35.7% (10/28) | 14.3% (4/28) |
| Candidate recall | 39.3% | 10.7% |
| Precision | 40.9% | 50.0% |
| Grounded noise per case | 1.25 | 0.20 (pass) |
| Judge fp per case run | 0.30 | 0.00 (pass) |
| Severity ok | 100% | 100% |

- Paired delta of grounded recall: −21.4 points, 90% interval −29.3 to −9.5 (8 PR groups, 28 must-finds). The interval excludes zero.
- The find phase did much less work: 6.8 turns per run against 22.2, 7.4 tool calls against 26.3, and 281 thinking tokens against 5,003. The finder opened the file of 35.7% of the must-finds against 83.9%.
- The noise rule passes only because the run showed fewer findings. New judge tp per case fell from 0.95 to 0.20.
- The incomplete run holds 2 of 28 must-finds, so it cannot change the result.
- The result files record effort low for the main agent and the rl-reviewer profile. The call records carry no effort field, so the reviewer effort is not observable. rl-reviewer ran in 2 of 10 case runs.
- Verdict: FAIL. Grounded recall is below the subset baseline, and the point delta is below the proposed D1 stop line of −10 points. Low effort does not ship for the finder, and the full M5 run of E-LOW does not follow.
- The twice-lite reading of M5 (union with a low run) is not measured.

### 2026-11-28: P-55 style55 pilot

Prompt 2.9 with the hidden variant "style55", the fixed 10-case natural subset of the lenses3 run, repeat 1, effort medium. The control is the same 10 cases of baseline r6 (20 runs, both repeats, effort medium):

| Metric | Baseline | style55 |
|---|---|---|
| Cost per case run | $1.59 | $1.81 |
| Minutes per case run | 4.2 | 4.1 |
| Grounded recall | 35.7% (10/28) | 32.1% (9/28) |
| Candidate recall | 39.3% | 32.1% |
| Grounded noise per case | 1.25 | 1.40 (fail, the paired delta limit is 0.125) |
| Judge fp per case run | 0.30 | 0.30 (pass) |

- Paired delta of grounded recall: −3.6 points, 90% interval −14.3 to +5.3 (8 PR groups, 28 must-finds).
- The noise rule fails because the run showed more findings. The judge marked all extra findings as true positives.
- Labels cost $0.50.
- eval:compare refuses a subset pair, because the set fingerprints differ. The compare ran the same code from a scratch script.
- Verdict: FAIL on both parts of the pass rule (opus55-prompting.md section 8.1): the noise rule fails, and grounded recall is below the subset baseline.
- Decision: style55 stays a hidden variant. It does not go into the Experimental section.

### 2026-11-28: R1 cheaper second arm

The Sonnet arm: finder Sonnet, verifier Opus, effort medium, the fixed 10-case natural subset, repeat 1. The control is the same 10 cases of baseline r6 (20 runs, effort medium):

| Metric | Baseline | Sonnet arm |
|---|---|---|
| Cost per case run | $1.588 | $0.437 |
| Minutes per case run | 4.2 | 1.4 |
| Grounded recall | 35.7% (10/28) | 10.7% (3/28) |
| Candidate recall | 39.3% | 7.1% |
| Grounded noise per case | 1.25 | 0.20 |
| Judge fp per case run | 0.30 | 0.00 |

- Paired delta of grounded recall: −25.0 points, 90% interval −34.6 to −14.7 (8 PR groups, 28 must-finds).
- Union (eval:union, rule of remeasure.md M5): r6 rep1 plus the Sonnet arm shows 10 of 28 must-finds. r6 rep1 plus r6 rep2 shows 13 of 28.
- The Sonnet union shows 3 fewer must-finds, and the limit is 2: fail. The second arm costs 0.23x, and the limit is 0.75x: pass. Verdict: FAIL.
- Free union with the effort-low pilot (E-LOW) as the second arm: 10 of 28 in both orders against 13 of 28. Cost 0.31x and 0.47x. Verdict: FAIL.
- Conclusion: a cheaper second arm adds almost nothing. The gain of a second run comes from a second full medium run (Thorough review).

### 2026-11-28: effort high pilot

Finder and reviewer effort high, verifier effort medium, the fixed 10-case natural subset, repeat 1. The control is the same 10 cases of baseline r6 (20 runs, effort medium):

| Metric | Baseline | effort high |
|---|---|---|
| Cost per case run | $1.59 | $3.47 (2.2x) |
| Minutes per case run | 4.2 | 7.3 |
| Grounded recall | 35.7% (10/28) | 35.7% (10/28) |
| Candidate recall | 39.3% | 42.9% |
| Grounded noise per case | 1.25 | 2.10 (fail) |
| Judge fp per case run | 0.30 | 0.30 (pass) |

- Paired delta of grounded recall: 0.0 points, 90% interval −10.0 to +15.2 (8 PR groups, 28 must-finds).
- The noise rule fails because the run showed more findings. The judge marked all extra findings as true positives.
- Union with r6 rep1: 13 of 28 must-finds, the same as two medium runs. The second arm costs 1.83x: fail.
- Verdict: FAIL. High effort adds minor true points, not must-finds.
- These numbers use the same-file matcher. A relabel with cross-file pairs follows.

### 2026-11-28: cross-file rescore

The label step now pairs a finding with a must-find in another changed file of the same case. A cross-file match goes into a new crossRecall row. It does not count as grounded. The relabel covered six runs on the fixed 10-case natural subset: r6 (both repeats), lenses3, effort low, style55, the Sonnet arm, and effort high.

| Run | Grounded recall | Cross recall |
|---|---|---|
| Baseline r6 | 35.7% (10/28) | 41.1% |
| style55 | 32.1% (9/28) | 42.9% |
| lenses3 | 42.9% (12/28) | 53.6% |
| effort high | 35.7% (10/28) | 50.0% |
| effort low | 14.3% (4/28) | 17.9% |
| Sonnet arm | 10.7% (3/28) | 14.3% |

- The relabel asked 539 new matcher pairs, all cross-file. Labels cost $0.87.
- Grounded recall, noise, and judge fp did not change, as remeasure.md 6a said on 2026-11-28. Only the cross row was new. From 2026-11-29, cross-file matches count as grounded (see the 2026-11-29 section).
- No verdict changed. lenses3 still fails on noise and judge fp. effort high still fails on noise.
- Union cross recall: r6 rep1 plus effort high 53.6%, against 50.0% for two r6 repeats. The union of grounded must-finds stays 13 of 28 for both.

### 2026-11-28: R2 second-look pilot

Prompt 2.9 with the variant "second-look", the fixed 10-case natural subset, repeat 1, effort medium. The control is the same 10 cases of baseline r6 (20 runs, effort medium):

| Metric | Baseline | second-look |
|---|---|---|
| Cost per case run | $1.59 | $3.50 (2.2x) |
| Minutes per case run | 4.2 | 7.9 |
| Grounded recall | 35.7% (10/28) | 35.7% (10/28) |
| Cross recall | 41.1% | 46.4% |
| Candidate recall | 39.3% | 46.4% |
| Grounded noise per case | 1.25 | 1.70 (fail) |
| fp per case | 1.30 | 1.70 |
| Judge fp per case run | 0.30 | 0.00 (pass) |

- Paired delta of grounded recall: 0.0 points, 90% interval −10.0 to +15.2 (8 PR groups, 28 must-finds).
- Union with r6 rep1: 14 of 28 must-finds, against 13 of 28 for two r6 repeats. The gain is +3.6 points, and the limit is +4. The second arm costs 1.85x.
- Verdict: FAIL. The noise rule fails, and the union gain is below the limit.
- Decision: second-look stays an Experimental opt-in. It does not become a default.

### 2026-11-28: Check scope (verify-scope) replay

The variant "verify-scope" changes only the verify prompts. The run replayed the stored r6 finder calls with the new verifier (`--candidate-replay`), repeat 2, on the fixed 10-case natural subset. The control is the same 10 cases of baseline r6:

| Metric | Baseline | verify-scope |
|---|---|---|
| Cost per case run | $1.59 | the same |
| Grounded recall | 35.7% (10/28) | 35.7% (10/28) |
| Grounded noise per case | 1.25 | 1.20 (pass) |

- Paired delta of grounded recall: 0.0 points, 90% interval −4.3 to +4.8 (8 PR groups, 28 must-finds).
- Target check: the miss analysis named two must-finds as verifier folds. The finder raised the first one in one repeat only. The verifier kept it folded as unsure. The reason changed, but the outcome did not.
- The labels show that the finder never raised the second one. So the miss analysis gave it the wrong class. A looser match is the likely cause.
- The other outcome flips look like verifier noise.
- Verdict: no gain, no harm. verify-scope stays an Experimental opt-in.

### 2026-11-28: Spec checks (spec-focus) pilot

Prompt 2.9 with the variant "spec-focus", the fixed 10-case natural subset, repeat 1, effort medium. The control is the same 10 cases of baseline r6 (20 runs, effort medium):

| Metric | Baseline | spec-focus |
|---|---|---|
| Cost per case run | $1.59 | $2.05 (1.29x) |
| Minutes per case run | 4.2 | 4.7 |
| Grounded recall | 35.7% (10/28) | 32.1% (9/28) |
| Cross recall | 41.1% | 42.9% |
| Candidate recall | 39.3% | 42.9% |
| Grounded noise per case | 1.25 | 1.50 (fail) |
| fp per case | 1.30 | 1.50 |
| Judge fp per case run | 0.30 | 0.20 (pass) |

- Paired delta of grounded recall: −3.6 points, 90% interval −15.8 to +15.4 (8 PR groups, 28 must-finds).
- Must-finds by file type: documents 4 of 13 against 4 of 13 for the baseline. Code 5 of 15 against 6 of 15.
- Union with r6 rep1: 13 of 28 must-finds, the same as two r6 repeats.
- Verdict: FAIL. Grounded recall does not rise on documents, and the noise rule fails.
- Decision: spec-focus stays an Experimental opt-in.

### 2026-11-28: Focus pre-pass cheap check (R3)

The variant "focus" (focus-prepass.md) runs a cheap pre-pass before the finder. The check ran only the pre-pass (`--focus-only`) on the fixed 10-case natural subset, repeat 2: 20 Opus-low calls with no tools. Each call read the numbered diff only, because BRIEF 3.5 keeps PR text out of stdin. Each call named up to 5 places of at most 40 lines. The check compares the places with the must-finds that the paired r6 repeat missed:

| Metric | Result | Threshold |
|---|---|---|
| Missed must-finds in the places | 25.0% (9/36) | ≥ 40% (fail) |
| Lift over chance (chance 0.141 per call) | 1.77 | ≥ 2 (fail) |
| Calls with at least 1 valid place | 20 of 20 | ≥ 18 of 20 (pass) |

- Report-only slices: all must-finds 17 of 56 (30.4%), never-found 5 of 30 (16.7%), doc 8 of 26 (30.8%), code 9 of 30 (30.0%).
- Cost: about $2.67, or about $0.13 per call. The sum comes from the call records, because the eval cost column was empty for focus-only runs.
- Verdict: FAIL. The pre-pass picks the missed places only a little better than chance. It does worst on the never-found must-finds.
- Decision: the paid pilot does not run. The stage 1 code is not merged.

### Summary of the 2026-11-28 wave

Every variant of the wave lands near 10 of 28 must-finds on the 10-case subset. No variant beats the baseline r6. The focus pre-pass (R3) also failed its cheap check, so no variant of the wave goes on.

### 2026-11-29: grounded includes cross-file matches

User decision: a cross-file match now counts as grounded. Same-file matches claim first, so a cross-file match never takes a gold item from a same-file match. The rescore used the stored labels and made no paid call. Fixed 10-case natural subset, against the same 10 cases of baseline r6 (20 runs):

| Run | Grounded recall | Grounded recall (same file) | Grounded noise per case (before) | Noise rule (before) | Paired delta (before) |
|---|---|---|---|---|---|
| Baseline r6 | 41.1% | 35.7% | 1.10 (1.25) | - | - |
| style55 | 42.9% | 32.1% | 1.10 (1.40) | pass (fail) | +1.8 (−3.6) |
| lenses3 | 53.6% | 42.9% | 2.40 (2.70) | fail, judge fp fail (same) | +12.5 (+7.1) |
| effort high | 50.0% | 35.7% | 1.80 (2.10) | fail (fail) | +8.9 (0.0) |
| second-look | 46.4% | 35.7% | 1.40 (1.70) | fail (fail) | +5.4 (0.0) |
| spec-focus | 42.9% | 32.1% | 1.20 (1.50) | pass (fail) | +1.8 (−3.6) |
| verify-scope | 41.1% | 35.7% | 1.05 (1.20) | pass (pass) | 0.0 (0.0) |
| effort low | 17.9% | 14.3% | 0.10 (0.20) | pass (pass) | −23.2 (−21.4) |
| Sonnet arm | 14.3% | 10.7% | 0.10 (0.20) | pass (pass) | −26.8 (−25.0) |

- New grounded recall equals the old cross recall of each run, and the same-file row equals the old grounded recall. No finding lost its judge label.
- The full-run noise limit is now 0.110 per case (10% of the new baseline 1.10).
- Judge fp deltas moved, because some baseline findings with a judge fp label now claim a must-find across files: effort high +0.050 (was 0.000), lenses3 +0.250 (was +0.200), limit 0.07. No judge fp verdict changed.
- The full 41-case r6 baseline has cross-file answers for all cases: grounded recall 41.7%, same file 38.3%, grounded noise 1.50.
- style55: both parts of its gate (opus55-prompting.md section 8.1) now pass. The noise rule passes, and grounded recall is not below the subset baseline. Its paired interval includes zero.
- spec-focus: the noise rule now passes. The documents slice was not rescored, so its verdict stays open.
- effort high, second-look, and lenses3 still fail the noise rule. effort low and the Sonnet arm still fail on recall.
- Unions with r6 rep1, against two r6 repeats (14 of 28): effort high 15, second-look 15, spec-focus 14, style55 12, effort low 11, Sonnet arm 11. The R1 verdicts of effort low and the Sonnet arm stay FAIL (3 fewer, limit 2). The second-look gain stays +1 must-find (+3.6 points, limit +4).

### 2026-11-29 next variants

Two hidden variants come from free checks on saved runs. Neither has a profile switch yet. Each needs a pilot before a decision.

twice-small (size gate): the variant runs the second arm of "twice" only when the diff has at most L = 650 changed lines (added and removed rows, the eval changedLines). L was fixed before the check from saved data, and the pilot must not tune it. Free check with same-file scoring: rep1 + rep2 gated on 41 cases gives +3 must-finds (5.0 points) at 0.28x extra cost. The reverse order gives +4 (6.7 points) at 0.30x. The subset gives +2 and +3. The bootstrap 90% interval is [+1, +6]. Noise rises by 0.4 per case. Pilot: all 41 local cases, repeat 1.

show-unsure: at volume balanced, a verifier-unsure finding above nit that is not a polish point moves from the fold to the main list. The check already caps it at minor. The free rescore of r6 gives +1 must-find per run (23 to 24 of 60) and +0.12 noise per case. `bun run eval:rescore -- <result.json> --show-unsure` applies the rule to a saved result.

### 2026-11-29 twice-small and what-else

twice-small: all 41 local cases, repeat 1, against baseline r6 (41 cases, repeat 2, 60 must-finds):

| Metric | twice-small | r6 (mean of 2) | Rule |
|---|---|---|---|
| Grounded recall (cross-file counted) | 46.7% (28/60) | 41.7% (25) | +5.0 points |
| Grounded recall (same file) | 24 of 60 | 23 of 60 | - |
| Grounded noise per case | 1.73 | 1.50 | +0.23, limit 0.15 (fail) |
| Judge fp per case run | - | - | +0.024 (pass) |
| Cost per case run | $3.22 | $2.63 | 1.22x |
| Minutes per case run | 5.55 | 5.30 | - |

- The judge marks +0.21 of the +0.23 noise as true.
- Subset of 10 (28 must-finds): 13 against 11.5, noise 1.10 against 1.10, cost 1.33x.
- Attribution: the result file does not keep `summary.twiceSmall`, so the split comes from the item pass marks. Arm 2 ran on 23 of 41 cases. On those cases it found 15 against the baseline mean 15.0, at about 1.9x cost. The net +3 came from the 17 cases without arm 2, so it is run-to-run noise.
- One run failed at $0.
- Verdict: FAIL. The free size-gate estimate (+3 to +4 over 2 runs) did not hold.
- `--show-unsure` rescore of this run: same-file grounded recall 41.7% against 40.0%. The cross-file grounded recall and noise rows are not computable, because the moved items have no labels.

what-else smoke (1 case, repeat 1) with the real CLI:

- The CLI answers a second stream-json message after the first result, with `structured_output`.
- `total_cost_usd` is cumulative over the turns.
- `num_turns` restarts for each turn. So `--max-turns` seems to apply to each turn. This is a guess.

what-else pilot: the fixed 10-case natural subset, repeat 1, against the same 10 cases of r6 (28 must-finds):

| Metric | what-else | r6 subset | Rule |
|---|---|---|---|
| Grounded recall (cross-file counted) | 50.0% (14/28) | 41.1% (11.5) | +8.9 points, 90% interval +1.4 to +21.4 (pass) |
| Grounded recall (same file) | 42.9% | 35.7% | - |
| Grounded noise per case | 1.60 | 1.10 | +0.50, limit 0.11 (fail) |
| Judge fp per case run | 0.00 | 0.25 | pass |
| Cost per case run | $2.56 | $1.59 | 1.61x, limit 1.4x (fail) |
| Minutes per case run | 5.97 | 4.22 | - |

- All 10 runs got a valid second turn, with a mean of 0.9 turn-2 findings.
- Attribution: turn 2 alone gives 3 of the 14 must-finds. The turn-1 items give 11, and none overlap. Turn 2 gives 0.30 of the 1.60 noise: 3 shown items, all judge-true.
- Turn 2 gave 8 items: 6 shown (3 hits, 3 judge-true noise) and 2 refuted to the fold.
- Turn 2 cost about $0.17 per case, 6.6% of the run cost.
- The cost rise over the baseline is mostly run-to-run spread. One case had a $3.76 check step. 4 of 10 cases fall inside the baseline r1-r2 cost range. The baseline itself costs $1.28 against $1.90 between its repeats.
- Verdict: FAIL on cost and noise as measured.
- Estimate from one repeat: the turn-2 share alone is +3 must-finds for about +11% cost and +0.30 judge-true noise. This is the best value of the wave. The noise rule decides it, and the user decision is open.

Gap: the eval result json does not keep `summary.whatElse` and `summary.twiceSmall`.

### 2026-11-29 noise rule change and what-else confirm run

User decision 2026-11-29: the noise rule passes or fails on the judge fp delta only. The limits stay: 0.07 for a full run, 0.05 for a replay. The grounded noise delta is information only. Commit 15f9e96 changed compare.ts and score.ts.

Re-verdict of the measured variants under the new rule (recall is grounded, cross-file counted, baseline to variant):

| Variant | Cases x repeats | Recall | Delta (points) | Cost | Judge fp delta | Old verdict | New verdict | Blocker |
|---|---|---|---|---|---|---|---|---|
| style55 | 10 x 1 | 41.1 -> 42.9 | +1.8 | 1.14x | -0.05 | FAIL | FAIL | recall |
| effort high | 10 x 1 | 41.1 -> 50.0 | +8.9 | 2.18x | +0.05 | FAIL | FAIL | cost |
| second-look | 10 x 1 | 41.1 -> 46.4 | +5.4 | 2.21x | -0.25 | FAIL | FAIL | cost |
| verify-scope (replay) | 10 x 2 | 41.1 -> 41.1 | 0.0 | 1.00x | -0.15 | FAIL | FAIL | recall |
| spec-focus | 10 x 1 | 41.1 -> 42.9 | +1.8 | 1.29x | -0.05 | FAIL | FAIL | recall |
| cheaper second arm | 10 x 1 | 41.1 -> 14.3 | -26.8 | 0.28x | - | FAIL | FAIL | recall |
| effort low | 10 x 1 | 41.1 -> 17.9 | -23.2 | 0.38x | - | FAIL | FAIL | recall |
| lenses3 | 10 x 1 | 41.1 -> 53.6 | +12.5 | 4.76x | +0.25 | FAIL | FAIL | cost and judge fp |
| twice-small | 41 x 1 | 41.7 -> 46.7 | +5.0 (90% interval -1.6 to +12.5) | 1.23x | +0.024 | FAIL | PASS | none |
| what-else pilot | 10 x 1 | 41.1 -> 50.0 | +8.9 (90% interval +1.4 to +21.4) | 1.61x | -0.25 | FAIL | FAIL | cost |

- git-history and the 2026-11-25 twice pilot have no labels, so their rows are not computable.
- twice-small passes on paper only. The gain came from the 17 cases where arm 2 did not run, and the interval includes zero. It is not promoted. A re-run would decide it.

what-else confirm run: the fixed 10-case subset, repeat 2 (commit 3c0c9e9). Pooled is the confirm run plus the pilot (3 repeats). The baseline is r6 on the same 10 cases (2 repeats, 28 must-finds):

| Metric | r6 subset | Confirm | Pooled | Rule |
|---|---|---|---|---|
| Grounded must-finds per run | 11, 12 | 13, 14 | 14, 13, 14 | - |
| Grounded mean (cross-file counted) | 11.5 | 13.5 | 13.67 | limit 12.6 (pass) |
| Same-file mean | 10 | 11 | 11.33 | - |
| Judge fp per case run | 0.25 | 0.10 (delta -0.15) | 0.067 (delta -0.183) | pass |
| Grounded noise per case (information) | 1.10 | 1.05 | 1.233 | - |
| Cost per case run | $1.588 | $2.085 (1.31x) | $2.244 (1.413x) | limit $2.23 |
| Minutes per case run | 4.2 | 5.0 | 5.33 | - |
| Turn-2-only must-finds per run | - | 1, 0 | 3, 1, 0 | - |
| Turn-2 cost per run | - | $0.164 | $0.165 | - |
| Valid second turns | - | 20 of 20 | 30 of 30 | - |

- Verdict: the confirm run alone passes. Pooled, it fails on cost by about 1 cent per case run.
- Cost per run swings a lot between repeats: $2.56, $2.41, and $1.76.
- Attribution: turn 2 alone gives 4 must-finds over 3 runs (+1.33 per run, +4.8 points). It costs about $0.165 per run (+10% of the baseline cost). The rest of the gain is turn-1 run-to-run spread, because turn 1 is the unchanged default finder.
- The compare warns that the profile revisions differ.
- The variant stays hidden until the user decides.

### 2026-12-02: verdict of what-else, stored files (eval:measure record)

- what-else: inconclusive (2026-12-02, stored files), class addon, d +4.8 (+1.4 to +7.8) points, c 1.36 (1.23 to 1.51) whole run, j -0.183 (-0.463 to +0.100), 10 cases, 3 variant repeats, design set. Control repeats: 2.

### 2026-12-02: verdict of second-look, stored files (eval:measure record)

- second-look: fail-cost (2026-12-02, stored files), class addon, d +10.7 (+0.0 to +21.7) points, c 2.00 (1.62 to 2.52) whole run, j -0.250 (-0.500 to +0.000), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-02: verdict of twice-small, stored files (eval:measure record)

- twice-small: inconclusive (2026-12-02, stored files), class addon, d +3.3 (+0.0 to +6.3) points, c 1.42 (1.22 to 1.64) whole run, j +0.024 (-0.057 to +0.105), 41 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-02: verdict of spec-focus, stored files (eval:measure record)

- spec-focus: inconclusive (2026-12-02, stored files), class arms, d +1.8 (-11.4 to +19.0) points, c 1.07 (0.85 to 1.41) whole run, j -0.050 (-0.400 to +0.333), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-02: verdict of style55, stored files (eval:measure record)

- style55: inconclusive (2026-12-02, stored files), class arms, d +1.8 (-10.0 to +11.7) points, c 1.03 (0.85 to 1.26) whole run, j -0.050 (-0.400 to +0.333), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-02: verdict of lenses3, stored files (eval:measure record)

- lenses3: fail-cost (2026-12-02, stored files), class arms, d +12.5 (-3.6 to +30.4) points, c 4.72 (4.18 to 5.38) whole run, j +0.250 (-0.300 to +0.889), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-02: verdict of verify-scope, stored files (eval:measure record)

- verify-scope: inconclusive (2026-12-02, stored files), class replay, d +0.0 (-4.3 to +4.8) points, c 1.00 (0.99 to 1.01) whole run, j -0.150 (-0.400 to +0.100), 10 cases, 2 variant repeats, design set. Control repeats: 2.

### 2026-12-02: architecture not measured (eval:measure record)

- architecture: not-measured (2026-12-02). The current eval sets cannot measure it.

### 2026-12-02: git-history not measured (eval:measure record)

- git-history: not-measured (2026-12-02). Its pilot has no labels under the current score.

### 2026-12-02: handoff not measured (eval:measure record)

- handoff: not-measured (2026-12-02). The current eval sets cannot measure it.

### 2026-12-02: obligations not measured (eval:measure record)

- obligations: not-measured (2026-12-02). Its replay on the current set has not run.

### 2026-12-02: show-unsure not measured (eval:measure record)

- show-unsure: not-measured (2026-12-02). No rescore of the current set has run yet.

### 2026-12-02: stack not measured (eval:measure record)

- stack: not-measured (2026-12-02). Measured only on its own probe set.

### 2026-12-02: submodules not measured (eval:measure record)

- submodules: not-measured (2026-12-02). Measured only on its own probe set.

### 2026-12-02: twice not measured (eval:measure record)

- twice: not-measured (2026-12-02). Only a two-case pilot without labels ran.

### 2026-12-04: verdicts of a wave, show-unsure, verify-scope, obligations, what-else (eval:measure record)

- show-unsure: inconclusive (2026-12-04, wave files), class rescore, d +4.2 (+0.8 to +7.8) points, c 1.00 (1.00 to 1.00) whole run, j +0.073 (+0.000 to +0.183), 41 cases, 2 variant repeats, design set. Control repeats: 2.
- verify-scope: inconclusive (2026-12-04, wave files), class replay, d +0.8 (-2.1 to +4.3) points, c 1.00 (0.99 to 1.01) whole run, j +0.073 (+0.022 to +0.138), 41 cases, 2 variant repeats, design set. Control repeats: 2.
- obligations: inconclusive (2026-12-04, wave files), class replay, d +1.7 (-0.9 to +4.7) points, c 1.06 (1.04 to 1.08) whole run, j +0.024 (-0.026 to +0.085), 41 cases, 2 variant repeats, design set. Control repeats: 2.
- what-else: inconclusive (2026-12-04, wave files), class addon, d +0.0 (+0.0 to +0.0) points, c 1.16 (1.09 to 1.22) add-on, j +0.032 (-0.069 to +0.114), 31 cases, 1 variant repeat. Control repeats: 1.

### 2026-12-04: verdict of what-else, stored files (eval:measure record)

- what-else: inconclusive (2026-12-04, stored files), class addon, d +1.6 (+0.0 to +5.0) points, c 1.16 (1.11 to 1.22) add-on, j -0.048 (-0.148 to +0.056), 31 cases, 2 variant repeats. Control repeats: 2.

### 2026-12-02: probe result of stack (eval:measure record)

- stack: not-measured (2026-12-02). Measured only on its own probe set. Probe: Probe 2026-12-04, 4 cases, 3 repeats: both problems each repeat, as without it, trap hits 0% against 13.3%, usage 1.09x.

### 2026-12-02: probe result of submodules (eval:measure record)

- submodules: not-measured (2026-12-02). Measured only on its own probe set. Probe: Probe 2026-12-04, 3 cases, 3 repeats: both problems each repeat against 1, 0, 1, no false finding, usage 0.52x.

### 2026-12-04: probe result of obligations (eval:measure record)

- obligations: inconclusive (2026-12-04, wave files), class replay, d +1.7 (-0.9 to +4.7) points, c 1.06 (1.04 to 1.08) whole run, j +0.024 (-0.026 to +0.085), 41 cases, 2 variant repeats, design set. Probe: Probe 2026-12-04, 11 cases, 3 repeats: all 8 omissions each repeat against 8, 7, 7, no false finding, usage 1.01x.

### 2026-12-06: Simplify+Tests arm against the wave-1 control (not recorded)

- The arm ran the default profile plus the modules "simplify" and "tests" on the 41 cases, 2 repeats. The control is the wave-1 control.
- Verdict no-gain, class arms, not recorded. d -3.3 points (90% -8.7 to +2.4), 60 counted must-finds. Judge fp +0.000. Cost ratio 1.03.
- The 13 targets of the miss analysis (9 out-of-scope must-finds and 4 test-code defects): 0 hits on both sides.
- CLI caveat: the control ran CLI 2.1.333, the arm 2.1.337.
- These numbers come from before the must-find scope.

### 2026-12-07: must-find scope, offline rescore (measurement.md B7)

- The scope takes 9 counted must-finds out of the default scope: 8 need "simplify" and 1 needs "tests". The counted must-finds go from 60 to 51.
- Wave-1 control grounded recall: 40.8% (49 of 120 slots) before, 48.0% (49 of 102) after.
- show-unsure: d +4.2 (+0.8 to +7.8) before, +4.9 (+1.0 to +9.1) after. Still inconclusive on j and the design set.
- verify-scope: d +0.8 (-2.1 to +4.3) before, +1.0 (-2.3 to +4.9) after. Still inconclusive.
- obligations: d +1.7 (-0.9 to +4.7) before, +2.0 (-1.0 to +5.5) after. Still inconclusive.
- what-else (wave file, add-on): d +0.0 before and after, 32 then 27 counted must-finds. Still inconclusive.
- Simplify+Tests: d -3.3 (-8.7 to +2.4) before, -3.9 (-10.0 to +2.9) after. Still no-gain. The arm ran both modules, so the paired delta counts the 9 scoped must-finds on neither side.
- No verdict changes. Nothing was recorded, and src/shared/verdicts.json is unchanged.

### 2026-12-08: void truth and PR-text marks, offline rescore

- The blind-spot check (research/blind-spots-2026-12-08.md) found 2 wrong truths and 1 must-find that needs the Docs check. The scope marks the 2 wrong truths "void" and the third "docs".
- The counted must-finds go from 51 to 48. The scope keeps the 9 marks of 2026-12-07.
- Wave-1 control grounded recall: 48.0% (49 of 102 slots) before, 51.0% (49 of 96) after.
- show-unsure: d +4.9 (+1.0 to +9.1) before, +5.2 (+1.0 to +9.8) after. Still inconclusive.
- verify-scope: d +1.0 (-2.3 to +4.9) before, +1.0 (-2.6 to +5.1) after. Still inconclusive.
- obligations: d +2.0 (-1.0 to +5.5) before, +2.1 (-1.1 to +5.7) after. Still inconclusive.
- what-else (wave file, add-on): d +0.0 before and after, 27 then 24 counted must-finds. Still inconclusive.
- Simplify+Tests: d -3.9 (-10.0 to +2.9) before, -4.2 (-10.6 to +2.9) after. Still no-gain. The arm did not run "docs", so the docs must-find is out of scope on both sides.
- PR text side file: for 37 of the 41 cases, the app read the PR text at another head. The text itself can be the same. For 6 of them, the head at the set build is not sure. The marks change no score.
- No verdict changes. Nothing was recorded, and src/shared/verdicts.json is unchanged.

### 2026-12-08: blind-spots not measured (eval:measure record)

- blind-spots: not-measured (2026-12-08). Built for a small probe that has not run yet.

### 2026-12-09: blind-spots probe (5 cases, not recorded)

- Arm: the first version of the variant (commit 6ae46b0), 4 repeats. Fresh control: 2 repeats. Both ran CLI 2.1.339, model claude-opus-5-5, effort medium. 30 runs had no errors.
- Rule: a rule works when its target shows in 3 or 4 of 4 arm runs. 2 of 7 targets met this rule: the cross-document rule (3 of 4) and the test-hang line (4 of 4).
- Partial: called functions 2 of 4, the fragile-assert line 2 of 4, and one variance target 2 of 4. Risk-to-finding showed 1 of 4, plus 1 that the check refuted but showed. The PR-goal rule showed 0 of 4. The control showed 0 of 7.
- Paired d: +25.0 points (90% +17.9 to +38.9) on 11 counted must-finds in 5 PR groups. The cases are the sources of the rules, so this d overstates the gain.
- Shown findings: 2.2 to 4.2 per run. Judge fp: 0.00 to 0.35 per run, over the limit of 0.07, so the probe is fail-fp. Cost ratio: 1.26 (90% 1.13 to 1.38).
- Attribution is from a manual read, because the data has no rule tag. Of 7 judge fp, 5 came from test-file findings of the test-code rule (weak asserts, a timing flake). The other 2 came from none of the rules.
- Of 28 extra judge-tp findings: cross-document 10, test code 9, risk-to-finding 2, called functions 1, PR goal 0, none 6.
- Cost: about $100 with labels.
- Decision (user, 2026-12-09): narrow the variant. Drop the PR-goal rule and the fragile-assert line. Then do one measured full-set run with a fresh control.
- eval:measure record wrote the not-measured entry: "blind-spots: not-measured (2026-12-09). Probed, then narrowed; the full run is pending. Probe: On 2026-12-09, 2 of 7 targets met and judge fp was over the limit; then narrowed."

### 2026-12-10: verdict of blind-spots, stored files (eval:measure record)

- blind-spots: inconclusive (2026-12-10, stored files), class arms, d +9.4 (+0.0 to +18.2) points, c 1.25 (1.10 to 1.45) whole run, j +0.037 (-0.087 to +0.138), 41 cases, 2 variant repeats. Control repeats: 2.

### 2026-12-10: blind-spots full run (41 cases, recorded)

- Arm: the narrowed variant (commit bbb4149), 2 repeats. Fresh control: the shipped profile (commit 9749c11), 2 repeats. Model claude-opus-5-5, effort medium, CLI 2.1.339 pinned.
- CLI caveat: 2 of 82 arm runs did not run fully on 2.1.339. 1 of 82 control runs is incomplete and scored as it stands.
- Verdict inconclusive, class arms. d +9.4 points (90% +0.0 to +18.2) on 48 counted must-finds in 18 PR groups. The scope has 10 out-of-scope and 2 void must-finds.
- Judge fp per run: 0.220 in the control, 0.256 in the arm. Delta +0.037 (90% -0.087 to +0.138), within the limit of 0.07.
- Shown findings per run: 2.16 in the control, 2.59 in the arm.
- Cost per case: 1.25 times (90% 1.10 to 1.45, limit 1.4). Spend ratio 1.19. Minutes ratio 1.10.
- 2 of the 7 probe targets showed at full scale. Most of the gain came from other must-finds.
- No pass: the lower bound of d is not above 0. The rules came from misses on these 41 cases, so d can overstate the gain. No design-set file exists for this variant, so the entry has no design mark.
- Decision (user, 2026-12-10): record the verdict, and add "Blind-spot checks" to the Experimental fold as an opt-in switch, off by default.

### 2026-12-10: verdict of show-unsure, stored files (eval:measure record)

- show-unsure: inconclusive (2026-12-10, stored files), class rescore, d +5.2 (+1.0 to +9.8) points, c 1.00 (1.00 to 1.00) whole run, j +0.073 (+0.000 to +0.183), 41 cases, 2 variant repeats, design set. Control repeats: 2.

### 2026-12-10: verdict of blind-spots, stored files (eval:measure record)

- blind-spots: inconclusive (2026-12-10, stored files), class arms, d +9.4 (+0.0 to +18.2) points, c 1.25 (1.10 to 1.45) whole run, j +0.037 (-0.087 to +0.138), 41 cases, 2 variant repeats, design set. Control repeats: 2.

### 2026-12-02: probe result of twice (eval:measure record)

- twice: not-measured (2026-12-02). Only a two-case pilot without labels ran. Probe: Free check on 41 cases: two merged runs found 30 of 48 known problems against 22 and 25; upper bound.

### 2026-12-10: verdict of git-history, stored files (eval:measure record)

- git-history: inconclusive (2026-12-10, stored files), class arms, d -14.6 (-35.9 to +8.3) points, c 1.24 (1.00 to 1.64) whole run, j -0.050 (-0.400 to +0.333), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-10: recheck not measured (eval:measure record)

- recheck: not-measured (2026-12-10). No run on real pull requests yet.

### 2026-12-10: recheck-plain not measured (eval:measure record)

- recheck-plain: not-measured (2026-12-10). It is the control arm of a probe only.

### 2026-12-11: line-history not measured (eval:measure record)

- line-history: not-measured (2026-12-11). No eval wave measured it.

### 2026-12-11: probe result of line-history (eval:measure record)

- line-history: not-measured (2026-12-11). No eval wave measured it. Probe: On 2026-12-11, probe P-LH: the plain git tools already reached the old reason commits.

### 2026-12-11: recheck probe failed, both variants removed

- Paid probe of "recheck" against the control arm "recheck-plain" (docs/plans/review-v2/recheck-unsure.md section 11).
- recheck arm: 14 findings rechecked, 2 settled, and both settled verdicts were wrong.
- recheck-plain arm: 2 settled, both correct, and 0 wrong.
- Cost of the probe: $58.56.
- Decision (user, 2026-12-11): remove both hidden variants. The check salvage (WP-CB2) stays.
- The code removal landed on main on 2026-12-21 (user approval of 2026-12-21). The second check of a failed check keeps the prompt of the plain arm.

### 2026-12-18: verify-first not measured (eval:measure record)

- verify-first: not-measured (2026-12-18). Built hidden; its verify replay has not run yet.

### 2026-12-18: verdict of what-else, stored files (eval:measure record)

- what-else: inconclusive (2026-12-18, stored files), class addon, d +2.1 (+0.0 to +6.5) points, c 1.16 (1.11 to 1.22) add-on, j -0.048 (-0.148 to +0.056), 31 cases, 2 variant repeats, design set. Control repeats: 2.

### 2026-12-18: verdict of twice-small, stored files (eval:measure record)

- twice-small: inconclusive (2026-12-18, stored files), class addon, d +4.2 (+0.0 to +8.2) points, c 1.42 (1.22 to 1.64) whole run, j +0.063 (-0.027 to +0.149), 40 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-18: verdict of git-history, stored files (eval:measure record)

- git-history: inconclusive (2026-12-18, stored files), class arms, d -14.6 (-35.9 to +8.3) points, c 1.24 (1.00 to 1.64) whole run, j -0.050 (-0.400 to +0.333), 10 cases, 1 variant repeat, design set. Control repeats: 2.

### 2026-12-19: probe result of line-history (eval:measure record)

- line-history: not-measured (2026-12-11). No eval wave measured it. Probe: Probe P-LH2 2026-12-19: same targets found with and without the switch; tool called in 4 of 15 runs.

### 2026-12-20: probe result of judge-proof (eval:measure record)

- judge-proof: not-measured (2026-12-20). Reply runs have its lines by default, and fix runs stay unmeasured. Probe: Probe G-CE-P 2026-12-20: refuse and agree 0 of 30 in each arm.

### 2026-12-20: probe result of verify-first (eval:measure record)

- verify-first: not-measured (2026-12-20). A harm replay without a live control did not rule out harm. Probe: Harm replay 2026-12-20: d -2.1 points, 90% interval -8.2 to +3.9, no live control.

### 2026-12-21: probe result of build-record (eval:measure record)

- build-record: not-measured (2026-12-21). Built hidden. Only reply runs are probed. Probe: Probe G-BR-P 2026-12-22: the open decision went to the user in 5 of 5 runs, without it in 0.

### 2026-12-22: build-record not measured (eval:measure record)

- build-record: not-measured (2026-12-22). Default in reply drafts.

### 2026-12-22: build-record not measured (eval:measure record)

- build-record: not-measured (2026-12-22). Hidden in comment runs, which no probe measured.

### 2026-12-22: blind-spots not measured (eval:measure record)

- blind-spots: not-measured (2026-12-22). No run has measured the gain of the new checks.

### 2026-12-22: review without the advisor (`--advisor off`)

- Setup: claude-opus-5-6 at medium effort, prompt 2.11, one repeat, each arm against the same cases with the advisor. The arm without the advisor ran later than its control.
- Step 1, 40 small local cases with 47 counted bugs: 43 found with the advisor and 43 without it.
- Step 2, 63 local cases with 87 counted bugs: 49 found with the advisor and 45 without it. d is -4.6 points, with a 90% interval of -9.2 to +0.0. Blocker and major bugs: 12 of 13 in both arms.
- Judge false positives per run in step 2: 0.429 with the advisor and 0.381 without it.
- Usage in step 2: $501.7 with the advisor and $210.7 without it (0.42 times). Mean time per review: 10.4 minutes and 4.3 minutes.
- Verdict: no gain from the removal, and a small loss of minor bugs is possible. User decision of 2026-12-23: the advisor is off by default in PR reviews from PROFILES_VERSION 12 (docs/plans/review-v2/advisor.md).

### 2026-12-24: finder effort high against medium (Opus 5.6)

- Setup: claude-opus-5-6, prompt 2.11, CLI 2.1.354, no advisor, one repeat per arm. Both arms ran on the same day from the same commit. The check step stayed at medium in both arms.
- Cases: 55 local cases in 51 PR groups with 67 counted bugs. No earlier measurement used them.
- Found: 57 at medium and 55 at high. d is -3.0 points, with a 90% interval of -6.8 to +0.0.
- By severity: blocker 5 of 5 in both arms, major 25 of 26 in both arms, minor 27 of 36 at medium and 25 of 36 at high.
- Judge false positives per run: 0.418 at medium and 0.564 at high.
- Usage: $184.0 at medium and $215.9 at high. The ratio per case is 1.18, with a 90% interval of 1.11 to 1.25. Median time per review: 4.6 minutes and 5.6 minutes.
- Verdict: no-gain. The upper bound of d is below +3 points, so the finder stays at effort medium.

### 2026-12-24: request-scope not measured (eval:measure record)

- request-scope: not-measured (2026-12-24). No run has measured the effect of this check rule.

### 2026-12-25: reviewed language checks (`lists2`) against the current lists (Opus 5.6)

- Setup: claude-opus-5-6, effort medium, prompt 2.11, CLI 2.1.354, no advisor, one repeat per arm. The control runs are stored runs with the same review instructions apart from the lists.
- Cases: 46 local cases of 2026-12-24 with C++ or Python (58 counted bugs), and 23 older cases with C# (41 counted bugs). No case has C.
- Found, C++ and Python cases: 50 with the current lists, 48 with `lists2`. d is -3.4 points, with a 90% interval of -10.3 to +3.3.
- Found, C# cases: 23 with the current lists, 21 with `lists2`. d is -4.9 points, with a 90% interval of -15.4 to +2.9.
- By language of the bug, both sets, current lists then `lists2`: C++ 15 and 14 of 25, Python 34 and 32 of 41, C# 14 and 12 of 18.
- Judge false positives per run: 0.457 and 0.435 on the C++ and Python cases, 0.48 and 0.70 on the C# cases.
- Usage: $158.8 and $158.9 on the C++ and Python cases, $91.0 and $92.9 on the C# cases.
- Verdict: inconclusive in both sets. No language shows a gain. The variant stays hidden until the user decides.

### 2026-12-25: pilot of an extra review of changed tests and documents (Opus 5.6)

- Setup: 26 older cases, one extra review with a note that limits its report to tests and documents. The limits were fixed before the start.
- Bugs that two earlier reviews missed: 6 of 28 found. The limit was at least 5, so it passed.
- New wrong findings: 3. The limit was at most 1, so it failed.
- Cost per case: $2.87. The limit was $1.34, so it failed.
- Known bugs of the normal review, then with the extra one: tests 14 and 19 of 34, documents 10 and 14 of 22. A second normal review brings the tests from 14 to 17, so the difference between the two is small.
- Verdict: not adopted. The split by tests and documents was read after the result, so it proves nothing. A cheaper step for tests only is designed in docs/plans/review-v2/test-pass.md.

### 2026-12-25: reviewed language checks (eval:measure record)

- lists2: inconclusive (2026-12-25, stored files), class arms, d -3.4 (-10.3 to +3.3) points, c 0.99 (0.94 to 1.04) whole run, j -0.022 (-0.224 to +0.196), 46 cases, 1 variant repeat. Probe: A second set with C# files, 23 cases: 21 of 41 bugs with it and 23 without it, also inconclusive. Control repeats: 1.

### 2026-12-25: test-pass not measured (eval:measure record)

- test-pass: not-measured (2026-12-25). No run has measured this extra pass over the changed tests.

### 2026-12-27: test-pass passed its fair test on r10

- test-pass: pass (2026-12-27, stored files), class addon, d +18.2 (+6.5 to +30.3) points, c 1.29 (1.19 to 1.39) add-on, j +0.034 (+0.000 to +0.103), 29 cases, 1 variant repeat.
- j is +0.034, below the limit of +0.07.
- Known bugs that the review shows: 11 of 33 without the pass, 16 of 33 with it. The pass ran in 20 of the 29 changes. Details: docs/plans/review-v2/test-pass.md section 5.
- The entry in `src/shared/verdicts.json` was written by hand from the report of the test. `eval:measure record` did not run.
