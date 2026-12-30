# Experimental switches: re-evaluation and tiers (2026-12-10)

## 0. Summary

- No switch meets the pass rule. No run on the present set (r6) can give a pass, for blind-spots or for show-unsure.
- Launch today: three free re-records and two label-only checks (about $3). They change numbers and marks, never a verdict state.
- Remove three switches: "Second look" and "Three focused passes" (fail-cost by record), and "Check scope" (no gain, more false findings; needs your decision).
- Move "Show unsure findings" next to the "Show" control. Keep "Blind-spot checks" in the fold until the holdout check, unless you decide to move it.
- The fold goes from ten switches to six, in evidence order. Every variant switch shows its verdict line, also in Advanced.

## 1. Re-measurement plan

### 1.1 Are more blocks on r6 valid?

No, not for a pass. More blocks are valid only as information, or to reach a fail state.

- **blind-spots:** the low bound of d is not its only blocker.
  - Its rules came from misses on these 41 cases (docs/eval/results.md:737).
  - All r6 groups are dev, and a variant built from them passes only on new cases (docs/eval/grow-set.md 6.2, approved 2026-12-10).
  - Block counts are fixed, and a pass is never declared early (measurement.md B3). More blocks after a +0.0 bound is a second look at the data.
  - Tool gap: its entry has `design: false` only because no design file was given. `verdict --final` on more repeats could print "pass". Item R2 closes this.
- **show-unsure:** it has two blockers, j and the design set (results.md:687).
  - j +0.073 is 6 false findings in 82 runs. The limit 0.07 allows 5.
  - The scope cleanup changes d only (+5.2). It does not change j, so the state stays inconclusive.

### 1.2 Launch today (origin/main = local main = c886180)

No item below can change a verdict state. Set `REVIEW_LOOP_EVAL_LOCAL=<frozen r6 set folder>` first. `<W1>` is the wave-1 results folder, and `<B>` holds the blind-spots run of 2026-12-10.

| ID | What | Cost, time | What changes |
|---|---|---|---|
| R1 | Re-record show-unsure with the scope marks | $0, minutes | The help shows +5.2 (+1.0 to +9.8) in place of +4.2. The state stays inconclusive. |
| R2 | Re-record blind-spots with a design set | $0, minutes | The entry gets the design mark. A later `--final` verdict on r6 cannot print "pass". |
| R3 | Free check of Thorough review from two stored control repeats | $0, minutes | "Thorough review" gets a number in place of "two-case pilot". It is an upper bound, because it assumes a perfect merge. |
| R4 | show-unsure rescore of the 2026-12-10 control | Labels only, under $1 (unverified) | A second j estimate from other finder runs. Pooled, 11 or fewer false findings in 164 runs meet the j point. |
| R5 | Labels for the stored git-history pilot | Labels only, about $2 (unverified) | "Git history" gets numbers on 10 cases in place of "Not measured". You have this switch on. |

```
# R1
bun run eval:measure -- record show-unsure <W1>/control/<result.json> <W1>/arm<N>-show-unsure/rescore.json --design <W1>/control/<result.json> --final
# R2
bun run eval:measure -- record blind-spots <B control result.json> <B blind-spots result.json> --design <B control result.json> --final
# R3
bun run eval:union -- <B control result.json>#1 <B control result.json>#2
bun run eval:measure -- record twice --probe "Free check on 41 cases: two merged runs found <a> of 48 known problems against <b>, an upper bound."
# R4 (paid labels)
bun run eval:rescore -- <B control result.json> --show-unsure --out <new folder>/rescore.json
bun run eval:label -- <new folder> --real
bun run eval:measure -- verdict <W1 control.json>,<B control.json> <W1 rescore.json>,<new folder>/rescore.json --design <B control result.json>
# R4 fallback, if the two controls refuse to pool
bun run eval:measure -- verdict <B control result.json> <new folder>/rescore.json --design <B control result.json>
# R5 (paid labels)
bun run eval:label -- <git-history pilot folder> --real
bun run eval:measure -- record git-history <baseline r6 result.json> <pilot result.json> --cases-from <pilot result.json> --design <pilot result.json>
```

- R1 to R3 write `src/shared/verdicts.json`, `docs/eval/results.md`, and the ledger block. Run them from the main checkout.
- R4 and R5 are paid label steps and need your go. The decision of 2026-12-02 left git-history without paid runs.

### 1.3 Paid runs on r6 that I do not recommend

- **blind-spots, blocks 3 and 4:** about $485 plus about $12 of labels, and about 15 hours.
  - It is not valid for a pass (1.1).
  - The expected half-width at 4 against 4 repeats is about 7.0 points, from the model of grow-set.md 3.1.
  - A fail state is out of reach: no-gain needs the upper bound below +4.
- **Replay blocks for obligations or verify-scope:** about $56 per variant for 41 cases and 2 repeats.
  - The interval comes mostly from the spread between PR groups. show-unsure has no run noise and still has ±3.5 points.
  - So more repeats cannot give a reliable no-gain.
- **what-else, block 3:** about $95 per repeat on its 31 cases. Its planned blocks are done, and its estimate is +1.6.
- **handoff and architecture:** not run, by your decision of 2026-12-02. Nothing changed.
- **A fresh arm against the stored control:** `src/server/review/catalog.ts` shows no default prompt change since the control commit 9749c11. The only new lines need a linked-repository read copy. Still add one fresh control repeat and the A/A check (grow-set.md section 5).

### 1.4 The first run that can give a pass

- It is stage 3 of grow-set.md: at least 150 holdout must-finds, about $900 to $1,200, 1 to 2 months away.
- That stage already has the control, blind-spots, and show-unsure. Pass `--design <an r6 result>` there.
- Add "recheck" as a replay arm, about $100, if it changes only the check step (unverified).
- A switch with a best estimate below +4 cannot pass alone at any size, because a pass needs the d point at +4 (scripts/eval/verdict.ts:403).
  - This holds for what-else (+1.6), obligations (+1.7), spec-focus (+1.8), and verify-scope (+0.8).
  - Their only path is one combined arm, for example `blind-spots+spec-focus@out:<r6 result>`, for about $450 more.
- The fastest way to a decision is to start the free packages GS1 and GS2 of grow-set.md now. Another session owns them.

### 1.5 Facts about your own profile

Your profile "general" has blind-spots, spec-focus, what-else, twice, git-history, stack, and submodules on. I read only the profile IDs and the variant lists.

- "What else?" is on but never runs, because Thorough review turns it off (catalog.ts:820-821).
- "Git history" runs in both runs of Thorough review. Its pilot showed recall 35.7% to 25.0% at 1.52 times the usage (10 cases, 1 repeat, not significant).
- "Show unsure findings" is off. It acts only at "Balanced", and your profile edits the volume (value not read).
- No variant was measured on top of Thorough review.

## 2. Evidence table

All runs used prompt 2.9, the shipped Review profile, and effort medium. Entries recorded before 2026-12-07 lack the must-find scope (60 counted must-finds, now 48). The offline rescore changed no state. Your profile edits the model, modules, volume, and check step, so validity for your profile is unverified.

| Switch (variant) | What it does | Recorded evidence | On in your profile | Risk when on |
|---|---|---|---|---|
| Three focused passes (lenses3) | Three passes with different focus, one merged list | fail-cost. d +12.5 (-3.6 to +30.4), c 4.72, j +0.250. 10 cases, 1 repeat, run of 2026-11-25. | No | 4.7 times the usage, 15 minutes per run. Turns off Thorough review and What else?. |
| Second look (second-look) | One more run looks for missed problems | fail-cost. d +10.7 (0.0 to +21.7), c 2.00, j -0.250. 10 cases, 1 repeat, 2026-11-28. | No | Twice the usage. Never runs with Thorough review or What else?. |
| Check scope (verify-scope) | The check keeps what it cannot disprove | inconclusive, replay. d +0.8 (-2.1 to +4.3), c 1.00, j +0.073 (+0.022 to +0.138) against the replay limit 0.05. 41 cases, 2 repeats, 2026-12-04. An earlier replay gave d 0.0. | No | More false findings, no measured gain. |
| Spec checks (spec-focus) | Checks changed specs for contradictions and false claims | inconclusive. d +1.8 (-11.4 to +19.0), c 1.07, j -0.050. 10 cases, 1 repeat, 2026-11-28. Documents: 4 of 13 on both sides. | Yes | 7% to 29% more usage. |
| What else? (what-else) | One more question in the same session | inconclusive, add-on. d +1.6 (0.0 to +5.0), c 1.16, j -0.048. 31 cases outside its design subset, 2 repeats, 2026-12-04. The design subset gave +4.8. | Yes, but it never runs | 16% more usage. |
| Companion edits and criteria (obligations) | Checks edits that must come with the change | inconclusive, replay. d +1.7 (-0.9 to +4.7), c 1.06, j +0.024. 41 cases, 2 repeats. Probe: 24 of 24 omissions against 22 of 24. | No | 6% more usage. |
| Show unsure findings (show-unsure) | At Balanced, unsure findings show at minor | inconclusive, rescore. d +4.2 (+0.8 to +7.8), +5.2 after the scope. c 1.00, j +0.073 (0.000 to +0.183). 41 cases, 2 repeats, 2026-12-04. | No | 6 more false findings in 82 runs. |
| Blind-spot checks (blind-spots) | Risk-to-finding rule, test hangs, document compare, stated properties | inconclusive. d +9.4 (0.0 to +18.2), c 1.25 (1.10 to 1.45), j +0.037, time 1.10 times. 41 cases, 2 repeats, fresh control, 2026-12-10. 2 of 7 probe targets showed. | Yes | 25% more usage. d can overstate, because the rules came from these cases. |
| Helper handoff (handoff) | Helper agents report open questions | not measured. Needs large PRs. | No | Unknown. |
| Line history (line-history), added on 2026-12-11 | Reads the earlier commits of a line on demand | not measured. Probe P-LH: the plain git tools already reached the old reason commits (line-history.md). | No | Unknown. |
| Design rules (architecture) | Rules for design problems | not measured. The sets have no design truth. | No | Unknown. |
| Thorough review (twice), in Advanced | Two runs at once, merged | not measured as a run. Free check of 2026-11-25: +10.0 points (+5.0 to +15.0), an upper bound. Judge fp 0.16 to 0.24. | Yes | Twice the usage. |
| Git history (git-history), in Advanced | Reads why changed lines were written | not measured under the current score. Pilot of 2026-11-26: d -10.7 (-28.1 to +6.7), c 1.52. | Yes | 1.5 times the usage, paid twice under Thorough review. |
| Stacked PRs (stack), in Advanced | Adds parent and child PRs | Probe: both problems in each repeat on both sides, trap hits 0% against 13.3%, usage 1.09 times. | Yes | Small. Acts only on stacked PRs. |
| Submodule changes (submodules), in Advanced | Adds the commits of a moved submodule | Probe: both problems in each repeat against 1, 0, 1. No false finding. | Yes | Small. |
| style55, hidden | Prompt style | inconclusive. d +1.8 (-10.0 to +11.7), 10 cases, 1 repeat. Its pilot failed. | No | None while hidden. |
| twice-small, hidden | Second run only on small diffs | inconclusive. d +3.3 (0.0 to +6.3), c 1.42. The gain did not come from the second run. | No | None while hidden. |
| recheck, not on main | Low-confidence recheck | None yet. | No | Unknown. |

## 3. Recommendation for each switch

No switch becomes a default now. None meets rule B3.

| Switch | Action | Reason | Stored profiles |
|---|---|---|---|
| Second look | Remove code and switch | fail-cost by record. What else? replaces it, and Thorough review gives the same order of gain at the same usage. | The name drops on the next read. |
| Three focused passes | Remove code and switch | fail-cost by record, with the highest false-finding delta. No rerun is planned (measurement.md section C). | The name drops. Thorough review and What else? then run in such a profile. |
| Check scope | Remove (your decision, Q2) | Two replays show no gain. j is above the replay limit, and its low bound is above 0. | The name drops. |
| Show unsure findings | Move to the "Show" control, off by default | It costs no usage, and the low bound of d is above 0. The open points are one false finding and the holdout. | No change. The variant name stays. |
| Blind-spot checks | Keep in the fold, first in order (Q1) | You placed it there today. The low bound of d is 0.0, and its rules came from these cases. | No change. |
| What else?, Companion edits and criteria | Keep in the fold | Inconclusive with small estimates and low usage. | No change. |
| Spec checks | Keep in the fold | Its pilot is too small to conclude, and you use it. What else? holds the same three checks but never runs in your profile. | No change. |
| Design rules, Helper handoff | Keep in the fold, last | Not measured. They are the "not confirmed yet" group. | No change. |
| Thorough review, Git history, Stacked PRs, Submodule changes | Keep in Advanced, and add the verdict line to each help | They show no measured result today. Stacked PRs and Submodule changes keep their own ship steps (gates SK-B and SM-B). | No change. |
| style55, twice-small | Remove later in one cleanup, not now | No user sees them. | A hand-set name drops. |
| recheck | Fold, last measured place, if its record is inconclusive | Your decision of 2026-12-10. | Not applicable. |

Migration facts:
- A removed name drops on read (src/shared/dto.ts:322-326). `PROFILES_VERSION` stays 9.
- A hidden name stays on with no switch, because a save keeps it (src/web/settings/profiles.ts:80-81). So "hide" needs a one-time strip.
- A later default cannot ship through `variants`. Your profile stores `variants` as an edited field, and an edited field keeps its value.
- A default must go into the base behavior with a retired name, as prompt 2.9 did (dto.ts:232-234).

Docs to change: README.md lines 101 to 109, CHANGELOG.md, the status paragraph of CLAUDE.md, the rows of review-ledger.md, measurement.md B6, docs/eval/local.md:356, and the status lines of focused-passes.md, what-else.md, and architecture-bugs.md.

## 4. UI proposal

Three places, in this order on the profile:

1. **Checks, under "Show":** one check box, "Show unsure findings". Its help stays: 'At Balanced, an unsure finding above nit shows in Drafts at minor, not in the fold "More". The other volumes ignore it.'
2. **Advanced:** as now, with Stacked PRs, Submodule changes, Thorough review, and Git history.
   - If you choose Q1 option A, add a group label: "More depth. Each switch uses more Claude usage." It holds Blind-spot checks, then Thorough review.
3. **Experimental (closed fold):** one intro line: "No switch here has a proven gain. Each help shows the measured result."
   - Order: Blind-spot checks, What else?, Companion edits and criteria, Spec checks, Design rules, Helper handoff, Line history (added on 2026-12-11, line-history.md).
   - Measured switches come first, then the switches that are not measured.

Verdict line: each help ends with the sentence of `verdictText` (src/shared/verdicts.ts:74), in all three places. Example: "Measured on 41 cases: gain not proven yet. Compared with the review without it: known problems found +5.2 points (90% range +1.0 to +9.8), usage 1.00 times."

Optional: one more sentence from j, "It adds 0.07 false findings per review." The help shows no false-finding number today, and that number decides show-unsure.

Placement rule, pinned by one test: no switch anywhere has a fail state, and no fold switch has the state pass. The second half exists already (tests/ui/verdicts.test.ts). The promotions stay your decisions, not a computed rule: a point rule would have promoted what-else on its design subset (+4.8), and its holdout number was +1.6.

## 5. Work packages

Strict order, one implementer at a time. The packages are not file-disjoint. They share `src/shared/dto.ts`, `src/web/settings/profiles.ts`, `tests/ui/profiles.test.ts`, `src/shared/verdicts.json`, the ledger block, README.md, and CHANGELOG.md.

| WP | Tier | Scope | Behavior change | Tests and control mutation | Main risk |
|---|---|---|---|---|---|
| ES0 | runner | Run R1 to R3, then R4 and R5 after your go. No code. | Help numbers and the design mark change. | `bun test tests/ui/verdicts.test.ts` stays green. | A wrong result path. The command refuses it. |
| ES1 | implementer | Remove second-look: `VARIANTS`, `secondLook` in catalog.ts, the second run in jobs.ts, the `FIRST_FINDINGS` writer, the FOLD entry, the verdicts.json entry and its ledger line, tests/review/second-look.test.ts. Keep the name as a plain string in `ADD_ON` (scripts/eval/verdict.ts:43). | A profile with the name drops it. The What else? help loses "Replaces Second look." | A stored profile with the name parses without it. A stored run summary with `secondLook` still shows its line. Mutation: keep the name in `VARIANTS`. | The run path in jobs.ts. |
| ES2 | implementer-xhigh | Remove lenses3: `passLenses`, `LENS_LINES`, the pass loop in jobs.ts, the pass rows in scripts/eval/score.ts, the FOLD entry, the verdicts.json entry and ledger line, tests/review/passes.test.ts. | One-pass reviews only. The What else? help says "Thorough review turns it off." | Thorough review and What else? run without the lenses3 branches. An old result with lenses3 still reads. Mutation: leave `passLenses` returning three lenses. | The pass loop shares code with the one-pass path. |
| ES3 | implementer | Only after Q2: remove verify-scope: `verifyScope` in catalog.ts, the FOLD entry, verdicts.json and ledger. Keep the name as a plain string in `VERIFY_ONLY` (scripts/eval/run.ts:309). Keep the spec-focus tests of tests/review/verify-scope.test.ts. | The check prompts go back to their default bytes for such a profile. | An old recording with the name still replays. Mutation: drop the name from `VERIFY_ONLY`. | The shared test file. |
| ES4 | implementer | UI: the check box under "Show", the fold order and intro line, the verdict line on the four Advanced helps, the fail-state test. Then tests/e2e/m4.e2e.ts:874-927, README, CHANGELOG, CLAUDE.md, `bun run screenshots`. | Section 4. Stored profiles do not change. "Copy to all profiles" still copies show-unsure and blind-spots. | profiles.test.ts:589-636 gets the six-entry list. Mutation: put a fail-cost variant back, and the new test turns red. | e2e locators move. Each help sentence must stay within 20 words. |

Status (2026-12-11): ES1 to ES3 are built. ES4 is built: the Git history help gets no verdict line here, because another package removes that switch.

Status (2026-12-19): the switch Git history (git-history) and the hidden variant style55 are removed (user decision of 2026-12-18). A stored profile drops both names on read. The default git tools and the switch Line history stay.

Each removal keeps the read side, so stored runs still render: `RunSummary.secondLook` (dto.ts:672), `secondLookText` (src/web/review/model.ts:747), `SECOND_LOOK_EVENT` and `passEvent` (src/shared/run-log.ts:67-70).

## 6. Invariants

- The pass rule and the design refusal: scripts/eval/verdict.ts:381-411. Without `--final` there is no pass (docs/eval/local.md:376).
- A wave keeps its block count, and new runs never pool into it: scripts/eval/measure.ts:213-222 and 257.
- r6 groups are dev: docs/eval/grow-set.md 6.2, with your answer Q2 A.
- The class of each variant: verdict.ts:41-52 and run.ts:309-314.
- lenses3 wins over twice, and twice turns off what-else and second-look: catalog.ts:806-834.
- The fold help is the description plus the verdict sentence: profiles.ts:338-340.
- verdicts.json keys must equal `VARIANTS`: tests/ui/verdicts.test.ts. So a removal deletes the entry in the same commit.
- `record` keeps a probe sentence and writes in `VARIANTS` order: scripts/eval/record.ts:118-126.
- Each run row records its variants in the prompt version: catalog.ts:248 and jobs.ts:2809.

## 7. Questions for you

| ID | Question | Options | Recommended |
|---|---|---|---|
| Q1 | Which switches leave the fold as promotions? Option A reverses your placement of blind-spots of today. | (A) show-unsure to "Show" and blind-spots to "More depth". (B) Only show-unsure. (C) None before stage 3. | B |
| Q2 | Which switches go? | (A) Remove second-look, lenses3, and verify-scope. (B) Remove the two fail-cost switches and keep verify-scope. (C) Hide them, keep the code, and strip the names once. | A |
| Q3 | Truth origin for stage 3. Reviews with a variant on give that variant no fair verdict (grow-set.md 2.4), and blind-spots is on in your profile. | (A) For each variant, count only must-finds from runs without it, plus other reviewers' comments. (B) Turn blind-spots off until stage 3. (C) Accept the bias. | A |
| Q4 | Run the two label-only checks R4 and R5 now, for about $3? | (A) Both. (B) R4 only. (C) None. | A |

## 8. Unverified

- That the control of 2026-12-10 has recorded calls for a replay.
- That the wave-1 control and the 2026-12-10 control pool. `poolRefusal` needs the same profile revision.
- The label costs of R4 and R5, and that the git-history pilot still fits the frozen set for `eval:label`.
- How the web shows stored lenses3 pass rows after ES2.
- The class and the design of "recheck". docs/plans/review-v2/recheck-findings.md is another feature.
- Prompt sources outside catalog.ts since commit 9749c11.
- The 7.0-point half-width, which comes from the model of grow-set.md 3.1.
- The date when blind-spots went on in your profile.

## 9. Answers

Answers (the user, 2026-12-10): Q1 B (only show-unsure leaves the fold; blind-spots stays first in the fold). Q2 A (remove second-look, lenses3, and verify-scope). Q3 A (for stage 3, count for each variant only the must-finds from runs without it, plus other reviewers' comments; the grow-set builder needs an origin mark). Q4 A (run R4 and R5 now).

## 10. Removal of 2026-12-25

The user decided on 2026-12-24 to remove five variants, because none showed a gain in the measurements.

| Variant | Kind | Reason |
|---|---|---|
| line-history (Line history) | Experimental switch | Probe P-LH2 of 2026-12-19: the same bugs with and without the switch. The tool ran in 4 of 15 runs. |
| architecture (Design rules) | Experimental switch | Never measured. The eval sets cannot measure it. |
| handoff (Helper handoff) | Experimental switch | Never measured. The eval sets cannot measure it. |
| twice-small | Hidden | Inconclusive on 40 cases: d +4.2 points (0.0 to +8.2), usage 1.42 times. The gain did not come from the second run. |
| verify-first | Hidden | Replay of 2026-12-20: d -2.1 points, 90% range -8.2 to +3.9. It showed no harm and no gain. |

- The fold keeps four switches: What else?, Companion edits and criteria, Spec checks, and Blind-spot checks. The hidden variant lists2 stays.
- The default git tools stay in every review: `git_blame`, `git_log`, `git_show`, and `git_diff`. Only `git_line_history`, its prompt lines, its caps, and the lookup of old task keys are gone.
- A stored profile drops a removed name on read and keeps every other edit. The next save stores the profile without the name. `PROFILES_VERSION` stays 12.
- A profile without these variants gets the same prompt bytes, so `REVIEW_PROMPT_VERSION` does not change.
- The read side stays. An old run keeps its prompt version text, for example "2.11+line-history". Its log still names the tool. A stored run summary of twice-small still parses.
- An old eval result still scores. A recording with verify-first still replays, because the variant changed only the first check.
- The seed kind "architecture" of the seeded set stays.

## 11. Removal of "What else?" (2026-12-30)

The user decided on 2026-12-30 to remove the Experimental switch "What else?" (variant what-else). The switch Spec checks (spec-focus) stays, because the user wants it.

- No clear gain was measured. The recorded verdict of 2026-12-18 was inconclusive on 31 cases: d +2.1 points (0.0 to +6.5), usage 1.16 times the review without it.
- There is no idea to improve it.
- It turned off the Extra pass over changed tests (test-pass), which has a proven gain. Now only Thorough review turns that pass off.

What changed:

- The second turn of the finder, its prompt, its usage rule, the switch, and the verdict are gone. A review run has no live input now. Task sessions keep theirs.
- The fold keeps three switches: Companion edits and criteria, Spec checks, and Blind-spot checks.
- A stored profile drops the name on read and keeps every other edit. The next save stores the profile without the name. `PROFILES_VERSION` stays 13. A profile with test-pass and what-else on now runs the test pass.
- Every other profile gets the same prompt bytes, so `REVIEW_PROMPT_VERSION` does not change.
- The read side stays. "Details" of an old run still shows `summary.whatElse`, and `testPassOff` can still name "What else?".
- An old eval result with what-else keeps the class addon and its cost rule. An old recording with it cannot replay, because it changed the finder.
