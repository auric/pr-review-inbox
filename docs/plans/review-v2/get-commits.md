# Get their commits (WP-GC): design

Status: designed on 2026-12-26. GC0 to GC4 are built. The user answered the three questions of section 7 on 2026-12-26.

Base: `c616c519`. I ran no test and no build. P is the last pushed commit (`pushed`), L is the local head, and S is the head of the task branch on the server.

## Decision

"Get their commits" is an update whose source is the task branch on the server. It uses the row kind `update`, `driveUpdate`, and the present machine states. It needs no migration and no new state. It pushes nothing.

Ordered steps:

| Step | Files and symbols | Behavior change | Main risk |
|---|---|---|---|
| 1 | `spec.md`, guide | The documents say "merge", not "rebase" | Two rules stay in conflict |
| 2 | `update.ts` `checkBase`; `loop.ts` `refreshBases`; `repos.ts` `UpdateRepo`; `tasks.ts` `BaseMoves`; `dto.ts` | The base check also finds foreign commits | The app's own commits show as foreign |
| 3 | `shared/task.ts`; `update.ts` `mergeInto`; `loop.ts` `driveUpdate`, `restoreUpdate`, `endUpdate`, `beginUpdate`, `update`; `tasks.ts`; `grant.ts` | The driver merges S | An abort loses `pushed` or a pointer |
| 4 | `task-status.ts`, `model.ts`, `TaskView.tsx`, `data.ts` | The page offers the action | It hides another main button |
| 5 | `update.ts` `conflictsFile`; `loop.ts` | Claude resolves conflicts | Wrong side names in the prompt |

The acceptance criteria in section 6 name the tests of each step.

## 1. Git in each case

The offer needs three facts: P exists, L holds P, and S is not P. Without them, the sentences of today stay.

| Case | Test | Action |
|---|---|---|
| Nothing to get | L holds S. This includes a branch that moved back to a commit before P | No offer. AC-PRG84 handles the push |
| Server is ahead | S holds L | Fast-forward to S. No merge commit |
| Both have commits | S holds P, and neither head holds the other | One merge commit with the app's message |
| Conflict | The merge stops on files | Claude resolves the files, and the app makes the merge commit. When Claude cannot, abort all repositories. The reason says why and gives the way by hand |
| Rewritten branch | S does not hold P, and P does not hold S | Refuse before the first git change. Name the repository. The base check finds it too, and the page then says what to do (AC-PRG178) |
| Lost commits | L does not hold P, and S has commits that L does not have | Refuse. The base check and the action give the `git merge` command (AC-PRG185) |
| A file on one side, a folder on the other | `<path>~<side>` in the index | Stop before a run of Claude, with the way by hand (AC-PRG186) |
| Conflict without markers: a binary file, a delete, a new name | The index stages | Claude gets the kind. A result that loses the other side aborts (AC-PRG174) |
| Removed submodule | S has no pointer, and the task changed the submodule | Abort with a sentence (AC-PRG182) |
| Submodule branch | The same tests per repository | Deepest first, all or nothing |
| Parent must point at the new submodule commit | The submodule head changed | The present `commitPointer` step makes the pointer commit. It does nothing when the colleague already moved the pointer |
| Colleague's pointer names a commit that the submodule branch does not hold | `pointerBack` finds it | Abort. Without this check, the app would take the colleague's pointer back |
| Stacked parts | One part per click | The upper part then uses "Update from `<lower branch>`", which reads the server already |

- **Merge, not rebase.** Section 6.18.7 says merge, because a rebase drops the merge commits of earlier updates. Lines 1690 and 1892 of `spec.md` say rebase and must change.
- **One command.** `git merge --ff --no-verify -m <text> S` covers the first two actions. `mergeInto` has a fixed `--no-ff`, so it needs one flag.
- **Lease.** After the merge, `pushed` becomes S. The next push is a fast-forward with S as its lease, so no force is necessary. "Continue on `<branch>`" already sets `pushed` this way.
- **Base commit.** A colleague can merge the base into the branch. The base commit then moves to the merge base of the new head and the fetched base head. It moves only when that commit holds the old base commit. Otherwise the line count and the own review would include base commits. A merge by hand moves it the same way when the app records it (AC-PRG179).
- **Base commits are not their commits.** The base check leaves out each commit that the fetched base head holds, or the base commit when the base did not move. This covers a colleague who merged an older base head. When only base commits are left, there is no offer: "Update from `<base>`" brings them.
- **Rewritten branch.** A merge brings back commits that the colleague removed. A rebase breaks on update merges. The app cannot know which result the user wants, so it refuses.

## 2. Reuse, first version, and later

Reused without change: the saved patches and `keepWork`, `resetToPre`, `recoverUpdates`, `commitPointer`, `followGitlinks`, setup, checks, own review, Undo, and the OPENING lock. The guard of the other agent sits in these functions, so this design adds no second guard.

New in the driver:

1. A step field `updateFrom: "branch"`, absent for the base. `beginUpdate` writes it at the top level of the step detail, because the driver replaces the `update` object. `endStep` must keep it.
2. Step 2 of the driver plans S instead of the base head. `lowerMerges` does not run, and `base_changed` stays.
3. `preHeads` gets an optional `pushed`. `restoreUpdate` gives it back.
4. After each parent merge, `pointerBack` runs on the changed submodules that did not merge. It must skip merged and unchanged submodules, because other code moves those.
5. "Try again" reads `updateFrom` from the row that the reason names.

**First version:** ahead, both sides without a conflict, submodules, pointers, checks, own review, Stop, restart, and Undo.

**Not in the first version, with the sentence that leads on.** GC4 built the conflict: the sentence now follows the reason why Claude could not resolve it.

| Case | Sentence |
|---|---|
| Conflict that Claude did not resolve | "To merge by hand, run git merge `<hash>` in the folder `<folder>`, solve the conflicts, and commit. Then click "Leave it" in More, then "Run the checks again" in More." A spec part has "Then click "Try again"." (AC-PRG202) |
| Rewritten branch | "Someone rewrote `<branch>` of `<repository>`. It no longer has 3 commits that you pushed. Open the folder and choose which commits stay. Then click "Run the checks again"." |

Outside the `ready` state, the driver already has other words for "Leave it" (`clear`, line 4893). Use them. The conflict package is small, because `resolveConflicts` exists. I recommend it directly after the first version.

## 3. Who checks the foreign commits

- Setup runs when it is due. All checks run at the new head, also after a fast-forward.
- The own review runs after green checks, each time. Commits by hand get the same today (AC-PRG45). `RESOLVED_UPDATE` must also match `updateFrom = branch`, so a restart does not skip the review.
- Red checks keep the commits. The user can tell Claude, or undo.
- **Grant:** the row names each repository in `foreign`, so G16 holds the part. G8 also holds it, because a branch is on the server. The action itself never pushes.
- Two queries end "Claude asks for a newer base" after a good update: `Q.asked` in `grant.ts` and `needsBaseOf` in `tasks.ts`. Both must ignore this kind of update.
- The checks run the code of a colleague on the user's computer. "Continue on `<branch>`" does this today, so the trust does not change.
- The Git author name is free text. The page shows it, and no rule depends on it.

## 4. State machine

The phase machine in `machine.ts` stays the same. "Offered" is data of the base check, not a stored state.

| State | Event | Effect | Next |
|---|---|---|---|
| None | The base check finds foreign commits | Keep count, authors, and titles in memory | Offered |
| None | Push refused as stale | Run the base check at once | Offered or Refused |
| Offered | Click | New `update` row with `updateFrom = branch` | Updating |
| Offered | The server has nothing new now | 409 with a sentence | None |
| Offered | Second click, or a push runs | 409 (driver, version, or OPENING) | Offered |
| Offered | Close | As today. Nothing changes on the server. Reopen checks again | Closed |
| Updating | All merges and pointers are done | One transaction: heads, base commits, `pushed = S` | Checking |
| Updating | Conflict in files | A resolve run in the phase `resolving`, with its log and Stop | Resolving |
| Resolving | The files have no markers, and no file without markers lost the other side | The merge commit, with both parents. A text file with only the task side gets a note (AC-PRG175) | Updating |
| Resolving | A question, a marker, a lost side, a changed path without a conflict, a failed run, Stop, or app end | All repositories go back to `preHeads` | Refused |
| Updating | Rewritten branch, wrong pointer, removed submodule, file in the way, failed fetch | All repositories go back to `preHeads` | Refused |
| Updating | Stop | The same reset. Reason: "you stopped it" | Refused |
| Updating | App end | The next start resets with `recoverUpdates` | Refused |
| Checking | Green | Update row ends as green | Own review |
| Checking | Red | The commits stay | Red |
| Checking | Stop or app end | `restoreUpdate`, with `pushed` | Refused |
| Own review | Ends | Points show as today | Got |
| Own review | Stop or app end | The commits stay. The review is still due | Continue runs the review |
| Updating, Checking, Own review | Close | 409: "Stop it first" (`Q.busy`) | No change |
| Updating, Checking, Own review | The colleague pushes again | The fetched S counts. The check at the end finds the rest | Offered after the end |
| Refused | "Try again" | New row with the same `updateFrom` | Updating |
| Refused | "Leave it" | Clear the reason | Offered |
| Refused | The reset failed | Result `restart`, as today. "Continue tries again." | Updating |
| Red | Undo | `restoreUpdate`, with `pushed` | Offered |
| Red | Tell Claude or Continue | As after a red update today | Got |
| Got | L is S | Nothing to push | Waiting for review |
| Got | L is ahead of S | "Push to `<branch>`" | Existing push path |

## 5. The page

**Place.** The button is in the status area of the Task view. It replaces each button whose push the server would refuse: "Push to `<branch>`", "Update from `<base>`" on a conflict, and the PR buttons of a branch that is already on the server. When the PR only waits for review, it is the main button, and "Needs you" stays off. In each other wait, it is in More.

**Before the click.** No dialog opens, because the user has nothing to choose.

> `<branch>` has 2 commits on the server that this task does not have.
> `<author>`: `<title>`
> `<author>`: `<title>`
> **[Get their commits]**

The list shows the newest five commits, then "and 4 more". With several repositories, each list has a line "`<repository>` · 2 commits". The text does not say who pushed, because the app cannot prove it.

**Other states:**

| Moment | Text |
|---|---|
| Running | "Getting the new commits of `<branch>`: merging." with Log and Stop |
| Claude resolves a conflict | "Getting the new commits of `<branch>`: Claude resolves the conflicts in `<file>`." with Log and Stop |
| Refused | "The app did not get the commits of `<branch>`: `<reason>`. The branch is as it was." |
| Red | "Needs you: the tests fail with the new commits of `<branch>`." More has "Leave their commits out" |
| Done, nothing to push | The PR wait again. The Log row "Get their commits" says "Got the new commits of `<branch>`." The step row stores no count |
| Rewritten branch, before a click | "Somebody rewrote `<branch>` of `<repository>`. It lost 1 commit that this task has. Open the folder `<folder>` and choose which commits stay. Then click "Run the checks again" in More." No button. A spec part keeps the button in More, and its text names "Get their commits" (AC-PRG202) |
| A file has only one side | The sentence of AC-PRG175 after the status, until the part gets new work |
| Undone | The offer again. The Log row says "The new commits of `<branch>` are out of the task again." |
| Done, with local commits | "Push to `<branch>`" |

**One rule for the list and the view.** `partWait` (`src/shared/task-status.ts`) gives the wait `theirs` in the place of each wait whose push the server would refuse. The Tasks row then says "Needs you: get the new commits of the branch". A push of a colleague alone gives no wait. A failed PR of one repository keeps its button when the commits are in another repository. The pointer of a merged submodule keeps its button only when no open PR of the part has such commits, because the click checks each of them (AC-PRG232).

**Refresh.** The base check runs before the PR dialog already. A found foreign commit must also keep that dialog closed. The refused push starts a base check, as `routes.ts:284` does after a merge.

## 6. Work packages

The packages run one after the other. GC1 and GC2 both change `loop.ts` and `tasks.ts`, so they are not file-disjoint. Never run them in parallel. GC1 starts only after the guard of the other agent is on main.

| Order | Package | Size, tier | Files |
|---|---|---|---|
| 1 | GC0 Spec (built) | S, `implementer` | `spec.md` 6.8 (lines 1690, 1892), 6.18, AC-PRG76, new criteria; `tasks.md` |
| 2 | GC1 Find the commits (built) | S, `implementer` | `update.ts`, `repos.ts`, `loop.ts` (`refreshBases`), `tasks.ts`, `dto.ts`; `their-commits.test.ts`, `stack.test.ts` |
| 3 | GC2 Get the commits (built) | L, `implementer-high` | `shared/task.ts`, `update.ts`, `loop.ts`, `tasks.ts`, `grant.ts`, `implement.ts`, `routes.ts`; `get-commits.test.ts`, `get-commits-repos.test.ts`, and one test each in the grant, stack, and spec part tests |
| 4 | GC3 Page (built) | M, `implementer` | `task-status.ts`, `model.ts`, `TaskView.tsx`, `data.ts`; web tests, e2e, guide (lines 503 to 513), screenshots, `CHANGELOG.md`, `smoke-task.md` |
| 5 | GC4 Claude resolves conflicts (built) | S, `implementer` | `update.ts` (`conflictsFile`), `loop.ts`, `implement.ts` (the prompt lines), `model.ts`; `get-commits.test.ts`, `get-commits-repos.test.ts`, `tests/web/get-commits.test.ts` |

Write the tests of each package first, and see them fail. `remoteCommit` in `update-fixture.ts` can already add a commit to the task branch of the fake server. AC-PRG97 is the next free number at this commit.

| Criterion | Text | Package |
|---|---|---|
| AC-PRG97 | S holds P, and L does not hold S. The task then has the count, authors, and titles of `L..S` per repository, without the commits that the app sent or that the base holds. | GC1, built |
| AC-PRG98 | The app offers nothing when S is P, when L holds S, when L does not hold P, or when nothing was pushed. | GC1, built |
| AC-PRG99 | The server is ahead. The head becomes S, no merge commit exists, and nothing waits for a push. | GC2, built |
| AC-PRG100 | Both have commits. One merge commit holds both heads. The next push is a fast-forward with lease S. | GC2, built |
| AC-PRG101 | Claude resolves a conflict. When the run fails, asks a question, or leaves markers, every repository goes back to its head. The reason says why and gives the way by hand. | GC2 and GC4, built |
| AC-PRG102 | A rewritten branch changes no repository. The reason names it. | GC2, built |
| AC-PRG103 | A new commit on the submodule branch gives one pointer commit in the parent. A pointer that is already right gives none. | GC2, built |
| AC-PRG104 | A colleague's pointer to a commit outside the submodule branch stops the action. The app never takes it back. | GC2, built |
| AC-PRG105 | The parent points at the merged commit of a merged submodule. The action takes that pointer. | GC2, built |
| AC-PRG106 | The colleague merged the base. The line count excludes the base commits. | GC2, built |
| AC-PRG107 | Checks and the own review run at the new head, also after a restart between them. | GC2, built |
| AC-PRG108 | Stop or an app end before the end of the checks restores heads, base commits, and `pushed`. "Try again" gets the commits again. | GC2, built |
| AC-PRG109 | Undo restores the same values, and the offer returns. | GC2, built |
| AC-PRG110 | The action pushes nothing. The PR grant holds the part with G16. | GC2, built |
| AC-PRG111 | The action does not end "Claude asks for a newer base", and it does not clear a picked base. | GC2, built |
| AC-PRG112 | An ignored file in the way stops the action and keeps its bytes. Each other uncommitted file goes into a patch first. | GC2, built |
| AC-PRG113 | The page shows the commits before the click. One click starts, with Log and Stop. | GC3, built |
| AC-PRG114 | After a push refused as stale, the button shows without a reload. | GC3, built |
| AC-PRG171 | The resolve run names the task side and the server side, never a base side. The commits are untrusted data. | GC4, built |
| AC-PRG172 | The merge commit of a resolve run has both parents and only the message of the app. | GC4, built |
| AC-PRG173 to AC-PRG176 | The kind of each conflict, the abort of a lost side, the note, and the file mode. | Attack fixes, built |
| AC-PRG177 | The first push of a submodule whose server head came in through this action. | Attack fixes, built |
| AC-PRG178 | A branch that somebody rewrote before any offer. | Attack fixes, built |
| AC-PRG179 to AC-PRG181 | The ways by hand: the base commit, a merge before the click, and a merged main PR. | Attack fixes, built |
| AC-PRG182 | The colleague removed a submodule that the task changed. | Attack fixes, built |
| AC-PRG183 | Red checks, a fix of the colleague, Undo, and a second get. | Attack fixes, a test only |
| AC-PRG184, AC-PRG187 | A merge by hand before the first push, and the base commit after it. | Second attack, built |
| AC-PRG185 | Commits that an amend or a reset by hand dropped. | Second attack, built |
| AC-PRG186, AC-PRG188 to AC-PRG190 | A file against a folder, no false stops, markers in a document, and line ends. | Second attack, built |
| AC-PRG200, AC-PRG201, AC-PRG204 | A lost change behind other line ends, behind a new name, and a marker with one more character. | Third attack, built |
| AC-PRG202 | A merge by hand in a spec part. | Third attack, built |
| AC-PRG203 | The line ends of a colleague after the next commit of the task. | Third attack, built |
| AC-PRG205 | A rebase by hand onto a base with merge commits. | Third attack, built |

The tests of the attack fixes are in `update-lost.test.ts`, `get-commits-hand.test.ts`, `get-commits-repos.test.ts`, and `tests/web/get-commits.test.ts`.

## Invariants

| Invariant | Evidence |
|---|---|
| A stale lease stops the push, and each push is a fast-forward | `push.ts:81-127`, `pr.ts:880-891` |
| An update is all or nothing, and it saves work before a reset | `loop.ts:4670-4715`, `5249-5336` |
| A parent never loses a pointer that a person committed | `implement.ts:1561-1580` |
| Close waits for running steps and pushes | `tasks.ts:4053-4055`, `Q.busy` at line 764 |
| Foreign commits hold the grant | `grant.ts:161-166` (G16), line 170 (G8) |
| Published branches merge, and never rebase | `loop.ts:4937`, `spec.md:2395` |

## 7. Questions for the user (answered on 2026-12-26)

1. **Does the own review run each time on the commits of a colleague?** Recommendation: yes. Commits by hand get it today, and the cost is one review per click. Answer: yes, each time.
2. **Is a refusal enough for a rewritten branch?** Recommendation: yes for now. A button "Take their version" can drop the user's commits, so it needs its own design. Answer: yes, the app refuses and explains.
3. **Does a colleague's push alone set "Needs you" in the Tasks list?** Recommendation: no. Set it only when the task has something to push. Otherwise each small fix of a colleague calls the user. Answer: no.

## Open points (unverified)

- Checked in GC2: a spec part takes the same path, with no checks and no review. `syncPlan` then writes the plan files of the colleague to the task, and changed parts wait with the reason plan_parts. The approval of the plan stays.
- Checked in GC3: "Try again" on the reason of a stopped action sends `/update` for the part of the reason, and the server reads the source from the step. While that reason waits, `/update` does not take the base, also for another part. So the page then shows no "Update from `<base>`", in the Tell box or for a part whose lower part merged.
- Checked in GC3: each 409 of a push click (`/pr`, `/prs`, `/push`, `/move`, `/pointer`) starts a base check, because the result does not name its cause. A push of `/prs` that the server refuses after the 202 starts none. The pre-flight before the 202 reads the server first, so this needs a push of a colleague in the seconds between them.
- Checked in GC1: a part from "Continue on `<branch>`" has `adopted` 0, so it gets the base check and the offer. `adopted` 1 is a PR that the app only tracks, and it gets no offer.

- Known limit: a document has an example with conflict markers, and one marker line of git equals a line of that example. When the result drops the example and keeps the marker of git, the marker check finds nothing, because the count of that line did not grow.
- Known limit: in a rebase, one commit of the task gives a file the name of another file (a to b, and b to c). git finds no new name for a then, so a delete of a by the base gets no stop.
- Known limit: in a rebase, the task copies a file, rewrites the copy, and deletes the old file in a later commit. git finds no new name then, so a delete by the base gets no stop.
- Known limit: a merge by hand can have the server commit as its first parent. When "Run the checks again" records it, the line end repair can change the line ends of the colleague.
- Known limit: a fast-forward by hand to the server branch leaves no trace in git or in the task. When "Run the checks again" records it, the line end repair can change the line ends of the colleague.

Skipped: a notice at the moment of the colleague's push, and one button for "get and push". GC2 shares `driveUpdate` with every normal update, so all update tests must stay green.
