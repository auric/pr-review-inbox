# Diff since my last review (design)

Status: designed on 2026-12-24. The user approved both recommendations of section 2 on 2026-12-24. DS1 to DS3 are built on 2026-12-25. Facts marked "unverified" need a real server (docs/smoke-r3.md part R).

## 1. Answer

- On a PR of a colleague, Files opens with only the changes since your last review. One switch goes back to all changes.
- "My last review" is the newest of two facts that the app already stores. No migration and no extra click is needed:
  - the head of your last posted review comment
  - the commit of your last Approve or Needs work
- The range is your reviewed commit, moved onto the new base, compared with the new head. This works after a push, a base merge, a rebase, and a force push.
- Comments stay visible. A comment whose line the author changed shows on that old line, next to the new code.
- Posting does not change. The view only selects what you see.
- The build has three packages: server (M), web (M), and e2e with documents (S). All can run beside work in `src/server/tasks` and `src/web/tasks`.

## 2. Questions for the user

1. **Does Files open on "Since your review" by default?** I recommend yes. Bitbucket does the same, and "3 of 12" plus the switch show that files are hidden.
2. **Does a Claude review count as your review when you posted nothing and set no verdict?** I recommend no. Otherwise Files hides code that only Claude read. The cost is that you see more, never less.

## 3. What "my last review" is

| Candidate | Decision | Reason |
|---|---|---|
| Last posted review comment | Yes | `post.run` gives `review_run.source_head`. The app refuses a review post after the source moved (`outbox.ts:686`), so this head is exact. |
| Last Approve or Needs work | Yes | Stored as `pull_request.last_reviewed_commit` (`sync/engine.ts:213`). Atlassian's REST docs say both verdicts set it. Unverified on the real server (U117). |
| Last run of Claude | No | You may not have read the result. |
| Head at the last open | No | Opening a PR to read one reply would hide unread code. It also needs a migration. |

**Rule.** Take both heads. The one that equals the current source head wins, because `pr_commit` can be older than the source head. Else the one nearer to the top of `pr_commit` wins. If a force push removed both, the posted head wins. Since 2026-12-25 the inbox and the notifications use the same rule (BRIEF.md section 7, "Review due").

- A wrong pick can only be an older review, so the view then shows more, never less.
- Own PRs have no value.
- A manual choice of a commit is not needed.

**The value stays fixed while the PR is open.** It moves only when it is empty or equals the current head, or until the first read of the PR ends. So a post in the middle of your reading does not remove the view. The "new" marks of messages already work this way (`PrDetail.tsx:203`).

`PrDetail` gets the field `reviewedHead`. The mark in Commits (`Sections.tsx:337`) uses it too, so the pane has one meaning of "your review".

## 4. How the range is computed

Names: `since` is the reviewed commit. `MB` is the merge base of the target and the head. `from` is the merge base of the target and `since`.

1. If `from` equals `MB`, the left side is `since`.
2. Else merge `since` with `MB`, using `from` as the merge base. The left side is the result tree.
3. If step 2 has a conflict, merge again with `-X theirs`. A conflicting block then takes the base text, so your view shows the author's whole change there. A note says so.
   - `-X theirs` decides only text and binary content. For a delete against a change and for a submodule pointer, git keeps the reviewed version. The app then puts the version of the base in the tree.
   - git can invent a path, for example for a file against a folder. The left side is then `MB`, so the view shows all changes.
4. The view is `git diff <left side> <head>`.

This is the r2.md:79 method with two changes:

- **It names the merge base.** r2 shows removed base lines after a rebase onto an older base.
- **It handles conflicts.** r2 falls back to the full diff (`workspace.ts:388`). Authors often merge the base because of a conflict, so that fallback would hit the main case.

`rangeBaseOf` stays as it is. It feeds paid review runs, and a baseline is running.

| Case | Result |
|---|---|
| Normal push | `since..head`, exact |
| Base merged into the source | Base changes are left out. New commits and conflict solutions show. |
| Rebase or force push | The reviewed state moves to the new base. Only real differences show. Bitbucket shows all changes here (Atlassian docs). |
| Only a rebase or a clean base merge | Empty range, with a sentence |
| PR moved to another target | Bitbucket clears its commit (BSERV-12623), but the posted head stays. A move plus a rebase onto an older base can show extra removed lines. |
| Submodule pointer | One row, old pointer to new pointer, as today. If both sides moved it, git reports a conflict and keeps the reviewed pointer. The app takes the pointer of the base. A test pins it. |
| Old commit not in the cache | All changes show, with the button "Get that commit". It fetches by hash. Unverified: Bitbucket may refuse. |
| Old commit gone | All changes show, with one sentence |
| git before 2.43, or a git error | All changes show, with one sentence. `--merge-base` needs 2.40 and `-X` needs 2.43. |

After each successful range, the app points `refs/rl/<PR>/since` at the commit, so git does not delete it. `pruneRefs` already removes that ref for closed PRs (`clone.ts:357`).

## 5. UX

**Place.** The switch stands at the top of the open Files section. The status strip says "12 files · new since your review" and opens Files.

```
Files 3 of 12   +40 −12                                   v
[ Since your review ] [ All changes ]
Only what changed after your review of a1b2c3d. 9 files did not change since then.
> M src/cache/flush.ts            2 threads    +12 −4
> M src/cache/lock.ts                          +20 −8
> A tests/cache/lock.test.ts                    +8 −0
3 open threads are in files that did not change since your review.  Show all changes
```

```
Changed commented line (file open)
  41  41    lock.acquire();
  42      - write(entry);
          | You: This write can throw.              Go to thread
      42  + try { write(entry); } finally { lock.release(); }
```

```
Empty:    Files 0 of 12
          [ Since your review ] [ All changes ]
          No file changed since your review of a1b2c3d. The new commits make no net change.

Missing:  Files 12   +310 −95
          Your review was at a1b2c3d. The local cache does not have this commit,
          so Files shows all changes.                          [Get that commit]

Narrow:   the two switch buttons wrap, then the sentence, then the rows as today
```

Other sentences:

- **Conflict:** "Your reviewed version conflicts with the new base, so lines that you saw can show again."
- **Gone:** "Bitbucket did not give commit a1b2c3d. Files shows all changes."
- **Failed:** "Git cannot compare with your review of a1b2c3d. Files shows all changes. Check that git is 2.43 or later."

| Topic | Decision |
|---|---|
| Comment on a new-side line in the range | On its line. New line numbers are equal in both views. |
| Comment on a line that did not change | In "Not on the lines shown": "This line did not change since your review." |
| Outdated comment made at `since` | On the old line, when the left side is `since` itself. Its anchor keeps the old head as `toHash` (one capture, U12 fixture). Else it goes to the list at the top of the file, as today. |
| Comment or draft with an old-side number | Never placed by number here, because the old side is another version. The list says: "Show all changes to see it on its line." |
| Threads in files outside the range | One line under the list, with "Show all changes" |
| Show in diff, Explain links, URL file | Stay in the view if the target is on a row there. Else the view changes to all changes. |
| New comments | Nothing to build. The diff has no "write a comment". Findings are checked against the full diff, and posts anchor to target and source heads (`outbox.ts:393`). |
| Viewed-file marks | The app has none. Nothing to build. |
| Counts | The Files head shows "3 of 12". The strip keeps the full count. |
| Scrolling | The switch sticks under the action bar, above the open file row, so a part of the diff never looks like the whole one. |
| Jump to all changes | A message says "This is not in the changes since your review. Files shows all changes now." |
| Keyboard | No new key. `g f` goes to the first row shown, and Shift+Tab reaches the switch. `j`, `k`, and `o` work as today. |
| URL | The view is not in the URL. A reload opens the default. |

## 6. States

| State | When | Shows |
|---|---|---|
| None | Own PR, or no last review | All changes, no switch |
| Current | `since` equals the head | All changes, no switch |
| NoCode | The cache lacks the PR heads | "Get the code", as today |
| Since | Range ready with files (default) | The range and the switch |
| Empty | Range ready without files | The sentence and the switch |
| All | You or a jump chose it | All changes and the switch |
| Missing | The cache lacks `since` | All changes, note, button |
| Gone | The fetch by hash failed | All changes, note |
| Failed | git gave no range | All changes, note |

| From | Event | To |
|---|---|---|
| None, Current | Push arrives and a last review exists | Since, Empty, Missing, Failed, or NoCode |
| NoCode | Get the code works (it also asks for `since`) | Since, Empty, Gone, or Failed. None or Current without a range. |
| NoCode | Get the code fails | NoCode with the error, as today |
| Since, Empty | "All changes", or a jump outside the range | All |
| All | "Since your review" | Since or Empty |
| Since, Empty, All | Push arrives | The range is computed again. The choice stays. NoCode if the new head is not cached. |
| Missing | Button works | Since, Empty, or Failed |
| Missing | The server does not give the commit | Gone |
| Missing | The request fails, for example without a network | Missing with the error. The button stays. |
| Since, Empty, All | You post or set a verdict | No change until the PR opens again |
| Any | PR opens again or reload | Computed from the stored facts |

## 7. Plan and work packages

Run order: DS1, DS2, DS3. The file scopes are disjoint.

### WP-DS1 Server (M, `implementer`)

- **Files:**
  - `src/shared/dto.ts`, `src/server/inbox/queries.ts`
  - `src/server/review/diff.ts`, `src/server/review/diff-routes.ts`
  - `tests/review/diff.test.ts`, `tests/inbox/inbox.test.ts`
- **Changes:**
  - `prDetail` returns `reviewedHead` from one SQL query over `post`, `review_run`, `pull_request`, and `pr_commit`. Runs of kind `review` and `explain` count.
  - `GET /diff?since=` and `POST /diff/fetch?since=` add `since: {head, state: "ready" | "missing" | "failed", base, conflict, files}`. The full file list stays.
  - `GET /diff/file?base=` pages one file against that left side. Both values must be full hex hashes.
  - A new `sinceBase` in `diff.ts` does section 4. Use `merge-tree --stdin` with `<from> -- <since> <MB>`: it exits 0 on a conflict, and the `git()` helper drops the output of a failed call.
  - The fetch by hash uses `fetchInto`. Its failure never fails "Get the code".
- **Tests:**
  - normal push, base merge, rebase, and rebase onto an older base
  - conflict in one block, delete against change, and both sides moved a submodule pointer
  - empty range, missing commit then fetched, refused fetch, and bad hash gives 400
  - the pick rule: post only, verdict only, both, both gone, own PR
- **Main risk:** the result tree of an unusual conflict. The tests pin its content.

### WP-DS2 Web (M, `implementer`, after DS1)

- **Files:**
  - `src/web/diff/data.ts`, `src/web/diff/model.ts`, `src/web/diff/FileDiff.tsx`
  - `src/web/pr/PrDetail.tsx`, `src/web/pr/Sections.tsx`, `src/web/pr/Header.tsx`, `src/web/live.ts`
  - `tests/web/diff.test.ts`, `tests/web/live.test.ts`
- **Changes:**
  - The query keys get `since` and `base`. Three places test the key length: `live.ts:39`, `data.ts:112`, and the live test.
  - `useDiffView` holds the view. A change of view resets the page counts, because a start row past the end gives 400 (`diff.ts:274`).
  - `show`, `goFile`, and `firstRow` follow section 5.
  - The switch uses the existing `ToggleGroup`.
- **Tests:** placement of each comment kind, the fixed `since` value, jumps that change the view, live refresh, and the Commits mark.
- **Main risk:** a card on a wrong line. Old-side numbers must never be used in the range view, except for the outdated case.

### WP-DS3 E2E and documents (S, `implementer`, after DS2)

- **Files:**
  - new `tests/e2e/diff-since.e2e.ts`
  - `scripts/demo.ts`, `scripts/screenshots.ts`, and one new image (not built: the demo PR "Batch cache writes in the sync worker" shows the view already)
  - `docs/guide/reviews.md`, `docs/guide/getting-started.md`, `CHANGELOG.md`, `BRIEF.md` (lines 68 and 345)
  - `CLAUDE.md`, `integration-check.md`, `docs/smoke-r3.md`
- **E2E flow:** review, post, push, open Files, see the range, switch, "Show in diff" outside the range, then a force push.
- **Smoke steps for the user:** the unverified Bitbucket facts of section 9.
- **Main risk:** none for users.

**Beside task work:** all three packages can run. Possible overlaps are `src/shared/dto.ts`, `CHANGELOG.md`, `BRIEF.md`, `CLAUDE.md`, and the demo and screenshot scripts. Use an own worktree and own e2e ports.

**While the paid run uses this PC:** write code only. Run tests, e2e, and screenshots after it ends.

## 8. What not to build

- A picker for any two commits, or a commit-by-commit view
- Viewed-file marks, and writing a new comment from the diff
- A last-read head, a "mark as reviewed" button, or a migration
- The view for own PRs
- The diff inside a submodule
- A change of Claude's re-review range, of key `c`, or of the "N new commits" chip. They keep the last run of Claude as their base.
- A change of the inbox group "New commits since your review"
- Moving outdated comments to their old line after a rebase

## 9. Invariants and open facts

**Invariants**

- `git diff` with a tree works in this repo already (`clone.ts:262`).
- The diff routes read only the cache, and only a click fetches (`FileDiff.tsx:5`).
- Every reviewed head was the source head at that time, so `pr_commit` order is time order without a force push. The list is sorted by parents (`provider.ts:135`).
- A head change refreshes every key under `["pr", id, "diff"]` (`live.ts:54`).

**Unverified Bitbucket facts**

| Fact | Evidence | If wrong |
|---|---|---|
| Approve and Needs work set `lastReviewedCommit` | Atlassian REST docs; gate U117 not run | Only your posts count |
| It stays after the verdict is removed | One fixture shows it on an UNAPPROVED reviewer | An older review counts, so more shows |
| A target change clears it | BSERV-12623 | The old commit is used |
| Fetch by commit hash works | None found | Missing always becomes Gone |
| An outdated comment keeps the old head in `toHash` after several pushes | One capture with one push (U12) | The comment goes to the list at the top of the file |

**Git facts from the WP-DS1 tests:** `-X theirs` works together with `--stdin`. It does not decide delete conflicts and submodule pointers, so section 4 step 3 handles them.

I skipped the mapping of outdated comments after a rebase; add it if you miss them on the line. The main user risk is the default view: it hides files that you did not read before you posted.
