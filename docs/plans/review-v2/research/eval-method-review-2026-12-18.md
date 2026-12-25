# Eval method review (Fable, 2026-12-18)

Source: a Fable review of aggregate eval data only (no case content), on main 4aab31c4. Baseline natural-r6/baseline-v10 (prompt 2.10, profiles 10). All 8 stored verdicts are old pairs (prompt 2.9, profiles 9). The numbers in section 1 are the reviewer's arithmetic, not a tool run. Decisions in this file wait for the user unless marked.

Status: the variants "verify-first" (section 4b) and "twice-small" were removed on 2026-12-25 (user decision of 2026-12-24, experimental-switches.md section 10).

## 1. Verdict on the method

- The estimators and the pairing are sound. B3 cannot give a "pass" today, and it gives "no-gain" only for the replay class. "Inconclusive" is the expected result of the design, not a sign of weak variants.
- A pass needs observed d ≥ max(4, 1.645 × SE) (verdict.ts:448-449). The gain that passes 80% of the time is that value plus 0.84 × SE, with SE = sqrt(V / M).

| Class (2 against 2 repeats) | V | M = 48 | M = 150 | M = 190 | "no-gain" for a real 0, at 48 / 150 / 190 |
|---|---|---|---|---|---|
| arms | 0.10 to 0.15 | +11 to +14 | +6.4 to +7.9 | +5.9 to +7.0 | about 20% / 35 to 46% / 41 to 54% |
| replay | 0.020 | +5.7 | +5.0 | +4.9 | 62% / 97% / 99% |
| rescore | 0.034 | +6.6 | +5.3 | +5.1 | 44% / 84% / 91% |
| add-on | 0.009 to 0.030 | +5 to +6 | about +5 | about +5 | not valid (weak point 3) |

- The +4 rule limits replay, rescore, and add-on. The sample limits arms. An arms variant with a real gain of 0 to +6 stays inconclusive about half the time, also at 190.
- Holdout today (about 39 must-finds, 9 groups): run no verdict there. 9 groups cannot carry a group bootstrap, and 27 of 40 raw must-finds sit in 2 groups (grow-set.md:62).
- One must-find per repeat is 2.1 points at M = 48. So +4 is two must-finds.
- A/A from the two repeats of baseline-v10: d = +2.1, 90% interval −8.2 to +13.2, V 0.202 at 1 against 1 (model 0.23). Scaled to 2 against 2, the half-width is 7.5 points; the stored arms half-widths are 7.2 and 9.1. Consistent.

Weak points, in order of effect:
1. The design rule is opt-in. Without `--design`, verdict.ts:445 counts 0 design cases, and record.ts:71 stores `design: false`. A re-record without the design file flips the flag.
2. The design rule compares case IDs, not PR groups (verdict.ts:537, 549; measure.ts:91, 282; record.ts:155). B8 says each later case of an r6 group is dev (measurement.md:107). Set r7 has 43 dev cases against 41 in r6, so 2 dev cases would count as holdout.
3. The add-on estimator is one-sided: d counts credits only (verdict.ts:205), so "harm" (verdict.ts:441) cannot fire. what-else shows d +2.1, but its runs show 13.5 must-finds against 15.0 of 24.
4. show-unsure cannot lose a hit (a rescore shows a superset). Its question is j: pooled +0.104 (+0.023 to +0.214). B3 has no state for "more hits, more noise".
5. B3 has no state for "same recall, cheaper" (a model swap) and none for a narrow-target switch.
6. j is a point gate inside its own noise. The limit +0.07 is about 3 judge fp per 41 runs. The A/A j is −0.024 (−0.195 to +0.146).
7. The judge prompt contradicts itself: tp needs "fix it before the merge" (label.ts:93), but severity low is "the fix can wait" (label.ts:104), and the rubric minor is "the merge can go on" (catalog.ts:884). 54 of 76 r6 bugs are minor. Judge Sonnet medium, matcher Sonnet low (label.ts:136-137). Agreement with the user about 71% (grow-set.md:146).
8. Truth is thin: 48 counted must-finds against 274 direct judge-tp findings that match none (grow-set.md:47). Set r6 has no origin marks (measurement.md:127).
9. Many looks at one set: about 10 variants against the same 48 must-finds. blind-spots was narrowed on dev, and its control repeat 2 (22 of 48) is the lowest 2.9 control repeat. Against 4 pooled control repeats, d is about +8.3. Expect shrinkage.
10. Stale records: verdicts.json stores no file path and no scope hash. The recheck entry says "No run on real pull requests yet", but G-RK3 ran live.
11. The replay guard checks the prompt version and profile fields, not prompt bytes (run.ts:376-381). catalog.ts changed by +169 and −28 lines since the baseline commit.

## 2. Paid runs

1. Verifier-model replay: do it, changed, about $56. Ran on 2026-12-19 as a swap arm with its own live control: inconclusive, d -10.4 (-20.4 to +0.0) points, c 0.75 (review-ledger.md item 6b).
   - Flags: run.ts:203-204 parses `--replay-find` and `--verifier-model`; `finderChange` (run.ts:345-355) ignores the verifier model.
   - Free checks first: count the must-finds that baseline-v10 raised and did not show (an old control gives 2.5 of 48, about 5 points: the ceiling of every verify-side change); confirm that the `.calls` folder holds all 82 runs; diff the default finder and verify prompt bytes between the baseline commit and HEAD, and run from a worktree at the baseline commit if they differ.
   - Two replay arms at 1 repeat each: the same verifier (a replay A/A that also removes CLI drift) and the new model. Shape: `bun run eval -- --real --set local --replay-find <baseline-v10.json> --verifier-model <m> --model claude-opus-5-5 --effort medium --repeat 1`.
   - Class arms (a model is no variant, verdict.ts:45-54); `--class replay` is refused (verdict.ts:63-66).
   - Decision rule, written before the run: accept the new verifier when the lower bound of d is above −4 and c falls.
2. Re-check replay: skip. It has no verdict class and no written command; the local set gives it 4 threads of 34 (recheck-findings.md:300-303). A live G-RK3 repeat cost $14 to $16.
3. A/A repeat alone: skip. Buy one fresh control repeat with the first arms run (rolling control, measurement.md:116).

## 3. Switches

| Switch | Proposal | Reason |
|---|---|---|
| blind-spots | Keep opt-in, measure first on holdout | Best signal (+9.4, lower bound 0.0), but dev-tuned. Free check: verdict against 4 pooled control repeats. |
| show-unsure | Keep the Show check box, stop measuring | About 2.3 more must-finds and 4.3 more judge fp per 41 runs. j over the limit. State the trade in the help. |
| obligations | Keep opt-in, no own paid run | d +2.1 (−1.1 to +5.7), cost 1.06, chance of +4 or more about 18%. Probe 8 of 8. Replay it on each new control recording. |
| what-else | Remove (user decision of 2026-11-29 made it a switch) | 0 and 1 credits per repeat, fewer shown must-finds than control, cost 1.16. |
| twice-small | Remove (hidden) | Cost 1.42 over 1.4; cannot replay (run.ts:373-375). "twice" covers the use. |
| twice | Keep opt-in, never measure under B3 | A cost choice. Two merged runs found 30 of 48 against 22 and 25. |
| spec-focus | Keep opt-in, measure later with a target probe | 10 cases, 1 repeat: SE 10 points. |
| style55 | Remove the hidden variant | Move its two fixes into the prompt fixes (4b). |
| git-history | Remove | d −14.6, cost 1.24; line-history replaces it. |
| handoff | Keep opt-in, measure by mechanism | Unread-file count on large cases. |
| architecture | Keep opt-in, never B3 | No natural truth; probe 3 of 3 seeds. |

## 4. Rewrites

### 4a. Measurement

| Step | Change | Writer | Check | Risk |
|---|---|---|---|---|
| a1 | No pass without a design set or a written waiver. Compare PR groups, not case IDs. Keep the dev groups in the label store root. | Opus xhigh | Unit tests, one mutation; the 8 stored pairs keep d, c, j. $0. | A wrong default blocks a model swap on dev. |
| a2 | `file#repeat` in the verdict (reuse union.ts:13, 49). Print the whole-run d beside the add-on d; "harm" reads it. | Opus medium | 4 free A/A pairs. $0. | Low. |
| a3 | Store file paths and the scope hash in verdicts.json; mark an entry stale on a hash change; re-record the five drifted verdicts with their design file. | Opus medium | $0. | Low. |
| a4 | New B3 states: "equal and cheaper", "target", "trade-off", and a futility stop. Needs a user decision. | Fable drafts, Opus xhigh builds | Replay the 8 pairs and the A/A. $0. | More ways to pass; fix the rules before the next paid run. |
| a5 | A sign-flip test over PR groups beside the bootstrap; warn under 20 groups. | Fable drafts, Opus xhigh builds | Simulation of grow-set.md 3.2 and the free A/A pairs. $0. | Low. |
| a6 | Fix the judge tp bar (label.ts:93 against :104). | Fable drafts, Opus high checks | Agreement with the user's post and discard decisions on r6; $6 to $30 per judge version; about 100 decided findings. | A new judge hash orphans 1,294 labels and moves every stored j. Use from the next baseline only. |

### 4b. Review prompt (clear defects only, catalog.ts)

- Verify side: :1932 says refuted when "the problem is not in the change", against :732 and :734 ("adds or makes reachable") and the exception at :693. :1950 gives the verifier the finder line "Give no nits" (:876); style55 fixes it (:720). A candidate without a trigger has no clear verdict (:1937, :1932 with :758, :1934).
- Finder side: "One exception" (:680) lands after the anchor rule (:734), not after the rule it excepts (:732); style55 fixes this at :733. The default finder never defines `risks`, but the check phase expects them (:1850-1852, :1861); only blind-spots defines one (:846-847). :729, :740, :758 give three outlets for an unsure point and no rule that picks one. The lens (:99) names no race and no security, but :747 and :883 do. :762 says "unless the Tests check is on", although the code knows the modules.
- Order: a default text change bumps the prompt version, which blocks the replay and the pooling with baseline-v10. Build the three verify fixes first as one verify-only variant and replay it on baseline-v10 (about $56; shows no harm when the lower bound of d is above −4). Ship the finder fixes in one batch with the next baseline (about $215).
- Writer: Opus xhigh edits (byte-pinned tests and `FORMER` tables must follow); Fable reads the result for contradictions. Remove style55 first.
- style55 was removed on 2026-12-19 (user decision of 2026-12-18). Rebuild its two fixes in the verify-fix variant: the finder puts the "One exception" pre-existing lines right after the rule that they except, and the verify prompt gets a nit line without the finder line "Give no nits". Commit c084d08b holds the old code.

### 4c. Grow the set faster

- Run the comment-head stage with the mirror cache: up to 22 new groups, about 45 to 60 must-finds, about 3 hours of user time (grow-set.md:145). Groups are scarcer: 9 against 45 needed.
- Prefer verify-side designs: replay reaches "no-gain" 97% of the time at about 150 must-finds.
- A stored control of 4 repeats makes 150 holdout must-finds enough (grow-set.md:120).
- Optional: an Opus high pre-triage proposes scope marks; the user confirms. Open: does a triage read count as a per-case read under B8?

## 5. Models per phase

Today: finder and verifier Opus 5.5 medium, judge Sonnet medium, matcher Sonnet low. Assumption (needs the user): a model or effort swap is not built from dev cases, so B8 lets it pass on r6.
1. Verifier Sonnet medium against Opus medium, by replay (section 2): cost at equal recall.
2. Verifier Opus high (`--verifier-effort high`), by replay, about $28 to $56: j and lost must-finds; d ceiling about 5 points.
3. Judge and matcher: Opus high and Fable on the user-decided findings, about $6 to $30; pick by agreement with the user.
4. Finder Opus 5.5 high against medium, verifier effort pinned. The only lever with large headroom (about 45% of must-finds missed). Arms on r6, 2 repeats plus 1 fresh control repeat, about $330 to $400; detects only +11 to +14.
5. Finder on Fable: only after step 4, and only with a cost over 1.4 accepted.

## 6. Actions

Free, in order: count raised-and-not-shown must-finds on baseline-v10; the blind-spots verdict against pooled controls, what-else and twice-small with `--class arms`; build a1, then a2 and a3; remove what-else, twice-small, style55, git-history after the user's OK; build the mirror cache and the comment-head set; decide a4 and the model-swap rule.

Paid, in order: verifier replay (two arms, 1 repeat, about $56); verify-fix variant replay (about $56); judge test (up to $30); finder effort arm (about $330 to $400); holdout check at 150 must-finds ($900 to $1,200).

Not checked: whether the user message defines `risks` for the default finder; the prompt version at HEAD; whether catalog.ts changes since the baseline touch default prompt bytes; the cost of a Sonnet or high-effort verifier and of a high-effort or Fable finder; the bootstrap undercoverage at 18 groups; the holdout count of about 39; whether line-history is on main. Every power number assumes V stays constant per must-find; holdout groups are denser, so expect about 10% wider intervals.
