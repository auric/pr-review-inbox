# Files that one side deleted (WP-DC): design

Status: built (G17, DC1, DC2) on 2026-12-29. Approved on 2026-12-28. The question at the end has the answer yes, because the app works this way today. Base: `ed80086d`.

## Decision

Build option C, in a small form. Claude names what happens to each such file, with a reason. The app deletes the file and shows a note until the next push. It needs no new state, no migration, and no new button.

**What happens today**

| Conflict | Today | Evidence |
|---|---|---|
| The task changed the file, the other side deleted it | Always a merge by hand, unless Claude edits the file | `update.ts:430-431`, `update-lost.test.ts:107-109` |
| The task deleted the file, the other side changed it | The file comes back with a note. Claude can also ask, and that stops the update | `update-lost.test.ts:135-137`, `implement.ts:1094` |

The app already accepts a deleted file: `stageResolved` runs `git rm` when the file is gone (`update.ts:402`). Only Claude has no way to delete it.

**Is it worth it?** I have no count of how often this happens (unverified). The change is about 90 product lines, because half of it exists. The risk is low with the rules below. If you hit this less than once a month, waiting is also fine.

## Options

| Option | Result |
|---|---|
| A. Claude names the files, the app deletes them | Small, but the user can miss a lost change |
| B. The page asks for each file | Rejected. The merge must wait open in the folder, with some repositories already updated. It needs a new state, a route, a form, and a restart rule |
| **C. Claude decides, the user sees it before the push** | A plus a note and a stop of the PR grant. Recommended |
| Nothing | The first case stays a merge by hand |

## Rules

"Other side" is the base branch, or the server branch in "Get their commits".

| Index | Claude's entry | Result | Note |
|---|---|---|---|
| Task changed, other side deleted | `delete` | `git rm` | N1 |
| Same | `keep`, or an edit without an entry | The file stays | N2 |
| Same | None, and the file has no change | Abort as today (AC-PRG174) | The reason |
| Task deleted, other side changed | Any or none | The file stays with their version | N3 |
| Task changed, other side deleted, and a later commit of the task removes the file too (`settled` of a rebase) | Any | The file goes (AC-PRG286) | None |
| Two names that differ only in case, on a disk that holds only one of them, also without a conflict | None, no run starts for that file | Abort with the way by hand (AC-PRG285) | The reason |

**Claude never deletes a file that the other side changed.** A resolve run cannot edit a file without a conflict (`update.ts:945-983`). So it cannot move a colleague's fix to its new place. A delete would lose that fix, and the PR would show only a planned delete.

## Steps

| Step | Files and symbols | Behavior | Main risk |
|---|---|---|---|
| 1 | `shared/task.ts`: `implementResult`, `isVersionNote` | New field `deletedFiles`. `isVersionNote` moves here from `update.ts:389` and also matches N1 to N3 | The schema hash in `find-commands-rules.test.ts:225` changes |
| 2 | `update.ts`: `Conflict`, `stopOf`, `conflictsFile` | `conflicts.md` shows what changed in the file that is left | It is untrusted data |
| 3 | `update.ts` `stageResolved`; `loop.ts` `resolveConflicts`, `driveUpdate`; `implement.ts:1094` | The rules above | A lost side without a note |
| 4 | `grant.ts` | New guard G17 | None known |
| 5 | `model.ts` `withAside` | The note stays until the push | An old note stays too long |

**Step 1.** `describe()` must sit inside `exact()`, as in `commandChangeItem`.

```ts
deletedFiles: z.array(z.object({
  path: exact(z.string().max(1000).describe("The path exactly as ./context/conflicts.md lists it.")),
  action: z.enum(["delete", "keep"]),
  why: z.string().max(300),
})).max(100).default([]).describe("Only in a resolve step: each file that the other side deleted and the task changed.")
```

**Step 2.** For a file that one side deleted, run `git diff <merge base blob> <remaining blob>`. Put the first 10,000 characters into `conflicts.md`, indented. Claude cannot run git, so it cannot see this change today.

**Step 3.**

- `resolveConflicts` passes the entries to `stageResolved`. A path counts only when it equals `at(f.path)` of this stop, with `from && task && !other`. The app ignores each other entry.
- `stageResolved` uses `rm -q` for a `delete`. git removes an unmerged file without `-f` (git v2.51.0, `builtin/rm.c:128-138`).
- The new note rules run after the `settled` test and before the present comparison.
- `versions` in `driveUpdate` (`loop.ts:5518`) becomes a map. N1 to N3 use the path as key, so the last stop wins. The present notes use their own text as key.
- The new prompt line takes the place of `implement.ts:1094`:

> ./context/conflicts.md gives the kind of each conflict. A file without conflict markers needs a decision too: edit it to the right result. You cannot delete a file, but the app can. For each file that the task side changed and the other side deleted, add an entry to deletedFiles. Use delete when the other side moved or dropped its content. Use keep when the task still needs the file. In why, name each change of the task that must go to another file. Leave a file that the task side deleted as it is: it stays with the version of the other side. Set question when you cannot decide.

**Step 4.** G17 reads the `aside` notes of the good `update` rows of the part after the last "Start again". One note of `isVersionNote` holds the part.

**Step 5.** Today a fix step after red checks hides the note (`model.ts:2124-2132`). Keep each `isVersionNote` sentence until the newest good `push` or `implement` step.

## What the user sees

| Moment | Text |
|---|---|
| N1 | "`<path>` is gone: `<develop>` deleted it, and this task had changed it. Check that no change of this task is missing. Claude: `<why>`" |
| N2 | "`<path>` stays: this task changed it, and `<develop>` had deleted it. Claude: `<why>`" |
| N3 | "`<path>` stays: `<develop>` changed it, and this task had deleted it. To delete it again, tell Claude." |
| G17 | "An update kept only one side of a conflict in a file. Read the note about that file, then open the PR." |

Without an entry, N2 has no "Claude:" part. In "Get their commits", the name is "a colleague".

- **Before the push:** the note stands beside the push button, also when the tests are red. The own review runs after each resolved update (`loop.ts:5770`).
- **PR grant:** it is on in this code (`tasks.ts:1517`), although CLAUDE.md says it is off. Today no guard looks at these notes, so a PR could open without a click. G17 closes this, also for the present notes of text files. "Get their commits" is held by G16 already.

## Special cases

| Case | Result |
|---|---|
| Submodule or additional repository | Same rules. The path has the folder of the repository in front. The present code moves the pointer of the parent |
| The submodule itself was removed | Unchanged: abort (AC-PRG182) |
| Renamed here, deleted there | git reports the new name, and the rules apply to it |
| Two new names for one file | Unchanged: a stop. Not in this version |
| A later commit or merge changes a file with a note | The app compares each note with the last commit of its repository (AC-PRG287) |
| Hidden file (`.claude`, `CLAUDE.md`, `.gitmodules`), link, denied path | Unchanged: abort before Claude starts (`update.ts:336`) |
| Binary file | Same rules, because they read only the index. `conflicts.md` says only that it differs |
| Merge and rebase | Same rules. `stopOf` already swaps the sides (`update.ts:339`) |
| A later commit of the same rebase | git stops again, and Claude decides again. Each stop holds the whole file, so a later `keep` loses nothing. The limit stays 10 stops (`task.ts:280`) |
| Restart or Stop in the middle | All repositories go back (`loop.ts:5386`, `5930-5986`). The entries live only in memory, because the next try asks again |
| Windows cannot delete a file in use | git fails, and all repositories go back |
| Undo | The file comes back, and the note goes (`loop.ts:7567-7592`) |

## After the last commit (AC-PRG287)

| Note of a stop | The last commit | The user sees |
|---|---|---|
| N1 | The path is a file again | "`<path>` is a new file now: `<develop>` deleted the old one, and this task had changed it. Check that no change of this task is missing. Claude: `<why>`" |
| N2 | The file has a new name | "`<new path>` stays: this task moved it from `<path>` and changed it, and `<develop>` had deleted it. Claude: `<why>`" |
| N2, N3 | The file is gone | No note |
| N3 | A later stop has a file of the task at the path | No N3. A lost side gets the note of AC-PRG175 |

A later stop without its own note keeps N1 and N2. So the last sign of a lost change never goes.

## State machine

No new state and no new event. `resolving` keeps its transitions (`machine.ts:415-416`):

| State | Event | Guard | Next |
|---|---|---|---|
| updating | CONFLICT | A file has a conflict | resolving |
| resolving | RUN_DONE | Each file passes the rules above | updating |
| resolving | WAIT | A question, a marker, a lost side, a changed path without a conflict, a failed run, or a failed delete | idle, all repositories back |
| resolving | STOPPED | Stop | idle, all repositories back |
| resolving | App end | The next start runs `recoverUpdates` | idle, all repositories back |

## Acceptance criteria and tests

Write the tests first. Run the first four for "get", "merge", and "rebase".

| Criterion | Text | Test file |
|---|---|---|
| AC-PRG275 | `delete` for a file that the other side deleted: the file is gone, the update goes on, and N1 shows with the reason | `update-lost.test.ts` |
| AC-PRG276 | `keep`, or an edit without an entry: the file stays, and N2 shows | `update-lost.test.ts` |
| AC-PRG277 | No entry and no change: abort as in AC-PRG174. An entry for another path or kind deletes nothing | `update-lost.test.ts` |
| AC-PRG278 | The task deleted the file and the other side changed it: their version stays with N3, also with a `delete` entry | `update-lost.test.ts` |
| AC-PRG279 | The rules hold for a renamed file, a binary file, and a submodule. The parent then points at the new submodule commit | `update-lost.test.ts`, `get-commits-repos.test.ts` |
| AC-PRG280 | Two stops of one rebase for one file: only the last note shows | `update-lost.test.ts` |
| AC-PRG281 | A note about one side stays until the next push, also after a fix step. Undo brings the file back and removes the note | `tasks-model.test.ts`, `update-lost.test.ts` |
| AC-PRG282 | G17 holds the grant while such a note exists. Undo or "Start again" ends it | `grant-guards.test.ts` |
| AC-PRG283 | `conflicts.md` shows the change of the file that is left, at most 10,000 characters | `update-lost.test.ts` |

Existing assertions that change: `update-lost.test.ts:128` expects no note after a delete, and it now gets N1. `spec.md` changes in 6.18.4, AC-PRG174, and AC-PRG175 ("until the part gets new work").

## Work packages

Run them one after the other.

| Package | Files | Changed lines (estimate) | Tier |
|---|---|---|---|
| DC1 Rules and grant | `shared/task.ts`, `update.ts`, `loop.ts`, `implement.ts`, `grant.ts`; `update-lost.test.ts`, `get-commits-repos.test.ts`, `grant-guards.test.ts`, `find-commands-rules.test.ts`; `spec.md`, `pr-grant.md` | 85 product, 170 test, 25 docs | `implementer` |
| DC2 Page and guide | `model.ts`; `tasks-model.test.ts`; `docs/guide/tasks.md` (line 565 and "How the update works"), `CHANGELOG.md` | 6 product, 25 test, 10 docs | `implementer` |

## Invariants

| Invariant | Evidence |
|---|---|
| An update is all or nothing | `loop.ts:5930-5986`, `update.ts:988-1002` |
| The path check of the run ends before the app deletes a file | `implement.ts:2475`, `loop.ts:5817`, `5847` |
| git leaves the changed version on disk | git v2.51.0, `merge-ort.c:4317` |
| The update pushes nothing | `update.ts:8` |
| Undo works until the next push or commit | `tasks.ts:2251-2297` |

## Question for the user

1. **Your task deleted a file, and develop changed it. May the file come back, with a note?** Recommendation: yes. You then tell Claude to move the change and delete the file again. The other answer lets Claude delete it at once, and a fix of a colleague can then get lost.

## Limits and open points (unverified)

- After N3, Claude can delete the file only in a run that may use commands. Without commands, delete it in the folder and click "Run the checks again".
- The page reads the newest 50 steps of a task (`tasks.ts:793-794`). An older note does not show, but G17 still holds.
- The quality of Claude's choice is not measured.
