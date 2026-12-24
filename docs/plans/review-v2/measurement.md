# Measurement system for review variants: plan (2026-12-01)

Status: plan by the Fable planner, 2026-12-01. Build approved by the user on 2026-12-01 (tools only). The paid runs of wave 1 ran, and their verdicts were recorded from 2026-12-04 (docs/eval/results.md). This plan replaces docs/plans/review-v2/remeasure.md, which was never approved.

All paths are relative to the repository root.

## A. Why so many "not measured"

Of the 8 Experimental switches, 3 help texts are stale, 3 variants were never measured, and 2 texts are right.

- Stale: second-look (pilot 2026-11-28: +5.4 points, 2.2x cost), verify-scope (replay 10 x 2: 0.0 points, same cost), spec-focus (pilot: +1.8 points, 1.29x cost).
- Never measured: handoff needs large PRs, and its run never started. architecture has no design-problem truth (1 seed, found 3 of 3). obligations waits for a replay planned on 2026-11-21.
- Right: lenses3 and what-else. The what-else "about 10% more usage" is the turn-2 find cost only; the pooled run cost was 1.41x.

Root causes:
1. The status text is hand-written. Commit e04eca3 recorded the pilots in docs only, and tests/ui/profiles.test.ts:509-510 pins "Not measured.".
2. Each pilot is 10 cases x 1 repeat. Its 90% half-width is 10 to 16 points against a +4 rule, so most "FAIL" labels mean "inconclusive".
3. remeasure.md was never approved, so the handoff and obligations runs never started.

## B. Design

### B1. One estimator per mechanism

The class comes from code, not from a per-variant choice.

| Class | Variants | Estimator | Noise removed |
|---|---|---|---|
| replay | obligations, verify-scope (`VERIFY_ONLY`, run.ts:308) | `--replay-find` on the control recording, paired with the control | all finder noise |
| rescore | show-unsure | `eval:rescore --show-unsure --out`, then `eval:label` on that file | all run noise |
| add-on | what-else, second-look, twice-small, twice | within-run: a must-find that is shown and that no pass-1 item raised | pass-1 noise |
| arms | handoff, architecture, spec-focus, line-history, stack, submodules (removed: lenses3, style55, git-history) | `pairedDelta` of control and variant | none |

- Add-on cost is the pass-2 find cost plus the paired check-phase delta, over the control cost.
- When a run records no pass-2 cost, the add-on c is the whole-run ratio (decided 2026-12-02). twice and twice-small never record it, and older files lack it.
- Other cost is the geometric mean of per-case paired ratios, with the PR-group bootstrap (`BOOTSTRAP`, score.ts:905).
- Judge fp gets the same bootstrap on its per-case deltas.

### B2. Protocol

- One command runs a wave in blocks. One block is one repeat of the control, then one repeat of each arm.
- Even blocks run in reverse order.
- Each arm extends its own result file with `run.ts main --resume --repeat b`. Runs go one at a time.
- A dedicated worktree pins the code. The command refuses a block when the commit or dirty state differs from block 1.
- All arms get the same `--model <id>` and `--effort medium`.
- The environment is `REVIEW_LOOP_EVAL_LOCAL=<frozen set folder>` and `CLAUDE_CONFIG_DIR=<run account folder>`. The result records only authMethod and the CLI version.
- Case subsets come from a stored result file: `in:<result.json>`, `out:<result.json>` (holdout), `large` (case field), or `all`. No case ID goes into the repo.
- `out:` leaves out what `--design` with the same file reads as the design set: each PR group with a case of the file or a case of split dev (B8). `all`, `large`, and `in:` keep the dev cases, so with `--design` such an arm cannot pass when it holds one.
- The estimators pair by case ID in memory, so labels keep working and no fingerprint cut is needed.
- The command writes `plan.json` (cases hash, blocks, rule, commit, model) before block 1. New runs never pool with other files in the results folder.
- `--control <c.json>[,<more.json>]` compares the arms with stored control runs, and no new control run starts (bug-set.md WP-BS4). plan.json keeps the hash of the files.
- A stored control must have the same set, prompt version, profile, model, effort, and CLI version. The command names the first one that differs and stops before any run.
- The files that a review run executes must also be the same: the imports of run.ts and `bun.lock`. A change of a tool that only reads results does not count.
- `--control-range "<reason>"` lets a control count when those files differ. Give the reason why the control prompt and the control path did not change. The output and plan.json keep it.
- A stored control must be finished, and it covers all cases of each arm. A replay or rescore arm uses the first file only. Goal cheaper refuses a stored control (C1).
- `--control <c.json> --extend` runs no arm. Each block adds one control run on each case with a counted must-find, in a new result file. The old file does not change.
- Control and arm can have unequal runs, also per case, for example 6 and 2. d uses the hit rate of each must-find, and c and j use the mean of each case. So a case with more runs has no more weight.
- `--optional <n>` says that arm n is an optional switch (B3). plan.json keeps it, and a later block refuses a change of it.
- `plan.json` keeps the goal of each arm: gain (default), cheaper, target, or trade-off (`--goal <n>=<goal>`, C0.1). A later block refuses a change of it. A plan.json without the field reads as gain.
- A swap arm is `@<subset>`: the shipped profile without a variant. Its model, effort, or advisor swaps use run.ts flags (`--swap <n>=<flag>:<value>`, goal gain or cheaper). plan.json keeps them, and its runs apply them (C2).
- A swap arm with only verifier swaps, or with no swap, replays the finder calls of the control. run.ts `finderChange` shows that the verifier model and effort reach only the verify call.
- At most 2 swap arms per phase (main, reviewer, verify) on one control. With 2, their final verdicts read the 95% interval (C2).
- A target arm declares its case slice with `--slice <n>=<slice>`: large, small, task, no-task, or clean (case fields of score.ts slices). plan.json keeps it.
- `--v-from <stored control.json>`: before block 1, the A/A of its repeats 1 and 2 gives V. A gain arm of class arms does not start when z × SE_B is above 6 points (C5). SE_B = sqrt(V / (B × M)) (grow-set.md 3.1). Without the flag, a note says that the check is skipped.
- The final block runs each failed run once more. A run that fails again leaves its case out of the verdict (C0.3).
- Before the control runs again, a replay arm drops its runs whose control run is not kept. They replay the new finder calls (A12).
- `--resume` compares the model that the saved runs ran, not the requested `--model` string. A new run of another model stops the resume with exit 2 (A4).

### B3. Verdict

d is the recall delta, c the cost ratio, j the judge fp delta, each with a 90% interval.

| State | Condition |
|---|---|
| fail-cost | lower bound of c above 1.4; never for an optional switch |
| fail-fp | lower bound of j above 0.07 (replay: 0.05) |
| harm | upper bound of d below 0 |
| no-gain | upper bound of d below +3 |
| pass | at the planned final block, on cases outside the 10-case subset: d at least +3, lower bound above 0, c at most 1.4 (no limit for an optional switch), j within its limit, and the mined rule |
| equal-cheaper | goal cheaper, at the final block: lower bound of d above −4, upper bound of c below 1.00, j at most L, lower bound of j at most 0 (C1) |
| target | goal target, at the final block: on the slice, d at least +3 with a lower bound above 0; off the slice, lower bound of d above −4, c at most 1.4, j at most L (C3) |
| trade-off | goal trade-off, at the final block: d at least +3, lower bound above 0, c at most 1.4, j above L; the text gives ρ (C4) |
| inconclusive | all other results; the text gives d, its interval, and c |
| not-measured | with a reason |

Stops after a block apply only to the four fail states and to the futility rule. A pass, equal-cheaper, target, or trade-off is never declared early, and block counts are fixed.

Pass rule (user decision 2026-12-22, bug-set.md section 4, WP-BS3):

- The gain floor is +3 points, before +4. It applies to pass, target, trade-off, no-gain, and the futility T of gain.
- The −4 margins of equal-cheaper, target off the slice, and the futility T of cheaper are loss limits. They do not follow the floor, and they stay.
- The 6 points of `--v-from` (C5) and the ±4 points of the A/A check (B8) stay too. Each is a limit of its own.
- An optional switch has no cost limit. Its report gives c beside d. The caller states it with `--optional`. Without the statement, the arm is a change of the default, and the limit of 1.4 applies.
- Mined rule: it applies when the compared cases include counted must-finds of the source "mined". Then d of the mined bugs must be at least 0, and d must stay above 0 without each one mined repository.
- The repository comes from the case ID of a mined case. A mined case without it blocks a pass.
- Two arms with the same setup (A/A) never give a pass or a trade-off.
- The report gives the provable gain: 2.49 × SE, the gain that a wave of this size shows with 80% power.
- A state in `src/shared/verdicts.json` does not change until `record` writes it again.
- `record <wave folder>` decides by the floor in `plan.json` (`rule.gain`). A plan.json without it reads as +4. So a wave that ran under the +4 floor keeps its state.

Goals (user decision 2026-12-18, research/eval-suite-code-review-2026-12-18.md C1 to C5, WP-M5). L is the j limit: 0.05 for a replay, else 0.07.

- Gain is the default. A plan.json or a call without a goal reads as gain, and the stored pairs keep their states.
- Cheaper needs a swap arm and a control of the same wave. The verdict CLI refuses it on stored files. It has no no-gain. fail-cost reads c above 1.00.
- A swap arm differs from its control only in its declared swaps. A variant or another profile field refuses. The declared swaps give no warning.
- A swap arm needs no design set for a pass or equal-cheaper (C2). Harm or no-gain of a swap on r6 stops the paid run.
- Target: d reads the cases on the slice, and c and j read the cases off it. The C0 group count reads the slice. Harm also reads d off the slice.
- Target does not build the probe form of C3. A wave records no probe targets.
- Trade-off keeps all four stops, fail-fp too. With j at most L, the text says that the gain goal fits. ρ = (j × cases) / (d × M).
- Target and trade-off need a variant. They keep the design rule of a pass.
- Futility (C5): before the final block, goals gain and cheaper stop as inconclusive with the mark "stopped for futility at block b".
- The stop holds when d < T − 1.2816 × SE_b × sqrt(b × (B − b)) / B. SE_b is the width of d over 2z at its level.
- SE_B = SE_b × sqrt(b / B). T is max(+3, z × SE_B) for gain and −4 + z × SE_B for cheaper, with z of the final level.
- With a stored control of n runs per must-find (harmonic mean), only the arm gets new runs. SE_b then falls with sqrt(1/n + 1/b), and only the arm part of the spread is open.
- A zero-width range of d never stops for futility, as for no-gain. An open C0 count never stops it either.
- record stores the goal, the slice, the futility block, and the level of a stop before the final block. It does not record a swap arm.

Interval level (A13, C5): before the final block, d, c, and j use the 95% interval, so a stop needs more evidence. The final block uses the 90% interval. The report names the level.

The design set (`--design`) counts by PR group: a compared case in a PR group of a design case counts as a design case.

Deviation (user, 2026-12-04): a zero-width range never gives no-gain. The rule changed after a wave result was seen: an add-on arm with 0 credits in one repeat got a 0-to-0 range and stopped. The bootstrap unit is the case group, so the range showed no spread, not a small gain.

Preconditions (user decision 2026-12-18, research/eval-suite-code-review-2026-12-18.md C0 and WP-M1):

- A decisive state needs at least 17 PR groups in the bootstrap (`MIN_GROUPS` in verdict.ts). With fewer groups, the state is inconclusive.
- A failed or usage-limit run leaves the pair. d, c, and j drop each case with such a run on either arm. The report gives the count, and the state is inconclusive.
- A shown item without a judge label blocks a decisive state.
- Any warning in the report blocks a pass.
- A pass needs a design set (`--design`, B8) or a written waiver (`--no-design-waiver "<reason>"`). The report prints the waiver.
- The verdict refuses two arms with different base prompt versions, for example 2.10 and 2.9. The variant part can differ.
- `<file>.json#k` keeps only repeat k of a stored file. Two repeats of one file give a free A/A pair.

### B4. Repo items

- `bun run eval:measure -- --arms what-else@out:<p10.json>,handoff@large --blocks 2 --model <id> --results <folder> --real` runs the wave. Without `--real` it prints the plan and the open label work.
- `eval:measure -- --control <c.json> --extend --blocks 4 --results <folder> --real` adds 4 control runs on the cases with a counted must-find.
- `eval:measure -- --control <c.json>,<more.json> --arms <variant>@out:<d.json> --design <d.json> --optional 1 --blocks 4 --results <folder> --real` runs an optional arm against the stored control.
- `eval:measure -- verdict <control.json> <variant.json>...` gives an offline verdict from stored files, with pooled repeats.
- `eval:measure -- record <results folder>` runs offline. It updates `src/shared/verdicts.json`, appends an aggregate section to `docs/eval/results.md`, and rewrites a generated block in `review-ledger.md`.
- `record` needs the `--control` files of a wave with a stored control, and checks their hash against plan.json. `--optional` is for stored files only, because plan.json holds it for a wave.
- A paid run writes only to its results folder.

### B5. Gaps and labels

- run.ts copies `summary.runs`, `secondLook`, `whatElse`, `twiceSmall`, and `unreadFiles` into each run.
- `whatElse` and `secondLook` get `costUsd`.
- eval:label stops at the first usage limit with exit 3. Its store already saves each answer, so a rerun resumes.

### B6. Help texts

- `src/shared/verdicts.json` has one entry per `VARIANTS` name. `verdictText()` builds the status and usage sentence.
- `EXPERIMENTAL` help is the description plus that sentence.
- Tests fail on a missing entry, a hand-written status, a "pass" inside the fold, a sentence over 20 words, or a ledger block that differs.
- A removed variant loses its entry and its ledger line in the same commit. lenses3, second-look, and verify-scope went on 2026-12-11 (experimental-switches.md ES1 to ES3). Their names stay as plain strings in `ADD_ON` and `VERIFY_ONLY`, so stored results keep their class.

### B7. Must-find scope (user decision 2026-12-05, "Clean truth, measure later")

- Some must-finds need a check module that the default profile does not run. Simplification truth needs "simplify", and a missing test needs "tests". The default review cannot raise them, so they lowered default recall.
- Scope file: `labels/<set key>/scope.json` in the private label store (`REVIEW_LOOP_EVAL_LOCAL`). It maps the gold key of a bug to its module: `{ "format": 1, "cases": { "<case>": { "bug:<id>": "simplify" } } }`. It never goes into the repo.
- The file stays out of `case.json`. A truth edit changes the set fingerprint, orphans all labels, and makes rescore refuse the result. The label folder has the same key as the labels, so a new set build cannot reuse an old scope by accident.
- Scoring: `applyScope` (score.ts) marks a listed bug when `profile.modules` of the result lacks its module. catalog.ts adds a check section only for a module of `profile.modules`. `mustFind` drops a marked bug. The bug stays gold, so a finding on it is no noise.
- Each eval tool that loads the labels calls `scoped` (label.ts): compare, verdict, measure, record, rescore, union, w1, and the label summary. The result header shows `must-find scope <hash> (N out of scope)`. The verdict report prints the hash for each arm. `rescore --out` writes the hash into the file.
- Paired compare: `pairedDelta` and the add-on estimator count only the must-finds that both arms count. So a scoped must-find counts only when both arms ran its module. An arm with "simplify" on gains no must-find that its control never had.
- The truth check (`truth`) and the fixture label key leave the mark out, so two arms with other modules still pair.
- No scope file: no mark, and every result scores as before.
- First scope (2026-12-07): 9 counted must-finds, 8 for "simplify" and 1 for "tests". Wave-1 control recall goes from 40.8% to 48.0%. No wave-1 verdict changes.
- Void truth (2026-12-08): the scope value `"void"` (score.ts `VOID_TRUTH`) marks a wrong truth. The bug never counts as a must-find, whatever the modules of the run. It stays gold, so a finding on it is no noise. The value is no module ID, and a test checks this.
- The scope hash covers the void marks. The header shows `must-find scope <hash> (N out of scope, M void)`. The verdict report shows the same counts for each arm.
- PR text side file: `pr-text.json` in the label folder lists each case whose PR text belongs to another head (docs/eval/local.md, eval:pr-text). The header and the verdict report print `PR text from another head: N cases`. It changes no score.
- Second scope (2026-12-08): 2 void marks and 1 "docs" mark. The counted must-finds go from 51 to 48. Wave-1 control recall goes from 48.0% to 51.0%. No wave-1 verdict changes.
- Store-level marks (docs/eval/grow-set.md 6.3, WP-GS1): `labels/scope.json` and `labels/pr-text.json` at the root of the label store add marks for every set key. The entries are keyed by case ID. A folder entry replaces the root entry of its case. The scope hash is the SHA-256 of the merged marks of the cases of the result, so a hash from before WP-GS1 changes. Write new triage marks only in the root file.

### B8. Holdout and rolling control (user decision 2026-12-10, docs/eval/grow-set.md Q2 A)

- Dev set: set r6 and its 25 PR groups. Each later case of an r6 group is also dev.
- Holdout: every case of a new PR group.
- Miss analyses, probes, and per-case reads use dev cases only.
- A per-case read of a holdout case moves its group to dev for good.
- Aggregate-only reads of holdout results are allowed.
- A variant whose rules change after a holdout verdict needs new holdout groups for a pass.
- A variant built from the dev cases passes only on holdout cases. Give a dev result as `--design` (B3).
- `--design` compares PR groups: each compared case in a PR group of the design file is dev. A wave still compares case IDs until WP-M4 (research/eval-suite-code-review-2026-12-18.md).
- Without `--design`, a pass needs a written `--no-design-waiver` reason (B3).
- Stored control: reuse it across arms only with the same model, effort, profile revision, and prompt version. `pool` refuses a mismatch. The truth of the common cases must be the same.
- The CLI version must be the same too. The verdict report prints the CLI versions of each arm and warns when the compared runs ran more than one version.
- `eval:measure -- --control` checks these conditions before a wave (B2).
- Rolling control (grow-set.md 6.1 and stage 4): with each arm, run 1 fresh control repeat and 2 arm repeats. Pool the fresh repeat with the stored control repeats.
- A/A check before each pool: `bun run eval:measure -- verdict <stored> <fresh> --class arms`. If the 90% interval of d leaves 0, or d is beyond ±4 points, drop the stored repeats.
- First paid check (grow-set.md 6.1, Q4 A): at least 150 counted holdout must-finds in at least 45 PR groups. After it, use a stored control of 3 to 4 repeats.
- The verdict report prints V = M × SE² as information. SE is the half-width of the 90% interval of d divided by 1.645. Use V to calibrate the power figures of grow-set.md section 3 again.

### B9. Truth origin (user decision 2026-12-10, experimental-switches.md Q3 A)

- A must-find that a review run with variant X found gives X no fair verdict. The finder with X already showed it (grow-set.md 2.4).
- Origin mark: each bug of a new local case has `origin` in case.json (cases.ts `evalBug`, local.ts). It holds the variants of the review run that found the finding, from `review_run.prompt_version`. A finding that a re-review carried has the variants of its first run. A comment of a reviewer has `"comment"`.
- Rule: `estimate` (verdict.ts) takes the variants that only one arm runs. A must-find whose origin names one of them leaves d on both arms. So `pairedDelta` and the add-on estimator pair the same must-finds.
- The must-find stays gold, so a finding on it is no noise. c and j do not change.
- A must-find without `origin` counts for every arm. A case built before the field has none: each case of set r6, and each byte copy in a later set. A copy whose source finding is not in the database has none.
- A comment of a reviewer counts for every arm.
- The verdict report prints the "Truth origin" line: the must-finds that d leaves out, and the counted must-finds without an origin mark. It prints the line only when a compared case has a must-find with `origin`.
- Only the verdict applies the rule: `eval:measure verdict`, `eval:measure record`, and verdict.ts. `eval:compare` and the result header count each must-find.
- The 150 must-finds of the first paid check (B8) are then a count for each variant: the holdout must-finds that the rule keeps for it.

## C. Work packages and waves

| WP | Tier | Files | Behavior and tests | Main risk |
|---|---|---|---|---|
| MS1 | implementer | new `src/shared/verdicts.json` and `verdicts.ts`; `src/web/settings/profiles.ts`; `tests/ui/profiles.test.ts`; new `tests/ui/verdicts.test.ts`; `tests/e2e/m4.e2e.ts:818`; README.md:109; CHANGELOG.md; `review-ledger.md`; screenshots | Help shows the recorded status. Seed only states that results.md records. Mutation: hard-code "Not measured." and the test goes red. | Long sentences break the 20-word test. |
| MS2 | implementer | `src/shared/dto.ts:648-655`; `src/server/review/jobs.ts:1700,1775`; `scripts/eval/run.ts:908-952`; `scripts/eval/score.ts` (CaseRun fields; export `tallies` and the bootstrap helper; per-case judge fp deltas); `scripts/eval/label.ts:395-408`; tests in `tests/eval/harness.test.ts`, `label.test.ts`, `tests/review/what-else.test.ts`, `second-look.test.ts` | The result holds the summary fields. Label exits 3 on a limit. Mutation: drop one copied field. | Older result files lack the fields; keep them optional. |
| MS3 | implementer-xhigh | new `scripts/eval/verdict.ts` (`pool`, `addOnDelta`, `costRatio`, `verdictOf`, `reportText`); `scripts/eval/compare.ts` (`--cases-from`, `baseRevision` moves here); `scripts/eval/ab.ts` (re-export); new `tests/eval/verdict.test.ts` | One hand-built case per estimator and per state. Mutation: credit a must-find that pass 1 raised. | A wrong pairing gives a quiet wrong verdict. |
| MS4 | implementer-xhigh | new `scripts/eval/measure.ts`; package.json; new `tests/eval/measure.test.ts` (fake CLI); `docs/eval/local.md` | Tests cover block order, resume with a higher repeat, commit refusal, stops, no case ID in output, and no repo write. Arm states: planned, running(b), labelled(b), then stopped, next block, or final. A limit cut resumes into running(b). | The limit and resume paths. |

Wave 0 ($0, after MS4): run `verdict` on the stored runs, then `record`. This fills the intervals for second-look, spec-focus, style55, lenses3, verify-scope, twice-small, and what-else (3 pooled repeats).

Wave 1 (paid, in this order; waits for the user):

| Step | Arm and cases | Runs | Cost | Hours | Can conclude |
|---|---|---|---|---|---|
| 1 | Control, 41 cases x 2 blocks (the fresh baseline) | 82 | about $215 | 7.2 | not applicable |
| 2 | show-unsure, rescore of step 1 | 0 | under $1 labels | 0.1 | yes |
| 3 | verify-scope and obligations replays of step 1; block 2 only if open | 82 to 164 | $56 to $112 | 2 to 4 | yes for no-gain |
| 4 | obligations on the 11 probe-obl cases, 3 blocks, 2 arms | 66 | $10 to $20 | 1.1 | yes, on its target |
| 5 | what-else on the 31 holdout cases; block 2 only if open | 31 to 62 | $120 to $260 | 3.5 to 7 | no-gain after block 1; pass needs block 2 |
| 6 | Not run (user, 2026-12-02): handoff on the large cases, 2 blocks | 2K (K unverified) | $100 to $140 at K = 10 | about 4 | cost, judge fp, mechanism only |
| 7 | Not run (user, 2026-12-02): architecture on the 10-case subset, 2 blocks | 20 | $32 to $52 | 1.3 to 2 | cost and judge fp only |
| 8 | Stack and submodules probe reruns (runs, user, 2026-12-02) | about 45 | about $13 | 1 | probe verdict |

- Labels add about $12 to $25.
- Steps 4 and 8 run by hand, not through eval:measure. They use the probe set, scored by line match, with no labels.
- Step 4 runs the control, then the variant as a replay of the control recording:

```
bun run eval -- --real --set probe --cases <the probe-obl cases> --repeat 3 --model claude-opus-5-5 --effort medium --out eval-results/obligations/probe-base
bun run eval -- --real --set probe --cases <the probe-obl cases> --repeat 3 --model claude-opus-5-5 --effort medium --variants obligations --replay-find <probe-base result.json> --out eval-results/obligations/probe-obligations
bun run eval:compare -- <probe-base result.json> <probe-obligations result.json>
```

- Step 8 runs the commands of docs/eval/local.md (stack and submodule probe cases) with `--repeat 3 --model claude-opus-5-5 --effort medium`.
- eval:compare gives every number the rules need. No labels and no code change are necessary.
- Step 4: the line "Recall in bugs per repeat" of each arm gives the must-finds found in each repeat (n: x/8). The 3 met cases add nothing to the 8.
- Step 4: a false finding is a finding that obligations adds on one of the 3 met cases (user, 2026-12-03). The find stage is replayed, so read the `delta` column (B minus A) of the `false positives` row of those 3 cases. Each delta must be 0 or below. A delta above 0 gets a manual read before the verdict.
- Step 8: read `trap rate`, `failed runs`, and the per-case `recall` rows. The cost rise is B divided by A on the "all cases" row of `cost per case`.
- Judge step 4 by the rule of question 7, and step 8 by stacked-prs.md:285 and submodule-prs.md:264.
- Record each result with `bun run eval:measure -- record <variant> --probe "<one sentence>"`. The sentence gives the counts.
- Total: steps 6 and 7 do not run, so wave 1 costs about $415 to $630 with step 8 and labels included.
- No rerun: spec-focus (20 runs cannot conclude; it keeps its wave-0 interval), second-look and lenses3 (cost is decided), style55, twice-small, twice, git-history.

## D. Risks, questions, and what not to build

Risks:
- The 10-case subset is the design set of what-else, verify-scope, and spec-focus. A pass there is biased, so step 5 uses the holdout.
- Finder-changing arms cannot show +4 points (the floor before 2026-12-22) at any payable size on the 41 cases. The 41-case half-width is 7.2 points at 2 against 2 repeats.
- A wave takes days, so a CLI update between blocks is possible. The block order limits its effect.

Questions for the user:
1. Decided by the user on 2026-12-01: yes. The B3 verdict rule applies, with the "inconclusive" state, the clause "lower bound above 0", and holdout cases for a pass.
2. Decided by the user on 2026-12-01: yes. The official recall gain of an add-on variant counts only the must-finds that the extra pass adds and no pass-1 item raised. The report also shows pass-1 recall against the control and any must-find that the shared check drops, as information rows.
3. Decided by the user on 2026-12-01: the cost ratio is the geometric mean of the per-case paired ratios, with a 90% interval.
4. Decided by the user on 2026-12-02: steps 6 and 7 do not run. The help texts of handoff and architecture say that the current sets cannot measure them.
5. Decided by the user on 2026-12-02: git-history and twice stay without paid runs. Step 8 (the stack and submodules probe reruns) runs.
6. Decided by the user on 2026-12-02: the runs pin claude-opus-5-5.
7. Decided by the user on 2026-12-02: the step-4 rule. obligations finds at least 6 of the 8 omissions in each of 3 repeats, the control finds fewer, and 0 false findings on the 3 met cases.
8. Step 4 reading (2026-12-05): the user delegated the reading of "the control finds fewer". On advice, it is read in total: the control found 22 of 24 and obligations 24 of 24. "In each of 3 repeats" belongs to the obligations clause.

Do not build:
- A statistics dependency, or a token cost metric (tokens vary with the same turns as cost).
- A new label store layout, a per-case interleave, or new seeds.
- A ledger parser, a doc-file slice, or an automatic commit.

## Invariants

- Verify-only variants replay, and a finder change is refused: run.ts:308-313, 335-354.
- what-else keeps the finder prompt, agents, and argv: tests/review/what-else.test.ts:300. Items carry `pass`: judge.ts:1292, run.ts:463.
- A resume accepts a higher `--repeat`: run.ts:359-385, 1106-1112, 1161-1167.
- Labels are keyed by case and item hash inside a fingerprint folder: label.ts:197, 242-270.
- Cross-file pairs exist only for shown items: label.ts:237.
- `pairedDelta` pairs by case and bootstraps PR groups: score.ts:966-997, 1002-1009. The noise rule reads judge fp only: score.ts:1032-1056, 1090-1099.
- `profileRevision` hashes model, effort, and variants: catalog.ts:229-243. So the revision warning for a variant is false (`baseRevision`, compare.ts:441).
- The what-else checklist mirrors the four miss patterns of the subset: miss-analysis-2026-11-28.md:46-51, catalog.ts:808-815.
- Design SD is k x sqrt(1/R_A + 1/R_B), with k 8.2 for the subset and 4.4 for the full set: remeasure.md:60-71.

## Unverified

- The number of large cases and their cost per run. The $5 to $7 figure is derived from r6 totals.
- The `requested.model` of the stored results.
- The replay half-width on 41 cases (about 2.4 to 3.4 points) and the add-on half-width on 31 cases. Both are scaled guesses.
- That the probe-obl control misses its must-finds.
- That eval child runs log in through `CLAUDE_CONFIG_DIR`. claude.ts:195 passes the variable on.
- That no test covers a resume with a higher repeat. MS4 adds one.
- Resolved (MS1, 2026-12-02): no committed screenshot shows the open Experimental fold. `settings-profiles` shows the page top, and scripts/screenshots.ts does not open the fold.
