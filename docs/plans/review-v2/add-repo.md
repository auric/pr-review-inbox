# Add a repository to a running task

Status: design of 2026-12-23 against cdd31c0c. It replaces the design of 2026-11-03. The user answered Q11 to Q14 on 2026-12-23, all as recommended (section 1.3). WAR-D, WAR-0 to WAR-3, and WAR-5 are done. WAR-4 is built: the button for the PR of a late repository, also after the main PR merged (section 4.5), and the request of a run while the PR is open (WAR-4b, section 12.6). WAR-6 is built: the parts of a task with sub-tasks can ask, and each part keeps its own start commit. The seven faults of its review of 2026-12-27 are fixed (AC-WAR27 to AC-WAR33). It stays spec.md section 6.24. Examples use the task ABC-123, the main repository PROJ/app, and the other repositories PROJ/lib and PROJ/tools.

The packages are now WAR-D and WAR-0 to WAR-6, because architecture-bugs.md also uses the name WP-AR1. The old design is in add-repo-2026-11.md, because linked-repos.md reads its package WP-AR5.

## 1. What holds, what changes

### 1.1 Old decisions

| Old decision | State | What replaces it |
|---|---|---|
| Decision 1: a picker over every readable repository | Partly built | The picker, the search, and the write list exist (`RepoField.tsx`, `useRepoSearch`, `writableList`). The first version uses the write list. |
| Decision 2: Read joins at any time, Edit only before the approval | Wrong for this wish | Edit joins a running task on the user's click, with no new plan (Q11). |
| Decision 3: Claude can propose Read repositories | Holds, left out | The plan screen still proposes Edit repositories, as built. |
| Decision 4: a step asks for read access only | Wrong for this wish | A step asks for a repository to change (Q11). |
| Decision 5: the pin of a Read repository | Holds, left out | Nothing in the first version. |
| Decision 6: submodules of an added repository | Holds, left out | Their folders stay empty, as today. |
| D1, D4: a task_repo row per task, no new table | Hold | The row has role added, access edit, proposal added. |
| D2, D3, D6, D7 (Read rows) and D8 (Remove) | Hold, left out | Nothing in the first version. |
| D5: the spec run asks through a proposal | Built | Add and Skip on the plan screen (spec.md 6.16.5). |
| WP-AR5: review runs read other repositories | Replaced | linked-repos.md. Its stage 3 is on hold. |

### 1.2 Already built since the old design

- A worktree per added repository at `part-<n>/repos/<project>/<slug>` on the task branch (`worktree.ts:712-731`).
- Path check, commit, own review, line count, update, and undo per repository.
- One dialog with one row per changed repository, one text per PR, and links between the PRs (`OpenPrDialog.tsx`, `pr.ts:573-700`).
- Comments of every PR of a part in the Task view (task-comments.md).
- The pre-flight checks every repository with access edit (`preflight.ts:65-127`).

### 1.3 The answers Q1 to Q14

- Q1 (at most 10 added repositories) holds.
- Q2, Q4, Q5, and Q8 are about Read repositories. They hold and wait with them.
- Q3 (requests of the interview) and Q7 (submodules of an added repository) hold and wait.
- Q6 ("Add to plan" keeps the stored rows) holds and is built as package WAR-5.
- Q9 and Q10 now belong to linked-repos.md stage 3.

The user answered Q11 to Q14 on 2026-12-23, all as recommended:
- Q11: the repository joins the task on the user's click, without a new plan approval. This replaces decisions 2 and 4.
- Q12: no read-only repositories for now.
- Q13: small and medium tasks before their first PR. Tasks with open PRs and sub-task parts come later. A large task stays in one repository. large-repos.md changed this on 2026-12-29: each part of a large task can ask, but a spec part cannot.
- Q14: no checks run in the added repository at first, and the app says so.

No answer of Q1 to Q10 is wrong.

### 1.4 The smallest useful version

Yes, it is smaller than the old design. It has one request, one form, one route, and one new stop reason. It leaves out:
- Read access, Remove, and submodules of an added repository.
- Setup and check commands of its own for an added repository.
- "Continue on <branch>" in an added repository.
- Requests of the interview, the plan run, the plan edit, the resolve run, and the repair run.
- A picker without a request. The user can write the wish in "Tell Claude", and Claude then asks.

## 2. The flow for the user

1. Claude works on ABC-123 and finds that PROJ/lib must change too. Its run ends with a request.
2. The build waits. The changes of the run stay in the worktree.
3. The task list says "Needs you: Claude asks for another repository". The usual notification comes once.
4. The Task view shows "Claude needs another repository: PROJ/lib." with Claude's reason.
5. The form has a repository field and a base branch field. Both are filled when the name matches one repository that you can push to.
6. You click "Add the repository", pick another repository first, or click "Go on without it".
7. Add checks the repository, fetches it, and makes the task branch in the app's own copy. Nothing goes to the server.
8. Claude goes on in a new session with its kept changes and can edit both repositories.
9. "Push and open 2 PRs…" shows one row per repository: branch, base, files, lines, text, and reviewers.
10. The row of PROJ/lib also says "No checks ran in this repository."

## 3. Design decisions

- **N1. One stop reason, no stored "adding" state.** The reason and the open request stay in the database until the add succeeds. So a crash loses nothing, and a second click repeats the add.
- **N2. The request follows allowAsk.** The step row holds it, the task waits, and a follow-up runs again as a new row (`loop.ts:1779-1799`, `5331-5372`).
- **N3. The add follows `base()`.** It reads and fetches first, then checks again and writes in one transaction (`loop.ts:5787-5837`). It holds a placeholder driver, as `undoUpdate` does (`loop.ts:5890-5904`).
- **N4. All checks run before the row exists.** An added row that fails the pre-flight would block the whole task, and the first version has no Remove.
- **N5. The add does not call moveHeads.** The new worktree changes the list of heads, so `resumeProblem` starts a new session. This is right: only the first prompt of a session holds the project instructions and skills of each repository.
- **N6. Claude's name only fills the form.** It fills the repository field only when exactly one entry of the write list equals `PROJECT/slug` or the slug, ignoring case.
- **N7. All repositories of a part share the branch name of the part.** No second name exists.
- **N8. The checks stay in the main repository.** Commands run in PROJ/app with the same time limits and the same gate before a commit. The user can edit the command list of the task while the request waits. A command can name `../repos/PROJ/lib`. A changed setup list runs setup again.

## 4. State machines

### 4.1 The request

Stored in `StepDetail.repoAsk.state`: open, added, refused. A request is live only while the reason of the task has kind repo and names its step. An open request without that reason has lapsed, and nothing is written for it. "adding" exists in memory only.

A run may ask when all of these are true:
- The task is small or medium. A task with sub-tasks has the size small, so each of its parts may ask (WAR-6).
- The part is a code part. Its PR can be open (WAR-4b).
- The run is an implement, fix, or instruct run, but not a repair run.

| State | Event | Condition | Next | What the app does |
|---|---|---|---|---|
| none | run ends with needsRepo | the run may ask | open | Stores the request, sets the reason, keeps the changes |
| none | run ends with needsRepo | the run may not ask, the repository is in the task or was refused, or the part asked 10 times | none | Writes a Log note; the run counts as without a request |
| open | Add | no driver works on the task | adding | Runs the checks of section 4.2 |
| open | Add | the request of another part added the same repository meanwhile (WAR-6) | added | No check and no fetch: the first add did both for every started part. The run goes on. |
| open | Add or Go on without it | a driver works | open | 409 |
| open | Go on without it | - | refused | Clears the reason; the run goes on |
| open | Continue | - | open | 409 "Add or refuse the repository first." |
| open | Tell Claude | - | open | 409 with the reason text |
| open | Stop | - | lapsed | The task stops and the reason goes. After Continue, Claude can ask again. |
| open | Start this part again | - | lapsed | The part starts from its base |
| open | Close | task implementing | open | 409 "Stop the build first, then close the task." |
| open | Close, then Reopen | task ready (from WAR-4) | open | Close keeps the reason; Reopen shows it again |
| open | the PR merges or is declined | from WAR-4 | open | Add gives 409. "Go on without it" clears the reason and starts nothing. |
| open | app restart or crash | - | open | Nothing (`tasks.ts:247-252`) |
| adding | every check passes and the request is still live | - | added | One transaction: row, decision, last base pick, reason cleared; then the run goes on |
| adding | a check or the fetch fails | - | open | 409 or 502 with the sentence |
| adding | Stop | - | lapsed | Aborts the reads and the fetch; the transaction writes nothing |
| adding | Close | task ready (from WAR-4) | open | The transaction finds the task closed and writes nothing |
| adding | a second Add or Go on without it | - | adding | 409 |
| adding | app restart or crash | - | open | A partly fetched copy is harmless; the next fetch completes it |
| added, refused | any click | - | same | 409 "No repository request waits for your choice." |
| lapsed | any click | - | lapsed | 409, same sentence |

In code, `repoAskMachine` (`machine.ts`) holds open, added, and refused with the events ADD (guard: ready) and REFUSE (guard: live), in the form of `proposalMachine`. The context has two facts. live: the reason names the step of the request, and no other driver works. ready: every check of section 4.2 passed. ADD needs both. Without the guard on REFUSE, the machine would take a refusal of a busy task or of a lapsed request.

### 4.2 The checks of the add, in order

| Check | Failure | Answer |
|---|---|---|
| Version, live request, no driver | changed page, no request, or busy | 409 |
| The repository is not in the task | main, submodule, or added | 409 "PROJ/lib is already in the task." |
| Fewer than 10 added repositories | cap | 409 "A task takes at most 10 added repositories." |
| Read the repository | not found | 409 "Bitbucket has no repository PROJ/lib, or your token cannot see it." |
| Read the repository | no access | 409 "Your Bitbucket token cannot read PROJ/lib." |
| Any other failed read | server or network | 502 "Cannot read PROJ/lib. <reason>" |
| Write permission | no | 409 "The token cannot push to PROJ/lib. Give it Repository write in Bitbucket, then try again." |
| Base branch: the pick, else `preselectBase` | not on the server | 409 "<base> does not exist in PROJ/lib." |
| Task branch on the server | exists | 409 "PROJ/lib already has the branch <branch>. Rename or delete it on the server, or go on without PROJ/lib." |
| Task branch name | git cannot create it, because `feature` exists | 409 "PROJ/lib has the branch feature, so git cannot create <branch>." |
| Branch rules, when the token can read them | rule forbids it | 409 "A branch rule in PROJ/lib forbids pushes to <branch>." |
| Fetch the base branch into the app copy | failed | 502 "Cannot fetch PROJ/lib. <reason>" |
| Fetch | stopped by the user | 409 "Stopped. The repository was not added." |
| Task branch in the app copy | left from an earlier task, or an old branch blocks the name | 409 "The app copy of PROJ/lib still has the branch <branch> of an earlier task." |
| Transaction: task still implementing, same live request | no | 409 "The task changed on another page. Check it again." |

- The three rows of the task branch check the branch of each started part, not only of the part that asks, because each one gets a worktree of the repository at its next run (WAR-6). A planned part takes a free name at its start.
- The first row uses the existing sentences: the changed page has TASK_CHANGED (`tasks.ts`), and the busy task has BUSY (`loop.ts`). No live request gives "No repository request waits for your choice."
- The transaction checks the request, not the version. A note that the user saves during a long fetch must not throw the fetch away.
- A dirty or missing clone cannot occur. The app never uses the user's clone here. The fetch makes a missing app copy.
- An earlier proposed or skipped row of the same repository becomes the added row, because the index allows one row per repository.
- The fetch stores the base head at `refs/rl/task/<task>/added/ask-<step>`, because no row ID exists yet.

### 4.3 The added repository in the task

The state comes from task_repo, task_pr, and the worktree. No new column stores it.

| State | Meaning |
|---|---|
| J joined | The row exists; no worktree yet |
| O open | The worktree is on the task branch at the base commit |
| C changed | task_pr has a head that is not on the server |
| P pushed | The head is on the server; no PR |
| F failed | The last push or PR create failed |
| R PR open | The PR exists |
| M merged, D declined | The PR ended |

| Event | J | O | C | P | F | R | M | D |
|---|---|---|---|---|---|---|---|---|
| A driver starts | O | O | C | P | F | R | M | D |
| Commit with a change in PROJ/lib | n/a | C | C | C | F, new head | R, new commits wait | M (note 1) | D (note 1) |
| Commit without a change in it | n/a | O | C | P | F | R | M | D |
| The app resets the uncommitted work | n/a | O | C | P | F | R | M | D |
| Push ok | n/a | n/a | P | P | P | R | n/a | n/a |
| Push fails | n/a | n/a | F | n/a | F | R, sentence shows | n/a | n/a |
| PR create ok | n/a | n/a | n/a | R | R | n/a | n/a | n/a |
| PR create fails | n/a | n/a | n/a | F | F | n/a | n/a | n/a |
| Sync: PR merged | n/a | n/a | n/a | n/a | n/a | M | M | M |
| Sync: PR declined | n/a | n/a | n/a | n/a | n/a | D | M | D |
| Sync: PR open again | n/a | n/a | n/a | n/a | n/a | R | M | R |
| Update from the base | n/a | O | C, rebased | C, merged | C or F | R, merged | M | D |
| Start this part again, nothing pushed | O | O | O | refused | O or refused (note 2) | refused | refused | refused |
| Stop, Continue, Close, Reopen, app restart | J | O | C | P | F | R | M | D |
| Write access lost, base gone, or rule added | same | same | same | same | same | same | same | same (note 3) |
| The worktree folder is gone | same | O | C | P | F | R | M | D (note 4) |

- "n/a": the event cannot occur in that state, because the thing it needs does not exist.
- Note 1: the commit stays local. After a merge, the next base check starts a new round: the row goes back to C without a PR, and a second PR can open (library-again.md). After a decline, the push of the parent of a submodule is refused too, because its pin would name that commit. A declined PR takes no push.
- Note 2: refused when any repository of the part is on the server (`loop.ts:5119`).
- Note 3: the pre-flight blocks the task with the existing sentence. The row does not change.
- Note 4: the next driver makes the folder again from the branch in the app copy. Uncommitted work in it is lost, as for the main repository.
- An added repository without a change gets no push and no PR.
- When its PR merges, no pointer step follows. That step exists only for submodules (`task-status.ts:108-111`).

**An add after a merge.** In the first version the part has no PR, so nothing of it can merge first. When the last part merged, the task is done and the add gives 409. Since WAR-6, a later part of a sub-task task can ask after an earlier part merged. It then starts PROJ/lib at the newest base head, and the merged part does not change.

### 4.4 What happens to the running work

- The run has ended before the form shows. Nothing runs while the request waits.
- After Add, the Continue rule keeps the uncommitted changes, as after a command choice.
- The next run is a new session with `context/continue.md` and `context/continue-diff.md`.
- After "Go on without it", the same session goes on, because no head changed.
- After Add, Claude always runs again, also when every task of the plan has its tick or the run was a fix run. Else the checks would commit the part without the change that Claude asked for. After "Go on without it", a build run with every tick also runs again.
- An app restart during a run with several repositories does not keep the changes of that run. This limit exists today, and it applies from the moment of the add.

### 4.5 The main PR merges while a repository has no PR

A late repository got its first commit after the main PR opened. When the main PR merges first, its part is merged, and that state stays final. Before 2026-12-24 the task then ended, and the commits had no button.

The task machine gets one fact, otherOpen (lateRepo in the first version): a merged part, not tracked, has another repository that goes on (section 12.4). `advance()` reads it from the rows, as it reads openChecklist. The guard nothingLeft replaces checklistDone. The part machine does not change.

| From | Event | Guard | To | Sender |
|---|---|---|---|---|
| ready | ALL_MERGED | nothingLeft: no open checklist row, and otherOpen is false (section 12.4) | done | each sync cycle, checklist row, Skip or drop |
| ready | ALL_MERGED | open checklist row, or otherOpen is true | refused, stays ready | the same senders |
| ready | CLOSE | none | done, closed_from ready | the user; the confirm names the work that is only on this computer |
| done | REOPEN | closedFrom ready | ready, and the button shows again | the user |
| interview, spec_draft, implementing, stopped, done, failed | ALL_MERGED | none | refused, as before | - |

- In ready, or while the next part builds, the part has the wait `late-pr` with the same button as for an open main PR. The click opens the same dialog, which names each repository.
- A failed push or create keeps the wait and the button, and the Task view shows the reason. No PR of a merged part gets `open-failed`.
- The click pushes only the repositories of the dialog. The app pushes nothing to the merged main branch, reads no lease for it, and makes no line end repair commit.
- Section 12 replaces two rules of the first version. The task now waits until the PR of each other repository merges or is declined, and a late submodule gets the same button.
- A task that ended before this change does not open again by itself.

**Close.** Close counts a commit as not on the server when the head of a repository differs from its last push and from its base commit. The pointer move sets the head and the base commit of the merged submodule to the merge commit, so that commit does not count. When the submodule has commits that are not in its merged PR, the pointer move waits for a confirm that lists them (spec.md section 6.16.8). Close names this work until the user confirms. After the confirm, the backup ref keeps the commits, and Close does not name them. Close counts the merged parts too. Migration 077 sets the base commit of the rows that an older version moved. A foreign head on the base branch of a merged submodule, such as a pull by hand, becomes the base commit too. The source head of the merged PR also counts as on the server. With several repositories, the text names the ones with the commits.

## 5. Contracts

### 5.1 Migration

None. The CHECKs of 035 allow the row, and blocked_json and detail_json are JSON.

### 5.2 Schemas (`src/shared/task.ts`, `src/shared/dto.ts`)

```ts
// implementResult
needsRepo: z.object({ repo: z.string().min(1).max(200), why: z.string().max(300) }).nullable().default(null)

// stepDetail
repoAsk: z.object({
  repo: z.string(), why: z.string(),
  state: z.enum(REPO_ASK_STATES),   // open, added, refused
  project: z.string().optional(), slug: z.string().optional(),
}).nullable().default(null)

// TaskDto (TaskRepoAskDto). null unless the task waits on kind repo.
repoAsk: { step: number; repo: string; why: string } | null

// constants
ADDED_REPOS_MAX = 10   // per task
REPO_ASKS_MAX = 10     // requests per part
```

- `implementJsonSchema(comments, askRepo)` gives Claude the field needsRepo only when askRepo is true. The loop sets it for a run that may ask. So the schema of every other run stays the same.
- `project` and `slug` of the step detail name the repository that the user added. It can differ from the name that Claude gave.

BLOCKED_KINDS gets `repo`. Its REASON_EXITS row has the primary "Add the repository" and the others "Go on without it" and Stop.

### 5.3 Route

`POST /api/tasks/:id/repo-ask` with `taskRepoAskInput` (`dto.ts`)

```ts
z.discriminatedUnion("choice", [
  z.object({ version, step: positiveInt, choice: z.literal("refuse") }),
  z.object({ version, step: positiveInt, choice: z.literal("add"),
    project: z.string().regex(REPO_NAME), repo: z.string().regex(REPO_NAME), base: branchName.optional() }),
])
```

- `branchName` is the branch rule that PUT `/base` already uses.
- Answers: 202 with the task, 400 for a bad input, 404, 409, or 502 as in section 4.2.
- The route settles the loop first, as `/allow` does.
- `tests/tasks/routes-grid.test.ts` gets a ROUTES row with the body `{ step: ":step", choice: "refuse" }`.
- The grid also gets a seeded state `repo` with the NOT_409 row `{ ...READS, ...LIST, ...FIND, "repo-ask": 202, stop: 200, limit: 200, restart: 200 }`.

### 5.4 Texts

| Place | Text |
|---|---|
| Task list, notification | Needs you: Claude asks for another repository |
| Task view | Needs you: Claude needs another repository: PROJ/lib. |
| Reason line in the form | Claude's reason: <why> |
| Form note | The app copies this repository and creates the branch <branch> in its own copy. Nothing goes to the server until you push. |
| Form note | Claude follows the instructions and skills of this repository. No checks run in this repository, only in PROJ/app. |
| Buttons | Add the repository, Go on without it |
| During the add | Adding PROJ/lib. The first copy of a repository can take some minutes. |
| PR dialog, row of an added repository | No checks ran in this repository. |
| Log | Claude asked for PROJ/lib. You added it. / You went on without it. |
| Log, when the user picked another repository | Claude asked for PROJ/lib. You added PROJ/tools instead. |
| Log note of a dropped request | Claude asked for PROJ/lib. The app did not ask you, because <cause>. |

### 5.5 What Claude reads

- One function gives app-written lines for `step.md` and, through `stepAnswers`, for `answers.md`. The own review of a part gets no `answers.md`, so the app writes the lines into the plan in its `task.md`. A run on the open PR reads them through `stepAnswers` (`jobs.ts`, `taskPlan`).
- Added: "The user added PROJ/lib to the task. Its folder is ./repos/PROJ/lib, with access edit, on the branch <branch> from <base>."
- Refused: "The user refused PROJ/lib. Go on without it, and say in summary what stays open."
- These files are trusted. Claude's reason never goes into them. The refused name goes in only when it passes REPO_NAME. Otherwise the line says "the repository that you asked for".
- `context/repos.md` lists the new repository. A run that may ask gets this file also when the task has one repository, because the prompt line names it.
- The prompt line shows only for runs that may ask: "When the task cannot be done without a change in a repository that ./context/repos.md does not list, set needsRepo and set done to false. Do not copy its code."

## 6. How it meets the other features

| Feature | Effect |
|---|---|
| Plan screen | No change. Proposals stay as built. |
| Spec PR of a medium task | The spec part cannot ask. Its code part can. |
| Stacked large tasks | Each part can ask since 2026-12-29 (large-repos.md section 7.4). A spec part cannot. |
| Sub-task parts | Each part can ask (WAR-6). The repository joins the task, so a later part has it from its start. A refusal counts only for the part that asked. |
| "Add to plan" | It keeps the rows and the base commits of added rows (WAR-5). |
| "Change the plan" (verdict-talk.md) | Its rows need a PR thread and a quote from the plan, so the request does not reuse them. The add changes no plan file. |
| Comments of a PR | The PR of PROJ/lib gets the same comment sort and replies as the others. |
| Linked repositories | They share the repository lists, the access checks, and the app copies with their lock. The folders differ: `work/repos/` for PR runs, `part-<n>/repos/` for tasks. If stage 3 gives task runs read copies, the two could claim the same folder. The added repository must win. |

**Known limits**
- When only PROJ/lib changed, the dialog still lists PROJ/app with 0 files (`repos.ts:399-423`). Only the PR of the main repository moves the part on (`pr.ts:525-543`). Bitbucket probably refuses a PR without commits. This can occur today with a planned repository. WAR-2 adds a test that shows the result.
- Fixed by the first part of WAR-4: after the first PR opened, a repository that changes for the first time got no button for its PR, because `partWait` counted only pushed rows. Since WAR-4b, a run with an open PR may ask.

## 7. Work packages

| Package | Size | Agent | Needs | Parallel with |
|---|---|---|---|---|
| WAR-D Docs | S | implementer | Q11 to Q14 (answered 2026-12-23) | WAR-0 |
| WAR-0 Branch names and write check | S | implementer | - | WAR-D |
| WAR-1 Contracts | S | implementer | WAR-D, WAR-0 | - |
| WAR-2 Server | M to L | implementer-high | WAR-1 | WAR-3 |
| WAR-3 Web | M | implementer | WAR-1 | WAR-2 |
| WAR-4 PR of a late repository | M | implementer | WAR-3; its last step needs WAR-2 | WAR-5 |
| WAR-5 "Add to plan" keeps the rows (Q6) | S | implementer-high | - | WAR-3, WAR-4 |
| WAR-6 Sub-task tasks | M | implementer-high | WAR-2, WAR-4, WAR-5 | - |

**WAR-0 is the first package that helps.** WAR-1, WAR-2, and WAR-3 are useful only together. WAR-4 and WAR-5 each also fix a problem of today.

### WAR-D. Docs
- Status: done on 2026-12-23.
- Files: this document, spec.md 6.24, tasks.md wave WAR, BRIEF.md:93 and 3.6, linked-repos.md LD1, the CLAUDE.md status line, docs/smoke-task.md part AR.
- BRIEF 3.6 gets: "On 'Add the repository', the app reads the repository, its write access, its branches, and its branch rules, and fetches its base branch."

### WAR-0. Branch names and write check
- Files: `tasks.ts` (`plan`, `approve`, `approveAdded`, `branch`), `repos.ts` (`canWrite`), `shared/task.ts` (`blockedBranch`), `branch.test.ts`, `preflight.test.ts`.
- Behavior: the plan form and the approval read the branches of every repository with access edit. The sentence names the repository when it is not the main one.
- Behavior: a "no" of the write check is not stored. Today it stays for 10 minutes, so "Try again" fails after the user gave access (`repos.ts:182-186`).
- Tests: a branch `feature` in PROJ/lib refuses the approval; an unreadable PROJ/lib does not; access given after a "no" passes at once.
- Risk: more reads at the approval. They share the existing time limit.

Decisions of the build:
- "Continue on <branch>" makes the branch in each repository that does not have it (`loop.ts`, `branchOf`). So a blocked name in PROJ/lib refuses the approval also with Continue. A name that exists in a repository is never blocked there.
- The form lists each repository that has the name, and the suffix is free in all of them. Before, Continue took a branch of a submodule that the form did not name.
- A repository that does not answer blocks no approval. The form shows its error only when no other repository has a result to show. An error of the main repository always shows, as before.
- The pre-flight stops at the first "no" of the main or an added repository, and the reason ends the driver. A submodule with a "no" gets access read and is not asked again. So a "no" that is not stored makes no loop of reads.
- With "Start a new branch", a branch below the name in another repository does not refuse the approval, because the suffix is free (spec.md AC-PRG301).

### WAR-1. Contracts
- Files: `shared/task.ts`, `shared/dto.ts`, `shared/task-status.ts`, `machine.ts`, the `repoAsk` line of `taskDto` in `tasks.ts`, the reason row in `web/tasks/model.ts` with its action case in `TaskView.tsx`, `tests/support/task-samples.ts`.
- Tests: `reasons.test.ts`, `caps.test.ts`, `tasks-model.test.ts`, and a new block in `machine.test.ts` with every state and event of the request.
- Risk: several tables must list every reason kind. The type check and `reasons.test.ts` find a missing row.

### WAR-2. Server
- Status: built.
- `loop.ts`: `askRepo` directly after `askAllow` in `claude()`, the async `repoAsk` action, the `formOf` sentence, and the app-written lines.
- `implement.ts`: the prompt line. `interview.ts` and `tasks.ts`: the lines in `answers.md`. `routes.ts`: the route.
- `preflight.ts`: move the checks of one repository into a function that the pre-flight and the add both call. The behavior of the pre-flight does not change.
- `update.ts` or `workspace.ts`: pass the abort signal to the fetch.
- Tests: a new `tests/tasks/repo-ask.test.ts` with the fake servers and the fake CLI, plus the routes grid. It covers each row of sections 4.1 and 4.2 that applies before WAR-4.
- Tests: the next run is a new session, keeps the changes, and can edit both folders. Both PRs open. A request with instructions in its reason leaves `step.md` and `answers.md` without that text.
- Control mutation: remove the live-request check from the transaction. The Stop test must turn red.
- Risk: a race between the add, Stop, and restart. The placeholder driver and the second check cover it.

Decisions of the build:
- The checks of section 4.2 are in the new file `src/server/tasks/repo-ask.ts`. It sends reads only and writes no row, so a failed or stopped add leaves the request as it was.
- The pre-flight and the add share `canWrite`, `remoteBranches`, `pathBlock`, and the new `ruleStops`. One function for all checks would change the order or the sentences of the pre-flight.
- The abort signal also ends the REST reads, the wait for the lock of the app copy, and `git ls-remote` (`worktree.ts`). `fetchInto` took a signal already, so `update.ts` and `workspace.ts` did not change.
- Claude can write the slug alone or another case. So "PROJ/lib", "lib", and "proj/Lib" count as one repository when the app looks for one that is in the task or was refused.
- When one run asks for a command and for a repository, the command form shows first. Claude must ask for the repository again.
- **When only PROJ/lib changed**, "Open PR" with both rows pushes both branches and creates both PRs, and the task moves to ready. This is the result with the fake server. A real Bitbucket can refuse the PR without commits.

Limits:
- The app cannot remove an old task branch from its copy. "Go on without it" is the way out.
- Two tasks with the same branch name can both pass the checks when they add the same repository at the same moment.
- The fetch has the time limit of every app fetch, 10 minutes.

### WAR-3. Web
- Files: new `RepoAsk.tsx`, `TaskView.tsx`, `LogTab.tsx`, `data.ts`, `OpenPrDialog.tsx`, the demo, one e2e file, `docs/guide/tasks-multi-part.md`, CHANGELOG.md, screenshots.
- It reuses RepoField, `useTaskRepos`, `useRepoSearch`, and `useBranches`. The form sits beside AllowAskForm (`TaskView.tsx:1535`).
- Tests: exact match fills the field; no match or two matches leave it empty; the form is off while the add runs; keyboard and names tests (`tests/ui/names.test.ts`).
- Risk: a long first copy looks stuck. The text and a working Stop cover it.

### WAR-4. PR of a late repository
- Status: the first part is built (the wait `late-pr`, the button, the dialog, and the push order). It also covers an added repository after the main PR merged (section 4.5). The last step is built as WAR-4b (section 12.6).
- Files: `task-status.ts`, `web/tasks/model.ts`, `TaskView.tsx`, then the "no PR yet" condition in `loop.ts`.
- Behavior: a changed repository without a PR beside an open PR gives "Push and open the PR for PROJ/lib…".
- Tests: `row-waits.test.ts`, `tasks-model.test.ts`, `multi-pr.test.ts`, and the Close, Reopen, merge, and decline rows of section 4.1.
- Risk: the order of the waits. A failed PR and a pointer move must stay first.

### WAR-5. "Add to plan" keeps the rows
- Files: `repos.ts` (`resolveTaskRepos`), `subtasks-add.test.ts`, `repos.test.ts`.
- Behavior: after the first approval, the resolve updates and adds rows. It deletes no submodule row and moves no base commit of an added row.
- The fault was real: the delete of a submodule row also deleted its task_pr rows (ON DELETE CASCADE), so the PR left the Task view.

Decisions of the build:
- **A submodule that left the main repository** keeps its row, its access, and its PR. The row gets the reason "The main repository no longer has this submodule." The access stays edit, because access read would replace the worktree of an open part and lose its uncommitted work.
- **No push or PR by accident.** A part gets a worktree for a submodule only when its own commit has the gitlink, or when the worktree exists already (`worktree.ts`, `openRepoTrees`). So a new part gets no folder, no commit, no push, and no PR for a submodule that left. An older part gets no folder for a submodule that is new.
- The branch check, the start of a part, and the pre-flight without a lease leave the row out. The pre-flight of a part that has a PR row for it still checks it.
- When the submodule comes back, the same row loses the reason.
- **A started part that did not end** (not planned, merged, or dropped) keeps the pinned and base commits of every submodule row, because its diffs count from them. Without such a part, the resolve moves the pinned commit, as before the approval.
- The repository names a row. Another repository at the same path gets a new row, and the PR stays with the old one.
- The plan run reads an added repository at its newest base head, because the next part starts there (WAR-6). The row keeps its base commit.
- **Start commits.** A part starts each submodule at the gitlink of its own base commit, never at an older stored commit. `git add -u` in the main repository takes the commit of each submodule worktree, so an old start commit would move the pin back without a word.

Start commits (`loop.ts` branchOf, startPart, and saveStarts; `repos.ts` pinsAt and usesRow; `tasks.ts` pinWaitOf). At its start, a part reads the gitlink of each mapped submodule at its base commit, nested ones too. The app fetches a commit that no app copy has. Then it compares the commits with the row:

| The row | Another started part that has the submodule | Transition |
|---|---|---|
| equal | any | planned to implementing |
| different | none | The row moves to the commits of the new part in the transaction of START: planned to implementing. |
| different | one or more | The part stays planned. task_part.pin_wait keeps the check. |
| the commit is on no branch | any | The build stops with "lib points at commit <hash>, which is on no branch of PROJ/lib. Push it to a branch there, then resume." |

- The wait is a wait of the scheduler, no reason of the task. A reason would stop the older part too, and the wait could never end. The part shows "Waits: ABC-11 builds on another commit of lib than this part needs." and then the way out.
- The scheduler does not start the part again while the wait holds, so there is no retry and no server read. A restart keeps the wait.
- The wait ends by itself when no part of the check still works, when the commits of the row move, or when the lower part of a stack has another pushed head. The next start reads the gitlinks again.

| State of the older part | Way out | Then |
|---|---|---|
| Builds, or built without a PR | "Skip this part", or finish it and merge its PR | Skip starts the next part by itself. |
| PR open, changes requested, approved | Merge the PR. Or "Update" the older part, when it did not change the submodule. | The sync or the end of the update starts the next part. |
| Declined | Reopen the PR, or "Drop" | Drop starts the next part by itself. |
| Merged, dropped, or skipped | None needed | The part does not hold the row. |
| Task closed or stopped | Reopen or Resume the task | The same check runs. |

- **"Continue on <branch>"** follows the rule with the commit that the worktree opens, so the gitlink of the branch counts and not the one of the target. A submodule with the same branch starts at that branch. Its base is the fork point from the gitlink of the base, and a different base waits too.
- **Finished parts** need no old commit in the row: their diff reads the gitlinks of their own commits, and task_pr keeps their base commit. The ref `refs/rl/task/<id>/pin/<commit>` keeps the old commit in the app copy.
- **Limits.** Parts that started before this version keep their start commits. "Update" of one part still moves the row while a third part works on the old commit, as before. This changes no diff: a part reads its start from its own gitlinks, and in an added repository from task_part_start (WAR-6). When somebody rewrites the old base after a merge by hand, the rebase text of AC-WAR48 can start too early, and the user drops the commits of the old base by hand.

### WAR-6. Sub-task tasks
- Status: built on 2026-12-27.
- Files: `loop.ts` (`mayAskRepo`, `startPart`, `branchOf`, `saveStarts`, `restart`, `repoAsk`), `repos.ts` (`partStart`), `implement.ts` (`startOf`), `worktree.ts` (`openRepoTrees`), `repo-ask.ts`, migration 080.
- Behavior: each part uses its own fork point in an added repository. A part starts at the newest base head.
- Tests: two parts that both change PROJ/lib; an update of one part does not change the diff of the other; a part starts after the PROJ/lib PR of another part merged.
- Risk: the highest of the wave, because wrong bases give wrong diffs.

Decisions of the build:
- **One stored start per part.** Table `task_part_start` (migration 080) holds the start commit of each added repository in each part. The older design took the merge base of the task row and the part branch. That fails for a part without a commit there: when the row has an older commit than the start of the part, the commits between them look like work of the part, and the part gets a PR row for them. The row can be older because the start of a part does not move it, and because Undo of an update of another part moves it back.
- **The order of `startOf`.** First the base commit of the PR row, because an update moves it. Then `task_part_start`. A part that an older version started has no row there, so it keeps the merge base.
- **The start of a part does not move the task row.** So an added repository never makes a part wait, as a submodule can. The gitlink of a submodule is one commit for the main repository, and an added repository has no gitlink.
- **"Continue on <branch>"** in an added repository takes its fork point from the newest base head.
- **The branch line for Claude** names the branch of the part that reads it, in `step.md`, `answers.md`, and the own review.
- **A part that started before the repository joined** starts there at its next run, at the commit of the task row.

The start commit of one part in an added repository. "row" is task_part_start.

| Part | Event | Condition | Part after | Start commit after |
|---|---|---|---|---|
| planned | START | the fetch works, no branch to continue | implementing | row = newest base head |
| planned | START | the fetch works, "Continue on <branch>" has the branch there | implementing | row = the fork point from the newest base head; the PR row has the same base |
| planned | START | the fetch fails, and the pre-flight names the cause | planned | none; the task waits with the pre-flight reason and its ways out |
| planned | START | the fetch fails, and the pre-flight passes | planned | none; the build stops with "Cannot fetch PROJ/lib. <reason>" |
| planned | START | a submodule makes the part wait (WAR-5) | planned | none; the next start fetches again |
| planned | the repository joins the task | any | planned | none until START |
| implementing, self_reviewed, pr_open, changes_requested, approved, declined | the repository joins the task | any | same | row = the commit of the task row, when the worktree opens at the next run |
| the same states | commit in the repository | first one | same | the PR row takes the start as its base |
| the same states | update of this part | it has commits there | same | the PR row takes the new base head |
| the same states | update of this part | no commit there | same | unchanged |
| the same states | update or Undo of another part | any | same | unchanged |
| the same states | Undo or a failed update of this part | it had commits there | same | the PR row takes its old base back |
| implementing, self_reviewed | Start this part again | nothing pushed | implementing | row = the last start (the base of the PR row, else the row); the PR row goes |
| merged, abandoned | any | any | same | unchanged; no run opens the worktree |
| the same states | update or Undo of any part | no row: an older version, or an app stop after the worktree | same | row = the commit of the task row that the part branch holds, stored before the task row moves |

The mark "the base branch changed" of one part in one repository (task_base_change). It covers the main repository, a submodule, and an added repository.

| Part | Event | Condition | Mark after |
|---|---|---|---|
| planned | "Pick a base branch" | main or added repository | none; the part starts at the new base head |
| planned | "Pick a base branch" | submodule | none; task_repo.base_changed is set |
| planned | START | task_repo.base_changed is set | set, because the part starts at the gitlink |
| planned | START | else | none |
| started, live | "Pick a base branch" | no live part has a push, a Continue lease, or a PR there | set |
| started, live | "Pick a base branch" | else | unchanged; 409 names the PR or the branch |
| started, live | first commit in the repository | set | set |
| started, live | open a PR or push | set, and the part has commits there | unchanged; 409 "Update from it first" |
| started, live | update of this part | it has commits there | none |
| started, live | update of this part | no commit there | unchanged |
| started, live | update of this part from their commits (AC-PRG111) | any | unchanged |
| started, live | Undo, abort, or failed update of this part | the update removed the mark | set |
| started, live | update or Undo of another part | any | unchanged |
| started, live | Start this part again | any | unchanged |
| merged, abandoned | "Pick a base branch" | any | set; only the late PR of another repository after the main PR merged reads it |
| merged, abandoned | else | any | unchanged |

Limits:
- A part gets the PROJ/lib commits of another part only after that PR merges and the part starts or updates. An update of a part without a commit in PROJ/lib leaves PROJ/lib at its start.
- A stacked part starts in an added repository at its base branch, not at the branch of the part below. `step.md` and the page say it.
- After an upgrade, a repository with the old mark sets the mark of each started part. A part that updated before the upgrade then takes one more update.

**Gate UAR (user):** run one real small task that needs a second repository. Add it, let the build end, and open both PRs.

## 8. Safety

| Rule | How the design keeps it |
|---|---|
| Claude never runs in the user's clone (3.5) | The added repository lives only in an app copy and an app worktree |
| Claude edits only its worktrees (3.5) | The path check covers every tree after each run |
| No git write tool, no token for Claude (3.5) | The app does the fetch, the branch, the commit, and the push |
| Calls go only to the configured server (3.6) | The add takes a project and a slug, never a URL. The fetch uses the clone link that the server returned. |
| Push and PR only on a click (3.6) | The add pushes nothing. The existing dialog is the only way out. |
| Only branches that the task created (3.6) | An existing branch refuses the add. `pushRefusal` checks again at the push. |
| Never the target branch, a lease, no `+` (3.6) | `push.ts` does not change. The target of the row is its own base branch. |
| The token stays out of logs, prompts, and SQLite (3.6) | The error sentences pass through `noUrl` |

**A prompt injection that asks for a repository.** A Jira text or a file could make Claude ask for PROJ/tools.
- The request is only text on the user's screen. Before the click, the app fetches nothing and writes nothing on the server.
- The form can cause two reads: the list of repositories that the token can push to, and the branches of a matched entry.
- The form shows the reason as Claude's words, as plain text. It never enters a file that Claude trusts.
- Requests are limited to one per run and 10 per part. Repositories are limited to 10 per task. A refused name is not asked again in the same part.
- The user's click trusts that repository. Its instructions and skills then guide Claude, and the form says so.
- What remains: Claude could write private code of PROJ/app into PROJ/lib. The diff and the push dialog show it before anything leaves the machine.

## 9. Invariants

| Invariant | Evidence | Test |
|---|---|---|
| A restart leaves a waiting request alone | `tasks.ts:247-252` lists only tasks with open steps or no reason | repo-ask: restart |
| An added row with a base commit gets its worktree at the next driver start | `loop.ts:3212-3216`, `worktree.ts:712-731` | repo-ask: add |
| A branch that exists in the app copy is reused silently, so the add must check for it | `worktree.ts:438-446` | repo-ask: old branch |
| A new head list starts a new session | `loop.ts:1491-1508` | repo-ask: session |
| The kept changes reach the new session | `loop.ts:1529-1575` | repo-ask: kept work |
| Stop clears the reason and aborts registered work | `loop.ts:5160-5172` | repo-ask: Stop during the fetch |
| The task keeps one row per repository | unique index `task_repo_one` | repo-ask: skipped row becomes added |
| The pre-flight without leases does not see an existing branch | `preflight.ts:122` | repo-ask: existing branch |
| A late row has a button since the first part of WAR-4 | `latePrs` and `partWait` in `task-status.ts` | `row-waits.test.ts`, `multi-pr.test.ts` |
| A merged task with another repository that goes on does not end | the guard nothingLeft in `machine.ts` | `machine.test.ts`, `multi-pr.test.ts` |
| The own review reads the lines in `task.md` | `loop.ts`, `repoAskLines` | repo-ask: add |

## 10. Not verified

- No test or build ran for this design. Every fact comes from reading the code.
- Whether Bitbucket answers 403 or 404 for a repository that the token cannot see. The design handles both.
- What Bitbucket answers to a PR without commits, and what the part then does.
- How often Claude asks without need. Gate UAR shows it. The prompt line may need one change.

## 11. Next steps outside this wave

- Remove an added repository. An unchanged one still blocks the task when its write access goes.
- Read access (Q2, Q4, Q5, Q8), submodules of an added repository (Q7), and requests of the interview (Q3).
- "Continue on <branch>" and checks of its own for an added repository.

## 12. After the main PR merged, and the rest of the wave

Status: design of 2026-12-25 against 730bbb1a. The user answered the questions of section 12.10 on 2026-12-26, all as recommended. WAR-4b, WAR-7S (server), and WAR-7W (web and docs) are built. WAR-6 is built on 2026-12-27.

### 12.1 What is true today (730bbb1a)

| Gap | Verdict | Proof |
|---|---|---|
| 1. A late submodule has no button | True | `latePrs` and `takesPr` take only `role === "added"` after the merge (`task-status.ts:122`, `:126`). The guard uses the same rule (`tasks.ts:382`), so the task ends as "Done. The PR merged." Only the Close confirm names the commits. |
| 2. The task ends while another PR is open | True | `syncParts` reads part states only (`gates.ts:103-109`), and a part follows only its main PR. This is also true for a submodule PR. |
| 3. The base of a late repository changes | Half true | New commits on the base are no problem: "Update from <base>" includes the repository before the merge. The dead end is another base branch. After the merge, the app says "Update from it first" (`pr.ts:453-458`) and refuses the update (`tasks.ts:2044-2053`). |
| 4. Commits of a late repository have no button | Half true | An added repository without a PR has its button since the first part of WAR-4. New commits for a PR that is already open have none (`task-status.ts:157`, `pr.ts:1146`). |

**A dead end beside gap 2.** The main PR merged, the PROJ/lib PR is open, and the task is open. The PR page refuses Fix and Judge, because the PR belongs to a task (`jobs.ts:3709`, `:3763`, `fix-routes.ts:642`). The Task view takes no comments for a merged part (`task-pr.ts:360-370`). A fix of gap 2 alone makes this dead end common.

**No new work starts on a merged part.** Messages, updates, and builds refuse it (`tasks.ts:2025-2053`, `loop.ts:3845`). So the commits of gaps 1 and 4 come from before the merge. The app does not see a commit that you make by hand later.

### 12.2 The rule

After the main PR merged, each other repository of the part goes on until its PR merges or is declined. Added repositories and submodules follow the same rule. The task ends after the last one. The merged main branch gets no push.

The app does not move the pin of a submodule after the main PR merged. It says so in plain words.

### 12.3 What the user sees

| Situation | Sentence | Main button |
|---|---|---|
| Commits, no PR | "The main PR merged. PROJ/lib has commits and no PR yet." (as today, now also for a submodule) | "Push and open the PR for PROJ/lib…" |
| PR open, commits not on the server | "The main PR merged. PROJ/lib has new commits that are not on the server yet." | "Push to <branch>" |
| PR open, nothing to send | "The main PR merged. Waiting for the PROJ/lib PR." | "Go to PROJ/lib #8" |
| All merged, PROJ/lib is added | "Done. All PRs merged." | "Close" |
| All merged, PROJ/lib is a submodule | "Done. All PRs merged. The app did not move the pin of lib in PROJ/app. Move it in a new PR when PROJ/app needs this change." | "Close" |
| The PROJ/lib PR was declined | "Done. The main PR merged. The PROJ/lib PR was declined." | "Close" |
| Another base branch (gap 3) | "The base branch of PROJ/lib is now main. The app cannot update <branch>, because the main PR merged. Run git rebase --onto <new base head> <newest commit of the old base in the branch> in the folder of PROJ/lib. [When git stops at a commit of main, run git rebase --skip.] [Make the edits of each merge commit again, and commit them.] Then push the branch, and open its PR in Bitbucket. Then close the task." | none new |

- The first two waits for a submodule add: "PROJ/app does not get this change by itself."
- The task list says "Waiting for review" while such a PR is open.
- Fix, Judge, and replies for the open PR move to its PR page when the main PR merged.

Gap 3 needs a deleted base branch, a late change, and a main merge before the update. That is too rare for a button.

### 12.4 States

One pure function `otherState(row)` in `task-status.ts` gives the state from the stored `task_pr` row. `latePrs`, `partWait`, the end guard, and both push routes read it. There is no new column and no migration.

States of another repository in a merged part: **none** (no commits), **late** (commits, no PR), **ahead** (PR open, commits not sent), **open**, **merged**, **declined**.

| From | Event | Condition | To | Effect |
|---|---|---|---|---|
| late | Push and open | the pre-flight refuses | late | 409 with the reason; nothing is pushed |
| late | Push and open | the push or the create fails | late | The row shows the error; the button stays |
| late | Push and open | the PR opens | open | - |
| ahead | Push to <branch> | refused or failed | ahead | The answer has the reason |
| ahead | Push to <branch> | ok | open | Fast-forward with the stored lease |
| ahead, open | sync: merged | - | merged | End check |
| ahead, open | sync: declined | - | declined | End check |
| declined | sync: open again | the task is open | ahead or open | The task waits again |
| declined | sync: open again | the task is done | unchanged | An ordinary PR of the user |
| none, open, merged, declined | any push click | - | unchanged | 409 |
| any | Close, Reopen | as today | unchanged | The state comes from the row again |

| Task state | Event | Condition | To |
|---|---|---|---|
| ready | ALL_MERGED | no open checklist row, and no repository in late, ahead, or open | done |
| ready | ALL_MERGED | else | ready |
| implementing | LAST_PR_OPEN | as today | ready |
| ready | CLOSE | as today | done |
| done | REOPEN | the user closed it | ready |

**The end check runs in each sync cycle.** It sends ALL_MERGED to each ready task whose parts all merged or were dropped. The guard decides. Today the check runs only for changed parts, so an app stop after the stored merge would lose the end.

### 12.5 After an app stop

| The app stops | After the restart |
|---|---|
| before the push | Nothing changed. The button is there. |
| after the push, before it is stored | The next click finds the commit on the server and stores the push (`beforePush`, `pr.ts:718-733`). |
| after the push, before the PR | The state is late, and the branch is on the server. The next click opens the PR. |
| after the PR, before it is stored | The next click finds that PR. It opens no second one. |
| after the stored merge, before the end | The next sync cycle ends the task. |
| while a request for a repository is open or "Add" works | The request is still open. Click "Add" again. |

### 12.6 The last step of WAR-4: a run on an open PR may ask

- `mayAskRepo` loses its two PR conditions (`loop.ts:1060-1061`).
- The answer route also takes a request in state ready (`waits`, `loop.ts:6004`).
- After Add, the message, comment, or build fix runs again. The new repository then gets the late PR button.
- The PR merged or was declined before the answer: "Add" gives 409. "Go on without it" clears the request and starts nothing. Section 4.1 has these rows already.
- Status: built on 2026-12-25.

Decisions of the build:
- The sentence of the 409 is "The PR merged, so Claude cannot work on this part. Click “Go on without it”." or "The PR was declined, so Claude cannot work on this part. Click “Go on without it”." The app checks the part before the reads and again in the transaction.
- The Task view and the list showed the request in a ready task already. Only a merged part with an open checklist and a declined part hid the form. `taskView` in `model.ts` now shows it there too.
- A merge that ends the task also ends the request. Then each answer gives "No repository request waits for your choice."
- A follow-up that asked keeps its changes. When the next run adds no change, the app still checks and commits the kept ones (`keptWork`, spec.md section 6.18.2). Before, they stayed in the worktree without a commit.

### 12.7 WAR-6: what was left

Status: built. This section found "each part has its own start commits" in `startOf`. The build found a gap in it and added a table (section 7, WAR-6). The two other changes:

- `mayAskRepo` loses `t.subtasks = 0`. A sub-task task has size small (`tasks.ts:3473`), so the size rule already fits.
- `startPart` fetches the newest base head of each added repository. The new part starts there. Parts that run keep their start commits.

A later part gets the PROJ/lib commits of an earlier part only after that PR merges. A part on top of such a part waits with the reason that exists today (`loop.ts:3582-3590`).

### 12.8 Work packages

| Package | Files | Size | Tier |
|---|---|---|---|
| WAR-7S, server | `shared/task-status.ts`; `tasks/{machine,tasks,gates,pr,task-pr}.ts`; `review/{jobs,fix-routes}.ts`; `inbox/queries.ts` | M, about 180 lines and 250 test lines | implementer |
| WAR-7W, web and docs | `web/tasks/model.ts`, `tasks-multi-part.md`, spec.md 6.16.8 and 6.24, CHANGELOG, `smoke-task.md` part AR, screenshots | S to M | implementer |
| WAR-4b | `loop.ts` | S, about 40 lines and 150 test lines | implementer |
| WAR-6 | `loop.ts` | M, about 80 lines and 200 test lines | implementer-high |

**WAR-7S**
- `lateRepo` becomes `otherOpen`. `pushNow` takes a merged part, but never its main row. It skips `matchBase` and `movedFirst`, and it checks only the leases of the rows that it pushes. The early ALL_MERGED in `linkSub` goes away.
- The Fix, Judge, and commit refusals hold only while the part takes comments (`PART_ENDED`).
- Tests: a table test of `otherState`; `row-waits`, `machine`, and `multi-pr` with a late submodule, new commits after the merge, and a merge or a decline of the other PR. One test stores the merge, skips the listener, and runs the next cycle. One test proves that the main branch gets no push. One test starts Fix from the PR page.
- Three tests pin the old behavior and must change: `row-waits.test.ts:479`, `multi-pr.test.ts:468`, and `multi-pr.test.ts:514`.
- Control: put `role === "added"` back. The submodule tests must fail.
- Risk: a push to the merged main branch. The rows of the push must exclude the main row on the server, not only in the view.
- Status: built on 2026-12-26.

Decisions of the build:
- `otherOpen` in `task-status.ts` says that another repository is late, ahead, or open. The guard, the Tasks row, and the Task view read it.
- Each push goes through `send` in `pr.ts`. It refuses the main row when the part is merged or the stored main PR is merged. So a merge while the app prepares the push also stops it.
- A changed base branch of a repository stops only a click that names this repository.
- `PrDetail.task` is null after the main PR ended (`commentPart` in `task-pr.ts`), because the PR page hides Fix while it names a task. The line of the task on the PR page stays.

**WAR-7W**
- Tests: `tasks-model.test.ts` has each sentence of 12.3, for one part and for sub-tasks. Run `names.test.ts`.
- Risk: the list and the Task view disagree. Both must read `partWait`.
- Status: built on 2026-12-26.

Decisions of the build:
- The sentence of another base branch (gap 3) stays the answer to the click on "Push and open the PR for PROJ/lib…". The page does not know it before the click, because a merged part sends no bases.
- The pin sentence shows only when the pin was not moved (`pointer` is not `merged_commit`). A nested submodule names its own parent.
- The detail line leads to the PR page for comments. The sentences of section 12.3 stay as they are.
- The row of a merged part in the list of parts shows the same sentence and the same button. The hint "All sub-tasks merged" waits for the last PR.
- Without a wait, the default focus takes the merged part whose other repositories go on.

**WAR-4b**
- Tests: `repo-ask.test.ts` asks from a message, a comment, and a build fix. It covers Add, refuse, merge, decline, Close, Reopen, and a restart.
- Risk: a run that starts again on a merged part keeps the task busy. Check the part state before `requeue`.

**WAR-6**
- Tests: two sub-task parts change PROJ/lib, and an update of one leaves the diff of the other. A part that starts after the PROJ/lib merge holds the merged commit. A failed fetch starts nothing.
- Risk: a wrong start commit gives a wrong diff. This is why the tier is higher.
- Status: built on 2026-12-27. Section 7, WAR-6 has the decisions and the transition table.

WAR-4b and WAR-6 change the same file, so they run one after the other.

### 12.9 Rejected

- **A follow-up part with the pin and both PRs.** State merged is final. A new part needs a plan slice, a build, checks, a review, and its own branch. Two PRs at once also pin a commit that is not merged, so a second pin move follows. This is a large package for a rare case.
- **A pin PR without a part.** One click after the PROJ/lib merge makes a new branch with one pin commit. It is smaller (M). It is the choice if question 1 gets the answer "button".
- **Update on a merged part.** The update always works on the main repository too.
- **Comments in the Task view after the merge.** Runs could change the merged main repository.
- **A checklist row for the pin.** It adds a click with nothing to choose.
- **Only a warning at the end.** Gaps 2 and 4 would stay.

### 12.10 Answers of the user (2026-12-26)

1. After a late submodule PR merged, is a sentence about the pin enough, or do you want a button that opens a pin PR? Answer: the sentence is enough. No button. Build it when the case occurs twice.
2. Does a declined PR of another repository keep the task open? Answer: no. The Done line names it. If the PR opens again, Fix works on its PR page.
3. After the main PR merged, where do you fix comments of the PROJ/lib PR? Answer: on its PR page, in your clone, as for each ordinary PR. The Task view only waits.

### 12.11 Overlap and limits

- Not part of this design: Close after a pointer move, the branch name check for submodules, and the pointer after an update.
- The pointer route refuses a merged, declined, or dropped part (`mainEnded` in `pr.ts`). It checks this before the commit and before the push.
- A commit by hand after the merge stays in the folder. The app does not see it.
