# What else: one more turn in the live finder session

Status: Removed on 2026-12-30 (user decision, experimental-switches.md section 11). The sections below describe the removed code. Before: Opt-in switch 'What else?' under Experimental (user decision 2026-11-29). The smoke passed on 2026-11-29. The pilot failed on 2026-11-29 on cost and noise. See docs/eval/results.md, section "2026-11-29 twice-small and what-else". The variants "second-look" and "lenses3" were removed on 2026-12-11 (experimental-switches.md ES1 and ES2). twice-small was removed on 2026-12-25, so only twice turns what-else off now.

- Pilot (10 cases, repeat 1, against r6): grounded recall 14 of 28 against 11.5 of 28 (+8.9 points), noise 1.60 against 1.10 (limit +0.11), cost 1.61x (limit 1.4x).
- Turn 2 alone gives 3 of the 14 must-finds at about $0.17 per case (6.6% of run cost) and +0.30 judge-true noise. This reading is an estimate from one repeat. The user decision is open.
- Confirm run (10 cases, repeat 2, 2026-11-29, judge-fp-only noise rule): it passes alone. Pooled with the pilot (3 repeats), grounded recall is 13.67 of 28 against 11.5 of 28, and the judge fp delta is -0.183. Cost is 1.413x against the limit 1.4x, so it fails by about 1 cent per case run. Turn 2 alone gives +1.33 must-finds per run at about +10% cost. See docs/eval/results.md, section "2026-11-29 noise rule change and what-else confirm run".

## 1. Idea

After the finder of a full review answers, the app sends one more user message to the same finder process. The process keeps its context, so the second turn reads the cached prompt and the files that the first turn already opened. The message asks for the defects that the first turn did not report, with a short checklist. The checklist comes from the miss analysis of 2026-11-28: PR text claims, spec contradictions, stated goals, and fragile tests.

The variant "second-look" (research/review-practice-2026-11-27.md R2) starts a fresh finder run that reads `context/first-findings.md`. Its pilot cost 2.2x. what-else reuses the live session, so the second turn pays mostly for cache reads and its own output.

## 2. Mechanism

- Option (a), live stream-json input in one process. Option (b), `--resume <session> -p`, is out: BRIEF.md section 3.5 says that a PR run never resumes a session, and a review run keeps `--no-session-persistence`.
- `claude.ts` RunSpec gets `followUp`. Only then does `prepare` add `--input-format stream-json` after `-p`. The prompt is the first stdin message, as for the live implement runs (part-session.md section 2.9, Gate B37 U104).
- The runner writes the follow-up when the first result event arrives with `structured_output` and no error. A message sent before that result joins the running turn (agent-sdk/streaming-vs-single-mode), so the runner waits for the result. Then it closes stdin at once.
- A first result without structured output gets no follow-up. The run then goes on as today, also to the salvage run at the turn cap.
- `RunOutcome` keeps the first turn in its usual fields. `RunOutcome.followUp` holds the verdict of the second turn: `classify` on the result events after the first turn. A time limit or a crash in turn 2 leaves the first turn completed. A cancel in turn 2 cancels the run.
- The loop guard writes no loop message to a review run. That message would reach the finder as an extra turn.

## 3. Prompt

The second user message (catalog.ts WHAT_ELSE_PROMPT). It names no PR text, because stdin never holds PR text (BRIEF.md section 3.5). The finder already read the context files.

```
Look again at the change for defects that you did not report. Check each item:
1. Does the PR text or a ticked checklist claim something that the diff does not do?
2. Does a changed spec, design, or plan contradict itself or the code?
3. Does the code meet each goal that the PR or the spec states, for example uniqueness or no data loss?
4. Do new or changed tests assert the behavior, or only a fragile detail such as a substring?
Report only new defects with a concrete trigger. Do not repeat earlier findings. Return no findings when you find nothing new.
```

The finder prompts, the argv without the flag, the stdin prompt, and agents.json stay byte for byte the same with the variant off (tests/review/what-else.test.ts, tests/review/prompt.test.ts).

## 4. Run flow (jobs.ts)

- Scope: a full review with one pass. A re-review, Explain, and every other run kind get no second turn.
- Precedence: twice and twice-small win, and the log names it. The live gate of claude.ts SESSION_GATES also turns what-else off. Until 2026-12-11, lenses3 won too, and what-else won over second-look.
- The second turn gives only its findings. Its answered list and its questions go before the judge: the same session can repeat those of the first turn, and an answer with a first-turn finding number would drop as a coverage gap. The judge gets no re-review items and no asked threads, so only the first turn makes reply drafts. `mergeFound` adds its findings after the first ones as pass 2, and the check runs with the group line, so a repeat of a first finding is a duplicate in its group.
- A failed second turn gets no salvage run. Its findings are missing, the first findings stay, and the coverage gets "The what-else turn failed: <kind>. Its findings are missing." The run is then incomplete, as with second-look.
- A cancel between the turns ends the run cancelled. No check runs.
- The run summary gets `whatElse: { found, failed? }`. `found` counts the candidates of the second turn before the check. `failed` is the error kind of the second turn, or "not sent" when the first turn gave no result with structured output.
- Usage: the find phase holds both turns. code.claude.com/docs/en/agent-sdk/cost-tracking (streaming input mode): `usage` covers one turn, and `total_cost_usd` is the running total of the process. So the cost of turn 2 is its total minus the total of turn 1, and the tokens add up. A crash result (`error_during_execution`) can carry zeroed totals, so it adds no usage.

## 5. Eval

- what-else changes the finder. `finderChange` reports "variants", so `--replay-find` and `--candidate-replay` refuse it against a recording without it, as for second-look.
- The fake CLI (tests/support/fake-claude.ts) answers each later stream-json message with the last result event. The scenario field `later` replaces fields of that event per message, with `waitMs` for a pause.

Smoke first (1 case, repeat 1), to check the CLI facts of section 6:

```
bun run eval -- --real --set local --cases <one case ID> --repeat 1 --variants what-else --effort medium --keep --out eval-results/what-else-smoke
```

Pilot (paid, user approves): the fixed 10-case natural subset of the lenses3 run (docs/eval/results.md, 2026-11-25), repeat 1, effort medium, against the same 10 cases of baseline r6 (20 runs):

```
bun run eval -- --real --set local --cases <the 10 subset IDs> --repeat 1 --variants what-else --effort medium --out eval-results/what-else
bun run eval:label -- <result.json> --real
```

Pass rule (fixed before the run):

- Grounded recall, with cross-file matches counted, at least +4 points above the r6 subset (41.1%), that is +2 must-finds (the user's rule). Reading of the implementer: at repeat 1 this needs at least 13 of 28 must-finds.
- Cost per case run at most 1.4x the r6 subset ($1.59, so at most $2.23).
- Report the noise rule (grounded noise per case at most 1.10 + 0.110) and the judge fp rule. They do not decide alone, but a fail goes into the verdict text.

Cost guess: each step of the second turn reads the whole cached context again, and the check gets more candidates. Expect 1.2x to 1.5x per case run, about $1.90 to $2.40, so the 1.4x limit is a real risk. The 10-case pilot then costs about $19 to $24, plus about $2 for labels.

## 6. CLI facts

The smoke run (1 case, repeat 1, 2026-11-29) answered these facts from its recorded finder outcome:

- Verified: a message after a result, with the review flags (`--agents`, `--agent rl-main`, `--json-schema`), gives a second result event with `structured_output`. So the CLI reads the queued message before it ends on stdin EOF.
- Verified: `total_cost_usd` in the second result is cumulative over the turns. The cost of turn 2 is its total minus the total of turn 1.
- Verified: `num_turns` restarts for each turn.
- Not verified: the scope of `--max-turns` across turns. Because `num_turns` restarts, the cap seems to apply to each turn. This is a guess.
- Not verified: the scope of `duration_ms` in the second result. The app reads it per turn, like `usage`.
