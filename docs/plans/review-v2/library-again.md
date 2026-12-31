# A second change of a library after its PR merged

Status: design of 2026-12-29 against 3b8b7438. LA1 to LA3 are built (spec.md section 6.40.3). The build uses the recommended answers of section 12 (choice of the main session, open for the user to change). It comes after the guard for the push order. "NV" marks a fact that nobody verified.

## 1. Decision

A library row starts a new round when its PR merged and the row has new commits.

- The same `task_pr` row goes back to `changed`, without a PR. It keeps the old PR as history.
- The row gets a new branch name on the server: `<branch>-2`, then `<branch>-3`.
- All later steps exist already: the push and PR of a late repository, the wait of the part above, and the pointer click.
- One click pushes the library, opens its PR, and pushes the main branch.

Terms:

- **Library**: a submodule or an added repository of the part.
- **Pointed**: the user clicked "Point PROJ/app at the merged commit". An added repository has no pointer.
- **Last merged commit**: the newest commit of the library branch that the merged PR had.
- **Round n**: the time from the first commit for PR n until that PR merges.

## 2. What the user sees and clicks

| Moment | Status | Button |
|---|---|---|
| New commits. The library stands on its base branch. | "PR #12 of PROJ/lib merged. PROJ/lib has new commits and needs a new PR. The button also pushes the new commits of PROJ/app." | "Push and open the PR for PROJ/lib…" (exists) |
| New commits, not pointed, and a squash or rebase merge | "PR #12 of PROJ/lib merged. Update from main first. The new PR then has only the new commits." | "Update from main" (exists) |
| PR 2 is open | As for each open PR | As today |
| PR 2 merged, submodule | "The PROJ/lib PR merged. PROJ/app still points at the task branch commit." (exists) | "Point PROJ/app at the merged commit" (exists) |
| The main PR merged before PR 2 opened | "The main PR merged. PR #12 of PROJ/lib merged. PROJ/lib has new commits and needs a new PR. PROJ/app does not get this change by itself." | "Push and open the PR for PROJ/lib…" |
| `<branch>-2` exists on the server already | "Needs you: feature/ABC-123-cache-2 of PROJ/lib already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again." (exists) | Same button |

- The second sentence of the first row shows only when PROJ/app has commits to push.
- The dialog names PROJ/app too: "The app also pushes the new commits of PROJ/app." (sentence exists).
- The row of the library adds "PR #12 merged before."
- "Related PRs:" lists #12 and #15.
- A click on the open button before a needed update gives 409 with the text of row 2.

Clicks for one more change:

| Case | Clicks |
|---|---|
| Submodule, pointed, any merge kind | 2: open, then point. The first change needs the same two. |
| Not pointed, merge commit | 2 for a submodule, 1 for an added repository |
| Not pointed, squash or rebase merge | 1 more: "Update from main" |

## 3. States

`otherState` gives the state from the row (`src/shared/task-status.ts:144`). One value is new: **again**, a merged PR with new commits before the new round. It lasts until the next base check.

A merged row has new work when all three hold:

1. The head is not the base commit. After the pointer click both are the merge commit.
2. The head is not the source commit of the merged PR.
3. The head is not pushed, or an earlier push of the app sent that source commit. The second half finds the commit that went out without a PR.

| State | Event | New state | What the user sees | What ends it |
|---|---|---|---|---|
| Merged, pointed | Claude or a hand commit changes the library | again, then late | Row 1 of section 2 | The click |
| Merged, not pointed | The same, after a merge commit | again, then late | Row 1. The pointer button goes, because the pointer moves after PR 2. | The click |
| Merged, not pointed | The same, after a squash or rebase merge | again, then late with the update mark | Row 2 | "Update from main" |
| Merged, added repository | The same | As the two rows above | As above, without a pointer step | As above |
| Open with unsent commits | The PR merges, any kind | As the rows above | As above | As above |
| again | The app cannot read the library server | again | The guard sentence. Nothing goes out. | The next sync cycle tries again |
| again | The base branch holds the new commits already | merged | Nothing new | - |
| late with the mark | "Update from main" ends green | late | Row 1 | The click |
| late with the mark | Conflict or red checks | As each update today | Existing texts | Existing exits |
| late | The click works | open (round n) | PR open | Merge or decline |
| late | The library push is refused | late, with an error | "Try again for PROJ/lib". The main branch did not go out. | "Try again" |
| late | The push works, the create fails | failed | "Try again for PROJ/lib". The main branch is safe, because the commit is on the server. | "Try again" |
| open (round n) | A third change before the merge | ahead | "Push to <branch>" pushes to the open PR 2 | The push |
| open (round n) | The PR merges | merged | The pointer click, or done | A new commit starts round n+1 |
| open (round n) | The PR is declined | declined | As for a declined first PR today. A part above waits. | Somebody reopens it on Bitbucket |
| any | Somebody deletes the old library branch | same | Nothing | - |
| late, nothing sent | "Undo the update" | late with the mark | Row 2 | "Update from main" |
| late, nothing sent | The branch goes back to its base commit by hand | merged, with the old PR | The old state, with its pointer button if the pointer did not move | - |
| late, sent | Undo | same | "The update is on the server now. Undo works only before the next push." (exists) | - |
| any | Stop before the commit | same | As today | - |
| any | Stop after the commit | again, then late | The next sync cycle starts the round. Nothing is pushed. | The click |
| any | App restart | same | The rows hold everything | - |
| late | The main PR merges first | late, part merged | Row 5 of section 2. The task stays open. | PR 2 merges or is declined |
| late with the mark | The main PR merges first | same | The commands for a rebase by hand, as AC-WAR40, with the new branch name | The user. Then "Close the task" |
| again, late, ahead, open | A part above waits | It waits | "Waits for the PROJ/lib change of ABC-123 (1 of 3) to merge." (exists) | PR 2 merged and pointed |
| late | PR grant | late | The button | Your click. The grant covers only first PRs. |

A part without a main PR follows its library PRs (no-main-pr.md). It stays open while the row is again, late, ahead, or open. When PR 1 merged and PR 2 is declined, the part ends as merged.

## 4. Branch and git

**A new name on the server. The local branch keeps its name.**

| | Same name | New name `-2` |
|---|---|---|
| Squash or rebase merge | The old branch commit is not in the new history. The push needs force, and the app refuses it (`push.ts:95-101`). | Works |
| Branch deleted at the merge | The app takes it for an ended PR (`pr.ts:1123-1132`) | Works |
| PR diff after a squash merge | Atlassian warns about wrong diffs when the branch goes on | Only the new commits |
| Second PR from one branch | The docs allow it. NV on a real server. | Not needed |

What the docs say:

- `DuplicatePullRequestException` comes only for "an open pull request with identical to and from repositories and branches" (Bitbucket javadoc 5.3.4 and 10.5). So a merged PR blocks nothing. NV on a real server.
- `EmptyPullRequestException` comes when the target has all changes of the source. The app handles that already (`pr.ts` `emptyIn`).
- A squash merge keeps the source branch when the merger does not delete it (Gate G19, `integration-check.md:425`).

The start of a round changes only rows and fetched refs. It never moves a branch.

1. Fetch the base branch of the library (`fetchBase`, exists).
2. `c` is the source commit of the merged PR, else the last pushed commit. It counts only when it is an ancestor of the head.
3. `c` exists and is not in the base branch: the new base commit is `c`, and the row gets the mark in `task_base_change`.
4. Else the new base commit is `git merge-base <head> <base head>`, without a mark. When this is the head, there is no new work.

| Step | Git operation | Lease |
|---|---|---|
| Update, only with the mark | `git rebase --onto <base head> <c>` in the library folder. Then the pointer commit in PROJ/app and the checks. | No push |
| First push of the round | `git push --force-with-lease=refs/heads/<branch>-2: <url> <commit>:refs/heads/<branch>-2` | Empty: the branch must not exist |
| Later pushes of the round | The same refspec, after the fast-forward check | The last pushed commit |
| Push of PROJ/app in the same click | `<commit>:refs/heads/<branch>` | `task_part.pushed` |

Order in one click: read the servers, check each pointer (`strayPointer`), push the library, push PROJ/app, create the PR, write the links. A failed library push stops the push of PROJ/app (`pr.ts:1223`).

The task creates the new branch, so the push rule holds. No push uses force.

## 5. Storage

One row for each part and library is enough. A second row breaks `UNIQUE (part, task_repo)` (migration 035). It also breaks about 20 queries that read one row for a part and a repository.

Migration, next free number (081, if the guard adds none): `ALTER TABLE task_pr ADD COLUMN earlier_json TEXT;`

- Content: a list of `{pr, remotePr, branch, pushed, base, step}`, the oldest first. base: the base branch of that PR. step: the newest step of the part. NULL means no earlier PR.
- A new round appends the old values. Then it sets `state = 'changed'`, clears `pr`, `remote_pr`, `pushed`, `pointer_state`, and `error`, and sets `branch` and `base_commit`.
- The number in the branch name is the count of earlier PRs plus 1, added to the branch of the part. When that name is taken, the next free number counts.
- The reverse: a round with no push and no PR whose head is its base commit takes the last entry back. The base commit stays.

Old data:

- Old rows read as before. They need no data migration.
- An open task with stuck commits starts its round at the first base check.
- When PROJ/app already points at a commit that the library server does not have, the click pushes that commit. This holds unless the update has to rebase it.
- A done task does not open again.

## 6. Steps

| # | Files and symbols | Behavior | Proof | Main risk |
|---|---|---|---|---|
| 1 | Migration, `repos.ts` (`prRows`), `dto.ts` (`TaskPrDto.again`, `earlier`), `task-status.ts` (`otherState`, `otherOpen`, `latePrs`, `pointerRow`) | The state **again** holds the task, the parent push, and the part above. `latePrs` also counts earlier PRs, else a part without a main PR has no button. | Table test of `otherState` | A wrong "again" holds a finished task. A colleague's commit in the merged PR must not count. |
| 2 | `loop.ts`: new `nextRounds`, called before `endParts` in `check` (5162) and in the driver end (4718) | Section 4 rules and the reverse. One transaction reads the row again and stops when a step runs. Then the line count runs, as in `followHeld`. | Real git, each merge kind | A wrong base commit shows wrong diffs. |
| 3 | `gates.ts`: new `roundsDue` beside `endsDue`, `othersEvent`. `routes.ts:307` calls `checkBases` for it. | A merge, a restart, a Stop, and old data all start the round in the next sync cycle. | Restart and failed-read tests | A server that is down causes one try per cycle. |
| 4 | `implement.ts` (`SENT_PR`, `MERGED_BASE_SQL`), `loop.ts` (`pushedPr`, `leftWork`) | A row with an earlier PR is never deleted, and its part cannot start again. For a built part, the sentence "the task cannot send them" goes, because it can now. | AC-LG44, AC-LG49, AC-LG51 | Tests of AC-PRG247 to AC-PRG249 change. |
| 5 | `pr.ts` (`pushTask`, line 1146, `beforePush`, `baseChanged`), `preflight.ts`, `repos.ts` (`sentBranches`) | The push code takes the branch of each row. Line 1146 keeps the local name of the part. A "Continue on" name may also get `-2`. | AC-LG38, AC-LG39 | The allow list of the push guard gets longer. It takes only names from rows of this task. |
| 6 | `pr.ts` (`openRows`, `runRows`, `linkRows`) | The click also pushes PROJ/app when its PR is open and it has new commits. One list feeds the pre-flight, the pointer check, and the pushes. | AC-LG40 | The pre-flight must check the lease of PROJ/app before the first push. |
| 7 | `model.ts` (`lateText`, `pickedText`, the late view, `prRowLook`), `OpenPrDialog.tsx`, docs | Section 2 | View tests, names test, one e2e run | The page must name PROJ/app before the click (BRIEF 3.6). |

## 7. Invariants

- The local branch of each repository is the branch of the part, and `task_pr.branch` is the server name (`implement.ts:1843`, `pointer.ts:126`, `:161`).
- The sync never moves a row without a PR, and never out of `merged` (`sync/engine.ts:67-69`). So only the round leaves `merged`.
- A repository without a push is rebased when its base changed. A pushed one is merged (`loop.ts:5496-5519`).
- "Undo the update" gives the mark back (`preHeads.baseChanged`, `loop.ts:5448`).
- Each pointer of a parent push is on the server or goes out before it (`pr.ts:922-957`).
- A part above waits for each library that is late, ahead, or open (`task-status.ts:156-171`).
- The PR of a merged row keeps its source commit after the merge. The app relies on this already (`pr.ts:1295`). NV after a later push to that branch.

## 8. Packages

Run them one after another, after the guard is committed. Push LA1, LA2, and LA3 together: with LA1 alone, the push guard refuses the new name. The line counts are estimates from reading.

**LA1. Rounds on the server** (tier `implementer-high`; with only two tiers, `implementer-xhigh`). About 130 source and 350 test lines.

- Steps 1 to 4, and `sentBranches` of step 5.
- Files: the migration, `src/shared/{dto,task-status}.ts`, `src/server/tasks/{repos,loop,gates,routes,implement}.ts`.
- Tests: new `tests/tasks/library-rounds.test.ts`, with `several()`, `merge`, and `point` of the test files P1 and D3. `forgeMerge` in `tests/support/fake-bitbucket.ts` gets a rebase kind.
- Use the test of the guard for "merged with unsent commits" if it has one. Do not write a second one.
- Control: without `nextRounds`, the suite is red.

**LA2. Pushes** (tier `implementer-high`; with only two tiers, `implementer-xhigh`). About 60 source and 200 test lines.

- Steps 5 and 6. Files: `src/server/tasks/{pr,preflight}.ts`, new `tests/tasks/library-again.test.ts`.
- `preflight` gets one more parameter: the branch of each repository. Its other callers stay as they are.
- Control: with the old branch name, the squash test is red.

**LA3. Page and docs** (tier `implementer`). About 40 source and 90 test lines.

- Step 7. Files: `src/web/tasks/{model.ts,OpenPrDialog.tsx}`, `tests/ui`, one e2e run.
- Docs: spec.md 6.16.8 and 6.40, add-repo.md table 4.3 (note 1), `docs/guide/tasks-multi-part.md`, CHANGELOG.md, one step in smoke-task.md, and the screenshots.

### Acceptance criteria

LA1:

- AC-LG32. Not pointed, merge commit: the round starts without the mark.
- AC-LG33. Not pointed, squash and rebase merge: the page asks for the update first. After it, the library diff holds only the new change.
- AC-LG34. The same two criteria hold for an added repository.
- AC-LG35. The library PR merges while commits wait for their push. The round starts in the same sync cycle, and the task does not end.
- AC-LG42. The part above waits until PR 2 merged and the pointer moved. Then it starts by itself.
- AC-LG43. PR 2 is declined: the part above waits as for a first PR. A part without a main PR ends as merged, because PR 1 merged.
- AC-LG44. "Undo the update" gives the mark back. A reset by hand to the base commit gives the merged row back.
- AC-LG45. After a Stop, an app restart, or a failed server read, the next cycle starts the round once. Nothing is pushed.
- AC-LG46. Stored rows of an older version start their round: unsent commits, and a commit that went out without a PR.
- AC-LG48. A part without a main PR shows the button, and it does not end before PR 2 ends.
- AC-LG49. A hand commit in a merged library starts a round after "Run the checks again".
- AC-LG51. "Start this part again" stays refused for a part whose library PR merged.

LA2, with real git and each push argument checked:

- AC-LG30. Pointed, squash merge: one click opens PR 2 from `<branch>-2` with only the new commits. The pointer of PROJ/app names a commit on the library server.
- AC-LG31. The same holds for a merge commit and a rebase merge. The first push has an empty lease. No push has a `+` or an unmatched lease.
- AC-LG36. A third change goes into the open PR 2. After its merge, the next change gets `<branch>-3`.
- AC-LG37. A deleted old library branch changes nothing.
- AC-LG38. A taken name pushes nothing in any repository and shows the existing text. After its deletion, the click works.
- AC-LG39. A part on "Continue on <branch>" with an unusual name can push `<branch>-2`.
- AC-LG40. The click pushes the library first, then PROJ/app. A refused library push sends nothing of PROJ/app.
- AC-LG41. The main PR merged first: PR 2 opens, the merged main branch gets no push, and the task ends after PR 2.
- AC-LG47. The PR grant opens no PR of a second round.
- AC-LG50. The descriptions of the open PRs list both library PRs.

LA3:

- AC-LG52. The page shows each text of section 2, in the Task view and in the list, for one part and for several.

## 9. The smaller option

The app cannot refuse before the run, because it does not know which repository Claude will change. So the smaller option holds the finished commit and shows a command to push it to a new branch by hand.

| | Guard and text only | This design |
|---|---|---|
| Size | About 50 source and 80 test lines | About 230 source and 640 test lines |
| Clicks and commands | One git push, one PR by hand, one pointer by hand | 1 to 3 clicks |
| Squash merge, not pointed | Also a rebase by hand | One click |
| App follows PR 2 | No: no comments, builds, or merge | Yes |
| Part above | Its wait has no safe end | Ends by itself |

**Recommended: this design.** You want the change to simply work, and most of the machinery exists. The guard alone is a safe state until then.

## 10. Risks and limits

- **Wrong base commit.** It gives a PR with wrong commits. AC-LG30 to AC-LG34 compare the real diffs.
- **The main PR merges after its push and before PR 2.** Its target then points at a commit of `<branch>-2`. The first change has the same risk today.
- **Squash merge, not pointed, and the main PR merged.** The user needs git by hand. A button needs an update of a merged part, which add-repo.md section 12.9 rejected.
- **"Leave these commits out" goes away** for commits that the app recorded before the pointer click. They get a PR. The user can decline it.
- **Old PRs leave some lists**: the sort history, the task line on the page of PR 1, and the record of the part.
- **An added repository after a squash merge** needs the update click for each later change. Moving its folder to the new base before each run would save it. That is more code, and it can wait.

## 11. Not verified

- All Bitbucket behavior here on a real server. A smoke step covers a squash merge with a deleted branch.
- Which commit Bitbucket names after a rebase merge. Gates G17 and G19 saw a merge commit and a squash.
- Branch rules with patterns that refuse a `-2` name. Bitbucket checks them at the push, and the page shows its reason.
- The final form of the guard. It was not built when this design was written.

## 12. Questions for the user

1. May the button "Push and open the PR for PROJ/lib…" also push the new commits of PROJ/app? The page and the dialog name both. **Recommended: yes.** Without it, each change needs one more click.
2. Is `<branch>-2` a good name for the second branch in your team? **Recommended: yes.** The app uses this form for "Start a new branch" already.
3. After a squash merge without the pointer click, may the app ask for "Update from main" first? It also brings the newest main into PROJ/app and runs the checks. **Recommended: yes.** The other choice is an update without your click, which can start a paid run for a conflict.
