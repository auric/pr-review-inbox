# Better review of changed tests and documents

Status: designed on 2026-12-22. WP-TD1 is built (user approval of 2026-12-22): the switch stays off by default, and runs record its new text as `blind-spots.2`. WP-TD2 is built (2026-12-24): the slices of a score and the output of `eval:mined check` count bugs by product, test, and document file. WP-TD3 is built (2026-12-24) as the hidden variant `request-scope`. It is not measured. WP-TD4 is not built. No paid run is approved.

**Decision:** do the prompt repair, but as a rewrite of the existing switch "Blind-spot checks", not a new feature. Make it a default only after a gain check on new cases. It is not the best lever for review quality (last section).

## 1. Is the guess right? Half.

All lines are in `src/server/review/catalog.ts`.

- **Not suppressed:** the list says only "a missing test, unless the Tests check is on" (798). No line forbids a defect inside a test. The switch already holds the clarification (884).
- **Tests and documents are never named:** neither in the review text (106-110) nor in the default checks (`security, concurrency, api, rules, intent`).
- **Documents are pushed to questions:** a trigger needs "the path through the code, and the wrong result" (774). Without one, "write a question for the author" (776).
- **Document risks get stuck:** the check confirms one only when the text is "false about the code at the head" (1991). Two documents that disagree never qualify.

Earlier evidence (`docs/eval/results.md`, 2026-12-09 and 12-10, Opus 5.5):
- The full run of the switch gave +9.4 points (0.0 to +18.2) at 1.25 times the cost, on its own design cases.
- In the probe before it, 5 of 7 false findings came from test rules (weak assertions, timing). So my lines exclude both.

## 2. Prompt change (inside the switch)

After line 774:
```
In a test, the wrong result is a hang, leftover state, a false failure, or a false pass.
In a document, the wrong result is the wrong code or action of a reader who follows the text.
```
Replace lines 888-889:
```
Review changed test code as code. Look for these defects:
- A step or an assertion fails, and the test then hangs, skips its cleanup, or hides the error.
- The test needs a port, path, locale, time zone, or test order that it does not set. Name the supported machine or run order that breaks it.
- An assertion that cannot fail, or a test that passes without reaching its assertion.
An assertion that is only weak or narrow is no defect.
For a defect in a test, set category to test and module to core. Set severity to minor, unless it stops the build or hides a wrong result of the change.
```
Keep 890-891, then add:
```
Also check each document alone for two passages that disagree, and for a rule that it uses but never defines.
Report an undefined rule only when two readers can build different things from the text.
Give path:line of both passages, or of the use without a definition. Report it as a finding. Do not ask the author which passage is right.
For a defect in a document, set category to doc and module to core.
```
Delete 892-894 (called functions): they gave 1 of 28 extra true findings. After 1992 add:
```
Two changed documents that disagree also confirm it.
```

Public basis: [Google's review guide](https://google.github.io/eng-practices/review/reviewer/looking-for.html), [test smells](https://testsmells.org/pages/testsmells.html), [flaky-test causes](https://mir.cs.illinois.edu/marinov/publications/LuoETAL14FlakyTestsAnalysis.pdf), and ISO 29148 (one reading, no conflicts).

Other switches:
- **Tests** still owns missing tests.
- **Spec checks** overlaps on contradictions, which is harmless.
- **Obligations** acts only in the check.

## 3. Check step

Yes, narrow the rule. After line 2059, in the check only:
```
A request excuses only the behavior that it names. A harmful side effect that the text does not name stays a finding.
```
- **Risk:** if all 6 false refuted findings came back, that is about +0.10 false findings per review, against a replay limit of 0.05. This line touches only one refute reason.
- **Low expectation:** a similar rule helped 0 of 4 times, and a broader one ("refute-issue") failed on noise.
- **Free help first:** set "Refuted findings" to "Show last" by default. They then sit in the "More" fold, about one per three reviews, and 11 of 17 judged ones were true.

## 4. Noise guard

There is a real crowding fault. The Drafts list sorts by bug class before severity (`src/web/review/model.ts:783`). A minor test hang marked "concurrency" therefore sorts above a blocker without a class. The `test` and `doc` categories put these findings last, with no code change. "Only what matters" already folds minor findings. I add no cap.

## 5. Packaging

- **Together:** all lines of section 2.
- **Apart:** the check line, because it replays cheaply.
- **Apart, display only:** "Show last", in the "Show unsure findings" package.

## 6. Measurement

**Set r9 cannot show this gain.** I assume that a third of the 25 "never raised" or "question" misses come back. That is +13 points on test and document bugs. On 70 bugs the smallest provable gain is 11 points, so about 86% of them would have to be in tests or documents.

**Seeds do not help either:** the baseline already finds 91% of them.

**Gain set:** mine later fixes that touch only tests or documents. Take every such fix, not only my defect kinds. Start with the 378 mined lines that had no blind check. Design agents never read them.

| Check | Bugs | Runs | Smallest provable effect | No advisor | Advisor |
|---|---|---|---|---|---|
| A. Harm: 40 used small cases, stored control, 2 new runs | about 52 | 80 | 13-point loss | up to $320 | up to $640 |
| B. Harm: 55 harder cases, 2+2 runs | 70 (122 with A) | 220 | 8.5 with A | $880 | $1,760 |
| C. Gain: new set, 2+2 runs | 60 | 184 | 12 | up to $740 | up to $1,470 |
| C with 4+4 runs | 60 | 368 | 9.6 | up to $1,470 | up to $2,940 |
| D. Check line: replay on A | none | 80 checks | no gain provable | about $130 | about $260 |

- **Gain rule (C):** at least +3 points, lower bound above 0, cost at most 1.4 times, at least 17 PR groups. Set r7 is the design set.
- **Harm rule (A, D):** no "harm" or "fail-fp" state, and the measured rise in false findings is at most 0.07 (D: 0.05). A misses losses below 13 points.
- **My choice:** A, then C if 60 bugs exist. Skip B, unless another test already pays for its control. Without C, it stays a switch.

## 7. Work packages, in order

1. **WP-TD1, `implementer`:** section 2.
   - Files: `catalog.ts`, `src/web/settings/profiles.ts` (help), the guide, the changelog. Reset the verdict with `eval:measure record blind-spots --not-measured`.
   - Tests: `tests/review/blind-spots.test.ts` (default prompts keep their bytes, new lines in each agent), `tests/ui/profiles.test.ts`.
   - Risk: users of the switch lose the called-functions rule.
2. **WP-TD2, `implementer`:** count bugs by product, test, or document file.
   - Files: `scripts/eval/score.ts` (`slices`), `mined.ts` (tally, kind `doc`). Reuse `globMatch` and `DEFAULT_TEST_GLOBS`.
   - Tests: one per file kind.
   - Risk: a wrong path rule shifts the counts.
   - Built: `fileKind` in `score.ts` is the one path rule. A document extension wins over a test folder. A `.txt` file is never a document.
3. **WP-TD3, `implementer`, after TD1:** the check line as a hidden variant.
   - Files: `catalog.ts`, `dto.ts`, `verdicts.json`, `run.ts` (`VERIFY_ONLY`).
   - Tests: `verify.test.ts`, and the finder prompt stays the same.
   - Risk: more false findings.
   - Built: `REQUEST_SCOPE_LINE` follows the line "In reason, name the guard" of the check rules. Each check agent gets it, also `rl-verifier`, the check salvage, and the second check.
4. **Main session:** the counts, then A and D, then the gain set and C.
5. **WP-TD4, `implementer`, after all paid runs:** "Show last" as default, because a profile change can invalidate the stored control.

## Is it worth it?

The repair is. A large paid test is not, unless the gain set is cheap: 36 of 38 misses are minor, 14 labels are doubtful, and one PR holds 11. The three "missing test" misses probably belong out of scope (`measurement.md` B7).

**Better for quality:** product bugs on r9, which people really had to fix. Read the product recall of its control first. If it is low, spend on higher effort, `lists2`, and `twice` there.

## Relies on

- The switch was designed from r6 misses, so r6 and r7 cannot prove a gain (`bug-set.md` section 8).
- A stored control needs `--control-range` after TD1, because `catalog.ts` changes (`measurement.md` B2).

## Unverified

- The one-third rescue rate, the 52 bugs in A, and two stored control runs there.
- Noise values come from Opus 5.5.
- Small-case prices are upper bounds. D is derived from `advisor.md`. Mining and blind-check costs are not included.

**Please get me two totals:** the 378 unchecked lines by kind of file, and the r9 control recall for product files.

I read no case content. In the blind-spots study I read only the result sections, not the miss analysis. I ran no tests.

CodeGraph: used 1 time (its output was cut, so I read the files directly)
