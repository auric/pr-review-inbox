# Eval suite code review (Fable, 2026-12-18)

Source: a Fable code review of scripts/eval/ and tests/eval/ on main de74478d, after the method review in eval-method-review-2026-12-18.md. Aggregates only, no case content. Tags: [M] measured on stored files with the read-only verdict CLI and aggregate-only scripts, [C] code reading only.

Answer first: no arithmetic error in d, c, or j for a complete, same-version, fully labelled pair. The defects are in the guards that decide what counts as a valid pair. No stored state flips, but one stored number is wrong (twice-small j) and three stored d values are stale. The free re-measure of the four removal candidates is done: each stays inconclusive, also under class arms, and none shows harm.

## Fix plan (run order, file-disjoint)

| Step | Scope | Change | Tier | Proof | Main risk |
|---|---|---|---|---|---|
| WP-M1 | verdict.ts, score.ts, verdict.test.ts, score.test.ts | A1, A2, A4 (pool), A7, A8, A9, A11; the design rule always on and by PR group (method review weak points 1 and 2) | implementer-xhigh | The 4 pairs and 3 A/A pairs keep d and c; only twice-small j moves to +0.063. One control mutation turns it red. | A too-strict refusal blocks the declared model swap. |
| WP-M2 | record.ts, record.test.ts | A10; store warnings, file paths, scope hash; then re-record (A5) | implementer | Record tests; the ledger block stays byte-stable for untouched entries. | Low. |
| WP-M3 | label.ts, label.test.ts | A3 (read labels across folders by case), A14 (pin the hash) | implementer-xhigh | The same finding in two folders reads one label; no relabel run. | A key change orphans labels. Build the read fallback first. |
| WP-M4 | measure.ts, run.ts, measure.test.ts, resume.test.ts | A12, A13, A4 (resume), goal in plan.json | implementer | Wave tests with a failed final-block run and a control rerun. | Needs the user's answer on section C. |
| WP-M5 | verdict.ts, src/shared/verdicts.ts, help texts | The new states of section C, after approval | implementer-xhigh | Replay the 8 pairs and the A/A pairs. | More ways to pass. |

## A. Findings, ranked by effect

With an effect on stored numbers:

- A1 [M] high. Failed and usage-limit runs count as runs with no finding and no fp. `has` (verdict.ts:370), `tallies` (score.ts:881-883), the hit rate (score.ts:1024-1026), and `noisePairs` (score.ts:1113-1121) never call `keptRun` (score.ts:285). measure.ts:623-624 prints the failed count and still computes the verdict at :650. Stored: twice-small/r6 holds 1 usage_limit run; without it, j is +0.063 (−0.027 to +0.149), not the stored +0.024. A variant run that fails on a case with 3 must-finds at control rate 0.5 moves d by −3.1 points at M 48. [C] A failed run with cost 0 gives `runCost` 0, not null (verdict.ts:229). An error run has `phases: []`: `checkCost` gives 0 (verdict.ts:231-234) and `pass2Cost` gives null, which flips the arm from add-on c to whole-run c (:285, :300). No test.
- A2 [M] high. The verdict accepts arms of different base prompt versions. `estimate` calls only `refusal` (verdict.ts:368; compare.ts:431-443). `poolRefusal` (verdict.ts:88-93) checks the prompt version only inside one arm. baseline-v10 (2.10) against twice-small (2.9) exits 0 with warnings and gives d +3.1 instead of +6.3. [C] `profileRevision` does not hash the catalog prompt (catalog.ts:234-248). `record` drops `warnings` (record.ts:54-76, 243-255), and `verdictOf` can pass with warnings (verdict.ts:446-455). Fix: compare the base version. verdict.test.ts:463 asserts warn-only.
- A3 [M] medium. Labels split by the `--cases` list (run.ts:1163-1166; label.ts:217-223, 294-297). The r6 store has 5 folders; a 41-case control and a 10-case or 31-case arm get separate matcher answers, judge labels, and scope files for the same finding. d is safe from the scope gap (score.ts:1032-1036, verdict.ts:172-173). Matcher and judge noise is unpaired; size unknown. No test.
- A4 [M] medium. Pool and warning read the requested model string, not the model that ran (verdict.ts:89-91). "default" and "claude-opus-5-5" refuse to pool although both ran claude-opus-5-5. The reverse passes. `resumeRefusal` has the same gap (run.ts:390-409).
- A5 [M] medium. Stale entries: what-else recomputes to d +2.1 (0.0 to +6.5) against stored +1.6; twice-small to +4.2 (0.0 to +8.2) against +3.3; style55 to +2.1 (−10.9 to +15.2) against +1.8. what-else has `design: false`, but 9 of its 31 cases sit in 5 PR groups of the design subset.
- A6 [M] medium. j and c drift between sessions; the B8 A/A check gates d only (measurement.md:117). baseline (11-24) against the wave-1 control (12-03): j +0.061 (+0.012 to +0.111), c 1.08 (1.01 to 1.15), d −1.0. Cause unverified (CLI version, or label reuse order: 1,108 of 1,546 labels inherited, label.ts:794-806).

Latent [C], no stored effect:

- A7. Pass, harm, fail-cost, and fail-fp have no minimum of PR groups; the flat guard covers no-gain only (verdict.ts:431, 440-449). One group gives a zero-width interval (score.ts:1050-1057).
- A8. Unlabelled shown items count as 0 fp (score.ts:1117-1120); `verdictOf` never gates on them.
- A9. verdict.ts never reads `requested.replayOf`. `--class arms` on a replay raises the j limit from 0.05 to 0.07 (verdict.ts:64, 428).
- A10. record.ts:251 `variants.includes(first)` accepts files that add two variants, and ignores a control-only variant.
- A11. One check phase without usage makes the add-on c null (verdict.ts:233, 304).
- A12. A control run that fails in its check phase keeps its finder recording; the next block reruns the control (run.ts:1195-1210), and the kept replay run pairs with a new finder output. The resume leaves `<case>-<repeat>-recheck.json` (run.ts:1208).
- A13. The four stop states use the 90% interval in every block (measure.ts:123, 164). With 2 blocks, a false harm for a real 0 is above 5%.
- A14. `JUDGE_HASH` includes the shared `coverage` schema (label.ts:30, 130, 155) and omits the tasks-overlay env (label.ts:201-212). No test pins its value.
- A15. The origin rule matches exact names (verdict.ts:354), so truth from "twice" runs counts for twice-small. It is blind to a model swap (local.ts:454-459). `pool` keeps the case objects of the first file (verdict.ts:113).

Checked and correct: the bootstrap seed and grouping (local.ts:1086, 1124); the geometric mean guards; the add-on index pairing (verdict.ts:184); six-decimal rounding (record.ts:49); EPS at each limit.

## Missing tests

- `groupBootstrap`: coverage by simulation at 8, 18, and 50 groups; one group; unequal group sizes.
- `pairedDelta`: unequal repeats, a failed run, scope on one arm only, void truth, several cases per group.
- `verdictOf`: a group minimum; a flat range with harm, pass, fail-cost, fail-fp; the unlabelled gate; a NaN c.
- `estimate`: a failed or usage-limit run per arm; a base prompt version mismatch; `replayOf` against the control; labels from two folders; origin with related variants.
- `addOnDelta`: the lower bound with credits in 1, 2, and 3 groups; the whole-run d beside it.
- `costRatio`: an error run, a cost-0 run, a check phase without usage.
- `record`: two added variants; a control-only variant; stored warnings.
- Wave: a failed run in the final block; a control rerun after a replay run.
- Tests to change: verdict.test.ts:340, :358, :363 (pass, harm, no-gain with 2 groups); :463 (warn-only on a model or effort mismatch); :304 (the whole-run fallback, which also fires for an error run).

## B. Re-measure of the four removal candidates (free, from stored files)

All labels are current (judge hash 4984ebf2fd6d7c88, matcher hash 4523b4d4ee692c53). None can replay. Command form, with `REVIEW_LOOP_EVAL_LOCAL` set to the frozen r6 set folder: `bun run eval:measure -- verdict <control.json> <variant.json>[,<more.json>] [--cases-from <variant.json>] [--class arms] --design <control.json>`.

| Switch | Stored pair | Free result | Paid against prompt 2.10 |
|---|---|---|---|
| what-else | wave1 control against arm4-what-else plus what-else/holdout-r2 | addon d +2.1 (0.0 to +6.5), c 1.16, j −0.048; arms d −6.3 (−18.8 to +6.5). M 24, 14 groups. Inconclusive, no harm. | About $345 |
| twice-small | natural-r6/baseline against twice-small/r6 | addon d +4.2 (0.0 to +8.2); arms d +6.3 (−2.0 to +15.1); c 1.42; 28 against 25 of 48 shown. M 48, 18 groups, 1 repeat. Inconclusive; j becomes +0.063. Best recall of the four. | About $405 |
| style55 | natural-r6/baseline against style55/subset | arms d +2.1 (−10.9 to +15.2), c 1.03. M 24, 8 groups. Inconclusive. | About $330 |
| git-history | natural-r6/baseline against natural-r6/pilot-gh | arms d −14.6 (−35.9 to +8.3), c 1.24. M 24, 8 groups. Inconclusive, no harm. | About $370 |

One paid wave for all four costs about $1,240 and most likely returns inconclusive again (arms class at M 48: a real 0 gives no-gain about 20% of the time; a pass needs a real +11 to +14). Recommendation: no paid run for these four on r6. Removals are cost and product choices, not measured losses. twice-small is not shown worse than the control. Do not pair any old 2.9 variant file with baseline-v10: the suite accepts it today and d shifts by about 3 points (A2).

## C. Draft rules for approval (each threshold is a proposal)

Notation: d, c, j each have value, low, and high from the 90% interval. g is 4 points. L is the j limit: 0.05 with `requested.replayOf`, else 0.07. G is the number of PR groups. B is the planned block count. A/A floor: d within ±3.1, c 0.98 to 1.08, j up to +0.061.

- C0 Preconditions for every decisive state: the goal (gain, cheaper, target, trade-off) is in plan.json before block 1; G ≥ 17 (the percentile bootstrap half-width is short by about 9% at 18 groups and 23% at 8); no failed or usage-limit run in a paired case, 0 unlabelled items, the same base prompt version, and the same model that ran, except a declared swap. Else inconclusive, and the text names the count. On r6 the full set qualifies (18 groups); the 10-case subset (8) and the 31 other cases (14) do not.
- C1 Equal and cheaper (goal cheaper, only model or effort fields differ): with a same-session control, d.low > −4, c.high < 1.00, j.value ≤ L and j.low ≤ 0. No-gain does not exist for this goal; harm and fail-fp still stop; c.low > 1.00 stops as fail-cost. A stored control is not allowed. At M 48 the replay class passes d for a real 0 about 62% of the time.
- C2 Swap rule on r6: a pure model or effort swap may reach "equal and cheaper" and "pass" on the r6 dev cases, if the swap list is in plan.json before the first run, at most 2 swaps per phase on one baseline (95% interval with 2), and the swap was not picked after per-case reads of its own dev output. Harm or no-gain of a swap on r6 stops the paid run; removing the option needs holdout.
- C3 Target (narrow switches): the slice is declared from code facts before the run. On the slice: d.value ≥ +4 and d.low > 0 with C0 counts, or the probe form (≥ 75% of targets in each of 3 repeats, control fewer, 0 judge fp on clean probe cases; not the probe that shaped the variant). Off the slice: d.low > −4, c.value ≤ 1.4, j.value ≤ L. "Target" never makes a default.
- C4 Trade-off (more hits, more noise): d.value ≥ +4, d.low > 0, c.value ≤ 1.4, j.value > L. The text states ρ = (j.value × cases) / (d.value × M), the extra judge fp per extra must-find. Opt-in only. show-unsure meets it today (d +5.2, low +1.0, j +0.073).
- C5 Futility stop: inconclusive with the mark "stopped for futility at block b". Stop when d.value < T − 1.2816 × SE_b × sqrt(b × (B − b)) / B, with T = max(4, 1.645 × SE_B) for gain and −4 + 1.645 × SE_B for cheaper (B = 2: T − 0.64 × SE_1). Do not start a gain arm when 1.645 × SE_B > 6 points. Old stop states use the 95% interval before the final block and 90% at the final block (A13).

## Not checked

Files not read: seed-build.ts, seed-runs.ts, seed-store.ts, ab.ts, w1.ts, oracle.ts, replies.ts, threads.ts, pr-text.ts, refetch-tasks.ts. No test or build ran. Unverified: the size of the label-folder effect (A3), the cause of the j and c drift (A6), bootstrap coverage at 18 groups by simulation, the spec-focus pair, the 20 failed runs in focus-check, the label cost in the paid prices. The C thresholds were not simulated.
