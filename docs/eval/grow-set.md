# Grow the natural eval set: plan (2026-12-10)

Status: plan by the planner, 2026-12-10. The user approved it on 2026-12-10 with the recommended answer to each question of section 8. WP-GS1, WP-GS2, and WP-GS3 are built (2026-12-10). No paid run was made. This file gives aggregates only. It names no case, path, repository, or finding text. Paths are relative to the repository root.

## 0. Answer first

- The gain floor of B3 is +3 points since 2026-12-22, before +4 (bug-set.md section 4). The figures of this plan use the old floor of +4.
- A pass needs the point value of d at the floor or more (`VERDICT_RULE.gain` in scripts/eval/verdict.ts). So a real gain at the floor passes at most half the time, whatever the set size. With the old floor, that was a real +4. So this plan sizes the set for a real +6 gain.
- A real +6 gain passes the d checks about 75% of the time with about 190 counted must-finds in about 70 PR groups. That holds at 2 control and 2 variant repeats. The set has 48 counted must-finds in 18 groups now.
- A variant built from misses on the 41 cases can pass only on new cases (B3 design rule, verdict.ts:400-407). So the 190 must-finds must be new holdout must-finds.
- Free sources can supply about 150 holdout must-finds in 1 to 2 months, and about 190 in 2 to 3 months: new reviews in the app, plus line comments of other reviewers that a later push changed. Both estimates are unverified.
- The first paid check costs about $900 to $1,200 with 2 control and 2 variant repeats on about 75 holdout cases. After that, each new variant costs about $650 to $875, because a stored control is reused.

## 1. Problem

- The latest full run (blind-spots, 2026-12-10) gave d +9.4 points, with a 90% interval of +0.0 to +18.2. It counted 48 must-finds in 18 PR groups (docs/eval/results.md, last section).
- B3 (docs/plans/review-v2/measurement.md) needs all four conditions: d at least +3 (before 2026-12-22: +4), the lower bound of d above 0, c at most 1.4, and j at most +0.07. It also needs the planned final block and no compared case in the design set (verdict.ts:381-411).
- With this set, even a real +9 gain comes out "inconclusive" about half the time.

## 2. Facts now

### 2.1 How the set is built

- `bun run eval:local` reads a temporary copy of the app database. On the git cache it runs only read-only commands (scripts/eval/local.ts:957-991, 1060-1105).
- A case is one reviewed head of a PR: a review run with its PR, head, and merge base (local.ts:146-147, 371-414). A PR without a review run gives no case.
- A must-find is a finding that the user posted, that a Fix commit covered, or that the user's session accepted (local.ts:440-477). The user's own discard wins.
- A root line comment of another reviewer is also a must-find, with severity minor and source "other". Its thread must be resolved, or a later push must have changed its line (orphaned). It must sit at a reviewed head (local.ts:548-573). This rule gives 0 must-finds today, because almost all such comments sit at other heads.
- Must-not-raise items are the user's discards "Not a bug" and "Intended", and posted findings that the user later withdrew in their thread (local.ts:454-458, 486-489).
- Recall counts the bugs that the volume can show. At "balanced", nits do not count (scripts/eval/score.ts:28-34).
- The scope file marks some must-finds as out of scope ("simplify", "tests", "docs") or as wrong truth ("void") (score.ts:51-63, measurement.md B7).
- The PR group key is `pr<N>` (local.ts:1155). The bootstrap resamples PR groups (score.ts:1002-1009).
- The PR title and description come from the current database row at build time, not from the case head (local.ts:1142-1150).

### 2.2 Set r6 (built 2026-11-24)

| Item | Count |
|---|---|
| Cases | 41 (38 with truth, 3 clean), 9 large |
| PR groups, repositories | 25, 4 |
| Bugs | 76, all from posted findings: 16 nit, 54 minor, 6 major |
| Counted at "balanced" | 60 |
| Scope marks | 8 simplify, 1 tests, 1 docs, 2 void |
| Counted after the scope | 48, in 27 cases and 18 groups |
| Counted must-finds per group | 6, 5, 5, 5, 4, 3, 3, 3, 2, 2, 2, 2, then 1 in each of 6 groups |
| Cases with no counted must-find | 14 (3 clean, 3 large) |
| Traps, extras, own comments | 0, 9, 6 (own comments score apart as human recall) |
| Label store | 1,294 judge labels (408 judged directly, 886 copied by the reuse step), 13,283 matcher pairs |
| Direct judge "tp, introduced" findings that match no must-find | 274 (9 high, 105 medium, 160 low), in 39 cases |

- The set has no traps, so judge fp (j) is the only noise check.
- 2 of the 4 label folders of r6 hold `scope.json`. All 4 hold `pr-text.json` (see 6.3).

### 2.3 Cost

- Control run on r6: $215.34 for 82 case runs. That is $2.63 and 5.3 minutes per case run. Labels cost $6.01 (results.md, baseline r6).
- At r6 density, one repeat costs about $2.24 for each counted must-find.
- The blind-spots arm cost 1.25 times the control per case.
- One comparison on r6 (41 cases, 2 against 2 repeats, an arm at 1.25 times) costs about $500 with labels.

### 2.4 New data since r6

- A rebuild today gives 50 cases. 33 of the r6 cases keep their bytes. 4 change, because their PR text changed. 4 drop, because their commits are gone from the cache. 13 cases are new: 11 with truth and 2 clean. So a rebuild changes the set fingerprint and orphans the labels and scope marks of r6.
- The 11 new cases hold 40 counted must-finds before any scope check, in 6 new PR groups. 27 of the 40 sit in 2 of those groups. 2 of the 11 cases are large.
- In r6, the scope removed 12 of 60 must-finds (20%). At that rate, about 32 of the 40 stay.
- Truth origin: every one of the 40 new must-finds came from a run with the variants twice, git-history, stack, and submodules on. 23 also had what-else and spec-focus on. Those six variants get no fair verdict on these cases. The control recall on this truth is unverified.
- Line comments of other reviewers that are resolved or orphaned: 122. 75 are orphaned, at 40 heads in 26 PRs. 47 are resolved only. 4 of the 26 PRs are r6 groups. All anchors use the effective diff.
- Only 15 of the 122 comments have both anchor commits in the app cache.
- For root line comments at a reviewed head, the anchor `fromHash` equals the stored merge base in 130 of 139.
- The git cache holds 121 non-merge commits since 2026-09-01. 14 of them name a fix in the subject, and 1 names a revert.

## 3. Power

### 3.1 Model

- d is the mean, over the counted must-finds, of the hit rate in B minus the hit rate in A (score.ts:966-997). SE² is about V / M, where M is the number of counted must-finds.
- Calibration: V = M × SE², with SE = half-width / 1.645. The four stored arm intervals give:

| Arm interval | M | Half-width | V |
|---|---|---|---|
| Simplify+Tests, before scope | 60 | 5.55 | 0.068 |
| callers | 60 | 7.2 | 0.115 |
| Simplify+Tests, after scope | 48 | 6.75 | 0.081 |
| blind-spots | 48 | 9.1 | 0.147 |

- Derivation of V: per-run noise s² = E[p(1-p)] = r - P(both runs). r6 had 35.8% recall per run and 48.3% for the union of 2 runs. That gives P(both) = 2r - u = 0.233, and s² = 0.125.
- With no effect at 2 against 2 repeats, V = s² × (1/2 + 1/2) × DEFF. callers fits DEFF = 0.92. blind-spots adds an effect spread τ² of about 0.03.
- Pass condition with the old floor of +4, which the tables below use: d ≥ max(4, 1.645 × SE). So P(pass on d) ≈ Φ((δ - max(4, 1.645 × SE)) / SE). At δ = 4 this is at most 50%.

### 3.2 Simulation

- Method: synthetic must-finds with the mix of the miss analysis after the scope: 27% never found (p 0.02), 46% sometimes (p 0.15 to 0.85), and 27% always (p 0.95).
- Group sizes copy r6. Each set copies the r6 group vector k times. The interval uses `groupBootstrap` of score.ts:1002 (seed 2026, 2,000 samples). Each cell has 150 to 250 trials, so each rate is good to about ±6 points.
- Two effect models: "spread" (a logit shift on every must-find) and "half the groups" (the gain falls only in a random half of the groups).
- Calibration check: with no effect at r6 size, the half-width is 7.9 points. The stored values scale to 6.2 to 8.1 at 48 must-finds. A +9 gain in half the groups gives 9.2 points (blind-spots: 9.1).
- Rates are rounded to 5 points. A range covers the two effect models.

Pass rate of the d conditions, 2 control and 2 variant repeats:

| Set | Groups | Must-finds | Half-width (points) | Real +4 | Real +5 | Real +6 |
|---|---|---|---|---|---|---|
| r6 × 1 | 18 | 48 | 7.5 to 8.5 | 20% | 25% | 25 to 35% |
| r6 × 2 | 36 | 96 | 5.5 to 6 | 25 to 30% | 35 to 40% | 50% |
| r6 × 3 | 54 | 144 | 4.5 to 5 | 35 to 40% | 55 to 60% | 60% |
| r6 × 4 | 72 | 192 | 4 to 4.5 | 35 to 45% | 60% | 70 to 80% |
| r6 × 6 | 108 | 288 | 3 to 3.5 | 45 to 55% | 70% | 85% |
| r6 × 8 | 144 | 384 | 3 | 50 to 55% | not run | 85 to 90% |

Other designs and group shapes (rates for the d conditions, ±6 points):

| Design | Real +5 | Real +6 |
|---|---|---|
| Stored control of 4 repeats, arm of 2 repeats, r6 × 3 | 55 to 65% | 70 to 80% |
| The same, r6 × 4 | 65 to 75% | 75 to 80% |
| 1 against 1 repeat, r6 × 4 | not run | 45 to 50% |
| 1 against 1 repeat, r6 × 8 (same run cost as 2 against 2 on r6 × 4) | not run | 65 to 70% |
| Dense groups (30 groups, 200 must-finds, sizes like the new cases), 2 against 2 | not run | 70 to 75% |
| Sparse groups (128 groups, 192 must-finds, 1 or 2 each), 2 against 2 | not run | 75 to 80% |
| Mixed (66 groups, 172 must-finds), 2 against 2 | not run | 60 to 75% |
| Mixed, stored control of 4, arm of 2 | not run | 75 to 85% |

- Size needed, d conditions only: a real +6 at about 75% needs about 190 must-finds at 2 against 2, or about 150 with a stored control of 4 repeats. A real +5 at 70% needs about 290 must-finds. A real +4 never passes more than half the time.
- More must-finds matter more than the group shape. When the gain is concentrated in some groups, dense groups widen the interval by about 10%.
- When run cost is equal, 2 repeats on half the truth give at least as much power as 1 repeat on double the truth. Truth is the scarce resource, so keep 2 arm repeats.

### 3.3 The other pass conditions

- j is the per-case judge fp delta, bootstrapped by groups (verdict.ts:304-317). Its precision grows with cases, not must-finds. A pass needs the point value of j at +0.07 or less.
- Scaled from the blind-spots j half-width (0.112 at 41 cases), P(j condition):

| Cases | Real j = 0.00 | Real j = 0.04 |
|---|---|---|
| 41 | 85% | 67% |
| 65 | 90% | 71% |
| 100 | 95% | 75% |
| 150 | 97% | 80% |

- c needs the point value at 1.4 or less (verdict.ts:405). Only a costly variant fails it.
- Combined example: about 150 holdout must-finds in about 75 cases, 2 against 2, a real +6, and j +0.02. The chance is about 0.60 × 0.85, about 50%. With the stored control of 4 repeats, it is about 0.75 × 0.85, about 65%.
- Holdout: a variant whose rules come from the 41 cases may pass only on new cases (`--design`, verdict.ts:400-407; `out:<result.json>` subsets, scripts/eval/measure.ts:26, 84). So all the sizes above are holdout sizes.

## 4. Sources of new cases

| Rank | Source | How a must-find is made | Check | Yield | Truth quality | Privacy | Build cost | User work |
|---|---|---|---|---|---|---|---|---|
| 1 | New reviews in the app (posted findings, Fix commits, session accepts) | As now (local.ts:440-477) | User scope triage into the scope file | 40 now (about 32 after triage), then about 40 to 70 a month (unverified) | High: the user posted them. Bias: the truth comes from the app finder with six variants on | Local set, as now | `--freeze` (WP-GS2) | About 1 minute per must-find (unverified) |
| 2 | Orphaned line comments of other reviewers at a head without a review run | A case at the anchor head. Base = `git merge-base fromHash toHash`. Minor, source "other" | User triage: "void" for a question, nit, or style point. Orphaned only: the line changed later | Up to 75 comments at 40 heads, 22 new groups. About 45 to 60 after triage (unverified) | Medium to high. The truth does not come from the app finder | Local set, names replaced as now | WP-GS3, plus a mirror cache that the user makes | About 2 minutes per comment (unverified), and 15 to 30 minutes for the mirror once |
| 3 | User-confirmed judge "tp" extras (pooled truth) | The user keeps a judge-tp finding as a must-find | The user reads each one. The judge agrees about 71% (results.md, r6) | 114 medium or high on r6 | Medium. Bias toward the finder that raised it | Local | Medium (a side file and a matcher step) | About 1 to 2 minutes per finding |
| 4 | The user's own resolved or orphaned comments | Already "human" items, scored apart | none | About 13 more | High | Local | Changes r6 truth | Low |
| 5 | Public benchmarks with real PRs | Converter to case.json | The benchmark's own check | Hundreds | Mixed. The domain differs. The PRs can be in the model's training data | Public | High: converter, public fetch, a separate verdict | Low |
| 6 | Fixes after merge traced back to a PR (SZZ-style) | Blame of the fix lines back to a PR head | Manual | 5 or fewer: the cache holds 14 fix commits since September | Low to medium | Local | High | High |
| 7 | Seeded set | Seeds | Line match | none for recall | Ceiling at 90.9% (SG-A) | Local | none | none |

- Source 3 is ranked low because r6 is the dev set (6.2). Pooled truth on r6 cannot support a holdout pass. On new cases, pooled truth needs control runs that the comparison does not use. Otherwise the control rate on the pooled items is inflated.
- Source 5 facts come from search snippets only and are unverified: AACR-Bench (200 PRs, 10 languages, Apache-2.0), SWR-Bench (1,000 PRs, MIT, truth from human-checked change points), CR-Bench-Verified (Python, SWE-bench defects), and a C and C++ set (MIT). A gain there predicts the gain on the user's PRs only in part.
- More repositories: the app has review runs in few repositories. New repositories come only through source 1 or source 2.

## 5. Cheaper measurement designs

| Design | Cost effect | Power effect | Validity cost |
|---|---|---|---|
| 1 repeat per arm | Half the run cost | Needs about twice the truth for the same power | More noise in j. No bias |
| Stored control, reused across arms | Per arm: the arm repeats only | 4 stored control repeats raise the +6 rate by about 5 to 10 points | Drift between control and arm is not balanced by the block order. Rules: same model, effort, profile revision, and prompt version (`pool` refuses a mismatch, verdict.ts:86-91). Same CLI version (a warning now, WP-GS1). Same truth on common cases (verdict.ts:338). |
| Rolling control: 1 fresh control repeat with each arm, pooled with the stored repeats | 1 control repeat per arm instead of 2 | The control repeats grow over time | Run an A/A check: the fresh repeat against the stored repeats (`eval:measure -- verdict <stored> <fresh> --class arms`). If the interval leaves 0 or d is beyond ±4 points, drop the stored repeats. |
| Sequential pass (2 looks, a stricter bound at look 1) | Saves one block for large gains | Small loss at the final look | Changes B3 ("a pass is never declared early"). Not proposed now |
| Drop cases with no counted must-find from the arms | About 1/3 less run cost on r6 | none for d | j and c lose cases: the j half-width grows by about 1.2 times on r6. New cases mostly have truth, so the saving is small there |
| Denser truth per case (pooled truth) | No run cost | More must-finds per group | See source 3. Needs a pool from runs outside the comparison |
| Repeats by size (1 repeat for large cases, 2 for small) | Saves about 25% | Small loss | `pairedDelta` takes the hit rate per case, so this has no bias. `measure.ts` has no option for it. Not proposed now |

## 6. Recommendation

### 6.1 Target

- First paid check: at least 150 counted holdout must-finds in at least 45 PR groups.
- Plan target: about 190 counted holdout must-finds in about 60 to 70 groups. Then use a stored control of 3 to 4 repeats, through the rolling control.
- A real +4 is out of reach under the old floor of +4. The chance under the floor of +3 is not simulated. A real +6 has about a 70 to 80% chance on the d conditions. Multiply that by the j condition.

### 6.2 Holdout and freeze rule (needs the user, Q2)

- r6 and its 25 PR groups are the dev set. Each later case of an r6 group is also dev.
- Every case of a new group is holdout.
- Miss analyses, probes, and per-case reads use dev cases only.
- A per-case read of a holdout case moves its group to dev for good.
- Aggregate-only reads of holdout results are allowed.
- A variant whose rules change after a holdout verdict needs new holdout groups for a pass.

### 6.3 Pipeline changes and the keys they orphan

What a change orphans:

1. Set fingerprint: the hash of each case.json (scripts/eval/cases.ts:230-234, local.ts:1210). A new case, a dropped case, or a changed case changes it. A rebuild today changes it.
2. Result fingerprint: the cases that ran (scripts/eval/run.ts:1081, score.ts:246-247). This is the label folder key (scripts/eval/label.ts:203-205). Each subset run gets its own key, and the key changes at each growth step.
3. `scope.json` and `pr-text.json` sit under that key (label.ts:285-333). A mark under the wrong key gives no error. The header then shows scope "none" (score.ts:76-77). Today only 2 of the 4 r6 label folders hold `scope.json`, so the 10-case and 5-case subset results scored without the scope.
4. `LOCAL_RULES` is written into every case.json (cases.ts:175, local.ts:1169). Raising it changes every case. An added source must not raise it.
5. eval:rescore refuses a result whose cases changed (scripts/eval/rescore.ts:101-116). So never build into an existing set folder.
6. eval:compare refuses another fingerprint (scripts/eval/compare.ts:428-429). The verdict pairs by case and checks the truth of common cases (verdict.ts:338, compare.ts:421-427).
7. A resume refuses another fingerprint (run.ts:369). `plan.json` holds the hash of the control cases (measure.ts:180-219).
8. These stay stable: case IDs (local.ts:315), gold keys `bug:item-<id>` and `bug:comment-<id>`, the item hash (label.ts:159-169), and the matcher and judge hashes (label.ts:153-154, 170).

Changes:

- Store-level marks (WP-GS1): `loadScope` and `loadPrText` also read `labels/scope.json` and `labels/pr-text.json` at the root of the label store. The entries are keyed by case ID. A folder entry wins over a root entry. Every run key then gets the same marks. The user writes triage marks only in the root file.
- `--freeze <old set folder>` (WP-GS2): the builder copies the old case folders and their bundles byte for byte. It writes only new case IDs, and gives new bundles names that cannot clash. It copies the old manifest-key label folder and the root mark files into the new store. It never writes to the old folder.
- Comment heads (WP-GS3): an orphaned root line comment of another reviewer, at a head without a review run, becomes a case. Build these only with `--freeze`. Carry moves comment items to later heads as extras (rule 6), and that would change r6 cases in a plain rebuild.
- Mirror cache (user step, documented in WP-GS3): the user clones bare mirrors into a folder with the layout `<project>/<repo>.git`, and lists the app cache objects in `objects/info/alternates`. Then the user passes that folder as `--cache`. The builder still only reads.

### 6.4 Manual work (unverified estimates)

- Stage 0: scope triage of about 40 new must-finds, about 40 minutes.
- Stage 1: mirror setup, 15 to 30 minutes once. Triage of up to 75 comments, about 2.5 hours.
- Each month: one `--freeze` build, about 10 minutes, plus about 1 minute per new must-find.

### 6.5 Work packages (one implementer at a time, in this order)

| WP | Tier | Files | Behavior change | Tests (fake data only) and control mutation | Main risk |
|---|---|---|---|---|---|
| GS1 (built 2026-12-10) | implementer | scripts/eval/label.ts, scripts/eval/verdict.ts, tests/eval/label.test.ts, tests/eval/verdict.test.ts, docs/plans/review-v2/measurement.md | (a) Root-level `scope.json` and `pr-text.json` merge with the folder files, and the folder file wins. The scope hash covers the merged marks. (b) `pool` keeps the CLI versions of all files, because today it drops `resumes` (verdict.ts:128). `estimate` warns when the arms ran different CLI versions. (c) `reportText` prints V = M × SE² and the CLI versions of each arm. (d) measurement.md gets B8: the holdout rule and the rolling-control rules, after the user's answers. It also fixes the stale `pairedDelta` reference in its Invariants (now score.ts:966-997). | A subset result gets the root marks. A folder mark wins. Pooled files with two CLI versions give the warning. Mutation: read only the folder file, and the subset test turns red. | A changed scope hash on old results. No verdict changes, because only the 31-case folder holds the same marks. |
| GS2 (built 2026-12-10) | implementer-xhigh | scripts/eval/local.ts, tests/eval/local.test.ts, docs/eval/local.md | `--freeze <old set>` as in 6.3. MANIFEST `frozen` gives counts: copied cases, copied bundles, and old IDs with newer decisions. `--clean N` keeps the old clean cases and adds new ones only up to N. The build refuses an `--out` that is the old folder or lies inside it. As built: `rereview/` follows the same copy rule, and `frozen` also counts its copies. `newer` compares the own decisions of a head, without carried items. The build also refuses an `--out` that holds the old folder, and an old folder whose cases do not give its MANIFEST fingerprint. Each label folder of the old store keeps its key in the new store, so a stored result of old cases finds its labels. A build without `--freeze` refuses an `--out` that holds a frozen set. | Old case.json bytes are the same after the build. A new decision on an old head leaves the copy unchanged and counts in `newer`. An old case whose commits left the cache still runs from its copied bundle. The label folder appears under the new key, and the old folder stays unchanged. Mutation: write the rebuilt case.json for an old ID, and the bytes test turns red. | Bundle name clash. A label carry under the wrong key. |
| GS3 (built 2026-12-10) | implementer-xhigh (after GS2, same files, never in parallel) | scripts/eval/local.ts, tests/eval/local.test.ts, docs/eval/local.md. As built, also scripts/eval/cases.ts, pr-text.ts, and verdict.ts with their tests, and measurement.md B9 | The comment SQL adds `created_at`. Rule: another reviewer's comment (not the PR author, not the user), orphaned, effective anchor, 40-character hex commits, no review run at that head. It gives a draft at (PR, `toHash`, `git merge-base fromHash toHash`). The thread cutoff is the earliest creation time of its comments. No note. The existing reviewed-head rule stays, so old case bytes do not change. MANIFEST gives counts of comment heads, cases, and must-finds. As built: "no review run" means no finished review run at the head, with or without a merge base. An old-side comment counts only when `fromHash` is the merge base. The comments of one head with one base make one case. A comment on the lines of another adds none. Carry puts a comment head after each run that started before its cutoff. A `--freeze` build makes each comment head whose commits are in `--cache`, also with the app cache. MANIFEST `commentHeads` also counts `missingCommits`, `noMergeBase`, and `otherBase`. MANIFEST `frozen.ids` lists the copied cases. On a frozen set, `eval:pr-text` marks only the other cases. It writes only the root file `labels/pr-text.json`. Each bug of a new case has `origin`: the variants of the run that found it, or `"comment"` (experimental-switches.md Q3 A). The verdict leaves out a must-find whose origin names a variant that only one arm runs (measurement.md B9). | An orphaned comment gives a case with one minor "other" bug. A resolved-only, PR-author, or own comment gives none. The thread cutoff holds. The natural bytes test still passes (local.test.ts:1561). Mutation: accept a resolved-only comment, and its test turns red. As built: the tests build through a mirror cache with alternates. They also cover the carry order, the merge base of a side commit, and the origin of a carried finding. They cover an old case without `origin`, a frozen set in `eval:pr-text`, and the origin rule of the verdict. | Commits missing from the mirror for squash-merged PRs (unverified). PR text from the final head (the `eval:pr-text` side file marks it). Closed: `eval:pr-text` gave a copied case a mark from `createdAt` of the new MANIFEST.json. It also wrote over the `pr-text.json` of each copied label folder. |

### 6.6 Stages

| Stage | Cost | Steps | Exit |
|---|---|---|---|
| 0 | $0 | GS1, GS2. Build set r7 = r6 frozen plus the new cases. Build it with the builder of GS3, so each new must-find has its `origin`. Triage the new must-finds into the root scope file. Run `eval:pr-text`. | The counts print holdout must-finds and groups |
| 1 | $0 | GS3. The user makes the mirror cache. Build r8 = r7 frozen plus the comment heads. Triage the comments. | The missing-commits count gives the real yield of source 2 |
| 2 | $0 | Each month: a `--freeze` build and triage | At least 150 holdout must-finds in at least 45 groups |
| 3 | about $900 to $1,200 and labels | `eval:measure`, 2 blocks, on `out:<an r6 result>` with `--design <an r6 result>`: the control, blind-spots, and show-unsure (a free rescore of the control) | B3 verdicts. V and j calibrated again from the report line of GS1 |
| 4 | about $650 to $875 for each arm | Rolling control: 1 fresh control repeat, the A/A check, and 2 arm repeats | Verdicts. The control repeats grow |

- The stage 3 cost assumes about 75 cases at $2.63 per control run and 1.25 times that for the arm. The upper end allows 1.3 times for larger PRs. 2 of the 11 new cases are large.
- As built (GS3): a `--freeze` build has no switch for the comment heads. With the app cache as `--cache`, r7 already gets the comment heads whose commits the app cache holds. A head that r7 holds keeps its copy in r8, also when the mirror then gives more comments for it. To avoid that, make the mirror first and build r7 with `--cache <mirror>`. Stages 0 and 1 are then one build.
- Stage 3 with the origin rule (measurement.md B9): the target of 150 must-finds is a count for each variant. A must-find from a run with the variant does not count for it.
- Triage and the stage exit: docs/plans/review-v2/grow-set-build.md. `bun run eval:triage -- status` prints the stage-exit count: the counted holdout must-finds and PR groups.

## 7. Invariants

- `pairedDelta` counts a must-find only when both arms count it, and bootstraps over PR groups (score.ts:966-997, 1002-1009). So different scopes in two arms stay paired.
- The verdict pairs by case ID and refuses only a different truth on common cases (verdict.ts:337-344, compare.ts:421-427). So a stored control on r6 pairs with an arm on r7 for the common cases.
- Each pooled item keeps the labels of its own file (verdict.ts:94-128).
- The judge prompt reads the code, the PR text, and the task text. It never reads the gold (label.ts:84-109, 113). So a judge label stays valid when other gold changes.
- A pass needs the point value of d at +3 or more (before 2026-12-22: +4), the lower bound above 0, the point value of c at 1.4 or less, the point value of j within its limit, the planned final block, and no design case (verdict.ts:381-411).
- `origin` is in the case.json of new builds only, and `LOCAL_RULES` stays 6. `ownTruth` (scripts/eval/local.ts) leaves `origin` out, so an old copy without it is no newer decision. A must-find without `origin` counts for every arm (scripts/eval/verdict.ts `fair`).
- The builder writes only into `--out`. It never changes a file in `labels/`. With `--freeze` (WP-GS2), it adds the label folders and the root mark files of the old set there. It adds each one only when the new store has none (scripts/eval/local.ts, `KEPT_NAMES` and `build`).

## 8. Questions for the user

| ID | Question | Options | Recommended |
|---|---|---|---|
| Q1 | Under B3, a real +4 passes at most half the time at any size. Which gain do we size for? | (A) Keep B3 and size for a real +6 at about 75%. (B) Keep B3 and size for +5 at 70% (about 290 must-finds). (C) Change B3: without the point condition, +4 at 80% still needs about 425 must-finds. | A |
| Q2 | The holdout rule of 6.2? | (A) r6 groups are dev, new groups are holdout, and a per-case read moves a group to dev. (B) A fixed 1/3 of the new groups is dev, chosen by group hash. (C) No rule. | A |
| Q3 | Comment heads (source 2)? | (A) Yes: orphaned comments only, the user's triage with "void" marks, and a mirror cache that the user makes. (B) Yes, without triage. (C) No. | A |
| Q4 | The first paid check? | (A) At 150 holdout must-finds in 45 or more groups: 2 blocks with control, blind-spots, and show-unsure, about $900 to $1,200, then the rolling control. (B) The same at 190 must-finds. (C) A pipeline smoke now on the 11 new cases, about $150 to $250. | A |

Answers (the user, 2026-12-10): Q1 A, Q2 A, Q3 A, Q4 A. The free packages GS1, GS2, and GS3 start after wave WLR (linked-repos.md), one implementer at a time.

## 9. Unverified

- The rate of new must-finds per month, and the triage minutes.
- How many comment-head commits a mirror recovers (squash merges, and PR refs after a merge).
- The share of comments that survive triage.
- The run cost of the new cases.
- The control recall on truth from runs with six variants on.
- The public benchmark facts (search snippets only).
- That a real gain spreads as one of the two simulated models.
