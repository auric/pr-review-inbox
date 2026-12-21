# Recheck unsure findings and check budget

Status: design of 2026-12-10. It covers the user's request about low-confidence findings. The user decided on 2026-12-10 that the check budget fix belongs here too. WP-CB1 and WP-CB2 are built and stay. WP-R1 was built and then removed on 2026-12-21 (user decisions of 2026-12-11 and 2026-12-21), because the paid probe failed: the recheck arm rechecked 14 findings and settled 2, and both were wrong; the plain arm settled 2, and both were correct; the probe cost $58.56. WP-R2 and WP-R3 are dropped. The check salvage tests are in tests/review/check-salvage.test.ts. The second check of a failed check keeps the prompt of the plain arm (catalog.ts secondCheckAgent).

## 1. Request

- The user wants few or no low-confidence findings. Claude should check a finding again when it reports low confidence.
- A later talk about such a finding is "half right" and changes the text a little. The user asks whether the main review can do this, and if not, why not.
- User decision of 2026-12-10: add one package for the check budget. It has three parts: a higher turn weight for risks, a salvage step for the check, and a failure line that names the half.

## 2. Answer: why not during the main review

- The verify phase is already the double-check. It gives "unsure" when "the code that you can read neither confirms nor refutes it" (catalog.ts:1798). The UI shows that as "Low confidence" (model.ts:666).
- Most unsure verdicts point to proof outside the snapshot. All 16 unsure slots of the eval miss analysis are of this kind (F7). By a keyword count, at least 6 of the user's 10 unsure findings are too (U7). A second check with the same files hits the same wall. Only a linked repository, an MCP tool, or the user's own fact settles this class.
- The rest gets less focus in the check than in a talk:
  - The check budgets about 3 turns per item and checks all items in one process, or 6 items per subagent call (F2).
  - A talk has up to 40 turns for one finding (F6) and used 12 to 25.
  - The check may set only the verdict and the severity, never the text (F3, F4).
- A talk also gets the user's message, which is a new fact. It may rewrite the text or withdraw the finding (F6).
- Each check is one noisy sample: a replay changes 7% of verdicts (F8). So a talk can disagree with the check without new facts.
- The text changes come from Discuss, not from the unsure state. Over 95 runs, 4 of 6 discussed findings were revised, in every check state (U-data).

## 3. Facts

| # | Fact | Source |
|---|---|---|
| F1 | The check is one more `claude -p` in the same workspace, run row, and run slot. Model: verifier model, else the profile model. Effort: verifier effort, else medium. The user's profile sets verifier effort high and maxTurns 2000. | jobs.ts:2003-2115, 2093-2094; catalog.ts:1902; config.json (keys only) |
| F2 | Turn cap: max(12, min(maxTurns, 10 + 3 × items)). Items are candidates, questions, and risks, plus 5 with obligations. Above 12 items, the check gives the work to rl-verifier subagents, 6 items per call. | jobs.ts:310, 2092; catalog.ts:1671-1672, 1826-1829 |
| F3 | Rules: "unsure: the code that you can read neither confirms nor refutes it. In reason, name what is missing." and "Look for no new problems." A candidate verdict has verdict, severity, reason ("one or two sentences", 1000 characters), and evidence. It has no title or body. | catalog.ts:1798, 1820; review.ts:157-171 |
| F4 | `capOf` turns unsure into check "unsure" and caps the severity at minor. It reads structured fields only, never the text. Display: at volume thorough every state is in main. At balanced, unsure goes to the fold unless show-unsure is on. | judge.ts:539-561; review.ts:290-304 |
| F5 | Thorough: the surviving copy is the better check (checked, then unsure, then unchecked). When the two halves agree on a point, no check state goes up. | judge.ts:1369-1373 |
| F6 | Discuss: a fresh process per message, with finding.md and discussion.md. finding.md holds the check reason. Turns: min(maxTurns, 40). Model and effort: the profile's. No subagents. Rules: re-read the code, follow the trigger again, upheld, revised ("Give the full new text in revision"), or withdrawn (also "when the user's context makes it not apply"). A revision waits for "Use the new text" or "Keep mine". | jobs.ts:1164-1191, 312, 1415, 1419-1420; context-files.ts:330; catalog.ts:1250-1263; review.ts:239-241, 396-410 |
| F7 | Eval unsure reasons, 16 slots: 10 proof in another repository or service, 2 runtime, 2 environment, 2 facts outside the repository. | research/miss-analysis-2026-12-05.md section 4 |
| F8 | A replay changed the verdict of a raised must-find in 8 of 110 cases (7%). No replay gain repeated. The verify-scope target stayed unsure: "The reason changed, but the outcome did not." | same, sections 4 and 7; docs/eval/results.md (verify-scope replay) |
| F9 | The unsure pool is 2.5 must-finds per run (4.2 points). show-unsure: d +4.2 (+0.8 to +7.8), c 1.00, j +0.073 against the limit 0.07. It showed 17 items in 82 runs: 5 must-finds and 6 judge false. After the scope cleanups, d is +5.2 (+1.0 to +9.8), not recorded. | miss-analysis section 5 and 11; review-ledger.md verdicts; results.md 2026-12-07 and 2026-12-08 |
| F10 | Lever 5, one more full check pass: +2.5 to +3.3 points at about 1.24x. Two more passes: 1.48x. | miss-analysis section 11 |
| F11 | Eval rule: a pass needs d of at least +4 points, d low above 0, c of at most 1.4, j of at most 0.05 (replay) or 0.07 (full), no case of the design set, and the final block. The noise rule counts judge false positives only. | scripts/eval/verdict.ts:68-72, 381-411; scripts/eval/score.ts:1013 |
| F12 | A verify-only variant can be measured by replay (`--candidate-replay`, `VERIFY_ONLY`) when the finder prompts keep their bytes. | scripts/eval/run.ts:309-332; catalog.ts:1773-1774 |
| F13 | Check failure: settle writes "The check did not finish: N findings are not checked." `mergeRuns` keeps only the first failed `verify.failed` and names no half. | judge.ts:1041-1047, 1440-1444 |
| F14 | Finder salvage: on max_turns, the notes (rl-main text and subagent reports) go to salvage-notes.md. Then one new process runs with 6 turns, no Agent tool, and no resume. The check has no salvage. | jobs.ts:1921-2000; catalog.ts:1852-1874; spec.md section 1.6 |

## 4. The user's own data (aggregates only)

Source: a read-only copy of the live database. Scope: the last 30 finished review runs (ids 175 to 224). 24 ran at prompt 2.9, 24 at volume thorough, and 22 as Thorough (two halves).

| Measure | Value |
|---|---|
| Candidates sent to the check | 107: 65 confirmed, 22 refuted, 14 unsure, 2 question, 4 unchecked |
| Shown findings by check state | checked 60, unsure 10, unchecked 18. Hidden: 7 refuted, 22 Thorough copies. |
| Unsure findings: what the user did | 7 posted, 2 accepted, 1 discarded, 0 left open |
| Unsure findings: severity and finder fields | 9 minor, 1 nit. Finder confidence low for 7 of 10. Evidence "unverified" for 8 of 10. |
| Spread | 4 of 30 runs. One large run holds 6 of the 10. n is small. |
| Discussed | unsure 2 of 10 (1 revised and taken, 1 withdrawn). Unchecked 3 of 18 (2 revised and taken, 1 upheld). Checked 0 of 60. |
| All 95 finished review runs | 6 discussed findings: 4 revised, 1 withdrawn, 1 upheld |
| Talk cost | unsure: mean $0.66 and 19 turns per talk. Unchecked: $0.60 and 16 turns. |
| Check cost share | $105.65 of $297.71 over the 30 runs (35%). The mean run costs $9.92. |
| Unsure reasons by keyword (no text read out) | 3 other repository or service, 3 runtime, environment, or config, 2 not available, 2 other. 0 of 11 name a budget. |

## 5. What was tried

| Variant | What it did about unsure findings | Result | Lesson |
|---|---|---|---|
| show-unsure | Shows unsure findings above nit in main at balanced. No new check. | inconclusive: d +4.2 (+5.2 after cleanup), c 1.00, j +0.073 (limit 0.07) | The unsure pool holds real bugs. The only failed condition is judge fp, from about 6 false items in 82 runs. |
| verify-scope | Verify prompt: give unsure, not refuted, when the proof is outside the run. Doc contradictions are defects. | inconclusive: d +0.8, j +0.073, replay | A prompt change to the check mostly moves verdicts by noise. Its target stayed unsure. Do not repeat it. |
| second-look | A fresh finder pass that reads the first findings, at half the turn cap. It did nothing about unsure findings. | fail-cost: c 2.00, d +10.7 (0.0 to +21.7) | A fresh full pass is too expensive. |
| what-else | One more user message in the live finder session. | inconclusive: c 1.16, d +1.6 | A follow-up in the same session is cheap because of the cache. Not used here (D-R2). |
| twice (Thorough) | Two halves. The surviving copy prefers checked over unsure. No agreement signal. | not measured. Gate T-P cost 1.97x to 2.26x. | Agreement of two finders is not a check. |
| twice-small | Second half only up to 650 changed lines. | inconclusive: d +3.3, c 1.42 | Not about unsure findings. |
| blind-spots | Finder rules. Its research (G3) shows that the check gives unsure when no file shows a test result. | inconclusive: d +9.4 (0.0 to +18.2), c 1.25, j +0.037 | Not about unsure findings. |
| Lever 5 (not built) | One more full check of all items. | estimate: +2.5 to +3.3 points at 1.24x | A full re-roll costs too much for its gain. Target only the unsure items. |

## 6. Is "unsure" budget pressure?

Not shown. The evidence:

- The check never sees its turn cap. No prompt line names a budget (catalog.ts:1789-1824; prompt.ts:196-220).
- A turn cap ends the check with no structured output. Then every item stays "unchecked", not "unsure" (judge.ts:868-871, 1041-1047). So budget pressure shows up as "Not checked".
- 0 of 11 unsure reasons name a budget. A keyword scan is weak proof (U7).
- The run with 10 of the 14 unsure verdicts had both halves above 12 items, so its check used 8 rl-verifier calls of 32 to 72 tool calls each. Those calls read a lot before they gave unsure.

The budget does cause "Not checked" (coordinator facts):

- There were 3 check failures in the 24 runs since run 189. All were turn caps, and all were in half 2 of a Thorough run.
- Risks have gone to the check since run 189 and count as items. In run 224, half 2 had 4 findings and 7 risks. It hit its cap of 43 after about 69 tool calls.

## 7. Options

| Option | What changes | Precision | Recall | Extra cost per run | Risks |
|---|---|---|---|---|---|
| A. Recheck inside the run (recommended) | After the check, one fresh process takes only the unsure candidates. It gets the first reason as a target, about 10 turns per finding, and the verifier model and effort. It may give confirmed, refuted (which demotes), or unsure with a "Missing:" line. | Up: false unsure findings are demoted. | Up for findings it confirms. The ceiling is the unsure pool (4.2 points), not reachable alone. | User data: about $0.31 per run (3%). Eval: about 1.05x to 1.10x (estimate, U5). | Each recheck can be just one more noisy sample (F8). The probe tests this against a plain re-verify. |
| B. Automatic talk per unsure finding after the run | Start a discuss run with a fixed message for each unsure finding. | Medium: a withdraw discards. | None at run time. | $0.66 per finding, measured, plus a workspace prepare each time. | Outside the main review. Every revision waits for a click. "Upheld" changes no check state. The eval cannot measure it. Talks share the run slot. |
| C. Change the verify prompt or budget so that it settles | More turns per item, or "do not give unsure until …". | Unclear: verify-scope gave j +0.073. | verify-scope gave +0.8. | 1.0x to 1.24x | Repeats a failed design. Pressure to decide gives coin flips on outside-proof items. |
| D. Hide or demote unsure findings by default | Fold or hide them at every volume. | Up | Down: the pool holds 4.2 to 5.2 points of must-finds. | 0 | The user posted or accepted 9 of 10. This removes findings the user uses. Rejected. |
| E. Use the Thorough halves' agreement | Raise the check state when both halves raise the point. | Unknown | Unknown | 0 (with twice), 2x without | A heuristic: agreement of two finders is not proof. Twice is opt-in. Rejected. |
| F. Same-session follow-up in the check process | After the first verdicts, send "check candidates N again" to the same process (the what-else mechanism). | Like A | Like A | Lower than A, thanks to the cache | The check is anchored on its own unsure. The runner needs a follow-up text that depends on the first result (claude.ts:91, 926-931). Keep it as a fallback if A is too expensive. |
| G. More context for the outside-proof class | Link the other repository (wave WLR), or give the issue tools. The check already gets the linked repositories (catalog.ts:620). | Up | Up | Varies | This is the only fix for the dominant class. It needs no new code. It is a user setup step. |
| CB. Check budget (user decision) | Risk weight 6 in the turn cap, check salvage, and a half name in the failure line. | Neutral | Fewer "Not checked" findings | Only on checks that need more turns | Thin notes can leave salvage empty (U4). |

## 8. Recommendation

1. Build CB first (WP-CB1, WP-CB2). It is a defect fix with no change to the main check prompt and needs no paid eval. It also removes the "Not checked" confound: a recheck needs a check that finished.
2. Build option A as a hidden variant "recheck" (WP-R1). Measure it with a small probe against a plain re-verify, then with a replay together with show-unsure.
3. Tell the user about option G. For a "Missing: <other repository>" line, link that repository. The check reads linked copies already.
4. Leave the text alone in the first build. Talks revise text in every check state, so a recheck alone cannot stop that (question Q1).

## 9. Design

### D-CB1. Risk weight in the turn cap

- New cap: max(12, min(maxTurns, 10 + 3 × (candidates + questions) + 6 × risks + 3 × 5 with obligations)).
- How 6 was picked. All runs below the split, from the stored tool events of the check:
  - 12 single-process runs without risks: a least-squares fit gives about 7.6 tool calls per process plus about 2.5 per candidate or question.
  - 8 runs with risks only, base 7.6 per process removed: a median of about 4.3 tool calls per risk (range 0.7 to 9.0).
  - So a risk takes about 1.7 times a candidate, and 3 × 1.7 ≈ 5.2. Round up to 6 for margin.
- A check against the failed halves. A half with about 3 risks gets 28 turns instead of 19. Half 2 of run 224 gets 64 instead of 43.
- Assumptions: turns scale with tool calls (U2), and risks split evenly between the halves (U3).
- Questions keep weight 3. No data isolates them.
- The log line of the check (jobs.ts:2052-2054) adds the cap, so the app log can be used to tune it.

### D-CB2. Check salvage

- Trigger: the check process ends with kind max_turns.
- Notes: the same notes as the finder salvage (rl-main text and rl-verifier reports), written with `salvageNotesFile`. The file is removed afterwards.
- Process: one new `claude -p` in the same workspace, run row, and run slot. It uses the verify schema without obligations, `SALVAGE_MAX_TURNS`, the verifier model and effort, no Agent tool, no skills, and the same MCP servers. It is no resume.
- Prompt: give a verdict only for a block whose verdict the notes support with path:line. Check a line with Read when not sure. Give no entry for any other block. Look for no new problems.
- End: settle reads the salvage verdicts. A block without a verdict stays unchecked, and its existing skipped line remains (judge.ts:508). coverage.skipped starts with "The check reached its turn cap (N). These verdicts come from its notes so far." The check phase holds the usage of both processes.
- No notes, or a failed salvage: the run ends as today, with `verify.failed`.
- Obligations of a capped check stay "not checked".
- Built rules (WP-CB2, spec.md section 1.6, check salvage):
  - A time limit with notes starts the same salvage, as for the finder (UX A). It gets SALVAGE_TIME_MS, and its line names Review run time.
  - The salvage line is a gap, so a salvaged run is incomplete.
  - The recheck reads the salvage verdicts. It never runs after a failed salvage or a check without notes.
  - A salvage result that fails the verify schema or holds no verdict counts as a failed salvage (U4: thin notes end as today).

### D-CB3. The failure line names the half

- In `mergeRuns`, each failed half adds its own line: "Run k of n: the check did not finish: …". The same text goes into coverage.skipped and the gaps.
- `verify.failed.text` gets the same prefix. When both halves fail, it keeps both texts, not only the first.

### D-R. Variant "recheck"

- D-R1 Trigger: the variant is on, the check completed, and at least one new candidate (not carried, not pre-existing) has the effective verdict unsure.
- D-R2 Process: one fresh `claude -p` in the same workspace, run row, and run slot.
  - It reuses ./context/candidates.md, so verdicts keep their candidate numbers.
  - ./context/recheck.md holds the first reason and evidence of each named candidate.
  - Turn cap: max(12, min(maxTurns, 10 + RECHECK_TURNS × k)), with RECHECK_TURNS = 10. The user's talks used 12 to 25 turns for one finding, and the recheck shares the setup reads.
  - Verifier model and effort, the same MCP servers, skills, and project instructions, no Agent tool. It is fresh, not a follow-up, so it is not anchored on its own first answer.
  - Events get the prefix "check:recheck:", and the job phase stays "checking".
- D-R3 Rules: the verify rules plus these lines:
  - A first check could not settle the named candidates, and ./context/recheck.md gives its reason for each.
  - Check each named candidate on its own: read the code at its anchor and follow its trigger again.
  - Look first for the proof that the reason names as missing. Search the callers, the tests, the config, the git history (rl-git), the linked repositories, and the issue tools.
  - Give confirmed or refuted only when a file or tool of this run decides it, with path:line.
  - Otherwise give unsure. Start the reason with "Missing:", then name the file, repository, service, or runtime fact.
- D-R4 It runs inside each half of a Thorough run (in `verifyPhase`). Running once after `mergeRuns` would save the cost of copies, but it needs a new item-level path. The eval runs one half, so both ways measure the same.
- D-R5 State of one named candidate:

| First verdict | Recheck outcome | Final |
|---|---|---|
| unsure | confirmed | checked. Severity from the recheck. `by` "rl-recheck". |
| unsure | refuted | demoted: status new, chip "Refuted", fold at quiet and balanced, main at thorough. Never discarded. |
| unsure | unsure | unsure. The reason starts with "Missing:". `by` "rl-recheck". |
| unsure | question, duplicate, a second verdict, or none | unsure, with the first verdict kept |
| unsure | the process failed or hit its cap | unsure, with the first verdicts kept. A notChecked line: "The recheck of N unsure findings did not finish. They stay unsure." Not a gap. |
| any | cancel | the run is cancelled, as today |

- D-R6 Summary: the verify counts show the final verdicts. `summary.verify.recheck = { asked, confirmed, refuted, unsure }`. The recheck usage adds into the check phase.
- D-R7 A hidden probe-only variant "recheck-plain" uses the same plumbing with the plain verify rules and budget (10 + 3 × k). WP-R3 removes it after the probe.

## 10. Work packages (run order; one implementer at a time; not parallel, because they share jobs.ts and judge.ts)

| Package | Tier | Files and symbols | Behavior | Tests | Main risk |
|---|---|---|---|---|---|
| WP-CB1 Risk weight and half names | implementer | src/server/review/jobs.ts (`verifyMaxTurns` at 310, call at 2092, log line 2052-2054); src/server/review/judge.ts (`mergeRuns` 1436-1444 and the merge of the halves' coverage and gaps); docs/plans/review-v2/spec.md (section 0 row VERIFY_MAX_TURNS, AC-R42); docs/plans/review-v2/risk-check.md (AC-R42) | D-CB1, D-CB3 | `verifyMaxTurns` unit test with risks and obligations. A `mergeRuns` test with half 2 failed shows "Run 2 of 2" in `verify.failed.text` and coverage. A test with both halves failed shows both lines. | Higher caps cost more, but only on checks that need the turns. |
| WP-CB2 Check salvage | implementer-xhigh | jobs.ts (`verifyPhase`, a new check salvage step modelled on `salvagePhase` 1925-2000); src/server/review/catalog.ts (a new salvage agent for the check); src/server/review/prompt.ts (its prompt); judge.ts (`settle` coverage line and phase usage); src/shared/run-log.ts (event prefix); spec.md section 1.6 and a new AC | D-CB2 | Fake CLI: a check with max_turns and notes, where salvage settles some blocks and the rest stay unchecked. A check with no notes ends as today. A failed salvage. A cancel during salvage. Half 2 of a Thorough run with salvage. | Thin notes in checks below the split (U4) leave salvage empty. That is no worse than today. |
| WP-R1 Variant "recheck" (hidden) and "recheck-plain" (probe only) | implementer-xhigh | src/shared/dto.ts `VARIANTS`; catalog.ts (`RECHECK_TURNS`, recheck rules, `recheckAgent`); prompt.ts (recheck prompt); src/server/review/context-files.ts (recheck.md); jobs.ts `verifyPhase`; judge.ts (`CheckRun.recheck`, `settle` overlay after line 875, `capOf` demote for a rechecked refute at line 920, `mark` with a `by` argument); src/shared/review.ts (`VerifySummary.recheck`); scripts/eval/run.ts `VERIFY_ONLY`; spec.md (new section and ACs); review-ledger.md row; tests/review/recheck.test.ts | D-R1 to D-R7 | Each row of D-R5. No unsure candidate means no recheck process. With the variant off, every prompt and schema byte is unchanged. Thorough: each half rechecks its own candidates. The replay accepts both variants. | The recheck may only re-roll (F8). The probe decides. |
| WP-R2 Profile switch | implementer | src/web profile editor (Experimental fold), switch help with the recorded verdict, README, `bun run screenshots` | Only after Q4. | tests/ui/profiles.test.ts | None. |
| WP-R3 Remove "recheck-plain" | implementer | dto.ts, run.ts, catalog.ts, tests | After the probe | Existing tests | None. |

## 11. Cheap checks before any paid run

1. `bun run check` is green after each package.
2. CB guard, no eval: the user's next 20 Thorough runs show 0 check turn-cap failures. The app log shows the new caps.
3. One real-CLI smoke on 1 case (about $3, estimate). The recheck runs, gives structured output, records its usage, and leaves the finder prompts unchanged.
4. Probe, small and paid, on dev cases only (r6 groups) that hold an unsure verdict in the wave-1 control:
   - Arms: "recheck,show-unsure" and "recheck-plain,show-unsure". Show-unsure is on so that unsure items are shown and get labels.
   - Replay class, 2 repeats, then eval:label on both arms.
   - Count only candidates that end unsure after the first check and carry a label.
   - A correct settle is a confirm on a must-find, or a refute on a judge-false item. A wrong settle is a refute on a must-find, or a confirm on a judge-false item.
   - Pass rule, fixed now: recheck correct minus plain correct is at least 3 items, and recheck wrong is at most plain wrong. The noise at a 7% flip rate on about 20 items is about 1.4 items (F8, U5).
   - The probe cases become the design set.
   - Stop when the probe fails.

## 12. Paid measurement plan

- Ship verdict: `eval:measure`, class replay, arm "recheck,show-unsure" against a fresh replay control (`--candidate-replay` with no variant), 2 repeats each. A fresh replay control removes the noise of the replay itself; verify-scope alone showed j +0.073 in replay (U9).
- Set: the holdout (new PRs) once it reaches its planned size. Until then, the 41-case natural set, with the probe cases marked as the design set.
- Rule: d of at least +4, d low above 0, c of at most 1.4, j of at most 0.05 (replay), no design-set case, final block.
- Information only: also record "recheck" alone. Its ceiling is the unsure pool (4.2 points), so it cannot reach +4 by itself.
- Honest expectation: inconclusive. The combination starts near show-unsure, at d +4.2 to +5.2 with j +0.073. A pass needs at least 2 of about 6 false items per 82 runs demoted, and no new ones. One item can decide it. The user then decides, as for show-unsure.
- Profile gap: the eval runs balanced, effort medium, one half. The user runs thorough, verifier effort high, twice. The eval cannot show the effect on the text quality of the user.
- Cost estimate (unverified): probe about $35 to $50, final about $130 to $150 with the fresh control and labels.

## 13. Invariants

- A verdict never changes the finding text (judge.ts:539-540). The recheck keeps this.
- A missing verdict keeps the earlier state (judge.ts:498-510). A missing recheck verdict keeps the first unsure.
- A refute that must stay visible demotes (judge.ts:548-549, 920). Every recheck refute demotes.
- Every check process runs in the sanitized snapshot of the run, never in the user's clone, never with `--bare`, and posts nothing (BRIEF 3.5).
- No await between the cancel check and `run()` (jobs.ts:2074-2075 pattern).
- A salvage is no resume (jobs.ts:1921-1922; spec.md section 1.6).
- A replay needs finder prompts that keep their bytes (catalog.ts:1773-1774). Both recheck variants change only the check.

## 14. Unverified

- U1 What `--max-turns` counts. Runs 178 and 196 finished with stored `num_turns` above their caps. judge.ts:453 says that the docs do not give the scope of num_turns.
- U2 Turns scale with tool calls, so the tool-call ratio sets the weight.
- U3 Risks split evenly between the two halves. The summary stores no counts per half.
- U4 A capped check below the split leaves usable notes. Text blocks are not stored, and half 2 of run 224 had no subagent reports.
- U5 The number of unsure verdicts per run in the eval, the size of the probe pool, and the recheck cost.
- U6 All three failures were in half 2: chance (1 in 8) or a cause.
- U7 The keyword classes of the user's 10 unsure reasons.
- U8 A targeted recheck beats a plain re-verify. The probe tests this.
- U9 `eval:measure` accepts a fresh replay control arm.

## 15. Questions for the user

1. Q1 Should the recheck rewrite the title and body when it confirms with another trigger? Recommended: no for the first build. Talks revise text in every check state, so measure the recheck first. Later option: store the rewrite as a pending "Use the new text" revision.
2. Q2 Should a recheck refute hide the finding or demote it? Recommended: demote. You posted or accepted 9 of 10 unsure findings. A demoted finding stays visible with the chip "Refuted".
3. Q3 Approve the paid spend: the probe (about $35 to $50), then the final replay only if the probe passes (about $130 to $150)? Recommended: yes, in that order.
4. Q4 If the final verdict is inconclusive, as expected: should "Recheck unsure findings" become an Experimental switch, off by default, turned on in your profile? Recommended: yes, as for show-unsure.

## 16. Left out

- A recheck once after `mergeRuns`. It saves the cost of copies and needs an item-level path. Revisit it if the cost per Thorough run matters.
- A recheck of open risks, of questions, and of carried findings in a re-review.
- An automatic talk per finding (option B).
- A "link this repository" hint parsed from a "Missing:" line.
- A progress line in the verify prompt for richer salvage notes. Add it in a measured replay only if U4 shows thin notes.
