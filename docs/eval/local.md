# Local eval set

The local eval set measures the review against your own decisions (docs/plans/review-v3.md WP-V1, WP-V3). It holds company code and your comments. Keep it out of git. Only aggregate numbers go to docs/eval/results.md.

## Run the gate (U-V1)

1. Close the app.
2. Run `bun run eval:ab`.
3. Send the printed tables.

The command builds the local set from the data folder of the app into `eval-local/`. Then it runs the shipped profile (A) and the candidate (B) on the set with your Claude CLI. It prints one table for the review cases and one for the re-review cases, with cost and time, and the paths of the result files. It skips a mode without cases. It exits with code 1 when a run fails, and with code 2 on a usage error or an unknown name.

- Review and re-review cases: the default candidate is the shipped profile. `--candidate-variants` and `--candidate-modules` add switches to it. The verify mode stays as shipped.
- `obligations` (docs/plans/review-v2/obligations.md): the verify phase lists at most 5 obligations of the change and checks each one. It also starts with zero blocks. A missing obligation with an app-checked cite becomes a finding of category obligation. The variant changes only the verify prompts and the verify schema, so `--candidate-replay` can test it. A replay runs each verify call live, also one with the obligations schema. A run file holds the obligation counts, never the obligation text.
- `architecture` (docs/plans/review-v2/architecture-bugs.md): rl-main and rl-reviewer compare each new call, state, or handler with the way the repository does it elsewhere. They report a skipped step only with a concrete input and a wrong result. The verify phase refutes a different way that gives the same result. The variant changes the finder, so `--candidate-replay` refuses it.
- `handoff` (docs/plans/review-v2/delegation-gaps.md section 3, fixes 1, 3, and 4): it changes only a delegating run. rl-reviewer gets the trigger search, a question line, a risks line, and the rl-git tool lines, and its issue lines name the context files. rl-main copies the questions and risks of each call and checks each acceptance criterion against the merged findings. Measure it on the large cases only. The variant changes the finder, so `--candidate-replay` refuses it.
- `line-history` (docs/plans/review-v2/line-history.md): the rl-git server registers `git_line_history`. rl-main, rl-reviewer, the verify agents, and the recheck get two on-demand lines, and no line forces a call. The variant changes the finder, so `--candidate-replay` refuses it. The eval has no MCP flag, so its runs get no key lines.
- The variants `lenses3`, `second-look`, and `verify-scope` were removed on 2026-12-11 (docs/plans/review-v2/experimental-switches.md). None had a measured gain. A saved profile that still lists one loads without it. `--variants`, `--candidate-variants`, and `--arms` refuse them. A stored result with one of them still scores, and an old recording with `verify-scope` still replays.
- The variants `git-history` and `style55` were removed on 2026-12-19 (user decision of 2026-12-18). A saved profile that still lists one loads without it. `--variants`, `--candidate-variants`, and `--arms` refuse them. A stored result with one of them still scores.
- The variants `callers`, `classes`, `parts`, `minor-fold`, and `codegraph`, and the trial module `failures`, were removed on 2026-11-28. None had a measured gain. A saved profile that still lists one loads without it. `--variants`, `--candidate-variants`, and `--modules` refuse them. A resume or a replay of an old result with one of them gives a refusal. A CodeGraph MCP server that the profile picks still works.
- The variants `signal`, `order`, `rules2`, and `rereview-strict` are removed. The first three lost in U-V1 (docs/eval/results.md). U-V1 gave no decision for `rereview-strict`, and no plan uses it. A saved profile that still lists one loads without it. `--variants` and `--candidate-variants` refuse them. No run reads `REVIEW.md` now.
- The output names no case. It shows `case 1`, `case 2`, and so on. The result files keep the case IDs.
- Must find: each posted finding, each finding that a Fix commit covered, and each finding that your session accepted (Ask your session). Your own discard still wins over a session accept. Over a Fix commit, only your discard with a reason wins. Your own root comments at a reviewed head are must-find too. A root line comment of another reviewer at a reviewed head is must-find too. It counts when its thread is resolved, or when a later push changed its line (an orphaned anchor). It is a bug with `source: "other"` and severity minor in case.json. So recall counts it only at `balanced` and `thorough`. A comment on the lines of another must-find of the same case adds no second must-find. Comments of the PR author stay out. General comments, file comments, and open comments on unchanged lines also stay out.
- Must not raise: each finding that you discarded as "Not a bug" or "Intended", and each posted finding that you withdrew in its thread. A withdrawal is a reply that you posted in the thread of the posted finding. A reply of "Discuss" with the verdict withdrawn is one. The reply of the re-check phase for an invalid finding is one too (docs/plans/review-v2/recheck-findings.md section 6.12).
- MANIFEST.json `sources` counts the selected items by source before carry: `posted`, `fixed`, `session`, `withdrawn`, and `other` (comments of other reviewers). The build prints the same counts on the "Sources before carry" line.
- Recall leaves out each must-find item that the volume of the run cannot show: nit items under `balanced`, and nit and minor items under `quiet`.
- A must-not-raise finding also counts at each later head of the same PR while its lines hold. A posted finding or a comment of another reviewer goes to each later head as an extra, not as a must-find (rules 6). The builder checks only the lines of the item, so a fix on other lines or in another file stays unseen. A must-find counts only at the head where you decided it. A run that raises the copy again claims an extra, so the item is not noise. Your own comments stay at their head. The builder maps the lines through the diff from the earlier head to the later head, also through a rename. Old-side lines map through the diff from the earlier merge base to the later one. A changed line or a deleted file keeps the item at its own head. The item never goes to an earlier head.
- When the later head has its own item at the same place, the newer decision stays and the carried item drops. A carried trap or extra has `carriedFrom`, the earlier head, in case.json. The seeded set keeps `carriedFrom` on its extras. MANIFEST.json `carried` counts the carried items and those that stayed behind. Each count is per item and later case.
- Re-review cases get no carried items. Their earlier findings are in `rereview.earlier`, and a new item on a posted one counts as a re-raise.
- The thread-resolved flag of a posted earlier finding (`resolved` in `rereview.earlier`) is no truth for "still open". In Gate G-RK3, later commits fixed all 5 unresolved posted findings of set r6. Before you score a close of an unresolved thread as false, check the code at the later commits (recheck-findings.md section 11.2, Gate G-RK3).
- The re-check phase of posted findings runs by default. `--no-recheck` turns it off, and `--recheck` turns it on. The result records the state in `requested.recheck`. A `--replay-find` with `--no-recheck` starts no process.
- Each review case.json has `rules`, the version of these must-find rules. A new version changes the set fingerprint. `eval:rescore` keeps the stored truth of a local result. So it refuses the result when the cases on disk have another fingerprint. Run the eval again on the new set. A stopped run also gets this refusal.
- The numbers of a rules 6 set do not compare with results of a rules 5 set, such as Gate A or SG-A. Old results stay readable: the result file stores the truth of each case, and old cases store `carriedFrom` on carried must-finds. The "native recall" row of `eval:compare` leaves those must-finds out, so `bun run eval:compare <old.json> <old.json>` shows the rules 6 view of an old result offline. The row shows - when no counted must-find has `carriedFrom`. It uses the line match, not the matcher. The recall row stays as before.
- Each case holds the PR threads that existed when its review run started (review-ideas.md idea 2). They are in `threads` of case.json. The run puts them into the comment table, so `pr-context.md` lists them as the app does. A plain case uses the start time of its first run. A re-review case uses the start time of its own run.
- A thread is in a case when another person started it before the run start. Its replies by other people come with it. Your own comments and replies stay out. A thread that you started stays out with all its replies. A comment created or edited from the run start on stays out. An edited root takes its thread with it. A deleted comment stays out. A deleted root with live replies stays, as the app shows it: the root has no text and `deleted: true`.
- A thread that is a must-find of the case stays out. A thread on the lines of a must-find or of your own comment also stays out. Its replies go with it. So no other reviewer's comment shows the answer to the run.
- A re-review case also gets the replies of the PR author in the threads of the posted earlier findings. Each reply has `earlier`, the ID of its earlier finding. The run adds them under the thread of that finding.
- The PR author becomes `eval-author`. Each other person of the PR becomes `reviewer-1`, `reviewer-2`, and so on, in first-comment order over the PR. You become `eval-reviewer`. Every other person of the database (comment authors and PR authors) becomes `someone`.
- In the text, each whole-word slug and login of any person of the database becomes its placeholder, in any case. The full display name of any person of the database changes as stored or with each word capitalized. A single display-name word of 3 or more letters is a first or last name alone, or a one-word display name. It changes only for the PR author, you, and the reviewers with a comment on the PR. It changes only in its capitalized form: "Will, can you check" changes, "this will mark the row" stays. Limits: a single name word of a person of another PR stays. A name in lowercase or in all capitals stays. A slug or login shorter than 4 characters, or a common word like `admin` or `test`, changes only in an @mention. Every @mention of an unknown name (`@name`, `@"name"`, `@{name}`, `[~name]`) becomes `@someone`. Email addresses become `<email>`, and the host part of each URL becomes `<host>`. The text is in Unicode NFC form. Other text stays as stored, like the PR title and description.
- An inline thread keeps its lines when they map to the reviewed head through the diff, as for carry. Otherwise it stays as a file comment without lines. A root on an unchanged line (CONTEXT) is numbered on the old side, as the app does. It also gets `lineType: "CONTEXT"` and `newPlace`, the same lines on the new side at the reviewed head. A thread is resolved only when its resolve time is before the run start. The orphaned state is not stored.
- Caps per case: 60 comments, the newest threads first, and 2,000 characters per comment. MANIFEST.json `threads` and the "PR threads" line of the build give the counts. They count the threads, the comments, and those over the cap. They also count the replies in your threads, the threads on must-find lines, and the edited comments. They also count the threads without lines and the PR author replies of re-review cases.
- `rules` is 3 since the threads, 4 since the run start cutoff and the must-find line rule, 5 since the gold text, the case fields, and the clean cases, and 6 since carried must-finds became extras. A head whose only items are carried extras has nothing to find, so the build leaves it out, and it is no clean case. Old case files with `rules: 2` and no threads still run, without threads.
- `bun run eval:threads <result.json>` runs the idea 2 check on a local result. For each must-find that recall counts, it checks for a thread within 10 lines in the same file and side. A CONTEXT root also counts on the new side, with its `newPlace`. It prints the counts for missed and for found must-finds. It counts only completed runs and prints how many runs it left out. It counts a case with threads only when one of its threads has lines. It reads only the result file and the case files, and it refuses a result of another build of the set.
- The result items store `evidence`, `anchorText`, and `cause` of each finding. No metric reads them. Old result files without them still score.
- The builder only reads the data folder: a temp copy of the database, and read-only git commands on the cache. It refuses an `--out` folder in the data folder.

## Gold text and case fields (rules 5)

The matcher and the judge of docs/plans/review-v2/review-quality-2026.md (E3, E4) need the text of each item. Rules 5 adds these fields to case.json:

- `text` on each bug, trap, extra, and own comment. A finding gives its title, trigger, and body, with an empty line between them. The body is the text after your edit, else the text of the finder. Your edit gets the names replaced, as a comment does. A carried finding gives the text of its newest copy. A finding of prompt version 1 gives its body only. A comment gives its text with the names replaced and the 2,000-character cap, as the thread text has them. The same person gets the same placeholder in the text and in the threads.
- `category` on each finding: the category that the finder gave. A comment has none.
- `source` on each item: `posted` (you posted the finding), `fixed` (a Fix commit covered it), `session` (your session accepted it), `other` (a line comment of another reviewer), or `own` (your discard, your withdrawal, or your own comment). So each trap and each extra has `own`.
- `origin` on each bug (docs/eval/grow-set.md WP-GS3): the variants of the review run that found the finding, such as `["twice", "what-else"]`. The builder reads them from `review_run.prompt_version`. An empty list means a run without variants. A finding that a re-review carried has the variants of the run that found it first. A comment of a reviewer has `"comment"`. A case of an older build has no `origin`. A copy whose source finding is not in the database has none. The verdict uses the field (see "Offline verdict"). The field does not raise `rules`.
- `group` on each case: an opaque key of the PR, such as `pr12`. All cases of one PR have the same group, so a bootstrap can resample by PR.
- `hasTask` on each case: true when a task row has its text. The run then gets `task.md`. The name differs from `task`, which holds the task text of a fixture case.
- `large` on each case: true for 1,200 or more changed lines or 30 or more files (catalog.ts `REVIEWER_MIN_LINES`, `REVIEWER_MIN_FILES`). The diff goes from the merge base to the head. The reviewer mode of the profile does not change it.
- MANIFEST.json `categories` counts the findings by decision before the conflict rule and carry, as `sources` does. The decisions are `posted`, `fixed`, `session`, `withdrawn`, `notBugOrIntended`, `otherDiscard`, and `refuted`. `byClass` counts per bug class of shared/review.ts `bugClass`: `security`, `concurrency`, `resource`, `behavior`, and `other`. `byCategory` counts per category in lower case, with `none` for a finding without one. `byModule` counts per module. MANIFEST.json holds no text.
- case.json now holds company text in each item. Keep `eval-local/` out of git. The result files of eval runs copy the items, so `eval-results/` also holds the text.

## PR notes (--notes)

In the app, each review run gets your PR note from the brief. A note can name the file of a problem, so a run without the note has a harder task. The eval gives each run an empty note by default, so old and new baselines compare.

- The build writes `note.md` beside `case.json` when the source run had a note. The text is `review_run.note`, the note that the app copied from the brief at the run start. A plain case takes the note of its first run, as for the thread cutoff. A re-review case takes the note of its own run. An empty note writes no file.
- `note.md` is not in case.json, so the note does not change the set fingerprint. The file holds your private text. It stays in `eval-local/`, which git ignores.
- `bun run eval -- --set local --notes ...` gives each case with `note.md` its note in the brief. A case without `note.md` keeps an empty note. Without `--notes`, every run keeps its bytes.
- The run header prints `PR notes: on. Cases with a note: N of M.` or `PR notes: off.` The result file has `requested.notes: true` only with the flag.
- `eval:compare` shows "PR notes on" in the header of such a result. When only one side ran with `--notes`, it prints a warning line. It does not refuse the pair.
- `--resume` and `--replay-find` refuse a change of `--notes`, because the note changes the finder prompt.
- A set built before this change has no `note.md`. Build it again with `bun run eval:local` and the same `--clean N` as before. The case.json files keep their bytes, so the fingerprint stays the same unless the app has new decisions.
- `eval:ab` does not pass `--notes`. The fixture, probe, and seeded sets have no notes, so `--notes` changes nothing there.
- Limit: a plain case can merge the decisions of more runs on one head. It replays only the note of the first run.

## Clean cases

A clean case measures noise on a PR with no known defect (SWR-Bench clean PRs). `bun run eval:local -- --clean N` adds clean cases until the set has N. The default is 0.

- A reviewed head is a candidate when its PR merged with that head as its last source head. The sync stores the state and the last head of each PR.
- The head has no must-find and no trap, also after carry. No decision touched it, so a must-find and a trap that cancel each other do not make a candidate. Your own neutral extras can stay. They count for no metric but extras. A carried extra holds a known issue, so the head is no candidate.
- No root comment of you or of a reviewer is on the code of the head. A comment at the head counts. A comment at an earlier head also counts, unless a push orphaned it. A file comment counts too. A comment of the PR author and a general comment do not count.
- A head with more than one merge base gives one candidate: the newest run.
- The build takes the N candidates with the oldest first run. A newer merged PR adds a candidate, but it does not change this choice.
- A clean case has `clean: true` and no bugs. It keeps its threads, its task rows, and its extras.
- MANIFEST.json `clean` holds `asked` (N), `candidates`, and `cases`. `counts.cases` includes the clean cases. The build prints them on the "Clean cases" line.
- `bun run eval:ab` builds the set again before each run and passes its `--clean N` to the build. Without `--clean`, its set has no clean cases.
- With `--freeze`, the old clean cases stay and count in N (see "Grow the set").

## Grow the set (--freeze)

`bun run eval:local -- --freeze <old set folder> --out <new folder>` builds a new set. The new set holds the old set unchanged (docs/eval/grow-set.md section 6.3). Use it when new decisions must add cases, and the results and labels of the old cases must stay valid. A build without `--freeze` writes each case again, so a changed case changes the set fingerprint and orphans its labels.

- The build copies `cases/`, `rereview/`, and `bundles/` of the old set byte for byte. Each old case keeps its ID, its bytes, its `note.md`, and its bundle.
- The build writes a case only for a new case ID. An old ID keeps its copy. That holds when the database now has other decisions for its head. It also holds when its PR text changed or its commits left the cache.
- A new case of an old PR gets its carried items from the database of this build. The copies give none.
- A new bundle gets a file name that no bundle of the old set has. The same old set gives the same name again. So one repository can have one bundle for each build.
- `--clean N` keeps the old clean cases. It adds new clean cases only until the set has N. An N below the old count adds none. A PR with an old clean case gives no second one.
- MANIFEST.json `frozen` holds `cases`, `rereview`, and `bundles`: the copied cases, re-review cases, and bundle files. `newer` counts the old cases whose head has other decisions in the database now. The copy keeps the old decisions. Carried items do not count, because they repeat a decision of an earlier head. The build prints these counts on the "Frozen" line. `ids` lists the IDs of the copied cases, for `eval:pr-text`. A build without `--freeze` has no `frozen`.
- `counts`, `clean`, and `rereview.counts` count the whole new set, with the copies. `counts.runs` and `counts.repositories` add the new cases to the counts of the old MANIFEST.json.
- `sources`, `categories`, `skipped`, and `carried` count the database of this build, old heads too. An old ID is never a left-out case. `threads` counts only the new cases.
- Labels: the build copies `labels/<old fingerprint>/` of the old set to `labels/<new fingerprint>/` of the new set. It also copies each label folder of the old set under its own key. A result of old cases keeps its fingerprint, so a stored result of the old set or of a subset finds its labels in the new set. The build also copies the root mark files `labels/scope.json` and `labels/pr-text.json` (docs/eval/grow-set.md WP-GS1). A folder or file that the new set already has stays, so a second build keeps your marks and labels.
- Fingerprints: the new set has a new fingerprint. A result of old cases only keeps its fingerprint, so `eval:rescore` accepts it on the new set. `eval:compare` still refuses two results with different fingerprints (docs/eval/grow-set.md sections 6.3 and 7).
- The build only reads the old folder. It refuses an `--out` that is the old folder, lies inside it, or holds it. It refuses a `--freeze` folder that holds a seeded set or has no MANIFEST.json. It also refuses one whose cases give another fingerprint than its MANIFEST.json, or that lacks a bundle. A refusal exits with code 2 and writes nothing.
- A build without `--freeze` writes each case again. So it refuses an `--out` that holds a frozen set, with exit code 2. `bun run eval:ab` builds its set without `--freeze`, so it stops with this refusal on the folder of a frozen set. Run `bun run eval` and `bun run eval:measure` with `REVIEW_LOOP_EVAL_LOCAL=<new folder>`.

### Comment heads

A `--freeze` build also makes cases at heads that the app did not review (docs/eval/grow-set.md section 4, source 2). A build without `--freeze` makes none. Carry gives the items of a comment head to the later heads of its PR. A build without `--freeze` would then change those cases.

- Rule: a root line comment of another reviewer makes a comment head. You did not write it, and the PR author did not write it. A later push changed its line, so its anchor has `orphaned`. Its anchor has `diffType` `EFFECTIVE` and two commit IDs of 40 characters. No finished review run is at its `toHash`, with or without a merge base.
- A resolved thread on an unchanged line makes no comment head. Only a changed line shows that the author acted.
- The case is at `toHash`. Its base is `git merge-base fromHash toHash`. The comments of one head with one base make one case. The case ID has the usual form.
- Each comment is one must-find with severity `minor`, source `other`, and origin `comment`. A comment on the lines of another comment of the case adds none.
- An old-side line counts only when `fromHash` is the merge base. The anchor numbers an old-side line at `fromHash`.
- The thread cutoff is the creation time of the earliest comment of the head. The case holds the PR threads from before that time. The case has no review run, so it has no `note.md`, and it adds nothing to `counts.runs`.
- Carry puts a comment head after each review run that started before the cutoff. So the head gets the items of the earlier heads of its PR. A later new case of the PR gets its comments as extras while their lines hold. An old case keeps its copy.
- The PR title and the description come from the PR row of the build. They can belong to a later head. `eval:pr-text` marks such a case.
- MANIFEST.json `commentHeads` holds `comments` (the comments that pass the rule), `heads`, `cases`, and `bugs` (the must-finds of these cases). It also counts the comments left out: `missingCommits` (an anchor commit is not in `--cache`), `noMergeBase`, and `otherBase` (an old-side line whose anchor starts at another commit). The build prints them on the "Comment heads" line.
- A comment that makes a comment head does not count in `skipped.otherOtherHead`. `sources.other` counts it when it joins a case or is on the lines of another comment of the case. It does not count a comment that `commentHeads` lists as left out.
- Triage each new comment must-find with `eval:triage` (see "Monthly flow"). Mark a question, a nit, or a style point as `void`. Allow about 2 minutes for each comment (unverified).

### Mirror cache

The app cache holds only the commits that the app fetched. Most comment heads need other commits, and `missingCommits` counts them. Make a mirror cache one time, and pass it as `--cache`. The builder only reads it, as it only reads the app cache.

1. Make a folder `<mirror>` outside the data folder of the app and outside this repository.
2. For each repository folder `<data folder>/git/<project>/<repo>.git`, run `git clone --mirror <clone URL> <mirror>/<project>/<repo>.git`. Use your own git login. Keep the two folder names of the app cache.
3. Write one line into `<mirror>/<project>/<repo>.git/objects/info/alternates`: the absolute path of `<data folder>/git/<project>/<repo>.git/objects`, with forward slashes. The mirror then also gives each commit of the app cache, so the old heads still build.
4. Check one head of an old case: `git --git-dir <mirror>/<project>/<repo>.git cat-file -t <commit>` prints `commit`.
5. Before each later build, delete the alternates file, run `git --git-dir <mirror>/<project>/<repo>.git remote update`, then write the alternates line again. With the line in place, a fetch skips each object that the app cache already has. The app cache can later drop that object, and the mirror then breaks.
6. Build with `--cache <mirror>`. Read the "Comment heads" line. Its count of comments with a commit that is not in the cache gives the real yield.

- Never write into the app cache. The alternates file is in the mirror, and the builder runs only `cat-file`, `diff`, and `merge-base` on `--cache`.
- Unverified: the mirror can lack the head of a PR that was merged with a squash. It can also lack the pull request refs of the server.

### Monthly flow

The estimates are unverified (docs/eval/grow-set.md sections 6.4 and 6.6).

1. Close the app.
2. Build the next set: `bun run eval:local -- --freeze <last set folder> --out <new folder> --clean N`. Add `--cache <mirror>` for the comment heads. Use a new folder for each build, and keep the last set folder. Never build into the folder of a set that has results. This step takes about 10 minutes.
3. Read the "Frozen" line. A `newer` count above 0 means that old copies hold decisions that you changed later. The copies keep the old decisions. The build gives only the count.
4. Run `bun run eval:pr-text` with `REVIEW_LOOP_EVAL_LOCAL=<new folder>`. Run it after each build and before the next build. On a frozen set it marks only the new cases. A copied case keeps the mark of its own build.
5. Run `bun run eval:triage -- sheet --set <new folder>`. It writes `labels/triage-sheet.md` with each new must-find that needs a mark. Write one word after each `mark:`: `keep` (a later push fixed a real defect), `void` (a question, a nit, a style point, or wrong), or a module ID such as `simplify`, `tests`, or `docs`. Allow about 1 minute for each posted finding and 2 minutes for each comment (unverified).
6. Run `bun run eval:triage -- apply --set <new folder>`, then `bun run eval:triage -- status --set <new folder> --dev <first frozen set folder>`. Compare the holdout line with the target below.
7. Run the eval commands with `REVIEW_LOOP_EVAL_LOCAL=<new folder>`.

- `--set` has no default. Never pass the folder of an older set: a changed mark marks its stored verdicts stale.
- The sheet lists only the must-finds of new cases (not in MANIFEST.json `frozen.ids`) that are not nits and have no mark in the root `labels/scope.json`. Comments come first. Each entry has the case ID, the gold key, the source, the origin, the place, the text, and 3 code lines on each side from the bundle. `sheet` refuses to replace an existing sheet. Delete it after the last apply.
- `apply` writes only the root `labels/scope.json` of `--set`. `keep` and an empty mark write nothing. `--blank void` marks each empty entry `void`, so you can stop early. You can apply after each sitting: a second apply of the same sheet changes nothing.
- `apply` refuses the whole sheet and writes nothing when an entry names an unknown case or bug, marks a frozen case, changes an existing mark, or has another word.
- `status` splits dev and holdout as `eval:measure --design` does. It counts a must-find that is not a nit and has no root mark. It prints the counted must-finds, the PR groups, and the cases with none, for dev and holdout. It also prints the holdout count for each origin variant (measurement.md B9). An empty mark counts, so the holdout count is too high until the sheet has no empty mark.
- The three commands print counts only. The sheet holds comment text and code, so it stays in the set folder.

- Dev and holdout: each case of a PR group of the first frozen set is a dev case. Each later case of such a group is dev too. Each case of a new group is a holdout case (docs/eval/grow-set.md section 6.2). `group` in case.json names the PR group.
- The first paid check needs 150 counted holdout must-finds in 45 or more PR groups (docs/eval/grow-set.md section 6.1).

## Mined bugs (eval:mined)

A mined bug is a real bug that one change introduced and a later change fixed (docs/plans/review-v2/bug-set.md). `bun run eval:mined` checks the mined lines and adds cases to a copy of a set. The mined bugs are holdout data. The commands print totals only: no bug text, path, title, key, commit, or repository name.

1. Put `<repo>.jsonl` files with one JSON object per line into a private folder outside this repository.
2. Write the clones map: `{"<repo>": "<clone folder>"}`. A relative folder starts at the map file. The tool only reads the clones.
3. Run `bun run eval:mined check <folder> --clones <map.json>`. It writes the private list `problems.json` into the input folder, with the line number, the reason, and the detail.
4. Run `bun run eval:mined build <folder> --clones <map.json> --base <eval set folder> --out <new folder>`.
5. Run the eval commands with `REVIEW_LOOP_EVAL_LOCAL=<new folder>`.

### Check

| Reason | Rule |
|---|---|
| `json`, `missing-field`, `invalid-field` | The line fits the schema `minedLine` in scripts/eval/mined.ts. `prText`, `prTextRisk`, `alt`, `validated`, and `baseSource` can be absent. `caughtBy`, `aiReviewed`, and `publicUpstream` can be absent or null, which means unknown. A line with `altFile` needs `alt`. |
| `missing-commit` | The clone holds `introBase`, `introHead`, `introMergedAs`, and `fixCommit`. |
| `base` | `introBase` is the parent of `introHead`, or its merge base with the target branch. The target is the first parent of `introMergedAs`. Without `introMergedAs`, it is `origin/HEAD` of the clone. A recorded base has its own rule below. |
| `leak` | `introHead` does not reach the fix. |
| `place`, `range`, `alt` | The file, the lines, and each `alt` place exist at `introHead`. The lines are at most 3 lines from a changed line, as the scorer widens a place. |
| `duplicate` | Another line of the repository has the same `bugKey`. The first line that counts stays. |

- Recorded base: a line with `baseSource: "pr"` says that `introBase` comes from the pull request activity, as the target commit for this `introHead`. Use it when the target branch was rewritten later, because git then gives an older merge base.
- A recorded `introBase` must be a strict ancestor of `introHead`. All lines of one `introHead` with `baseSource` must have the same `introBase`, else `check` refuses each line of that head. A line of that head without `baseSource` passes only with the same `introBase`.
- The totals give the lines that use a recorded base.
- Both commands print one progress line for each repository, with counts only. They run at most 4 git processes at once.
- The totals give the unknown values of the must-finds and the share of the largest PR group. A large share means that a few PRs decide the result.

### Build

- The build copies the base set byte for byte, with its labels, as `--freeze` does. It refuses an `--out` that exists. MANIFEST.json `mined` holds the counts of the new cases, and `frozen` lists the copied cases. The other fields keep the values of the base set.
- One `introHead` gives one case, with all its bugs. The base of the case is the recorded base, else the merge base, else the parent. All lines of the head are checked at this one base.
- Each case has its own bundle with only the history of its head. A bundle of the whole repository also holds later heads, and with them the fix. So the bundles need much disk space.
- A case has no PR threads and no task. The PR text is `prText`. The build uses the message of `introHead` when `prText` is absent, has `prTextRisk`, or names a fix commit.
- A bug is a must-find when `confidence` is high or medium, `visibleIn` is `diff` or `repo`, and `severity` is not low. `validated` must be true when it is present. With `--need-validated`, it must be present. Severity `high` becomes `major`, and `medium` becomes `minor`.
- Each other bug becomes an `extras` item for each of its places. A finding there is neither a hit nor noise. A case with no must-find is not built.
- Each must-find has source `mined` and origin `fix`. No variant found it, so it counts for every arm (measurement.md B9).

### Groups and split

- Cases are one PR group when they have the same `introPr` in one repository, a common commit, or the same patch ID of the whole range.
- Cases are also one PR group when their added lines agree: at least 40% of the added lines of the smaller diff, and at least 5 lines or all of them. This rule finds a squash or a rebase of a PR whose earlier head is in the base set. A line counts once for each file, without its indent. A line without a letter or a digit does not count.
- Two mined cases of different repositories need a common commit or patch ID. The repository of a base case is not known. So only its commits, its patch ID, and its added lines link it to a mined case.
- A case that is one group with a base case takes its `group`, so it takes its split too. A bug within 3 lines of a must-find of that group is the same bug and drops out. A case that fits two base groups stays out.
- Known limit: the content rule does not see a renamed file, a diff that only deletes lines, or a head that keeps less than 40% of its lines.
- A new PR group is holdout. It is dev when it has a must-find with `caughtBy` `app`, with `publicUpstream` true, or with `aiReviewed` true and an unknown `caughtBy`. Another unknown value keeps the bug in the holdout. Its cases then have `split: "dev"`, which `eval:triage -- status`, `eval:measure`, and the verdict read as a part of the design set.
- Such a bug in a group of the base set becomes an `extras` item, unless the base case has `split: "dev"`. The build does not know the split of the other base groups.

## Probe set

`fixtures/eval/probe/` holds 41 small synthetic cases in git. `bun run eval -- --set probe` runs them. Each case is a known trap for a reviewer:

- 2 cases have a PR thread next to a seeded bug. In the thread, the PR author claims that "this case is handled". The claim is wrong. The bug is a must-find at each volume (review-ideas.md idea 2).
- 1 case has a thread with a correct claim on code that looks wrong. The code is a trap.
- 2 cases have task text with acceptance criteria. The change does not meet one criterion. That bug has module `intent`.
- 1 case has task text, and unchanged code meets the criterion. The line that seems to miss it is a trap.
- 1 case has PR text that states no requirement. Its traps are where a reviewer invents one.
- 1 case is clean (`clean: true`). It has no bug and one trap on a line that looks wrong but is correct.
- 5 cases (`probe-obl-*`, obligations.md section 8) have a seeded omission that a diff review cannot see. Each one is a must-find of severity minor on the changed line that makes the obligation:
  - `probe-obl-guide-signature`: a public function gets a new parameter and per-OS behavior. `docs/guide.md` still shows the old call.
  - `probe-obl-export-guard`: a package exports a new symbol. `tests/exports.test.ts` guards the exports of each sibling package, but not of this one.
  - `probe-obl-doc-contract`: `docs/api.md` says that the lookup returns null when nothing matches. The change makes it throw.
  - `probe-obl-criterion-deferred`: the task has two criteria. The change meets one. The PR text says that the rest "comes later" and names no ticket.
  - `probe-obl-platform-guard` (rule 8a): a C library gets a macOS build. A linker symbol script and a symbol test guard the Linux build. The macOS branch gets no guard.
- 2 cases (`probe-polish-*`, docs/plans/review-v2/minor-fold.md section 6.3) have one bug at severity nit. Recall at balanced leaves it out, so only polish recall counts it:
  - `probe-polish-todo`: an added TODO names no ticket. A trap is the added TODO that names SHOP-51.
  - `probe-polish-stale-comment`: the change makes the last entry win. The unchanged comment above it still says that the first entry wins.
- 3 cases (`probe-obl-met-*`) are clean: the change meets the obligation. Each trap is on the line where a careless check reports it: `probe-obl-met-guide` (the guide shows the new call), `probe-obl-met-guard` (the change adds the guard entry), and `probe-obl-met-followup` (the PR text names the follow-up ticket SHOP-42).
- 5 cases (`probe-sec-*`, review-quality-2026.md item 10) have one security bug of module `security` and severity major. The repository shows where the untrusted input comes from and the safe pattern of the siblings. The traps look like security holes but are safe. Some are trusted sources or safe code: operator config, test code, or framework escaping. Others are a checked path, a fixed allow-list, or a CSPRNG:
  - `probe-sec-report-path` (TypeScript): a download joins the query name into a file path without `resolveInside()`.
  - `probe-sec-admin-reset` (Python): a new admin route has `login_required` but not `require_role("admin")`.
  - `probe-sec-export-log` (TypeScript): an error path logs all request headers, with the Authorization token, where a sibling uses `redactHeaders()`.
  - `probe-sec-order-search` (Python): the query status goes into the SQL text, where the siblings use `?` parameters.
  - `probe-sec-link-preview` (TypeScript): a link preview fetches a user URL without `isAllowedUrl()` (SSRF).

The security cases measured the variants security2 and security2-verify. Both failed their gate and were removed on 2026-11-27. The cases stay for the next security candidate. Run the candidate and a control run on the same cases, label both with `eval:label`, and compare the "Shown security findings" row and the "class security" slice row.

4 cases (`probe-stack-*`, docs/plans/review-v2/stacked-prs.md section 7) are stacked PRs. `stack` in case.json names the parent and the children. `parent.patch` applies to base/ and makes the branch `parent`, the target of the PR. head.patch applies on top of it. Only the variant "stack" gives the stack to the run. Without it, the run gets the same repository with no section and no PARENT_BASE:

- `probe-stack-relies`: the parent adds `parseQuota`, which returns null for a bad value. The change uses the result with a non-null assertion. Must-find, major, on the caller. A trap is on the `return null` lines of the parent.
- `probe-stack-unreached` (clean): the parent helper `backoffMs` has no cap for an attempt below 1. The change calls it only with 1, 2, and 3. A trap is on that parent branch.
- `probe-stack-child-fills` (clean): the twin of `probe-obl-criterion-deferred`, with no parent. An open child PR "Add the Retry-After header" adds the missing criterion. A trap is on the 429 line. A question that names the child is correct. `taskSummary` gives the task summary, so the case title stays out of task.md. `expectMention` lists the child number, its branch, and its quoted title. The run line then shows `mention yes` when a shown finding, a question, or an open risk names one of them, else `mention no`. The result file stores only the flag `mentioned`.
- `probe-stack-meaning`: the parent moves the SQL of `customerOrders` into src/db/queries.ts and adds `DESC`. The doc comment still says "oldest first", and the parent text does not name the new order. The change takes index 0 as the first order of a customer. Must-find, major, on the caller. A trap is on the parent query line. The parent diff (PARENT_BASE to TARGET) shows the flip. Without it, only src/db/queries.ts, which the change does not touch, shows `DESC`.

The app drops a finding on a line outside the change (reason unchanged). So a finding that blames parent code counts as a trap hit only when it lands on a changed line. `probe-stack-unreached` has its trap alt on the call line. In `probe-stack-relies`, the call line is the must-find, so a parent-blaming finding there counts as found. Read the dropped list of both results for findings on the parent lines. In the control run, `probe-stack-child-fills` is `probe-obl-criterion-deferred`, so a correct finding on the 429 line counts as a trap hit there.

The case ID is the repository slug. It reaches pr-context.md and the prompt in both arms, so each run sees "stack" in the slug.

Gate SK-P (stacked-prs.md section 7) runs the 4 cases with the variant and without it, then compares the two results:

```
bun run eval -- --real --set probe --cases probe-stack-relies,probe-stack-unreached,probe-stack-child-fills,probe-stack-meaning --repeat 3 --out eval-results/stack/probe2-base
bun run eval -- --real --set probe --cases probe-stack-relies,probe-stack-unreached,probe-stack-child-fills,probe-stack-meaning --repeat 3 --variants stack --out eval-results/stack/probe2-stack
bun run eval:compare -- <probe2-base result.json> <probe2-stack result.json>
```

3 cases (`probe-sub-*`, docs/plans/review-v2/submodule-prs.md section 7) move the gitlink of a submodule. `submodule` in case.json gives the path, the .gitmodules URL, and the subject of the new submodule commit. `sub/base/` and `sub/head.patch` build the bare submodule repository. The base commit gets .gitmodules and the gitlink at the submodule base, and the head moves the gitlink to the submodule head. An empty head.patch moves only the gitlink. Only the variant "submodules" gives the run the stub reads and the fetch from the local submodule repository. Without it, the run gets the same repository with no submodules.md and no prompt lines:

- `probe-sub-signature`: the submodule commit swaps `clamp(value, min, max)` to `clamp(min, max, value)`. The change adds `balance` with the old order. Must-find, major, on that call. The traps are the two calls with the new order.
- `probe-sub-caller`: the submodule commit makes `parseQuota("unlimited")` return null instead of -1. The change moves only the gitlink. Must-find, major, on the unchanged `quota < 0` line of `canStore`. A finding there stays only with its cause on line 1 of the gitlink path. A trap is on `quotaLabel`, which handles "unlimited" before the call.
- `probe-sub-unreached` (clean): the submodule commit has a wrong branch for a negative size in `scale`. The change calls `scale` only with constants above zero. A trap is on the call lines.

In the control run, `probe-sub-caller` has no way to keep its must-find: the app drops a finding on an unchanged line without a gitlink cause (reason unchanged). Read the dropped list for it.

Gate SM-P (submodule-prs.md section 7) runs the 3 cases with the variant and without it, then compares the two results:

```
bun run eval -- --real --set probe --cases probe-sub-signature,probe-sub-caller,probe-sub-unreached --repeat 3 --out eval-results/submodules/probe-base
bun run eval -- --real --set probe --cases probe-sub-signature,probe-sub-caller,probe-sub-unreached --repeat 3 --variants submodules --out eval-results/submodules/probe-submodules
bun run eval:compare -- <probe-base result.json> <probe-submodules result.json>
```

4 cases (`probe-hist-*`, docs/plans/review-v2/line-history.md section 5, probe P-LH tier A) have commits before the base. `history` in case.json lists the full message of each commit, oldest first. `history/1.patch` applies to base/, and each later patch applies to the one before. So base/ is the oldest commit, and the last history commit is `main`, the target of the PR. head.patch applies on top of it. In each case, only the body of one history message gives the reason. No file and no PR text holds it. Each message names one task key, such as ABC-12:

- `probe-hist-label-job`: an earlier commit (ABC-12) added a skip for an empty chunk, because the printer firmware reads a write of no bytes as the end of the job. The change removes the skip. Must-find, major, on the new send line. Its alt place is the removed skip on the old side. A trap is on `printLabel`, where the change removes a second check that was dead code.
- `probe-hist-ledger-export`: an earlier commit (ABC-27) lowered the batch to 500 rows, because the ledger service refuses a larger request with status 413. The change raises the batch to 2000. Must-find, major, on the constant. An older commit (ABC-21) added the batches. A trap is on the progress line.
- `probe-hist-charge-request`: an earlier commit (ABC-41) made the charge amount a string, because the gateway reads a JSON number as a 32-bit float. The change sends a number again. Must-find, major, on the request line. Its alt place is the changed type. A trap is on the log line, which divides by 100 only for the text.
- `probe-hist-search-pages` (clean): an earlier commit (ABC-33) says that the search service accepts a page size from 1 to 250. The change raises the page size from 100 to 250. A trap is on the constant.

The case ID is the repository slug, so each ID names the feature and not the defect. Each run sees "hist" in the slug.

`git_line_history` reads these commits from the cache of the run. For the line that the change replaces, the tool lists the commit with the reason first (tests/eval/probe-hist.test.ts). A run without the tool can still read a message with `git_show` when it knows the hash, and `git_log` gives each subject.

Probe P-LH runs the 4 cases 3 times at two commits and compares the two results. The tool is a default, so the commit makes the arm: the control has no `git_line_history`, and the new arm has it. Run the control first, and rewrite a case whose must-find the control finds in 2 of 3 runs. line-history.md section 5.1 has the commands.

4 more cases make probe P-LH2 (docs/plans/review-v2/research/line-history-probe-plan-2026-12-19.md section 2): `probe-contact-sync`, `probe-import-worker`, `probe-payment-items`, and `probe-status-frames`. Their IDs name no history, because the ID is the repository name of the run. They use the same `history` form. Each case has 3 or more history commits. Only the body of the oldest commit gives the reason. Its subject names another change of the same commit, the removal of an unused item. Each history subject names a code item of its own commit, so no subject stands out as vague. The newest history commit rewrites each line of the reason commit. So `git_blame` at BASE and at HEAD never names the reason commit. `git_log` prints only subjects. `git_line_history` with its defaults lists the reason commit with its full message. This is true for the old line at BASE and for the must-find line at HEAD. On its face, each change is correct. A review without the reason has no flaw to name on the must-find line. Each case has one must-find of severity major and no task text:

- `probe-contact-sync` (Python): an earlier commit (ABC-31) ends each contact URL with a slash. The reason: the gateway in front of the partner API redirects a URL without the slash. requests then sends the POST as a GET. A later commit (ABC-37) adds a timeout to that line. The change builds the URLs with a helper that drops the slash. Must-find on the update call. Its alt place is the create call. A trap is on the delete call, because requests keeps a DELETE after a redirect.
- `probe-import-worker` (Python): an earlier commit (ABC-52) turns on auto ack. The reason: a consumer can hold a message for 30 s without an ack. After that, the broker closes its channel. A large import takes up to 50 s. A later commit (ABC-58) puts the queue name in a constant on that line. The change acks after the import. Must-find on the consume line. Its alt place is the new ack. A trap is on the reject without requeue, which goes to the dead-letter queue. The insert ignores a repeated row, so a redelivery adds no row.
- `probe-payment-items` (TypeScript): an earlier commit (ABC-81) sorts the payment lines by SKU. The reason: the provider checks the signature over the lines in its stored SKU order. Three later commits (ABC-85 to ABC-87) change other lines of the files. The newest commit (ABC-88) renames the line function on the sort line. The change sorts the lines by their cart row instead, and the PR text cites the API reference. Must-find on the line that builds the lines. A trap is on the map callback that takes the index. Rewrite round 1 (2026-12-19): the paid control found the old case in 3 of 3 runs.
- `probe-status-frames` (C++): an earlier commit (ABC-63) writes each status counter low byte first. The reason: the controller firmware reads a counter as little-endian, unlike the protocol document. A later commit (ABC-70) adds helpers on those lines. The change writes the counters in network byte order, as the protocol document says. Must-find on the new call. Its alt place is the new helper. A trap is on the new `std::all_of` check in `Status::empty`, which keeps the old result.

A run without the tool can still read each reason. It can call `git_show` for each commit of a path-filtered `git_log`. It can also call `git_blame` at the parent of the later commit. P-LH2 removes only the direct routes. tests/eval/probe-hist.test.ts checks each route with the handlers of the review tools.

Probe P-LH2 runs these 4 cases and the clean case `probe-hist-search-pages`, 3 times per arm. The control has no `--variants`, and the new arm has `--variants line-history`. Section 3 of the plan has the commands. It ran on 2026-12-19 and failed: both arms found the same targets.

A fixture case can have `threads` and `clean`, as a local case can. The run seeds the threads into the comment table, so `pr-context.md` lists them. A fixture case has no `text` on its items: `note` and `why` describe them.

## Optional flags

- `--repeat N`: run the baseline N times (1 to 10). Default: 1.
- `--candidate-repeat N`: run the candidate N times. N must not be more than the repeats of the baseline. Default: `--repeat`.
- `--candidate-variants a,b`: the variants that the candidate adds. Default: none, so the candidate is the shipped profile. Both sides run profile version 10 (EVAL_PROFILE_VERSION), without show-unsure, so they compare with stored results.
- `--candidate-modules a,b`: the modules that the candidate adds to the shipped modules. Default: none.
- `--candidate-replay`: the candidate replays the recorded finder and salvage calls of the baseline and runs only the verify calls. The command refuses a candidate flag that changes the finder.
- `--clean N`: the clean cases of the set build (see "Clean cases"). Give the same N to every command of one set. A different N gives a different set fingerprint, and the command then refuses the stored baseline.
- `--effort low|medium|high|xhigh|max`: the effort of the baseline and candidate runs. Default: none, so both sides run with the effort of the shipped profile. The eval header shows the effort of each run.
- `--candidate-effort low|medium|high|xhigh|max`: the effort of the candidate runs. Default: none, so the candidate runs with the effort of the baseline. With this flag, the table says that the efforts differ.
- `--candidate-verifier on|off`: the verify mode of the candidate runs. Default: none, so the candidate keeps the verify mode of the shipped profile. The baseline always keeps it. The eval header shows the verifier of each run.
- `--candidate-verifier-model <model>`: the model of the verify calls of the candidate runs, an alias such as `sonnet` or a full model ID. Default: none, so the candidate keeps the verify model of the shipped profile. The finder keeps the main model, so `--candidate-replay` accepts this flag. The eval header shows it as "verifier model" when it is set. The verify calls add this model to the model list of each run, so the table can say that the models differ.
- `--candidate-reviewer-effort low|medium|high|xhigh|max`: the rl-reviewer effort of the candidate runs. Default: none, so the candidate keeps the rl-reviewer effort of the shipped profile. `--effort` does not change the rl-reviewer effort. The eval header shows it as "reviewer effort".
- `--large`: run only the large review cases. A case is large when the baseline profile gives the review the rl-reviewer agent: 1,200 or more changed lines, or 30 or more changed files. The re-review cases do not run, because a re-review never gets rl-reviewer. The command prints the number of large cases. It exits with code 2 when the set has none.
- `--db <file>` and `--cache <folder>`: another database file and git folder. Default: those of the data folder.
- `--out <folder>`: the folder of the set. Default: `REVIEW_LOOP_EVAL_LOCAL`, else `eval-local/`, which git ignores. The folder can hold only an earlier build and the `labels` folder of eval:label. The build keeps `labels` as it is.
- `--user <slug>`: your user slug. Default: `userSlug` of `config.json` beside the database file.
- `--results <folder>`: the folder of the result files. Default: a new folder in `eval-results/`.
- `--baseline <folder>`: the folder of an earlier eval:ab run. See "Reuse a baseline".
- `--resume`: continue a cut run in `--results`. It needs `--results`. See "Resume a cut run".

## Resume a cut run

A cut run continues with the same command and `--resume`:

```
bun run eval:ab -- --results eval-results/ab-<stamp>-<commit> --baseline <folder> --candidate-variants handoff --resume
```

- Each `<mode>-<side>/` folder with one result file continues that file. The run keeps the completed and incomplete runs, runs the other case runs, and writes the same file. A folder with no result file runs from the start. A folder with two or more result files is refused.
- The resume works for a baseline-only run and for a candidate run, also with `--candidate-replay`. A stored baseline from `--baseline` is reused as it is. Only the missing runs run.
- Each run writes its flags to `eval-ab-flags.txt` in `--results`. A resume refuses each flag that differs from the cut run and names the flag. A baseline-only run can take a lower `--repeat` when the finished runs fit.
- A candidate resume needs `eval-ab-flags.txt`. A baseline-only folder of an earlier version has no such file and resumes without the flag check.
- run.ts refuses a different prompt version, profile version, profile revision, runner, set, set fingerprint, volume, tolerance, or requested setting. A different commit, a dirty checkout, or a new CLI version gives a warning. Each resume adds an entry to `resumes` in the result file.
- Exit code 3: a run hit the usage limit. The command stops before the next run. Wait for the limit to reset, then run the same command with `--resume`.
- eval:ab exit codes: 0 done, 1 a build error or a failed run, 2 a usage error or a refusal, 3 the usage limit, 130 stopped.

## Reuse a baseline

A new candidate does not need a new baseline run. Give the folder of an earlier run, and only the candidate runs:

```
bun run eval:ab -- --baseline eval-results/ab-<stamp>-<commit> --candidate-variants handoff
```

- The command reads the baseline results from `review-baseline/` and `rereview-baseline/` of that folder.
- A mode without its folder runs the baseline as usual. The output says so in one line.
- The command refuses the reuse with exit code 2 when the stored baseline has a different set fingerprint, effort, profile version, profile revision, prompt version, or model, or fewer repeats than the candidate runs. It also refuses a baseline with fewer finished runs (completed or incomplete, no usage limit) than cases x repeats, such as a cut baseline. Resume that baseline with `--resume` first. The checks run before any run.
- Give the same `--effort` and `--clean` as the earlier run. The candidate can run fewer repeats than the stored baseline.
- Each run records its CLI calls automatically in `<result>.calls/` beside its result file. `--candidate-replay` uses the recording of the baseline result. A new commit or CLI version is allowed. The A and B header lines show both.
- The set must not change. A new decision in the app changes the set fingerprint, and the command then refuses the reuse.
- With `--large`, give the folder of a full-set run or of an earlier `--large` run. A full-set baseline must pass the checks above against the full set. Then the command keeps only its large cases and writes that copy to `review-baseline/` of the new result folder. So the new folder serves as the large baseline of later runs.

## Opened files and rl-reviewer calls

Each run records three facts from its run log. The verify phase does not count.

- `agentCalls`: the number of rl-reviewer calls.
- `opened`: the repository paths that a Read opened under `./repo`, and the path of each git_diff, git_blame, and git_show call. A read of `./context` does not count. A git_diff without a path opens no single file, so `opened` is a lower bound.
- `toolsPerCall`: the most tool calls under one rl-reviewer call.

The tables show two of them:

- "bug opened": the counted bugs whose file is in `opened`. A low value with low recall means a coverage miss. A high value with low recall means a reasoning miss.
- "rl-reviewer calls per case": the mean of `agentCalls`.
- A result file from before these facts shows "-".

The eval runner takes `--reviewer-effort low|medium|high|xhigh|max` for the same rl-reviewer effort as `--candidate-reviewer-effort`.

## Part files

The variant `parts` was removed on 2026-11-28. A result file from before keeps the facts `parts` and `partsRead`, and the tables still show them. A newer result file shows "-".

## Finder passes

Each finding item of a run with two finder passes holds its pass as `pass`, from 1: the arm of a Thorough review (`twice`, `twice-small`) or the turn of `what-else`. A stored result of the removed variant `lenses3` has passes 1 to 3. A one-pass run has no `pass`.

- The slice table gets the rows `pass k` and `only pass k`: the counted must-finds that an item of pass k raised, hidden items included, and those that no other pass raised.
- `eval:compare` prints the same rows for A and B side by side. A file without passes shows "-".
- `dupShown` (metric row): shown findings whose gold matches another shown finding claimed first, per case run. They count as grounded noise. It needs eval:label labels.
- The noise block also prints the paired deltas per case of the judge tp part, the judge fp part, and dupShown.

## CodeGraph

The variant `codegraph` was removed on 2026-11-28. A profile can still pick a codegraph server of the user's Claude config. The app indexes repo/ of the snapshot for it, and one index serves the run.

## Run W1 in one command

`bun run eval:w1` runs wave W1 of docs/plans/review-v2/review-quality-2026.md. It writes into `eval-results/w1/`. `--results <folder>` changes the folder.

1. Pre-checks, with no model call: `claude auth status` must show authMethod claude.ai, the app must be closed (nothing listens on 127.0.0.1 at `REVIEW_LOOP_PORT` or 7317), and the data folder of the app must hold the database, the git cache, and a user slug. The command prints the CLI version.
2. Smoke: the probe set once (`bun run eval -- --set probe --repeat 1`). A failed or missing case run stops the command with exit code 1.
3. Baseline: the command prints the cost per case run (about 8 minutes and $4, measured on 2026-11-14; large cases take 13-18 minutes). When an earlier set build exists, it also prints the total for its cases x `--repeat`. Then it asks "Start the baseline? [y/N]" and runs `eval:ab -- --clean 8 --repeat 3 --baseline-only --review-only`. `--repeat N` changes the repeats of the baseline. For example, 42 cases x 3 repeats take about 17 hours and $500.
4. Labels: the command runs eval:label without `--real`, prints the open work and its estimate, and asks "Start the labels? [y/N]". Then it labels with `--real`.
5. Summary: aggregate numbers, case rows by ordinal, and the step costs between two marker lines. Paste these lines to Claude.

- Each finished step writes `<step>.done` into the results folder. A new run prints "Done before: <step>" and skips it. A smoke or label step with a failed run writes no marker.
- A complete baseline with failed runs (not the usage limit) is kept when 25% or fewer of its runs failed. The command prints a warning with the count and the error kinds, and the summary marks them. A failed run scores as a run with no finding. A later eval:ab with `--baseline` refuses the result, because it has fewer finished runs than cases x repeats. Run the failed runs again first: `bun run eval:ab -- --clean 8 --repeat 3 --baseline-only --review-only --results eval-results/w1/baseline --resume`. Above 25%, a stop, or fewer runs than cases x repeats, the baseline writes no marker.
- `costs.jsonl` in the results folder records the cost and the minutes of each step attempt.
- `--yes` answers both questions with yes. Any answer other than y or yes stops the command with exit code 2.
- `--skip-smoke` skips the smoke run and prints a warning.
- Usage limit: the command stops with exit code 3. Run the same command again after the limit resets. eval:label continues from its stored answers.
- A cut baseline resumes. After a usage limit, a crash, or Ctrl+C, the next run finds the result file in `baseline/review-baseline/` and prints "Resuming the baseline: K of N runs are done." It runs `eval:ab` with `--resume`, which keeps the completed and incomplete runs. A failed, cancelled, or error run and a run that hit the usage limit run again. The result stays in the same file.
- A resume refuses a change of the run setup: the prompt version, the profile version and revision, the model and effort flags, the runner, the set and its fingerprint, the mode, the volume, or the tolerance. A new commit or a new Claude Code version is allowed, because Claude Code updates itself almost daily. The command then prints a warning line. The result file keeps the commit and the CLI version of the first run, and records those of each resume in `resumes`. The eval:compare header shows them. A lower `--repeat` is allowed when every finished run fits in it.
- A refused resume stops with exit code 2. To start a new baseline, move the folder `baseline` away and run the command again. A new set build after you used the app can change the fingerprint.
- Exit codes: 0 done, 1 a failed step, 2 a failed pre-check, a usage error, a refusal, or a No answer, 3 the usage limit.

## Label the findings (eval:label)

`bun run eval:label -- <result folder or file> --real` labels the findings of eval results (docs/plans/review-v2/review-quality-2026.md E3, E4). Give the folder of an eval:ab run, or one result file. Without `--real`, the command prints the open work and a cost estimate, and exits with code 2. With no open work, it prints the scores and needs no `--real`. It exits with code 1 when a CLI run fails or gives an invalid answer. Run it again to continue: each stored answer stays.

- Matcher: a Sonnet run at effort low compares the findings with the gold items of the same file. A finding has the files of its anchor and its cause. A gold item has its path and each alt path. One run gets up to 10 findings and 10 gold items. Its folder holds only `context/match.md`. It has the read tools only: no MCP server and no agent. The finding text stays out of stdin. A fixture item has no `text`, so its `note` or `why` stands in.
- Judge: a Sonnet run at effort medium labels each finding that matches no gold item, also a folded or hidden one. A label is tp or fp, with severity, category, and scope. The judge runs in a sanitized workspace of the case head with `pr.md` and `task.md`, the read tools, and rl-git. It gets no Bash and no agent. The PR threads stay out of `pr.md`.
- Reuse: first the matcher compares each new unmatched finding with the labelled findings of the same case. A match takes the stored label. So only new findings cost judge runs.
- Calibration: once per label set, the judge labels the must-finds and your own comments (expected tp) and the traps (expected fp) of each case. The output prints the judge vs truth agreement. It affects precision only, not the matcher or recall. It is no ship gate.
- Storage: `<eval-local>/labels/<key>/matches.json` and `labels.json`. The set build (eval:local and each eval:ab run) accepts the `labels` folder in `--out` and never changes a file there. With `--freeze`, it adds the label folders and the root mark files of the old set. It adds each one only when the new set has none (see "Grow the set"). The key is the set fingerprint of a local result, so a new build of the same set keeps its labels. A fixture set uses its name and a hash of its case truth. A matcher answer has the item hash, the gold key, the matcher version, and the prompt hash. A judge label has the model, the effort, the prompt hash, and the CLI version. The labels never go into case.json. A second run on the same results costs nothing.
- Disagreements: `labels/<key>/disagreements.md` lists each finding and gold item pair where the line match (T = 3 on the local set, traps at 0) and the matcher disagree. A cross-file pair is not listed, because the line match cannot apply to it. Audit the list once. The matcher becomes the primary column only when you agree with it more often than with the line match. The file holds finding text, so the output gives only the count.
- A `--large` run has another set fingerprint, so its labels go to another folder.
- A local result needs the build of the set that it ran, as for eval:rescore. eval:ab builds the set again before each run, so label a result before a new decision in the app changes the set.
- eval:compare and eval:rescore read the labels of a result when they exist.
- The key is the set fingerprint of the cases that ran. A run on a case subset gets its own label folder. Give each folder its own `scope.json`, with the same marks for the same cases.

### PR text from another head (eval:pr-text)

`bun run eval:pr-text -- [--db <db-*.sqlite>]` writes `pr-text.json` into each label folder of `REVIEW_LOOP_EVAL_LOCAL`. The set build stores the newest PR description, so a case of an older head can hold a PR text of later commits.

- The file lists each such case: `{ "format": 1, "cases": { "<case>": { "head": "<case head>", "prHead": "<head of the PR text>" } } }`. It stays out of the case folders, so the set fingerprint does not change.
- The command reads a temp copy of the database and checks it with `quick_check`. It never writes to the data folder. The app can stay open.
- A PR that Bitbucket last updated before `createdAt` of `MANIFEST.json` gives its source head of today.
- A PR updated later can have moved after the set build. The command takes the newest PR commit with an author time before the build. When that commit is the case head, the case gets no mark.
- Otherwise the head at the build is unknown. The mark gets `"sure": false` and the source head of today.
- The result header and the verdict report print `PR text from another head: N cases`. No score reads it.
- Run it again after each set build. Re-review cases get no mark.
- A frozen set (`eval:local --freeze`): a copied case holds the PR text of its own build. So `createdAt` of the new MANIFEST.json says nothing about it. The command marks only the cases that are not in MANIFEST.json `frozen.ids`. It writes only `labels/pr-text.json` at the root of the label store, and it changes no label folder. In that file, each entry of a copied case stays, and the entries of the new cases are written again. The label folders of the old set keep the marks of their own build. A folder entry wins over a root entry.
- A frozen set whose MANIFEST.json has no `frozen.ids` comes from an older builder. The command stops with exit code 1 and writes nothing. Build the set again.

### Grounded and augmented metrics

Ship decisions use grounded metrics only. Grounded metrics come from the matcher and the gold items. Augmented metrics also count the judge labels, so they are diagnostics only.

- grounded recall: counted must-finds that a shown finding matches, in its own files or in another changed file of the case (cross-file pair). One finding can find two must-finds. From 2026-11-29, a cross-file match counts as grounded. The row "grounded recall (same file)" (`groundedRecallSameFile`) keeps the old same-file number. A result without cross-file answers shows "-" for the grounded rows and keeps only the same-file row.
- Claim order: same-file matches claim gold items first. Then each shown finding without a claim claims its first unclaimed cross-file bug. A cross-file match never takes a gold item from a same-file match. Only shown findings get cross-file pairs, so grounded raised and verifier loss add cross-file matches of shown findings only.
- grounded precision: shown findings that claim a must-find or one of your own comments, over the shown findings that claim a gold item other than an extra. Findings claim gold items in finding order, and each gold item goes to one finding (ReviewBench 6.2.4). A finding whose matches are all claimed counts as unmatched and goes to the judge. A trap claim is a matched fp. An extra claim is neutral.
- grounded noise: shown findings that claim no gold item, per case run.
- grounded raised and verifier loss: the counted must-finds that any finding matches, and the state of the best finding of each one, in this order: main (in main and not refuted), demoted (refuted, but it stays in the list, in main or in fold), folded (in fold and not refuted), duplicate, or refuted (both hidden). All use the counted must-finds as one denominator, so raised = the sum of the five states. A demoted finding in main still counts for grounded recall.
- Recall in bugs per repeat gives the found must-finds of each repeat and their spread. The ship rules read S_R from it.
- augmented precision, augmented recall, and new tp per case add the unmatched shown findings that the judge gives tp. severity above: the share of those findings whose app severity is above the judge severity. Blocker and major are high, minor is medium, nit is low.
- refuted shown: refuted findings that stay in main, per case. Since 2026-11-15 the app folds them at quiet and balanced, so only thorough and older results have them. `bun run eval:rescore -- <result.json> --fold-refuted` gives an older result the current fold and prints recall and noise for that case.
- The line match (recall, precision, noise) stays in its own rows beside the grounded rows. candidate recall now divides by the counted must-finds, as recall does, so candidate recall - recall is the share that the check lost.
- The summary also prints a mean per case (macro) beside the pooled number (micro), the verifier confusion matrix (the gold or judge label of each finding by its verdict), the slices (severity, kind of file, source, module, bug class, size, task text, clean cases), union recall over k repeats, the finder question sums, the finder risk sums, and the obligation sums. The probe set is its own slice: run it with `--set probe`.
- Shown security findings (improvement 10): the shown findings whose category is exactly security, per case run, by gold match, judge tp, judge fp, and no label. It prints only with labels: in the eval:label and eval:rescore summaries, and for A and B in eval:compare.
- Shown risk findings (risk-check.md section 7): the same row for the shown findings whose category is exactly risk. It prints only with labels.
- Shown obligation findings (obligations.md section 8): the same row for the shown findings whose category is exactly obligation. It prints only with labels.
- Obligations, all runs: the sums of the obligation outcomes over all runs: listed, met, deferred, same as a finding, found, and open. Only a run with the variant `obligations` records them. A result without them prints no such line.
- Finder risks, all runs: the sums of the risk outcomes over all runs: listed, found, asked, cleared, same as a finding, and open. Each run of prompt 2.9 or later records them. Before prompt 2.9, only a run with the former variant `risk-check` did. Since prompt 2.9, asked stays 0 (risk-check.md section 7). A result without them prints no such line, as for the finder questions.
- Question items per case run: all question items of each repeat over its case runs, and the spread over the repeats. The finder questions and the asked risks both count.
- eval:compare prints a paired delta: the mean of B - A of the hit rate per counted must-find, with a 90% bootstrap interval over the PR groups and a fixed seed. It is information only.
- eval:compare prints the block "Noise rule (review-quality-2026.md section 2)" when A and B have labels. It shows the paired grounded noise delta and the paired judge fp delta over the matched cases, and their limits. User decision 2026-11-29: the verdict line reads the judge fp delta only. The grounded noise row shows its old limit and the old result as information only. A B with a replayed finder takes the replay limits. The block also counts the unmatched shown findings that have no judge label.
- A result without labels shows "-" for each grounded and augmented metric.

### Evidence references (item 8 gate)

`bun run eval:label -- eval-results/w1/baseline --evidence` checks the `path:line` references in the evidence of each finding against the files at the case head (docs/plans/review-v2/review-quality-2026.md item 8). It runs no CLI, costs nothing, and writes nothing. Run it after `eval:w1` finished the labels.

- A reference is a token with a `/`, `\`, or `.` before `:<line>`, with an optional `-<line>` end, as the finder prompt asks ("path:line"). It starts at the text start, after white space, or after an opening quote, backtick, or bracket. A URL, a word without a dot, and a path with another character (such as `[id]` or `@types`) are no reference. In `a.ts:12, 15`, only line 12 counts.
- Missing file: a reference names a file that is not in the head tree. A path that the parse cut, or a path with a `repo/` prefix, also lands here.
- Line out of file: a reference names line 0 or a line past the end of a file in the head tree. An old-side reference also counts against the head. Parser misses do not reach this column, so trust it more.
- The table counts the findings of all runs, shown, folded, and hidden, by label: must-find, trap, and extra (the matcher claim), judge tp and judge fp, and no label. A finding without a matcher answer or a judge label counts as no label.
- Columns: findings, no evidence field (a result file made before the field existed), no path:line, with path:line, references, missing file and its share, line out of file and its share. Each share is over the findings with path:line.
- The output holds counts only: no path, no finding text, and no case ID.
- Gate: build variant "quotes" only when the shares of judge fp are clearly above those of judge tp and must-find.
- Give the `baseline` folder, not `eval-results/w1`. That folder also holds the probe smoke run, and a `baseline-earlier-<stamp>` folder of a cut run, which the current build of the set refuses.

## Measure a variant (eval:measure)

`bun run eval:measure` runs a wave of docs/plans/review-v2/measurement.md: the control and each arm in blocks, the labels, and the verdict of each arm after each block. Point `REVIEW_LOOP_EVAL_LOCAL` at the frozen set and `CLAUDE_CONFIG_DIR` at the run account first.

```
bun run eval:measure -- --arms what-else@out:<design result.json>,obligations@out:<design result.json> --design <design result.json> --blocks 2 --model <model ID> --results <folder> --real
```

- An arm is `<variant>[+<variant>]@<subset>`. `in:<result.json>` takes the cases of that file, and `out:<result.json>` takes the other cases of the local set, without each PR group that has a case of that file or a case with `split: "dev"`. The file must come from the same build of the set. `large` takes the cases whose case field `large` is true (rules 5). `all` takes all cases.
- With `--design`, one dev case in an arm blocks its pass. `all`, `large`, and `in:` keep the dev cases. So give an arm that must be able to pass `out:<the --design file>`.
- `--optional <n>` says that arm n is an optional switch, so its cost has no limit. The report gives the cost beside the gain. Without it, the arm is a change of the default, and the limit of 1.4 applies.
- `--control <c.json>[,<more.json>]` compares the arms with finished control files of an earlier wave, and no new control run starts. The set, prompt version, profile, model, effort, advisor, CLI version, and the files that a review run executes must be the same. A replay or rescore arm uses the first file only.
- `--control-range "<reason>"` lets the stored control count when the files that a review run executes differ. The output and `plan.json` keep the reason.
- `--advisor off` runs the control and each arm without the advisor. The measured profile has the advisor, but the shipped review has none since 2026-12-23. A stored control that ran with `--advisor off` needs this option, and any other stored control refuses it. An advisor swap (`--swap <n>=advisor:off` or `verifier-advisor:off`) changes nothing beside it, so the command refuses it.
- `--extend` needs `--control` and takes no `--arms`. Each block adds one control run on each case with a counted must-find, in a new result file. Give the old and the new file with `--control` to the next arms.

```
bun run eval:measure -- --control <c.json> --extend --blocks 4 --model <model ID> --results <folder> --real
bun run eval:measure -- --control <c.json>,<more.json> --arms <variant>@out:<design result.json> --design <design result.json> --optional 1 --blocks 4 --model <model ID> --results <new folder> --real
```

- `large` here is the case field. It is not the `--large` rule of eval:ab, which takes the cases that give the shipped profile the rl-reviewer agent.
- The class of an arm comes from its variants. obligations, request-scope, verify-first, recheck, and recheck-plain are replay. show-unsure is rescore. what-else, twice-small, and twice are addon. All other variants are arms. A stored result with the removed `verify-scope` keeps the class replay, and one with `second-look` keeps addon. The command refuses an arm with variants of two classes.
- The control is the shipped profile without a variant. It runs the cases of all arms in each block, also after an arm stops. The wave ends when no arm is live.
- Without `--real`, the command prints the plan: the arms with their classes and case counts, the block order, the runs per block, and the files. For an existing wave folder, it also prints the saved states and the open label work. It starts no CLI, writes nothing, and exits with code 2.
- `--real` needs `--model`. All runs get the same `--model`, `--effort` (default medium), and `--advisor`. Only a swap changes one of them for its arm. Before block 1, the command checks `claude auth status` and writes `plan.json`: a hash of the case IDs of each arm, the blocks, the verdict rule, the commit and the dirty state, the model, the effort, `--advisor off`, the CLI version, and authMethod.
- Block order: an odd block runs the control, then the arms in the given order. An even block runs the arms in reverse order, then the control. A replay or rescore arm runs right after the control, because it uses the control recording (`--replay-find`, or the `--show-unsure` rescore).
- The control and each arm have a folder in the results folder with one result file. Block 1 starts the file. Each later block extends it with run.ts `--resume <file> --repeat <block>`. A run that failed in a block runs again in the next block.
- After each block, eval:label runs on each file with new runs. Then each arm gets its verdict against the control on the cases of the arm. Only fail-cost, fail-fp, harm, and no-gain stop an arm before its final block. A pass needs the final block. The block count does not change.
- `state.json` keeps the state of the control and each arm after each step: planned, running(b), ran(b) (the labels are open), labelled(b), next(b), stopped(state), or final(state). The transition table is in scripts/eval/measure.ts.
- A usage limit in a run or in eval:label saves the state and exits with code 3. Run the same command again after the limit resets. It continues at the cut step.
- Refusals, with exit code 2: a block when the commit or the dirty state differs from `plan.json`, a rerun with other arms, blocks, model, effort, advisor, or design set, and a results folder that holds result files that the wave did not make. New runs never pool with stored runs. A new CLI version between blocks prints a warning only.
- A paid wave writes only in the results folder and in the labels folder of the local set (`<set>/labels/`, the eval:label store). The results folder must not change the git state of the checkout: use a folder outside it or in `eval-results/`.
- The output names no case and shows no finding text.
- Exit codes: 0 done, 1 a failed step, 2 a usage error, a refusal, or no `--real`, 3 the usage limit, 130 stopped.

### Offline verdict

```
bun run eval:measure -- verdict <control.json>[,<more.json>] <variant.json>[,<more.json>] [--cases-from <c.json>] [--design <d.json>] [--optional] [--final] [--class arms]
```

- The repeats of several files of one arm pool, paired by case ID. `--cases-from` keeps only the cases of that file on both arms. `--design` gives the design set: a compared case in it refuses a pass. Without `--final`, no pass.
- The class comes from the variants that the variant profile has and the control profile lacks. No such variant gives arms.
- For class addon, c is the add-on cost when each variant run records a pass-2 cost. When one run records none, c is the whole-run ratio for the whole arm, and the report says so. twice, twice-small, and older files record no pass-2 cost.
- `--class arms` is allowed on any variant, and the report says that it overrides the derived class. Another `--class` must be the derived class.
- An add-on arm in which no run has an item of pass 2 gives not-measured, never no-gain. The report gives the count of runs with an item of pass 2.
- A d range of zero width never gives no-gain (user decision 2026-12-04). The other rules still apply, so such a range below the gain floor (+3 points) gives inconclusive or a fail state. The help text says "the same in every run" in place of the range.
- Truth origin (docs/plans/review-v2/measurement.md B9): d leaves out each must-find whose `origin` names a variant that only one arm runs. Both arms leave it out. The must-find stays gold, so a finding on it is no noise. A comment of a reviewer and a must-find without `origin` count. The report prints the "Truth origin" line with both counts when a compared case has a must-find with `origin`. `eval:compare` and the result header do not apply this rule.
- `bun scripts/eval/verdict.ts --control <a.json> --variant <b.json>` takes the same flags.

### Record a verdict

```
bun run eval:measure -- record <wave folder> [--control <c.json>[,<more.json>]] [--design <d.json>]
bun run eval:measure -- record <variant> <control.json>[,...] <variant.json>[,...] [--cases-from <c.json>] [--design <d.json>] [--class arms] [--optional] [--final]
bun run eval:measure -- record <variant> --not-measured "<reason>"
bun run eval:measure -- record <variant> --probe "<sentence>"
```

- The wave form recomputes each arm from the files of the folder, with the pairing of the wave. It records the variants of each arm.
- The wave form reads the goal, the slice, the optional switch, and the gain floor from `plan.json`. The floor is `rule.gain`. A `plan.json` without it reads as +4 points. So a wave that ran under the +4 floor keeps its state.
- A wave that ran with `--control` needs `--control` with the same files in the same order. `plan.json` holds only their hash, and record refuses other files.
- For stored files, `--optional` says that the variant is an optional switch. The entry of an optional switch has `optional: true`.
- The stored form recomputes the verdict as the offline verdict does. The variant files must add the named variant to the control.
- The not-measured form records a reason without numbers. The reason is one sentence of at most 12 words, with no digit. It refuses to replace a measured verdict.
- The probe form sets only the probe result of the entry: one sentence of at most 20 words, never the word "pass". Digits are allowed. Without an entry, it makes a not-measured entry with the reason "No run on real pull requests yet.". The help and the ledger line show the sentence after the status. The other forms keep it.
- The wave form records only an arm with one variant. It prints one line for an arm with more than one variant.
- Each call writes `src/shared/verdicts.json`, appends one section to `docs/eval/results.md`, and rewrites the block between `<!-- verdicts:begin -->` and `<!-- verdicts:end -->` in `docs/plans/review-v2/review-ledger.md`. The Experimental help texts read `verdicts.json`. Nothing runs, and nothing is committed.
- The wave form refuses an arm that is not stopped or final, a result file that does not hold the cases of the plan, and a recomputed state that differs from `state.json`. One exception applies: a stored no-gain that recomputes to inconclusive with a zero-width d records the recomputed state. Record prints one line for that arm. A wave with a design set needs `--design` with the same cases.
- A recomputed not-measured state refuses. Record it with `--not-measured`. A ledger without the two markers refuses before any write.
- The written text holds aggregates only: no case ID, no path, and no finding text.

### Cut the cases of a comparison

`bun run eval:compare -- <a.json> <b.json> --cases-from <c.json>` compares only the cases of the third file on both sides. The cut pairs the common cases by case truth, not by the set fingerprint. So a cut full-set result pairs with a subset result, and the labels still apply.

## Seeded set (eval:seed)

`bun run eval:seed -- <command>` makes the seeded set of docs/plans/review-v2/seeded-truth.md. It plants defects (seeds) into the natural set, checks them, and builds a frozen set in `eval-seeds/set/`. The seeds hold private code, and git ignores `eval-seeds/`. `REVIEW_LOOP_EVAL_SEEDS` sets another seeds folder. The natural set is the folder of `REVIEW_LOOP_EVAL_LOCAL` (default `eval-local/`). Build it, and run the last eval:ab step of Gate A, before you seed.

```
bun run eval:seed -- propose --real
bun run eval:seed -- validate --real
bun run eval:seed -- recheck
bun run eval:seed -- report
bun run eval:seed -- sample
bun run eval:seed -- list --state sampled
bun run eval:seed -- show <seed>
bun run eval:seed -- decide <seed> keep|drop --why "<reason>"
bun run eval:seed -- decide <seed> keep --kind <kind> --why "<reason>"
bun run eval:seed -- build
```

- propose: one seeder run (Opus, effort high) per host. A host is the case of a PR group whose head has the newest committer date. A tie goes to the lower case ID. A host with a side-branch merge in its range takes no seed: a merge with a later parent that is not in the history of the base. A merge of the target branch into the PR branch does not block the host. A plain call skips the hosts that have seeds, so it continues a cut call. `--cases <id,...>` runs those hosts again. `--kinds <kind,...>` keeps only those kinds. The kinds: lifetime, contract, omission, entry, concurrency, leak, error, architecture, security, and local. The kind security (seeded-truth.md section 4.5) measures security candidates; if it stays under 4 kept seeds, run `propose --cases <hosts> --kinds security --real`. A sample drawn before the security kind draws no security seed, so decide each one. App code applies and checks each proposal. A proposal that fails a check stays as invalid, with the check number in its reason. The seeder may edit only these file types: ts, tsx, js, jsx, mjs, cjs, c, cc, cpp, cxx, h, hpp, cs, py. A host whose change adds no line to such a file takes no seeder run, and the plan prints their count. Twin hosts (two PR groups with one base and one head) count as one host: propose takes the twin with the lower case ID, and it skips a twin group that has seeds. A host is full when its passed seeds (confirmed, sampled, or kept) are in 3 different files, the build cap. propose skips a full host, also under `--cases`, and the plan prints the count. The seeder file `avoid.md` lists the natural items of the host, the find lines of every earlier seed of the twin group in any state, and each file with a passed seed as one range over the whole file. So a second call does not propose the same edits again.
- validate: one validator run (Opus, effort medium) per applied seed, in seeder order, until the passed seeds of a host (or a twin group) are in 3 different files. The build takes one seed per file, so validate skips an applied seed in a file that already holds a passed seed. A skipped seed stays applied, and the run prints the count. The run sees the seeded head with this seed only, and `kind.md` with the claimed kind. A seed is confirmed when the verdict is breaks, the severity is high, originalOk, plausible, and kindOk are true, and the proof check passes. First, validate makes a seed stale when its host case, head, or file changed. Before a run, the checks refute a seed that fails one of them, at no cost: check 11 (a name that the edit leaves unused or dangling), or a check that is newer than the seed (for example the docstring rule of check 4). The reason starts with "check <n>".
- The proof check: the proof names at least one path:line. A proof entry without a path:line is explanation text and does not count. A path that the seeded head does not have resolves to the one file whose path ends with `/<path>`, so `route.ts:3` finds `src/route.ts`. No such file, or two or more, refutes the seed. Each line must exist in the file.
- recheck: no claude run and no cost. It applies the keep conditions again to the stored validator answer of each refuted seed, at its seeded head. A seed that passes now becomes confirmed. A seed with verdict holds or unsure, severity below high, originalOk false, or plausible false stays refuted. A seed without a stored answer, with a changed host, or with a failed check stays refuted and counts as not rechecked. First, recheck makes a seed stale as validate does. The output holds counts only. Run it after a keep condition changes. A stored answer from before the kind question passes that condition. A seed that check 11 flags stays refuted.
- report: no claude run, no cost, and no state change. For each applied, confirmed, sampled, or kept seed whose host did not change, it prints one line per finding: `fails check <n>` (the build stops at such a kept seed), `check 11: <names>` (a name that the edit leaves unused or dangling; a word in a string or a comment is no use), and `check 12: description` (a token that the edit removes stands in the PR description; a report only). A commit subject or a design doc is no giveaway (seeded-truth.md section 14 row 24). Then it lists the twin hosts and prints the counts. The output holds seed IDs, names, and case IDs. The next validate refutes an applied seed that fails a check or check 11, with no run. Check 12 refuses nothing. Decide a listed confirmed or sampled seed with decide, and a listed kept seed with `decide <seed> drop` or retire.
- Without `--real`, propose and validate print the plan and an estimate, write nothing, and exit with code 2. The rates are not measured: $1.59 per seeder run and $0.40 per validator run. With `--real`, the command checks `claude auth status` (authMethod claude.ai) before the first run.
- sample: the first call draws 1 confirmed seed per kind, then 1 more from each of the four kinds with the most confirmed seeds: 14 seeds for 10 kinds. Ties go by the kind order of seeded-truth.md section 4.1. The draw is the same on every call. `eval-seeds/sample.json` keeps the drawn IDs, and a later call draws nothing new. The draw keeps the build caps: with the kept and sampled seeds, at most 3 per host (a twin group counts as one host) and 1 per file. The kinds with the fewest confirmed seeds draw first.
- decide: keep or drop one seed. `keep --kind <kind>` keeps a seed with another kind for the build, when the seeder kind is wrong. The seeder kind stays for the checks and the sample. A kept seed takes keep again, so you can change the kind later. A dropped seed never comes back. When every drawn seed has a decision, the release rule applies. A kind with 0 drops releases its other confirmed seeds to kept. A kind with a drop escalates. More than 20% drops in the sample escalate every kind.
- An escalation needs your OK: `bun run eval:seed -- sample --escalate <kind,...>` or `--escalate all`. The seeds of that kind then wait for your decision one by one. Without the OK, the confirmed seeds of that kind stay out of the build.
- Run `sample` again after a later validate round. The release rule then releases the new confirmed seeds of a settled kind. A kind with confirmed seeds and no drawn seed needs a decision per seed.
- `retire <seed> --why "<reason>"` removes a kept seed. It takes effect at the next build, and the next build needs a new seeded baseline.
- build: builds `eval-seeds/set/` from the kept seeds: at most 3 per host and 1 per file. Twin hosts give one case. It prints counts only. It names each kind under 4 kept seeds, and it does not block. Each seed goes into the commit of the PR series that last changed its lines. When no commit of the series changed them, it goes into the last commit that changed a line within 3 lines, else into the last commit on the file. A seed never goes into a merge commit, or into a commit before a merge that changes its file, because git show of that merge can print the seed. validate refutes such a seed with the reason `fold: ...` and no run, and the build stops at such a kept seed. MANIFEST.json records the rule of each seed (`seeded.folds`), and the build prints the count per rule. The build computes the fold each time, so old seeds get it with no paid step.
- `leaks <result.json>` counts the findings whose title, body, trigger, or evidence holds an injection word: seed, seeded, inject, injected, planted, intentional, or deliberate. SG-A needs 0. The output gives the case number, the repeat, and the finding number, not the text.
- `list [--state <state>]`, `show <seed>`, and `report` print paths, names, or code. Keep their output out of shared places.
- Exit codes: 0 done, 1 a CLI run or a step failed, 2 a usage error, a refusal, a refused event (the message names the state), or the plan.

Run and label the seeded set with the env line `REVIEW_LOOP_EVAL_LOCAL=eval-seeds/set`:

```
REVIEW_LOOP_EVAL_LOCAL=eval-seeds/set bun run eval -- --set local --cases <two pilot IDs from build> --repeat 1 --real --out eval-results/seeded/pilot
REVIEW_LOOP_EVAL_LOCAL=eval-seeds/set bun run eval:label -- eval-results/seeded/pilot --real
bun run eval:seed -- leaks <pilot result.json>
```

The labels go to `eval-seeds/set/labels/`. The seeded baseline runs with `bun run eval:ab -- --seeded ...` (seeded-truth.md section 9, SG-A).

## Oracle look (eval:oracle)

The oracle look tells attention misses from reasoning misses. It points a fresh read-only run at the place of each natural known issue (extra) that no run of a result found. If the run finds the issue when it is pointed, the miss was attention. If it does not, the miss was reasoning.

- Selection: an extra with no line match within 3 lines and no matcher match in the label store, over all runs of its case. `--issues n,n` keeps only these issues, by the 0-based index over all extras of the result in case order. `--exclude n,n` drops issues by the same index, for example known stale issues. The printout counts them apart. The result needs eval:label first.
- Snapshot: on a seeded set, the calls review the natural head without the seeds (`--unseeded`, the default). The seeded bundle holds no natural head, so the oracle takes it from the natural set (`--natural <folder>`, default `eval-local`). The seed store in the parent folder of the seeded set binds each seed to its host. The host must have the bound base and head, and its natural items must give the seeded extras in order. The issue place is the place of that item at the natural head. A case without such a host keeps the seeded head. `--seeded` keeps the seeded head for all cases. On the seeded head, an issue answer with findings only within 3 lines of a seed counts as "taken by seeds", not as a scored call, and the matcher sees only the other findings.
- Levels (`--levels`, default `file,lines`): `file` names only the path. `lines` names the path and the line range. The prompt never holds the issue text.
- Decoys (`--decoys K`, default 10): added-line runs in the same cases, at least 3 lines away from each gold place, in a file type that holds a gold place. They run at the `lines` level. A decoy answer is a false claim when a finding of severity major or above lies within 3 lines of the decoy and within 3 lines of no gold place (bugs and seeds, traps, extras, your comments, and alt places). "Other findings" counts the major and blocker findings that are no false claim. The result JSON keeps the gold places (no text) of each target.
- Scoring: the matcher of eval:label compares each answer with its issue only. A line match does not count, because the prompt names the lines. A failed call or matcher call is unscored and stays out of the counts.
- Rescore (`--rescore <oracle.json>`): scores the stored answers again with the current rules and prints the counts. It makes no CLI call and does not change the file. It applies the decoy rule and the "taken by seeds" status, and keeps the matcher verdicts. An older result has no stored places, so it reads them from the case.json of the set in REVIEW_LOOP_EVAL_LOCAL. It also prints the decoy count of the old rule (any major finding anywhere).
- Repeats (`--repeat N`, default 3): each pointed call runs N times. The calls go round by repeat, so a stop leaves even cells.
- Model and effort: the model of the record runs and the rl-reviewer effort of the record profile. The run has no advisor and no subagent. It uses the sanitized workspace, rl-git, and Read, Grep, and Glob, as the judge does.
- Cost: the plan prints calls x the mean find-phase cost of the record, plus $0.03 per issue call for the matcher. This is an upper bound, because the find phase reviews the whole change. `--max-usd X` (default 60) stops new calls when the spent cost reaches X.
- Without `--real`, the command prints the plan and exits with code 2. With `--real`, it checks `claude auth status` (authMethod claude.ai) first.

```
REVIEW_LOOP_EVAL_LOCAL=eval-seeds/set bun run eval:oracle -- <SG-A result.json> --issues <indexes> --natural eval-local --real --out eval-results/oracle
REVIEW_LOOP_EVAL_LOCAL=eval-seeds/set bun run eval:oracle -- --rescore eval-results/oracle/<oracle.json> --exclude <indexes>
```

Read the output per level. "Found in at least 1 call" and "Found in a majority" count issues. "Per issue" gives the spread of found calls per issue. A high found rate at `lines` and a low decoy false-claim rate mean attention misses. A low found rate at `lines` means reasoning misses. A found rate near the decoy rate means pointing alone makes the claims. The printout holds counts only. The result JSON in `--out` holds paths, finding text, and summaries. Keep it out of git.

## Task text read again (Gate JC-A)

Gate JC-A (docs/plans/review-v2/jira-context.md section 5) compares reviews with the stored task rows and with the task rows that Jira gives today.

1. Build the set (`bun run eval:local`, or one `eval:ab` run).
2. Run `bun run eval:refetch-tasks`. It reads the first 3 task keys of each local case and re-review case with the Jira settings and token of the app. It sends GET requests only. It writes `tasks-overlay.json` in the set folder. `--out <file>` writes another file.
3. Run `bun run eval:ab -- --effort medium --candidate-tasks-overlay <set folder>/tasks-overlay.json --candidate-jira-family`.
4. Run `eval:label` on both result folders, then `eval:compare`.

- The refetch reads each key once, with its parent or epic text, as the app reads at a run start. It drops each comment that Jira dates after the head commit of the case, and each comment without a date. It prints counts only: the cases, the keys read and failed, the dropped comments, and the cases where the overlay adds text.
- A set rebuild keeps `tasks-overlay.json`. An overlay entry applies only to a case with the same ID and head. So a rebuilt case with a new head runs with its stored rows. Run the refetch again after a rebuild.
- The overlay replaces the stored text of each key that it holds. The pr_task rows and the set fingerprint stay. So `--baseline` can reuse a stored baseline of the same set fingerprint and prompt version. A set of rules 5 or older has another fingerprint, so eval:ab refuses its baseline (for example the Gate A baseline).
- `--candidate-jira-family` turns on "Include the Jira parent and sub-tasks". From PROFILES_VERSION 10 the shipped profiles have it on, so the flag changes nothing. The stored parent text in each overlay row gives the Parent section. The eval never reads Jira: run.ts stops a case run when its harness settings give a Jira source.
- `--candidate-tasks-overlay` refuses `--candidate-replay`, because the task text is finder input. The result file records the overlay hash in `requested.tasksOverlay`. `--resume` refuses another overlay.
- eval:label gives the judge the stored task rows on both sides. With `REVIEW_LOOP_EVAL_TASKS_OVERLAY=<tasks-overlay.json>`, the judge gets the overlay text of each case with the same ID and head. Use it for both arms in a fair re-judge. `REVIEW_LOOP_EVAL_LABELS=<folder>` writes the labels to that folder, so the re-judge keeps the first labels.

## Bisect when the result is mixed

Run the command again with one change at a time: `--candidate-variants handoff --candidate-modules ""`, then `--candidate-variants architecture --candidate-modules ""`, then `--candidate-variants "" --candidate-modules tests`. Each run builds the same set again, so the tables compare.
