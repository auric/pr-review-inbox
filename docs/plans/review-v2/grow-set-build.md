# Grow the holdout set: triage tool and comment heads (plan, 2026-12-20)

Status: approved on 2026-12-20. WP-T1 (`eval:triage`) is built. P0 waits for the user. The user chose on 2026-12-20 to grow the eval bug set, because at 48 counted must-finds no review change can pass unless it gains +11 to +14 points. Open questions are in section 6. `<r6>`, `<r7>`, and `<r8>` are the local set folders.

Summary: the mirror needs no code. The real gaps are a triage tool and a holdout counter. The r7 triage kept 1 of 12 comment must-finds, so the comment-head stage will likely give about 5 must-finds, not the 45 to 60 of grow-set.md. PR groups limit the target before must-finds do.

## 1. What the mirror cache and the comment-head stage are

- Mirror cache: a folder of `git clone --mirror` copies of the user's repositories, in the app cache layout `<project>/<repo>.git`. Each copy borrows the app cache objects through `objects/info/alternates`. The builder reads it as `--cache` and runs only `cat-file`, `diff`, and `merge-base` on it.
- The mirror exists only as manual steps (docs/eval/local.md:122-134). No code makes or updates it.
- The builder side is built and tested: the per-repository cache path (scripts/eval/local.ts:1218), the `--cache` default (local.ts:1573), and a hand-made mirror with alternates in the tests (tests/eval/local.test.ts:2006-2024).
- Comment-head stage: a `--freeze` build makes a case from each orphaned root line comment of another reviewer, at a PR head with no review run (local.ts:584-607, 1236-1277). Each comment is one minor must-find with origin `comment`. MANIFEST `commentHeads` holds the counts (local.ts:1477-1483).
- After the build, the user marks each comment `void` or keeps it in the root `labels/scope.json` (scripts/eval/label.ts:317-355).
- Built: WP-GS1 to WP-GS3 (fb2fa9d8, 3bd6d9d1, 3fad97d0).
- r7 (2026-12-11, from r6, with the app cache): 75 comments pass the rule, at 40 heads. 13 comments joined 7 cases with 12 must-finds. 62 comments have a commit that is not in the app cache.
- Missing: code that makes or updates the mirror; a tool that lists the must-finds of a new build that need triage, with their code lines; a safe way to write marks (today a hand edit of JSON, and label.ts:351 throws on a wrong key); a command that prints counted holdout must-finds and PR groups (grow-set.md:223 names this count as the stage exit).
- Doc defect: local.md:128-130 writes the alternates line first, then runs `remote update` each month. A later fetch can store new objects only in the app cache, and commits do leave the app cache (grow-set.md:61), so the mirror can break.

## 2. Work packages (one at a time, in run order)

- P0, user step, no code. Make the mirror with local.md steps 1 to 4. Build a throwaway set into a temp folder. This measures how many of the 62 comments the mirror recovers before anyone spends triage time. Proof: the "Comment heads" line shows fewer than 62 comments with a commit that is not in the cache. Risk: which server refs a mirror holds is unverified (integration-check.md:54). PR heads after a squash merge or a force push may be missing.
- WP-T1 `eval:triage` (implementer). Needed every month, whatever P0 shows.
  - New: `scripts/eval/triage.ts`, `tests/eval/triage.test.ts`. Changed: `package.json`, `scripts/eval/label.ts` (export `scopeFile`), `scripts/eval/verdict.ts` (export `biased`), `docs/eval/local.md` (triage steps; mirror step 5 deletes the alternates line before `remote update`, then writes it again).
  - `triage -- sheet --set <folder>`: lists the must-finds of new cases only (case IDs not in MANIFEST `frozen.ids`), with `mustFind` at balanced, skips bugs that have a root mark, comment items first. Each entry: case ID, gold key, source, origin, path, side, lines, text, ±3 code lines from the case bundle, and a `mark:` line. Writes `<set>/labels/triage-sheet.md`, refuses to overwrite it, prints counts only.
  - `triage -- apply --set <folder> [--blank void]`: accepts `keep`, `void`, or a module ID per entry; checks each key as label.ts:351 does; merges marks into the root `scope.json`; refuses a mark on a frozen case and any change to an existing mark; idempotent; prints counts by mark and blanks left.
  - `triage -- status --set <folder> --dev <first set folder>`: splits dev and holdout with `designIds`; counts a must-find when it is not a nit and has no mark; prints counted must-finds, PR groups, and cases with no counted must-find, for dev and holdout, and the holdout count per origin variant (B9).
  - Tests (temp folders, git-made bundle, no network, no claude): sheet lists only new, non-nit, unmarked items with code lines; apply writes marks and leaves keep and blanks unmarked; apply refuses frozen cases and changed marks with the file unchanged; `--blank void`; status counts. Control mutation: let apply overwrite an existing mark, and the refusal test turns red.
- WP-M `--mirror <folder>` (optional, implementer-xhigh), only if the mirror stays for monthly builds. A second read-only object store: a temp bare repository with alternates to both stores, so the mirror needs no alternates line. Refuses a mirror inside a live data folder. The WP-T1 doc fix covers the same risk with no code.
- Skipped: an `eval:mirror` script. It needs the user's login or the app token, plus network fakes, to save about 15 minutes once.

## 3. User steps after the build

1. Make the mirror once (15 to 30 minutes, mostly download): `git clone --mirror <clone URL> <mirror>/<project>/<repo>.git` for each cached repository, with the user's own git login and no token in the URL. Then write the alternates line and check one head (local.md:128-129).
2. Close the app and run the probe build (about 10 minutes): `bun run eval:local -- --freeze <r7> --out <temp folder> --cache <mirror> --clean 8`. Read "Comment heads" (recovered comments = 62 − the count with a missing commit) and "Left out" ("cases with missing commits" must be 0). Decide Q1.
3. Build r8 with `--out <r8>`, then `REVIEW_LOOP_EVAL_LOCAL=<r8> bun run eval:pr-text`.
4. `bun run eval:triage -- sheet --set <r8>`, then write one word per entry: `keep` (a later push fixed a real defect), `void` (question, nit, style, or wrong), or `simplify`, `tests`, `docs`. About 1 minute per posted finding and 2 minutes per comment (unverified). Several sittings are fine: run apply after each, or `--blank void` to stop early.
5. `bun run eval:triage -- apply --set <r8>`, then `bun run eval:triage -- status --set <r8> --dev <r6>`. Compare with 150 must-finds and 45 groups.
6. Each month: delete the alternates line, `remote update`, write the line again, then repeat steps 2 to 5 with a new `--out`.

## 4. Expected yield

- r7 today: 39 counted holdout must-finds in 7 PR groups (sizes 14, 11, 7, 3, 2, 1, 1), plus 2 groups with no counted must-find. Dev stays at 48 in 18 groups.
- Comment heads: r7 triage kept 1 of 12 comment must-finds (10 void, 1 tests). grow-set.md:145 estimates 45 to 60 of 75; r7 does not support that. Projection for the mirror stage: at most 62 more comments, about 5 counted must-finds (95% range 0 to 24).
- New reviews: r6 (2026-11-24) to r7 (2026-12-11) added 38 counted holdout must-finds in 6 new groups; 27 of 40 raw must-finds sat in 2 groups.
- Distance: 111 must-finds and 38 groups. At the r6-to-r7 pace, must-finds take about 1.7 months and groups about 3.5 to 4 months. Groups limit first. The comment stage saves at most about 2 weeks.
- Per variant (B9): 38 of the 39 holdout must-finds name git-history, stack, submodules, and twice; 21 also name spec-focus and what-else; 1 names blind-spots. A variant that runs in the user's daily reviews never gets fair truth from new reviews. Only `comment` truth counts for every arm.
- Other lever: review more distinct PRs in the app, because each new PR is a new group.

## 5. Risks

- Privacy: the mirror is a full copy of the server's repositories; keep it outside this repo and the data folder. The sheet holds real comment text and code and stays in `<set>/labels/`. The tools print counts only. No agent reads the sheet, case.json, or the mirror.
- Live service: only the user's `git clone --mirror` and `remote update` read the server. The builder and triage use no network. Tests use temp bare repositories and bundles.
- Cost: build and triage cost $0. The paid check costs $900 to $1,200 plus labels. A case with only voided truth still runs at the paid check (about $11.80 per case at 2 against 2); r7 holds 6 such comment cases.
- Old sets and baselines: the build refuses `--out` on or inside r6 or r7, and `--freeze` keeps their bytes. Apply writes only the root `scope.json` of `--set`, refuses frozen cases and changed marks, and `--set` has no default, because a changed mark on an r7 case marks stored verdicts stale (94dee426). An unmarked must-find counts by default, so the holdout count is too high until the sheet has no blank.

## 6. Open questions

- Q1: run the comment stage? (A) P0 probe first, triage only if worth it; (B) full stage now, 2.5 to 3 hours; (C) skip, rely on new reviews. Recommended: A. User answer (2026-12-20): build WP-T1 now; the user runs P0 later and triages comments only if many are recovered.
- Q2: does a triage read of a holdout case move its group to dev under B8 (measurement.md:152)? Recommended: no, when only the user reads the entries and sets the marks, and no session that designs variants reads the sheet. User answer (2026-12-20): the case stays holdout.
- Q3: the first paid check needs 45 groups (B8); a verdict needs 17 (C0). Recommended: keep 45; run the grow-set 3.2 simulation again on real group sizes at 150 must-finds, then decide. Not asked; the plan keeps 45.

Not checked: which refs the server keeps after a squash merge, the r7 triage reasons, and the size of WP-T1.
