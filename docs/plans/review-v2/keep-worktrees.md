# Keep the git data of a task folder that is away

Status: built, WP1 and WP2 (AC-PRG370 to AC-PRG386 in spec.md section 6.41). The git claims of section 2 were run with scripts on git 2.56.1 (Windows) and 2.55.0 (Linux).

## 1. Problem

The app has one bare cache per repository. Each task folder has an entry in `<cache>/worktrees/<name>`: the index, a paused merge or rebase, and the git data of submodules that the user checked out. `git worktree prune` deletes an entry when its `.git` is not there. So a folder that is away for a moment loses this data at the next prune, for example at the end of a review.

Two programs prune:

- The app: `pruneWorktrees` in src/server/review/workspace.ts is the only call. It runs at the end of a review, at the app start, at the open of a part, and at the removal of a part.
- git itself: `git maintenance run --auto` runs after commit, merge, rebase, and fetch. That git can be the git of the app, of a Claude step, or of the user in a terminal.

## 2. Facts about git

Read in the documentation and the source of git 2.56.1.

- gitrepository-layout(5): the file `worktrees/<id>/locked` stops each prune, automatic or manual. It can hold a reason as text. Prune respects it since git 2.10.
- git-worktree(1): prune, move, and remove leave a locked worktree alone. `add` at the path of a missing and locked worktree needs `--force` twice.
- git-config(1), `gc.worktreePruneExpire`: the default is 3 months, and "never" stops the prune of `git gc`. `git worktree prune` without `--expire` does not read this key (builtin/worktree.c, `prune`).
- worktree.c, `should_prune_worktree`: the age is the time of the index file. A missing folder with no index goes at once, also with "never".
- Release notes 2.54: the default maintenance strategy is "geometric". It has its own worktree-prune task. One prunable entry starts it (builtin/gc.c, `worktree_prune_condition`).
- branch.c, `die_if_checked_out`: an entry holds its branch also when its folder is gone.

## 3. Options

| Option | Prune of the app | Prune of git | Cost |
|---|---|---|---|
| A. The `locked` mark | stopped | stopped for the app, Claude, and the terminal, also with no index | Each intended removal takes the mark away. |
| B. The app deletes only its own ended entries | stopped | not stopped | A new sweep for the entries of a crash. It still needs C. |
| C. `gc.worktreePruneExpire=never` in the config of the app | not stopped | stopped only for the git of the app, and not for an entry with no index | In the cache config, it also needs a new allowed key (git.ts `allowedKey`). |

Decision: A. One file in the entry stops every program. B and C together still leave gaps.

## 4. Behavior

- The app writes the mark itself, as it writes `commondir`. This needs no git call. The text is "PR Review Inbox: the git data of a task folder".
- Only task worktrees get the mark. Review snapshots stay unmarked, so their prune works as before.
- An intended removal deletes the folder first, then the mark and the file `gitdir` of the entry. Without `gitdir`, the entry holds no branch, and no later prune marks it again when other files take the place of the folder. The next prune then deletes the entry, as today. When the folder does not go, the mark stays.
- The prune no longer makes a lost `.git` link again. That step existed only to save the entry. The next open of the part makes the link, as today.

| Entry | Event | Next | Effect |
|---|---|---|---|
| none | The app opens the part | kept | `worktree add`, then the mark. |
| kept | A prune of the app or of git | kept | Nothing changes. |
| kept | The user moves or deletes the folder, or the drive goes | away | Nothing runs. |
| kept | The app removes the folder (skip a part, drop a submodule) | freed | The mark goes after the folder. |
| kept | The same, but a program uses the folder (Windows) | kept | The removal fails, and the mark stays. |
| away | A prune of the app or of git | away | Nothing is lost. |
| away | The folder comes back | kept | No repair. The link and the entry still name each other. The next open changes nothing. |
| away | The app opens this part | kept (new entry) | Submodule git data moves to the patches folder, as today. WP2 also saves the staged content. Then the app makes the folder again from the branch. |
| away | A new task continues on the branch, and the old task ended | away | The entry gives the branch away: its HEAD names the commit. It keeps its index. |
| away | The same, but the old task is open | away | The start stops: "The open task K works on ...". |
| away | An open needs the branch, and the entry names a folder outside the tasks folder (the data folder moved) | away | The entry gives the branch away. Its staged content stays in it, and the note names it. |
| away | An open needs the branch, and the entry has a broken HEAD | away | The app writes the commit of the branch to HEAD. Then the entry gives the branch away. |
| freed | The next prune of the cache | none | git deletes the entry. |

Paths and broken entries:

- "Away" means that the folder is not there or is empty. A program that stands in the folder on Windows can leave an empty one.
- git writes the real path of a folder. So the app compares real paths: the nearest folder that exists, and the rest of the path. The `tasks` folder or one task folder can be a link.
- Changes that a paused rebase or merge put aside (`--autostash`) are in a commit that only `rebase-merge/autostash`, `rebase-apply/autostash`, or `MERGE_AUTOSTASH` names. The app puts it into the git stash before it deletes the entry or resets the folder (AC-PRG387, AC-PRG388). When git refuses this, for example with a lock file that a power loss left, the open stops and shows the error of git.
- `commondir` of an entry is absolute, so it names the old cache after a move of the data folder. One such entry stops each `git worktree add` of the cache. The prune and the release of a branch write it again.
- A folder that is there and that no task made still stops the open. So does a missing worktree without a `hooks` folder, because the app did not make it.

Limits:

- After a move of the data folder, the app does not connect the moved folders to their old entries. It moves their files to the patches folder and makes each folder again from the branch.
- When only one task folder is a link, a Claude step still stops with "The step folder is not in the task folder of the app.". The check uses the real path, so that no link leads a step to another folder.
- When the `tasks` folder is a link, the cleanup at the first check leaves the Claude Code session folders of a crash. The target can hold projects of the user.
- The app cannot tell a deleted folder from a folder that is away. An open makes the folder again in both cases.
- After such an open, the old folder keeps its files. Its `.git` link can show the git data of the new folder, as today.

## 5. Each place that touches a worktree

| Place | Change |
|---|---|
| workspace.ts `prepareWorkspace`, `addNested`, `taskSnapshot` (`worktree add`) | None. |
| workspace.ts `pruneWorktrees` | The loop writes a wrong `commondir` again. It marks each task entry whose folder holds files, also when its `.git` is lost. It makes no link. Then the prune runs. |
| worktree.ts `linkGitFolder` (each open, old and new) | Writes the mark first, before any change of the link. |
| worktree.ts `openWorktree` | Deletes the mark of the old entry of this path, directly before its prune. Entries of submodules under the folder keep their mark until their own open. |
| worktree.ts `removeWorktree` (also for `moveWorktree`) | After the folder: deletes the mark of each entry under the part folder, in every cache (`worktreesUnder`). |
| worktree.ts `dropSub` | The same for the submodule folder, at both exits. |
| worktree.ts `holdersOf` | A missing folder holds its branch when its entry has the mark. |
| worktree.ts `releaseBranch` | For a missing or empty folder, git runs with the entry as its work folder. `rebase --quit` and `update-ref` touch no file. A missing folder of the same task gives the branch away too, with no note. |
| pointer.ts `commitGitlink` | None. It deletes the whole entry under the lock. |
| gitstate.ts `checkGit` | None. It compares names of entries only. |

"Remove task data" and account removal do not exist today. A later package for them deletes the folder, takes the marks away in the same way, and prunes.

## 6. Existing folders

No upgrade step is necessary. The first prune of the new version marks each task entry whose folder holds files, and each open marks its part. Two cases stay as today until the next open: a folder that is away at the first prune, and a part with no `hooks` folder (not opened since 2026-12-04).

## 7. Disk use

An entry stays when the user deletes a task folder by hand and no open follows. Its main part is the index: about 114 bytes per file in this repository, so about 6 MB for 50,000 files. A submodule that the user checked out adds its git data. Entries of reviews, skipped parts, and dropped submodules go as before.

## 8. Acceptance criteria

Use the next free AC-PRG numbers.

1. A part has staged content, a paused rebase, and a submodule with an own commit. Its folder moves away. The prune of the app, `git worktree prune --expire=now`, and `git gc` with `gc.worktreePruneExpire=now` run. The folder comes back. The index has the same bytes, and the rebase and the submodule commit are there. The next open gives the same entry and writes no patch (tests/tasks/worktree.test.ts). The test uses two parts, because an open ends a paused rebase and saves its work as a patch.
2. The same prunes keep an entry with no index (tests/tasks/worktree.test.ts).
3. An entry without the mark gets it at the next prune and at the next open (tests/tasks/worktree.test.ts).
4. The user deletes the part folder. The next open makes it again from the branch. One marked entry exists for that path (tests/tasks/worktree.test.ts, extend "a deleted folder is made again from the branch").
5. After the removal of a part with a submodule, no entry of it stays in any cache (tests/tasks/task-end.test.ts). After the drop of a submodule and one prune, its entry is gone (tests/tasks/update-files.test.ts).
6. The folder of an ended task is gone, once on its branch and once in a paused rebase. A new task continues on the branch and builds. The old entry keeps its index (tests/tasks/branch-again.test.ts).
7. The folder of an open task is gone. A new task on its branch stops with "The open task ..." (tests/tasks/branch-again.test.ts).
8. A program uses the folder during the removal. The entry and its mark stay (tests/tasks/task-end.test.ts, extend AC-PRG337).
9. AC-PRG147 changes: after a lost link, a prune keeps the entry and makes no link. The next open of that part makes the link (tests/tasks/update-files.test.ts).
10. The entries of review snapshots go as before (tests/review/workspace.test.ts, no change).
11. WP2: the folder is gone and the index has staged content. The open saves it as a patch and names it in the notes. A commit of a paused rebase gets a backup ref. When the save fails, the open still makes the folder and says so (tests/tasks/worktree.test.ts).

12. The cases of "Paths and broken entries": AC-PRG380 to AC-PRG386 in spec.md (tests/tasks/worktree.test.ts).

Control: without the mark in `linkGitFolder`, criteria 1 and 2 are red.

## 9. Work packages

- WP1, the mark (criteria 1 to 10): src/server/review/workspace.ts, src/server/tasks/worktree.ts, the tests above, spec.md (AC-PRG147 and the new criteria), docs/guide/tasks.md (one sentence), CHANGELOG.md (one line). About 30 lines of code, and the link repair of the prune goes.
- WP2, save before an open replaces an away entry (criterion 11): src/server/tasks/worktree.ts, its test, spec.md. About 15 lines. It reuses `writePatch`, `patchOf`, and `keepHead`. It runs after WP1.

## 10. Risks

- A removal that forgets the mark leaves an entry that no prune deletes. It costs disk space and can hold a branch. Criteria 5 and 6 guard this.
- An app end between the delete of the folder and the delete of the mark leaves the same kind of entry. The next open of that path cleans it.
- An older version of the app cannot make a folder again when its marked entry is away. git then names the locked worktree in the error.
- A link that goes missing by hand comes back at the next open of that part, and no longer at any prune.

## 11. Decisions

1. An open that replaces the entry of a folder that is away first saves its staged content as a patch (WP2). Without it, staged work can go without a message.
2. The app keeps the small git data of an ended task when the user deletes its folder by hand, because the folder can also be away.
