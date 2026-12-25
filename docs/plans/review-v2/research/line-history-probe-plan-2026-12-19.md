# Line history: paid measurement plan (2026-12-19)

Status: the switch and the probe cases were removed on 2026-12-25 (user decision of 2026-12-24, experimental-switches.md section 10).

## Result 2026-12-19

- Gate A failed twice: the control found probe-payment-items in 3 of 3 runs at commit 743f2f10, and again at e2c2c7b2 after rewrite round 1.
- Gate B (the probe form) failed. The switch arm found the same targets as the control: 1, 2, 2 of 4 per repeat in both arms.
- Without probe-payment-items, both arms found 0, 1, 1 of 3. The clean case had 0 findings in both arms.
- The tool ran in 4 of 15 switch runs, 3 of them on probe-payment-items. 2 switch runs ended incomplete.
- Cost per case: control $0.300, switch $0.321. All rounds cost about $14.
- Stages 2 and 3 did not run.
- Decision (user, 2026-12-19): the switch stays opt-in. No more paid Line history runs follow.

Status: closed on 2026-12-19. Gate B failed (see Result). Nothing paid runs without the user's go. Sources: code reads, a free A/A verdict of natural-r6/baseline-v10 (repeat 1 against repeat 2), and dry runs of eval:measure and eval. Aggregates only, no case content.

## Answer first

- Goal C3 "target" fits the switch. Goal "gain" does not fit, and C5 refuses it on r6 below 4 blocks.
- On set r6, no narrow slice can reach a decisive state. C0 needs 17 PR groups, and r6 has 18 groups with counted must-finds.
- Stage 1 is a probe in the C3 probe form, $8 to $25. Stage 2 counts tool use on 10 natural cases, $36 to $62. Each stage decides go or stop.
- Stage 3 is an r6 guard wave, $410 to $630. It runs only after stages 1 and 2 hold and after one tool fix.
- No result of this plan makes line history a default (C3). The switch stays opt-in, or the user removes it.

## 1. Goal and verdict rule

- line-history is class arms. It is in neither VERIFY_ONLY (run.ts:336-339) nor ADD_ON (verdict.ts:73).
- Gain does not fit. The switch helps few PRs, and r6 has no truth for "the reason of an earlier change" (line-history.md:255).
- The C5 dry run with --v-from baseline-v10 gives 1.645 × SE_B = 7.5, 6.2, and 5.3 points at 2, 3, and 4 blocks. The limit is 6.
- Target state (C3), on the slice: d ≥ +4 and d.low > 0 with the C0 counts, or the probe form. Off the slice: d.low > −4, c ≤ 1.4, j ≤ +0.07.
- Probe form: the variant finds 75% or more of the targets in each of 3 repeats. The control finds fewer. The clean probe cases get 0 judge fp. The probe must not be the one that shaped the variant.
- Drop states: fail-cost (c.low > 1.4), fail-fp (j.low > +0.07), harm (d.high < 0, on or off the slice), and no-gain (d.high < +4 on the slice). Each needs the C0 counts.
- A failed probe form is not a B3 state. It is evidence for the user's decision to keep or remove the switch.

## 2. The target slice

- No metadata marks "the reason for old code matters". A case has only id, group, large, hasTask, clean, changedLines, and language (score.ts:199-222).
- SLICES is a closed list: large, small, task, no-task, clean (src/shared/verdicts.ts:31).
- The free A/A on r6 gives: 41 cases, 25 PR groups, 18 groups with counted must-finds, M 48 per repeat, and V 0.202.
- Slice large: 9 cases, 5 groups, 16 must-finds. Slice small: 32 cases, 13 groups, 32 must-finds. Slice task holds all 41 cases. Slice clean holds 3 cases and no must-find.
- A target arm counts the groups of its slice (verdict.ts:586-595) against MIN_GROUPS 17 (verdict.ts:111). Below 17, every state becomes inconclusive, also fail-cost and harm.
- So an r6 slice needs 17 of the 18 groups. No narrow r6 slice can decide anything, at any price.
- Risk example: the A/A on slice large has no real change, but it gives d +6.3 (0.0 to +14.3) over 5 groups.
- So the plan needs no user list of r6 cases. A new case.json field changes the set fingerprint and orphans the labels and stored controls (cases.ts:207-211, :257-262).
- The smallest useful slice is a new probe set, P-LH2: 4 target cases and the existing clean case, 3 repeats per arm. With 4 targets, the form needs 3 of 4 in each repeat.
- The P-LH cases cannot serve. Their control found 9 of 9 (line-history.md:252), so "control fewer" cannot hold.
- P-LH2 design from code facts: the reason is only in the body of an older commit. A later commit touches the same lines, so git_blame names the later commit. git_log prints only the subject (git-mcp.ts:221). git_line_history lists both commits with full messages (line-history.md 2.2).
- P-LH2 can prove one thing: on synthetic cases, the tool reaches a reason that the plain git tools miss.
- P-LH2 cannot prove a recall gain on real PRs, a benefit from the tracker key lookups (the eval has no issue tool), or the cost on real PRs.

## 3. Commands

Environment for each paid step (bash). Start no step while another wave runs on the same account.

```
export CLAUDE_CONFIG_DIR=<account config folder>   # the user decides; unset it for the default config
export REVIEW_LOOP_EVAL_LOCAL=<frozen r6 set folder>
export DISABLE_AUTOUPDATER=1
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
claude --version
claude auth status   # authMethod must be claude.ai
```

Stage 1, from a clean checkout with WP-LHM1. `<P-LH2>` is the comma list of the 5 probe case IDs: `probe-contact-sync,probe-import-worker,probe-payment-items,probe-status-frames,probe-hist-search-pages` (the last one is the clean case). Without `--real`, a command prints its plan and runs nothing.

```
bun run eval -- --set probe --cases <P-LH2> --repeat 3 --model claude-opus-5-5 --effort medium --out eval-results/line-history/p-lh2-control
bun run eval -- --real --set probe --cases <P-LH2> --repeat 3 --model claude-opus-5-5 --effort medium --out eval-results/line-history/p-lh2-control
bun run eval -- --real --set probe --cases <P-LH2> --repeat 3 --model claude-opus-5-5 --effort medium --variants line-history --out eval-results/line-history/p-lh2-new
bun run eval:label -- eval-results/line-history/p-lh2-control --real
bun run eval:label -- eval-results/line-history/p-lh2-new --real
bun run eval:compare -- <p-lh2-control result.json> <p-lh2-new result.json>
bun run eval:measure -- record line-history --probe "<one sentence, at most 20 words>"
```

- Run the control first. Rewrite each target case that the control finds in 2 of 3 runs (remeasure.md:108). Stop after 2 rewrite rounds.
- No real run has used the variant yet: p-lh holds only control folders, and Gate B40 is open. So the first variant run is the pre-flight. Stop if it ends on the init check (claude.ts:627).
- Freeze LINE_HISTORY_LINES (catalog.ts) from stage 1 to the end of stage 3. A change voids the probe form.

Stage 2, with WP-LHM2. `<IDS>` holds the 10 case IDs of the design subset, from `cases[].id` of the natural-r6/pilot-gh result file. These are plain runs and not a wave, so no gain arm starts against C5. Do not record the result.

```
bun run eval -- --real --set local --cases <IDS> --repeat 1 --model claude-opus-5-5 --effort medium --out eval-results/natural-r6/line-history-usage/control
bun run eval -- --real --set local --cases <IDS> --repeat 1 --model claude-opus-5-5 --effort medium --variants line-history --out eval-results/natural-r6/line-history-usage/arm
bun run eval:label -- eval-results/natural-r6/line-history-usage --real
bun run eval:measure -- verdict <control.json> <arm.json> --class arms --no-design-waiver "usage count only"
```

- Gate: go to stage 3 only if variant runs call git_line_history and c.value ≤ 1.4. With no call, d says nothing about the tool.

Stage 3, from a clean checkout with WP-LHM3. Give no `--design` and no waiver: fail states still stop the arm, and WP-LHM3 blocks each positive state.

```
bun run eval:measure -- --arms line-history@all --goal 1=target --slice 1=probe --blocks 2 --model claude-opus-5-5 --effort medium --results eval-results/natural-r6/line-history-guard
bun run eval:measure -- --arms line-history@all --goal 1=target --slice 1=probe --blocks 2 --model claude-opus-5-5 --effort medium --results eval-results/natural-r6/line-history-guard --real
bun run eval:measure -- record eval-results/natural-r6/line-history-guard
```

- To continue a cut wave, run the same `--real` command again (measure.ts:62).
- At 2 blocks, the SE of d is 4.6 points. For a real 0, d.low > −4 holds only about 22% of the time. A real loss of 8 points gives harm about 54% of the time. The likely result is inconclusive, with c and j.

## 4. Cost and time

Sources: baseline-v10 cost $204.45 for 82 runs ($2.49 per run, $94 to $110 per 41-case repeat, 180 to 201 run minutes per repeat). On the same cases, the control of the default-config wave of 2026-12-19 costs 1.34 to 1.40 times baseline-v10, with run times 1.14 to 1.21 times as long (partial: 15 and 11 cases). P-LH cost $11.49 for 36 runs. The 10-case subset costs $18 to $20 per repeat at baseline-v10.

| Step | Runs | Plan dollars | Hours of run time |
|---|---|---|---|
| Stage 1, P-LH2 | 30, plus up to 2 control rounds of 15 | $8 to $25 | 1 to 2 |
| Stage 2, usage | 20 | $36 to $62 | 1.3 to 2 |
| Stage 3, 2 blocks | 164 at most | $410 to $630, plus labels | 12 to 18, plus labels |
| Stage 3, 1 block (cheaper screen, wider c and j) | 82 | $205 to $315 | 6 to 9 |
| Not proposed: gain on all r6, 4 blocks | 328 at most | $820 to $1,260 | 24 to 36 |

- Futility: goal target has no futility rule (verdict.ts:556). Stage 3 saves only on a fail state at block 1, which reads the 95% interval (measure.ts:407-411). Such a stop saves 82 runs, $205 to $315.
- The stage gates give the main savings. A failed stage 1 or 2 saves all of stage 3.
- Gain at 4 blocks is the only route on r6 that can decide without a tool change. Its block 1 futility bound is about +1.7 points (SE_1 6.5). It stops there about 60% of the time for a real 0, and 35% for a real +4. Expected cost at a real 0 is about $350 to $490. It answers the wrong question for a narrow switch.

## 5. Tool gaps

- G1 blocks stage 2. No result field counts git_line_history calls, and only the `.calls` events hold them (line-history.md:250). Fix WP-LHM2: runFacts (run.ts:453-461) counts these tool events per phase, beside agentCalls.
- G2 blocks stage 3. No slice puts the whole natural set off the slice. Fix WP-LHM3: a new slice "probe", with no case on it. judge and verdictOf read groups, d, c, and j from the off side and skip no-gain. A fixed reason, "the on-slice condition is the probe form (C3)", keeps the state from target. So the fix adds no way to pass.
- G3. The probe form is not built (verdict.ts:639-640). No code: read it by hand from eval:compare and eval:label, and record it with `record --probe` (record.ts:34).
- G4 is optional. A user list of r6 cases needs `--cases-from` to read a plain ID list (verdict.ts:816 reads a result file). Skip it, because no r6 slice meets C0.

## 6. Reuse of a stored control

- A wave always runs its own control (measure.ts:53, :672-696). So a stored control cannot join a new wave.
- Outside a wave, B8 allows a stored control with 1 fresh control repeat and the A/A check (measurement.md:158-161). It also needs the same model, effort, profile revision, prompt version, CLI, account, and config folder.
- Reuse saves 1 control repeat, $102 to $143. The A/A check gates d only. Between sessions, c and j drift by about the size of the guards: c 1.08, and j +0.061 against the limit +0.07 (A6).
- Recommendation: do not reuse. Use the control that the wave runs itself.

## 7. Work packages, in run order

| Step | Tier | Files | Change | Proof | Main risk |
|---|---|---|---|---|---|
| WP-LHM1 | implementer-xhigh | fixtures/eval/probe/probe-contact-sync, probe-import-worker, probe-payment-items, probe-status-frames (new, built), tests/eval/probe-hist.test.ts, docs/eval/local.md | 4 new target cases by the facts of section 2. P-LH stays as it is. | Tests by git commands: the reason is only in an older body; blame at the head names a later commit; git_line_history lists the reason commit. The old probe cases build the same commits. | The answer leaks into the diff, a subject, or the task text. The builder is shared with the stack and submodule cases (cases.ts:413-419). |
| WP-LHM2 | implementer | scripts/eval/run.ts, scripts/eval/score.ts (CaseRun field), the runFacts test | G1 | A synthetic event list gives the count per phase. Control mutation: count the find phase only, and the test turns red. | The tool name in the events (unverified). |
| Stages 1 and 2 | runner, paid, user go | Results and the probe sentence | Section 3 | The probe form by hand; the call share | Rewrite rounds raise the cost. |
| WP-LHM3 | implementer-xhigh | src/shared/verdicts.ts, scripts/eval/verdict.ts, tests/eval/verdict.test.ts, measurement.md B3 | G2 | The stored pairs and the A/A keep their states. An arm with the probe slice stops on fail-cost at block 1 with 18 groups. Control mutation: read the groups of the empty slice, and the test turns red. | A wrong side read hides an off-slice harm. |
| Stage 3 | runner, paid, user go | Results, verdicts.json, ledger block | Section 3 | The record step | Token limits on the shared account. |

## 8. Open questions for the user

1. Which account and config folder run the paid steps?
2. Can we read the probe form by hand and record it with `--probe`?
3. WP-LHM1 writes synthetic probe case files. May an implementer write and read them?
4. r6 is dev (B8), but line-history was not built on r6 cases. Does a target claim need a written waiver? A `--design` file of r6 blocks each positive state (verdict.ts:658-659).
5. If a gate fails: remove the switch as git-history was removed, or keep it opt-in for the tracker path? Gate B40 (about $1) is still open.

## 9. Unverified

- The 1.34 to 1.40 cost ratio. It comes from 15 and 11 cases of a running wave.
- The c of line-history, because no run exists. The label cost of each step.
- That P-LH2 cases can beat the plain git tools. P-LH could not.
- That eval:compare prints the found targets per repeat.
- That HEAD 0efcdaba keeps the default prompt bytes of 5147b77ae595.
- The probabilities. They assume V 0.202 from one A/A pair and a normal d.
