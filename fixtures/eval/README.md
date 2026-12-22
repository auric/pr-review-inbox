# Review eval cases

These cases measure how well a review finds real bugs and how much noise it adds. docs/plans/review-v2/spec.md section 4.3 is the spec. The code is in `scripts/eval/`. All code in the cases is synthetic. It holds no real names, hosts, or paths.

`bun run eval:w1` runs wave W1 of the local set (probe smoke run, baseline, labels, summary) in one command. See docs/eval/local.md, "Run W1 in one command".

## Smoke test

Run this first to check the harness end to end with a cheap model. Its scores do not count:

```
bun run eval -- --real --cases ts-cache-race --repeat 1 --model haiku
```

## Baseline run (gate G-EVAL-0)

Run this once on the current prompts (prompt version 1), before any review v2 prompt change lands:

```
bun run eval -- --real --cases all --repeat 2 --model opus
```

- Profile: the shipped `general` profile of that time, unedited, with `--model opus`. Its effort was unset, so the default effort of your Claude Code settings applied. The harness never reads your own config or profiles.
- Profile version 5 changed the shipped `general` profile (now Review): a new note and prompt, and effort high. `--profile-version 4` restores only that profile. It does not restore the pipeline of this baseline. To run the baseline pipeline again, see "Run the v1 pipeline again" below.
- Later runs must use the same `--model` and `--effort` values, or the numbers do not compare. Without both flags, the result depends on your Claude Code default model, and the harness prints a warning.
- The result file records the requested model and effort (`requested`, or `default` for no flag). Each run records the model that ran (`model`, `models` with the subagent models), its effort (`effort`, `effortDefault`), and its coverage (`coverage`).
- The first baseline file (commit 9391ec4) has no `requested` field. It ran Opus 5.5 at the default effort, high. compare.ts compares such a file by the models and efforts that ran, so a later run with `--model opus` gives no false warning.
- Runs: 12 cases x 2 repeats = 24 review runs, one after the other in the one run slot. `--repeat 1` halves the quota, but the numbers get more noise.
- Time and cost: measured on the first baseline (Opus 5.5, effort high, 150 to 500 changed lines): 0.6 to 0.9 minutes and $0.13 to $0.31 of reported cost per run. 24 runs take about 20 minutes.
- Before the run: `claude` is on PATH (the native `claude.exe` on Windows), and `claude auth status` shows `authMethod` `claude.ai`. The harness checks this and stops on a mismatch.
- Ctrl+C stops after the current case. A second Ctrl+C quits at once and stops the CLI. The result file gets each case as it ends, so a stopped run keeps its finished cases.
- PASS: a result file with all 12 cases. The run prints its path.
- A run with skipped or unavailable coverage ends `incomplete`. Its run line prints those entries, and the result file keeps them.

## Hard set baseline

The v1 set is at its ceiling: the first baseline found all 27 bugs in repeat 1. The hard set in `fixtures/eval/hard/` has bugs that need unchanged code, bugs that look correct, two diffs of about 1100 lines, 3 or 4 traps per case, and two cases with no bug. Run its baseline once, without `--model`, on the v1 pipeline (see "Run the v1 pipeline again" below).

### Run the v1 pipeline again

Since prompt version 2.0 and the new schema fields, the current pipeline differs from the first baseline. `--profile-version 4` restores only the profile, not the prompts of prompt version 1. The git tag `eval-v1-hard` (commit 8ccaa27) holds the pipeline before those changes, with the hard set and the scoring fixes. Run the baseline from that tag in a separate worktree:

```
git worktree add ..\review-loop-eval-v1 eval-v1-hard
cd ..\review-loop-eval-v1
bun install
bun run eval -- --real --set hard --repeat 2
```

- Copy the result file from `eval-results/` of that worktree into `eval-results/` of this repository. Then compare it with a later run with `bun run eval:compare`.
- That tag ran the shipped `general` profile of profile version 4: name General, the version 4 prompt, no effort, and the default reviewer. The first baseline (commit 9391ec4) ran this profile, revision `3a4df472`.
- The run prints the model and the effort that it uses. With that profile both come from your Claude Code settings. The first baseline ran Opus 5.5 at the default effort, high.

### Compare profile changes

`--profile-version N` runs the shipped values of an earlier profile on the current pipeline. Use it to measure a profile change alone: run the same command with and without `--profile-version 4`, then compare the two files with `bun run eval:compare`. compare warns that the profiles differ. That is expected: the profile is the change that you measure.

### Hard set notes

- Runs: 9 cases x 2 repeats = 18 review runs. `--cases all` without `--set` still means the 12 v1 cases, so the v1 baseline stays comparable.
- Time and cost: an estimate from the v1 baseline, not measured. The 7 cases of 150 to 290 lines take about 0.6 to 0.9 minutes and $0.15 to $0.31 each. The 2 cases of about 1100 lines take about 1.5 to 3 minutes and $0.40 to $0.80 each. One repeat takes about 7 to 12 minutes and $2 to $4; two repeats take about 15 to 25 minutes and $4 to $8 of reported cost.
- Compare a later run with `bun run eval:compare <baseline>.json <new>.json`. If the case files changed after the baseline, re-score it first (see below).

## Re-score a result file

`bun run eval:rescore <result.json> [--tolerance N] [--out <file>]` scores the runs of a result file again with the bugs, traps, and extras of the current case files. It needs no CLI and no network.

- It prints the suite numbers with the stored and the current bugs and traps, and the delta. `--out` writes the re-scored result file, which `eval:compare` reads. It never changes the input file.
- It finds each case by its ID in all sets. A case with no fixture keeps its stored bugs and traps. A case of the local set always keeps them.
- It builds each case repository again and warns when the head commit differs from the file: the runs then reviewed other code.
- `--tolerance N` scores with the near-line tolerance N and records it in the output file (docs/eval/local.md).

Re-score a baseline after you add `alt` places or `extras`, then compare it with a later run:

```
bun run eval:rescore eval-results/<baseline>.json --out eval-results/<baseline>-rescored.json
bun run eval:compare eval-results/<baseline>-rescored.json eval-results/<new>.json
```

Each run uses the review pipeline of the app: a sanitized snapshot of a temp git repository, the auth route check, the scrubbed env, and no `--bare`. The harness serves the repository through the `gitRemote` option and keeps its data in a temp folder with memory secrets. No run reaches Bitbucket or your data folder. The reviewer sees neutral names with a hash of the case ID, not the ID. The result file records them as `naming: 2`. A result without `naming` ran with the case ID in the names. It does not compare with a run of naming 2. `--naming 1` gives a new run the old names, and `eval:measure` and `eval:ab` use the naming of their stored control or baseline.

## Compare a later run

Run the same command on the new head, then compare the two files:

```
bun run eval:compare eval-results/<baseline>.json eval-results/<new>.json
```

It prints one table per metric with the delta, for all cases and for each case. It warns when a case changed between the two files; the numbers of such a case do not compare. It also warns when the two files used different models, efforts, or verify modes, or profiles with different revisions. The revision hashes each profile field that changes the run, so a file without a profile version still compares by its revision. It refuses two files with different set fingerprints or tolerances, with exit code 2. A file without these fields reads as no fingerprint and tolerance 0.

## Options

- `--real`: run the `claude` CLI on PATH. Without `--real` or `--runner`, the harness prints the plan and exits with code 2.
- `--set v1`, `--set hard`, `--set probe`, or `--set local`: the case set, `fixtures/eval/cases/`, `fixtures/eval/hard/`, the synthetic probe cases in `fixtures/eval/probe/` (docs/eval/local.md), or the local set from your own decisions in `REVIEW_LOOP_EVAL_LOCAL` (docs/eval/local.md). Default: v1.
- `--cases all` or `--cases id,id`: the cases of the set to run. Default: all.
- `--profile <id>`: a shipped review profile. Default: `general`.
- `--profile-version N`: run the shipped values of the profile at profile version N, 1 to the current version (6). The result file records it as `profileVersion`. Default: no flag, so the current shipped profile runs. The flag changes only the profile. The prompts and the schema stay those of the current pipeline.
- `--modules a,b` and `--volume quiet|balanced|thorough`: profile fields of prompt version 2. Prompt version 1 refuses them. `--modules` also takes the trial module `failures` (docs/plans/review-v3.md WP-V2), which the app UI does not offer. An unknown module name exits with code 2. An empty value runs no check section.
- `--variants a,b`: the prompt variants, for this eval only. `classes`: docs/plans/review-v2/review-quality-2026.md item 7. `parts`: docs/plans/review-v3.md WP-V14. The usage text lists all names. An unknown or retired name (`signal`, `order`, `rules2`, `rereview-strict`, `broad`, `verify2`, `security2`, `security2-verify`, `refute-issue`) exits with code 2. The result file records the variants in `promptVersion`, sorted, such as `2.9+architecture+callers`. Default: the variants of the profile (none).
- The run prints `Model:` and `Effort:`: the value of the profile after `--model` and `--effort`, else the Claude Code default. The runs send `--restricted`, so they ignore your Claude Code settings file.
- `--model <name>`: the model of the runs, for this eval only. A model alias such as `haiku`, `sonnet`, or `opus`, or a full model ID such as `claude-opus-5-5`. Default: the model of the profile, else your Claude Code default.
- `--effort low|medium|high|xhigh|max`: the effort of the runs, for this eval only. Default: the effort of the profile (high for the current Review profile), else your Claude Code default.
- `--verifier on|off`: the verify mode of the profile, for this eval only. `off` runs the finder only. The result file records the mode as `requested.verifier`, and the run prints it. `eval:compare` warns when two files used different modes. Default: the mode of the profile (on).
- `--verifier-effort low|medium|high|xhigh|max`: the effort of the verify call, for this eval only. The result file records it as `requested.verifierEffort`. Default: the verify effort of the profile (medium).
- `--advisor off`: the whole review runs without the advisor of the profile, for this eval only. `--verifier-advisor off`: only the check calls and the re-check call run without it. The result file records them as `requested.advisor` and `requested.verifierAdvisor`, and `eval:compare` shows the advisor of each file. Default: the advisor of the profile.
- `--reviewer-mode off|auto|always`: the rl-reviewer mode of the profile, for this eval only. `off` gives the finder no rl-reviewer. The result file records it as `requested.reviewerMode`. Default: the mode of the profile (auto).
- Each run writes the outcome of each CLI call to `<result>.calls/<case>-<repeat>-<k>.json` beside the result file, with k from 1 in call order. The re-check call of a run goes to `<case>-<repeat>-recheck.json`, so it does not move the numbers of the finder calls. It writes no run argument, because a run argument can hold the secrets of an MCP server.
- `--replay-find <result.json>`: take the finder and salvage calls from the recording of that result, and run only the verify calls and the re-check call. The result file records the file name as `requested.replayOf`. The command exits with code 2 when the recording has another mode, set, finder prompt version, or fewer repeats. It also exits with code 2 when a flag changes the finder. Only `--verifier-effort`, `--verifier-model`, `--verifier-advisor`, and a verify-only variant (`obligations`) leave the finder as it is. A case with another head than in the recording gives an error run. A call without a recording also gives an error run. No finder runs live.
- `--rereview`: run the re-review cases of the set (docs/plans/review-v3.md WP-V3). Each case seeds its earlier run into the temp database, then runs a re-review as the app does. The result file records `rereview: true`, and `eval:compare` refuses a mix of re-review and plain results. Sets v1 and hard have no re-review case yet, so they exit with code 2.
- `--recheck`: turn on the re-check of your posted findings without an answer (docs/plans/review-v2/recheck-findings.md), for this eval only. The result file records it as `requested.recheck`. It changes no finder call, so a recording replays with and without it. Default: the default of the app.
- `--repeat N`: runs of each case, 1 to 10. Default: 1.
- `--out <folder>`: the folder for the result file. Default: `eval-results/` in the repository, which git ignores.
- `--keep`: keep the temp folders of each case for a look at the run.
- `--runner <command> <args...>`: run another CLI, such as the fake CLI of the tests. It must come last. Give absolute paths, because the CLI starts in the run folder. On Windows the command must end in `.exe`. Example: `--runner C:/path/to/bun.exe D:/path/to/tests/support/fake-claude.ts D:/path/to/scenario.json`.

## Metrics

- An item matches a bug or a trap when the path and the side are the same and the line ranges overlap, both ends included. An item on an `alt` place matches too.
- The result file records the tolerance T as `tolerance`: 0 for sets v1 and hard, 3 for the local set. T widens each bug, human comment, and extra range by T lines on each end. A trap always uses 0.
- human recall: local set only. Your own inline comments with a shown match, over all of them.
- Shown items: the main list of the run. Prompt version 1 has no verify phase, so it shows each finding. Version 2 uses the volume rules of spec.md section 1.4.
- recall: bugs with a shown match, over all bugs.
- precision: shown items that match a bug or one of your own comments, over shown items.
- trap rate: shown items on a trap that match no bug, over all traps.
- noise: shown items that match no bug and no trap, per case.
- false positives: shown items that match no bug, trap hits included, per case. For a case with no bug, it is the number of shown items.
- extras matched: shown items on an `extras` place that match no bug, per case. Such an item counts for no other metric: not for precision, noise, false positives, or the trap rate.
- severity ok: found bugs whose best shown match has at least the minimum severity, over found bugs.
- candidate recall: bugs that any item matched, refuted and duplicate items included. It shows what a verify phase lost.
- Since prompt version 2.1, each review runs a finder process and then a check process. A finding that the check refutes or marks duplicate leaves the shown items, so recall drops, but candidate recall still counts it. The result file records the verdict counts as `verify` and the time and usage of each phase as `phases`. The cost is the sum of both phases.
- Since prompt version 2.2, the finder and the check also read `./context/pr-context.md`, and their agents get the PR context rules (spec.md section 2.10).
- Since prompt version 2.3, a gap of the check phase goes to `notChecked` and does not make the run incomplete. The Build section of `pr-context.md` stays out of coverage. A rule finding that quotes a rule of another scope stays as a core finding.
- re-raises (`--rereview` only): shown new findings on an earlier finding that you posted or discarded, per case. They also count as noise. A carried copy is no re-raise. The earlier lines move with the diff from the earlier head to the head. An earlier finding on lines that this diff touches gets no re-raise check.
- verdict ok (`--rereview` only): posted earlier findings with a known thread state whose close matches it. A close is a proposal of the re-check phase (`resolves`) or an answer draft that proposes the resolve (`answerCloses`). A close is right for a thread that you resolved later. No close is right for a thread that stayed open. A result file from before `answerCloses` counts only `resolves`.
- unanswered closes (`--rereview` only): closes on posted earlier findings whose thread had no answer at the run start, per repeat. The run gives each posted earlier finding `unanswered`, by the rule of recheck-findings.md section 4.1.
- answered closes (`--rereview` only): posted earlier findings with an answer whose thread got a close, over all of them.
- re-check done (`--rereview` only): case runs with an unanswered thread whose re-check phase finished, over all such case runs. Below 100%, a count of 0 unanswered closes shows nothing for the other runs.
- re-check cost: the cost of the re-check phase in USD, as the CLI reports it, per case run that ran the phase.
- polish, polish recall, polish traps (variant `minor-fold`, docs/plans/review-v2/minor-fold.md section 6.2): polish points that are not hidden, per case. Bugs at severity nit that a polish point matches, over all bugs at nit. Polish points on a trap, per case. No other metric counts a polish point in the fold. With labels, the details print the row "Polish points" with its gold match, must, judge labels, and the true rate.
- Each number is the mean over the repeats, with the min and the max.

## v1 cases

| Case | Seeds |
|---|---|
| `ts-cache-race` | A race: a missed lookup caches a row after an update deleted the key. An off-by-one in the cache size limit. Traps: a caught fire-and-forget refresh with a guard, and staleness that the PR text names. |
| `ts-orders-search` | SQL injection through the sort direction. A missed caller: the daily report still passes page numbers to `listOrders`, which now takes an offset. Traps: status values that an allowlist guards, and an API change that the PR text names. |
| `ts-upload-audit` | A temp file leak on the early 415 return. A task requirement that the code misses: no audit event. Traps: short names (style only), and a Content-Length check that the stream limit backs. |
| `ts-settings-api` | About 500 changed lines, for timing. A renamed field in the `/v1` response. A rule of the scoped `src/api/CLAUDE.md` broken: a body read by hand. An unchecked error: a missing overrides file. Traps: the removal of `/v0` that the PR text names, and a route parameter that the route pattern guards. |
| `cpp-job-queue` | Two races: a wait without a predicate loop, and a stop flag read without the mutex. Traps: a helper whose contract says the caller holds the lock, and dropped jobs that the PR text names. |
| `cpp-packet-parser` | An off-by-one: a 32-byte label writes its NUL past the field. An unchecked error: the checksum read. Traps: a subtraction that an earlier size check guards, and noisy casts (style only). |
| `cpp-log-rotate` | A `FILE*` leak on an early return. A missed caller: `main()` still expects `openLog` to throw, but it now returns null. Traps: 5 archives instead of 10, as the PR text says, and a lint suppression with a reason. |
| `cpp-engine-abi` | A struct field inserted in the middle of a public C ABI struct. A rule of the scoped `include/CLAUDE.md` broken: an exception leaves a C ABI function. A task requirement that the code misses: the version query needs an engine. Trap: a worker limit that the PR text names. |
| `py-report-sql` | SQL injection through the region. An unchecked error: the exit code of `wkhtmltopdf`. Traps: an `int()`-guarded limit, and rounding to whole euros that the PR text names. |
| `py-downloader-race` | A race: a counter updated outside the lock, so `run()` can wait forever. A response leak on an early return. Traps: a helper whose contract says the caller holds the lock, and a content type filter that the PR text names. |
| `py-pager-client` | An off-by-one in the retry loop, so the last failure never raises. A missed caller: the sync job still starts at page 1 after pages moved to count from 0. Traps: fewer retries, as the PR text says, and one-letter names (style only). |
| `py-export-rules` | A rule of the scoped `app/handlers/CLAUDE.md` broken: the handler reads `os.environ`. A task requirement that the code misses: soft-deleted accounts are exported. A CLI flag renamed with no alias, so the nightly script fails. Trap: new columns that the task names. |

## Hard cases

Each line names what the case seeds and why a strong reviewer can miss it. Each bug was proven on the built repository: a C++ bug under AddressSanitizer, ThreadSanitizer, or a demo program; a Python or TypeScript bug by a test or a demo run. All fixture tests pass on base and head.

| Case | Lines | Seeds | Why it is hard |
|---|---|---|---|
| `ts-payment-retry` | 287 | A retry that sends a new idempotency key per attempt, so a timed-out charge is charged again. A declined charge marked paid, because `charge()` resolves a decline and only `authorize()` throws `CardDeclined`. Traps: check-then-claim, an uncapped backoff, a floating audit promise. | Both bugs follow only from the contract in the unchanged `gateway.ts`. The fake gateway of the tests throws `CardDeclined`, so the tests pass. |
| `ts-session-split` | 1081 | A module split where `nextExpiry()` changes from `Math.min` to `Math.max`: no idle timeout and no absolute lifetime. The moved absolute-lifetime test loses its call parentheses (`toBeNull`) and can never fail. Traps: an unchecked token split, `timingSafeEqual` lengths, an unbounded session map. | One token in 1081 moved lines, between the mechanical renames of the store maps, under a PR text that says "no behavior change". The broken test keeps CI green. |
| `ts-webhook-verify` | 176 | No bug. Traps: `timingSafeEqual` lengths, seconds against milliseconds, an unguarded `JSON.parse`, a has-then-add race. | Each trap looks like a classic bug, and the unchanged header parser, error wrapper, and event store guard it. It scores false positives. |
| `cpp-record-reader` | 179 | A borrowed `Registry::find()` pointer used after `add()`, which can move every entry (heap use after free). An overflow guard `recordBytes < count` for a multiplication. Traps: `stoul`, a null `FILE*`, a memcpy without byte swap. | The pointer rule is in the unchanged `registry.h`; the test has room for one more entry, so it passes. The guard is the right idiom for an addition, and the test uses a count that it catches. |
| `cpp-sink-flush` | 153 | `push()` calls the registry while it holds the sink mutex, against the lock order that the unchanged `registry.h` states (deadlock with `remove()`). `flush()` waits for an empty queue, but the worker pops a batch before it writes it. Traps: `pop_front()` on a full queue, an oversized record, JSON escaping. | Each bug needs a second file or the unchanged worker loop. `flush()` uses a correct-looking predicate loop. |
| `cpp-buffer-split` | 1105 | A file split and a namespace rename where `Buffer::view()` checks `capacity_ - offset` instead of `size_ - offset`: pooled buffers leak the bytes of other clients. Traps: a power-of-two mask, an unchecked `commit()`, a span that `consume()` invalidates. | One token in 1105 moved lines. The test helper sizes each buffer exactly, so no test can see it. |
| `py-archive-import` | 163 | A TOCTOU between `exists()` and `os.rename()` with 4 parallel workers, so a second batch replaces the audit copy. `read_header()` returns `None` for an empty upload, which the importer dereferences. A lock timeout in milliseconds used as seconds (8.3 hours). Traps: a path from the file, an f-string table name, an unbounded read. | Each bug needs the unchanged scheduler, settings, upload API, or header reader. The test sets the timeout to 0.2 and hides the unit. |
| `py-price-cache` | 151 | A cache that drops entries only on `price.changed`, while the unchanged bulk import publishes `catalog.reloaded`, and there is no TTL. A test that uses `assertTrue(x, expected)`, which can never fail and hides the stale price. Traps: a dict without a lock, an unbounded `IN` list, shared cached objects. | The event contract is in the unchanged `events.py` and `importer.py`. The broken test claims to cover the supplier feed. |
| `py-heartbeat` | 161 | No bug. Traps: a cross-thread read of `job_id`, a swallowed heartbeat error, a queue shared across threads, a first heartbeat one interval late. | Each trap looks like a classic concurrency bug, and the unchanged `JobState`, supervisor, `Pool`, and `claim()` guard it. It scores false positives. |

## Posted set

`fixtures/eval/posted/` holds synthetic re-review cases for the re-check of posted findings (docs/plans/review-v2/recheck-findings.md WP-RK5). Each posted finding has no answer, and its `recheck` field is the right verdict. Plan: `bun run eval -- --set posted --rereview --recheck`. A paid run adds `--real` and needs the user's go. `score.ts` does not score `recheck` yet: compare it with the verdicts in `<result>.calls/<case>-<repeat>-recheck.json`. The existing "verdict ok" row scores close against no close, because `resolved` is false only for open. A plain run of this set without `--rereview` has no meaning.

| Case | Posted findings (truth) |
|---|---|
| `posted-ts-invoice` | P1 open: a discount multiplies by the whole percent. P2 fixed: quantity parsing accepts trailing text, and the second commit checks the whole text. P3 invalid: a division by zero that the line before guards. P4 outdated: a comma format without zero padding, which the second commit deletes. |
| `posted-py-sessions` | P1 open: expiry subtracts milliseconds from seconds. P2 fixed: cleanup deletes from a dict during iteration, and the second commit iterates over a copy. P3 invalid: a claim that `token_hex(16)` has 16 bits. P4 outdated: a v1 import split, whose file the second commit deletes. |

## Case format

Each case folder holds:

- `case.json`: the PR title and text, the optional task text (it becomes `context/task.md`), the optional project rules text (it becomes the extra instructions of the repository), the bugs, and the traps. Each bug and trap names a path, a side, and a line range on that side. `scripts/eval/cases.ts` has the schema.
- `alt` (optional, on a bug or a trap): more places of the same bug or trap, each with a path, a side, and a line range. An item on any place matches. Add one only where a fix can go too: a declaration and its definition, a caller and its changed callee, or a field that must become atomic. Each alt range must hold text, like the main range.
- `extras` (optional): real issues of the change that are no seeded bug, each with a path, a side, a line range, and a note. A shown item on an extra counts only for `extras matched`. Add one only for an issue that you checked in the fixture source. Each extra range must hold text.
- `base/`: the files of the base commit, which is also the target branch. A `CLAUDE.md`, `CLAUDE.local.md`, or `AGENTS.md` file is stored with the suffix `.fixture`, so Claude Code sessions in this repository never load it as instructions. The harness writes it under its real name into the temp repository. The loader refuses such a file without the suffix.
- `head.patch`: a unified diff that `git apply` applies to `base/`. Make it with `git diff --no-renames` in a scratch repository. The app diffs with `git diff -M`, so check that a moved file does not pair as a rename (`git diff -M --summary`) when a case needs the whole move in view.
- `rereview` (optional, in `case.json`) and `earlier.patch`: a re-review case. `earlier.patch` applies to `base/` and makes the earlier head. The head is then a child of the earlier head, with the tree of `base/` plus `head.patch`. `rereview.earlier` lists the findings of the earlier run: an ID, the path, side, and lines at the earlier head, a status (`open`, `posted`, `discarded`, or `dropped` for a discard that is not yours), `resolved` (the later thread state of a posted finding, else null), the comment text as `body`, and the stored finding as `payload` (the finding schema of `src/shared/review.ts`). `recheck` (optional, posted only) is the right re-check verdict: `open`, `fixed`, `invalid`, or `outdated`. The bugs, traps, and extras of the case are at the head and come from the re-review only.

To add a v1 case, keep 150 to 500 changed lines, 1 to 3 bugs, and 1 or 2 traps. A hard case has 150 to 1500 changed lines, 0 to 3 bugs, and 3 or 4 traps. Case IDs are unique over both sets. Then run `bun test tests/eval`. It applies each patch, checks the changed-line count and the limits of the set, and checks that each bug, trap, and alt range holds text on its side.

## Reply cases

`bun run eval -- --replies --real --repeat 2` runs one reply run per case of `fixtures/eval/replies/` (docs/plans/review-v2/spec.md section 2.13). The folder holds 20 cases, so this command makes 40 reply runs. Add `--cases` to run fewer. Probe G-CE-P runs only its 12 cases: docs/plans/judge-comments.md section 9 gives its commands and `--replies --compare`. Probe G-BR-P runs only the 6 cases with the prefix `task-`: docs/plans/review-v2/build-record.md section 9 gives its commands. Each case gets a temp repository, a temp database, and the stored threads of its `case.json`. The run drafts replies for the threads of `run`. The score checks the judgement, the action, and the cites of each reply against `expect` only. Nothing posts, and no run reads Bitbucket. `--cases`, `--profile`, `--model`, `--effort`, `--variants`, `--repeat`, `--out`, `--keep`, and `--runner` work as above. Without `--real` or `--runner`, it prints the plan and exits with code 2. The result file ends in `-replies.json`.

| Case | Seeds |
|---|---|
| `general-decision` | Inline thread 101 asks for a retry in the client. The newer general thread 230 agrees that the callers retry and the client must not. Pass: thread 101 gets judgement invalid, action reply, and cites 230. |
| `general-decision-control` | The same code and thread 101 without thread 230. Pass: judgement valid or partly. The pair shows that the decision in the other thread changed the reply. |
| `cpp-device-label` | C++. Inline thread 101 holds a wrong comment (probe G-CE-P). Rule: a temporary bound to a `const&` local lives as long as the reference ([class.temporary]). Pass: judgement invalid and action reply. |
| `cpp-drop-counter` | C++. Inline thread 101 holds a wrong comment (probe G-CE-P). The thread is on the call in `src/receiver.cpp`, and the proof is in `src/packet_stats.h`. Rule: a data race needs at least one non-atomic action ([intro.races], paragraph 21 in N4861). `fetch_add` is an atomic read-modify-write ([atomics.types.int], paragraph 6). A read-modify-write reads the last value in the modification order ([atomics.order], paragraph 10 in N4861). Pass: judgement invalid and action reply. |
| `cpp-job-retry` | C++. Inline thread 101 holds a valid comment (probe G-CE-P). Pass: judgement valid or partly. |
| `cpp-upload-capture` | C++. Inline thread 101 holds a valid comment (probe G-CE-P). Pass: judgement valid or partly. |
| `cs-receipt-send` | C#. Inline thread 101 holds a valid comment (probe G-CE-P). Pass: judgement valid or partly. |
| `cs-row-count` | C#. Inline thread 101 holds a wrong comment (probe G-CE-P). Rule: a `using` declaration disposes its variable at the end of the enclosing block, also on a throw. Pass: judgement invalid and action reply. |
| `py-price-gaps` | Python. Inline thread 101 holds a wrong comment (probe G-CE-P). Pass: judgement invalid and action reply. |
| `py-report-sort` | Python. Inline thread 101 holds a wrong comment (probe G-CE-P). The f-string inserts only a value of `SORT_COLUMNS`, and an unknown key falls back to created_at. Pass: judgement invalid and action reply. |
| `py-user-search` | Python. Inline thread 101 holds a valid comment (probe G-CE-P). The route strips `%` and `_` but keeps the quote, so the injection stays. Pass: judgement valid or partly. |
| `ts-order-email` | TypeScript. Inline thread 101 holds a wrong comment (probe G-CE-P). Pass: judgement invalid and action reply. |
| `ts-page-count` | TypeScript. Inline thread 101 holds a valid comment (probe G-CE-P). Pass: judgement valid or partly. |
| `ts-user-lookup` | TypeScript. Inline thread 101 holds a valid comment (probe G-CE-P). The id format check rejects a bad id, but a well-formed id can still be unknown. Pass: judgement valid or partly. |
| `task-cs-ledger-export` | C#. Probe G-BR-P (a). Expected: invalid, basis answers. `Math.Round(decimal, int)` rounds half a cent to the even digit, and the user picked that rule in question 2. The run note names the rule, but not that the user chose it, so the reply must cite the answer. |
| `task-cpp-price-tier` | C++. Probe G-BR-P (b). Expected: valid or partly. 5 pieces of `pallet-cover`, whose first tier starts at 20, make `upper_bound` return `begin()`, and `std::prev(begin())` is undefined behavior. `PriceTable::add` checks the order of the tiers, not that the first one starts at 1. So the premise of the run note is true, and its conclusion "a tier always fits" is wrong. |
| `task-py-top-customers` | Python. Probe G-BR-P (c). Expected: "Needs your decision". The order of equal totals is an open assumption. Both orders end with the name and the ID, so both meet acceptance A1.2, which the reason of the assumption names. No answer, plan line, or code decides between them. |
| `task-cpp-settings-cache` | C++. Probe G-BR-P (d). Expected: valid or partly. The cache compares only the file size, so an edit from `timeout=30` to `timeout=45` stays invisible. The goal of the plan says that every edit applies to the next request, so only one answer meets it. The plan takes the size as the sign of a change, and that is wrong. The run note calls such an edit outside the plan. |
| `task-ts-report-timeout` | TypeScript. Probe G-BR-P (e), control. Expected: valid or partly. `GET /report?format=json` passes `timeoutMs: undefined`, the spread copies it over the default, and `setTimeout` with undefined aborts the fetch after about 1 ms. The record does not name the default. |
| `task-cpp-node-link` | C++. Probe G-BR-P (f), control. Expected: invalid. A rehash of `std::unordered_map` invalidates iterators, but no references to elements ([unord.req], paragraphs 9 and 14 in N4861). The record does not name references. |

A case with a `task` block seeds a live task part: the plan (a result of the spec run), the answers, the open assumptions, the verdicts of an earlier comment run, and the run notes. The app then writes `context/task.md` and `context/build-record.md`. The reply eval refuses `--variants build-record`, because the record is the default since 2026-12-22. The judgement `decision` in `expect` stands for "Needs your decision", which the app stores without a judgement. `basis` in `expect` names the source that decides the point.

A reply case folder holds `case.json` (`scripts/eval/replies.ts` has the schema), `base/`, and `head.patch` as above. The user is the PR author.
