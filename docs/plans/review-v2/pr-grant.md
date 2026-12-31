# Open the finished PRs by one tick (TB-9)

Status: designed and approved on 2026-12-24. G0 (wording), G1 (same commit), G2 (server), and G3 (web) are built. The grant is on since 2026-12-28 (`PR_GRANT` in src/server/tasks/tasks.ts, user decision). The condition of the user: without the tick, nothing opens by itself. So the tick is off each time. Gate UPG (smoke-task.md part PG) is open. The user took the recommendation of each choice at the end: the text may go out unread, a PR waits for a decision that Claude made during the build, and the app invites the reviewers of the newest PR of the repository. Package G1 is also a fix for manual clicks. Two later decisions of the same day add guard G10 (no checks) and the head check after the line end repair. An independent review of G2 then added the guards G11 to G13 and the check before each push. A third review added guard G15 and the pointer check of section 3 "Pointers", which also covers your own click. A fourth review added guard G16 (commits that the app did not make) and AC-PRG50 to AC-PRG58. An attack test then found one more hole in G16 and three older faults, so AC-PRG59 to AC-PRG64 follow. AC-PRG65 and AC-PRG66 describe the switch. AC-PRG67 is the rule of the pointer click for files that are not committed. A sixth attack test found two holes: a push of a colleague between the push and the create, and grants from before the switch. AC-PRG68, AC-PRG69, and migration 078 close them. A seventh attack test found that a granted PR could show commits of other people, and that the app wrote into a PR of somebody else. It also found six faults of the normal click and of the page. AC-PRG74 to AC-PRG81 close them. The criteria are AC-PRG1 to AC-PRG81 in spec.md section 6.38. Sections 1 and 2 describe the documents before G0.

**Answer:** TB-9 can be built now, without TB-6 to TB-8W. You approved the exception on 2026-11-19, but BRIEF and CLAUDE.md still forbid it. One conflict was never put to you: the PR text would go out unread. Size: two small and two medium packages.

File names without a folder are in `src/server/tasks/`. The lines are those of commit 841e980d.

## 1. Dependencies

Nothing in TB-6 to TB-8W is needed. "After TB-8W" (`docs/plans/task-builder-v2.md:481`) is only an order.

| Package | What TB-9 needs from it |
|---|---|
| TB-6 | Nothing. `self_reviewed` and `PR_OPENED` exist (`machine.ts:119`). If TB-6 later replaces `blocked_json`, one guard changes. |
| TB-7W | Nothing. The plan form exists. |
| TB-8, TB-8W | Replaced by SP-1 to SP-3, which are built (`docs/plans/review-v2/tasks.md:574`). |

Two points of the old row are out of date:
- **"loop.ts, after REVIEWED, call the pr open path" cannot work.** The driver still runs there (`loop.ts:3931-3937`), and the opener refuses while it works (`pr.ts:448`, `routes.ts:187`).
- **`self_reviewed` alone is no proof.** A follow-up that you stop after its commit gives "The own review did not run" (`loop.ts:4317`), and the part keeps its state.

## 2. Hard rules

**Lines that need a change:**
- `CLAUDE.md:104`: "A push and a PR create or update go to Bitbucket only on the user's click."
- `BRIEF.md:183`: "`git push` and PR create or update go to Bitbucket only on a click."
- `BRIEF.md:53`: "Review v2 part 6 pushes only task branches, on a click (section 3.6)."
- `BRIEF.md:247`: "Approval binds the exact text and destination."
- The same promise is in `SECURITY.md:28`, `README.md:27` and `:40`, `docs/guide/tasks.md:3` and `:519`, `docs/guide/safety-and-privacy.md:44`, and `spec.md:3832`, `:1940`, `:4053`.

`CLAUDE.md:103` ("explicit user action") can stay, because the tick is one. BRIEF 3.5 has one conflicting line, `BRIEF.md:167`: it counts "the user's look at each PR before the push" as a safeguard. G0 changed it, and also `BRIEF.md:87`, `:100`, `:123`, `:248`, and `:298`.

**Is the approval recorded?**
- **Yes, for the exception.** See `task-builder-v2.md:409` (wording), `:438` (D1), and `:454` (your answer).
- **No, in BRIEF**, which wins over other files.
- **No, for the unread text.** The approved wording does not mention `BRIEF.md:247`, and open question 7 (`:533`) asks about the text and has no answer.

**Proposed wording:** "The plan approval can grant 'Open the PRs when they are ready'. The app then pushes and creates the first PRs of each part once, after the checks and the own review pass at that commit. It uses Claude's text, or the plan text. Every push keeps the lease rules. The grant covers no later push, PR update, move, reply, or merge. The user can end it at any time. Off by default."

## 3. Design

**Switch** (`PR_GRANT`, 2026-12-25, on since 2026-12-28)
- On: the plan screen shows the tick. A task without the tick is the same as before the switch.
- Off: the approval page shows no tick, because `TaskPlanDto.grant` is null. The approval refuses `autoOpen: true` and stores none.
- Off: `hasGrant` is false for a stored grant too. So the guards of grant.ts, the notices, and "Opening the PR" of the lists treat the task as a task without a grant.
- The page has no switch of its own. `TaskDto.settings.autoOpen` is absent, so the Task view shows no grant line.
- The tests set it with `ReviewJobsOptions.prGrant` or `setPrGrant`.
- A grant from before the switch does not count: migration 078 took `autoOpen` out of every task. No grant could be stored while the switch was off, so none came back on 2026-12-28.

**Storage**
- Use `autoOpen` in the task settings. It exists and nothing reads it (`src/shared/task.ts:872`), so no migration is needed.
- The approval always writes true or false.
- The tick is off at each plan approval. The user dropped D1's "last pick" on 2026-12-28, because a box that starts ticked is no consent. No code reads the value of another task.

**Trigger**
- A new `grant.ts` checks a task at each "changed" broadcast and at the first database open. It stores no state.
- Driver ends and text-run ends already broadcast (`loop.ts:4098`, `review/jobs.ts:3241`).

**Guards, all required**

| # | Guard | Source |
|---|---|---|
| G1 | Grant on, task `implementing`, no reason waits (this covers open questions) | `blocked_json` |
| G2 | The part wait is `open-pr`: no running step, no hold, no merged lower part, no failed row, no changed base pick | `src/shared/task-status.ts:138-148` |
| G3 | No driver works and no PR opens now | `routes.ts:187`, `pr.ts:397` |
| G4 | The part has no `push` or `pr` step yet: one automatic try per part | `task_step` |
| G5 | GO has no work left: the rows hold HEAD of each editable repository, setup current, checks green at this head, own review clean, and one own review for each changed submodule and added repository | `loop.ts:3490-3521` |
| G6 | No decision that Claude made during the build of this part is still `assumed` (choice 2) | `loop.ts:1994` |
| G7 | No step of this part asks for a newer base after the last update of this part | `task_step` |
| G8 | Every branch is new on the server (`pushed` is null), and every row has its own commits | `repos.ts:466` |
| G9 | No PR text run is still running | `pr-text.ts:155` |
| G10 | A check ran for each changed repository that the push covers. A spec part passes | The last gate row and the PR rows, see below |
| G11 | No build run moved a plan task of this part to the user's checklist | `task_external.plan_task` |
| G12 | An own review at the pushed commit of each row, complete, with each blocker and major point confirmed or refuted, without an open question, and without "Go on without these fixes" | `review_run`, `review_item` |
| G13 | No untracked, not ignored file that the last checks saw or that is on disk now, except those in the commit, of the app, and of the setup and check commands. No file of these commands that changed after them. No tracked file with a change that is not in a commit, except those that only these commands changed (AC-PRG266) | `StepDetail.made`, `StepDetail.newFiles` of the last gate row, `loop.leftFiles`, `git status`, the file `rl-made` in the git folder of the worktree |
| G14 | The newest request for this part (Tell Claude, a changed decision, "Fix these too", "Fix it anyway") was not stopped or failed, and it changed a file | `StepDetail.undone`, `task_step.state`, `StepDetail.instruct.result` |
| G15 | The PR of the part below is not declined, while its branch is the target of this part | `task_part.state` |
| G16 | Only the app changed the commits of each editable repository of the part since its start or the last "Start again" | `StepDetail.foreign` of the commit and update rows |
| G17 | No update of this part since the last "Start again" kept only one side of a conflict (AC-PRG282) | `StepDetail.aside` of the good update rows, `isVersionNote` in `shared/task.ts` |
| G18 | No skip of a check counts in this part, or in a part below it whose commits the branch holds (AC-PRG360, skip-check.md) | `partSkips` in `src/server/tasks/skips.ts` |

- **G8** keeps the grant away from "Continue on <branch>", where a push could update an open PR.
- **G10** decides per PR row (`prRows`), from stored rows only:
  - Main row: the last gate row (`loop.ts:992`) holds at least one command that ran. A task without a test command cannot exist, because the plan approval refuses it. So this case is a gate whose commands were all skipped.
  - Checks that were skipped are never green (`checks.ts:443`), so G5 stops them already. G10 is the second guard for them.
  - Submodule row: covered by the main row. The commands run in the work tree of the main repository (`checks.ts:430`), and the submodule sits inside it (`worktree.ts:776`). The app stores only the command, its exit code, and its output. So it cannot tell whether the command builds the submodule. The position in the tree is the rule.
  - Added row: never covered. Its work tree is `repos/<project>/<slug>`, beside the main one (`repos.ts:285`, `worktree.ts:721`). The dialog already says "No checks ran in this repository." for this role only (`OpenPrDialog.tsx:444`).
  - A row without a change does not count (`same`, `repos.ts:466`).
- **G12** also holds on each open question of such a review, because its check step can turn a blocker into a question. An item that is accepted, posted, or discarded does not hold.
- **G12** also holds on each blocker or major point that the check step could not settle: the verdict "unsure", or none. The app stores an unsure point as minor (`judge.ts` `capOf`), so the severities of the finder and of the check count too. A confirmed, refuted, or minor point does not hold here.
- **G12** is no part of GO. Another review at the same commit gives the same result, so GO would never end. An unchanged submodule keeps its review at its head, so it holds nothing.
- **G13** exists because the checks run in the work tree, and the push sends the commit. The commit leaves out a new file that Claude's Bash made (`implement.ts` `commitTask`). A file that is gone after the checks still holds, until new checks run without it.
- **G13 limits.** These changes never hold the PR, and the page does not name them:
  - A file that `.gitignore` names, although the checks can use it.
  - A change to a tracked file while a setup or check command runs. It looks like a change of the command (AC-PRG267).
  - A file in the folder of a submodule that the task has no access to. No git call of the app lists it.
  - A file that the user hid from git with `git update-index` (`--assume-unchanged` or `--skip-worktree`).
  - Work that is in a stash or on another local branch, while the folder is on its branch again.
  - A change after the last read of the check (AC-PRG265).
- **G13, tracked files** (AC-PRG266). "Run the checks again" commits the change of the user. A file that Claude wrote and that a check command changes again holds too. When the command gives a new content on each run, only your click opens the PR.
- **G13** also covers a file that a setup or check command made and that Claude changed after it. The commit leaves such a file out (fix-setup-checks.md section 4.2), so the app stores the content hash after the commands and compares it before the next ones.
- **G14** also holds after a pure question. The app cannot tell a question from a request that Claude did not do, because both end with "no change". Your click opens the PR.
- **G14** exists because a Stop puts back the old commit with its green checks. A newer request ends the hold, and your click opens the PR. A Stop that undoes a changed decision makes it an assumption again.
- **G16** closes a class: a hand commit, merge, amend, reset, or rebase, and a commit of a check command. The app learns of it in one place, `commitTask` (implement.ts). Before each commit row, it compares the tip of each editable repository with the commit that the rows hold. `StepDetail.foreign` of that row names each repository with another tip, so the hold survives a restart. An update writes the rows itself. So its row stores the same list before its git work, right before it changes each repository, and after the last one (AC-PRG59).
- **G16, own commits.** The app stores each commit that it made in `StepDetail.ownCommits` of the newest ended row until a commit row holds it. So a lock or an app end between the commit and its row gives no hold.
- **G16 limits.** The app does not see a commit in a read-only submodule (the pointer check covers it, and a backup ref keeps it), a commit of the user in the moment between the last read of HEAD and a git command of an update, or a hand commit that somebody took back before the next checks. A row that was lost without an own-commit note counts as a foreign commit. A commit in a Claude run never gets here: the check after the run takes it back (AC-PRG56).
- **G17** exists because green checks and a clean own review let such a PR open without a click. It also holds for the notes about a file that one side deleted (delete-conflicts.md, AC-PRG275, AC-PRG276, AC-PRG278). The note names the path from the main repository, so it covers a submodule, an added repository, and a spec part. The Undo takes the note out of the row. A later request, a later update, new checks, or a restart of the app does not end the hold, because the app cannot tell whether the lost side came back.
- **The checks of the grant only read** (AC-PRG54). `dueWork` and `leftFiles` open the worktrees with `look`. The check calls `dueWork` last, because it compares HEAD (AC-PRG265). A folder that is gone or not on its branch holds the part.
- **A base that only moved does not stop the grant.** This follows `task-builder-v2.md:319`. Conflicts then show on the PR.

**Opening**
- Use `openRows` for every part. It has the pre-flight, submodule-first order, leases, and PR links (`pr.ts:580-709`).
- After the pre-flight, compare the task version again, so a Stop or a revoke in that time pushes nothing.
- The line end repair of `openRows` runs after the pre-flight and can commit (`pr.ts:658`). Under the grant, compare the head of each row before and after it. Also compare the main head with the head of the last gate row. On a difference, push nothing and write a failed push step with the reason. The repair commit stays in the work tree. A normal click does not compare.

- Before each push and each create, look again for a Stop and for a head that is not the checked one. On either, send nothing more and write a failed push step with the reason. A revoke lets the opening finish.
- Right before each create, read the branch on the server (`pr.ts` `notAtPushed`). Bitbucket makes the PR from the branch, so a push of somebody else would go into it unseen. When the branch is not at the pushed commit, or the read fails, send nothing more and fail the row with the reason (AC-PRG68).
- Before the first push, fetch the target branch of each row (`pr.ts` `offTarget`). The target must hold the start commit of the row, else the PR shows commits that no check saw. Examples: a submodule pinned at a commit of another branch, a lower branch that somebody force-pushed, and a target that somebody reset. Look again before each create. A correct part always passes: the build, "Continue on", an update, "Push and move", and the pointer click each take the start commit from the target branch, and a normal target only moves ahead (AC-PRG74).
- When the create finds an open PR that the app did not create, link it and write nothing into it (AC-PRG75). A PR that is open before the first push stops the grant, and the click links it (AC-PRG259).
- After each create, also with your click, compare the source commit of the answer with the pushed commit. A push can still come between the read and the create. The part then shows one line, and the PR stays as it is (AC-PRG69).
- Your click opens no PR on a branch that somebody else moved. Get their commits first (spec.md AC-PRG250). "Push and move" opens no new PR there either (AC-PRG256).
- The notice of an opening counts only the PRs that the app opened (AC-PRG254).
- Your click takes the lease from the server in two cases: the new commit holds the commit on the server, or somebody deleted the branch before its PR opened (AC-PRG76, AC-PRG77). Both pushes overwrite nothing. A click checks only its own repositories (AC-PRG79).
- Your click makes a deleted branch new again only when no PR of somebody else came from it (AC-PRG82).
- When the server is at an earlier push of the app, your click pushes again and the Task view says so (AC-PRG83, AC-PRG84). The grant never does this, because somebody can have taken the commit back.
- No second PR opens for a commit whose PR ended while the branch stays (AC-PRG119). The app takes a PR that merged exactly the pushed commit. When the app cannot read the PRs, the grant waits. This read is the last one before the create.
- No PR opens beside an open PR of the branch into another target (AC-PRG126).
- A push without an answer is read on the server (AC-PRG118).

**Pointers.** Two rules keep each submodule pointer on the server. Both also hold for your own click.
- The rows follow git. A commit in an editable repository can exist without its row: a lock stopped the main commit, or you committed by hand. GO then has work. The next checks record that commit, and the own review reads it, like a commit of a run.
- Before the first push of a list, the app reads each submodule pointer that the commits bring (`pr.ts` `strayPointer`). The pointer must be the head that goes out in the same list, a commit that the app pushed, the start or merged commit of the row, or a commit on a branch or tag of that server. If not, no repository gets a push. The check runs in `openRows`, the one-PR route, "Push to <branch>" with "Push and post", the move of the PR target, and the pointer move after a merge.
- A submodule that the task does not know, or one of another server, is not checked. The app has no address to ask.

**Sentences of `TaskPartDto.grantHold`.** Every hold leaves the user's own click as it is.

| Hold | Sentence |
|---|---|
| G14, stopped | You stopped a request for this part. Send it again, or open the PR. |
| G14, failed | A request for this part did not finish. Send it again, or open the PR. |
| G14, no change | Claude changed no file for your last request. Look at the answer, or open the PR. |
| G15 | The PR of the part below this one was declined. Look at that part first, or open the PR. |
| G4, the opening ended between two steps | The opening stopped before the end. PR open: <repos>. Branch pushed, no PR: <repos>. Not pushed: <repos>. Open the PR to go on. |
| G4, the app ended during a push or a create | The same, with "Push not confirmed: <repos>." or "Branch pushed, PR not confirmed: <repos>." |
| G5, a task without a check command | The sentences of G5 below name "Run setup again" in More. Without any command, they name "Commands of this task" first (AC-PRG257). |
| G5, setup | The setup is not up to date. Click Run the checks again in More, or open the PR. |
| G5, checks, or a commit that the rows do not hold | The checks are not up to date with the newest commit and commands. Click Run the checks again in More, or open the PR. |
| G5, a folder that is not on its branch | The folder of <repo> is not on the branch <branch>. End your work there, then click Run the checks again in More, or open the PR. For a spec part: End your work there, then open the PR. |
| G16 | Something other than the app changed the commits of <repo>. Look at them, then open the PR. |
| After G5, commits only in a backup ref (AC-PRG258) | The folder of <repo> was not on its branch, and its commits are at <ref> now. To keep them, run git -C "<folder>" merge <ref>. After that, click Run the checks again in More. To go on without them, open the PR. |
| G5, own review | The own review of the newest commit did not end. Click Run the checks again in More to start it, or open the PR. After a Stop of the review, it says "was stopped". |
| G8, pushed | A branch of this part is on the server already. Look at the change, then open the PR. |
| G8, no own commit | A repository of this part has no change to push. Look at the change, then open the PR. |
| `openRows` refused without a step | The app did not open the PR. <sentence of the refusal> |
| The check of the grant failed | The app could not check this part. Look at the change, then open the PR. |
| G6 | Claude made a decision during the build. Look at it, then open the PR. With several: Claude made <n> decisions during the build. Look at them, then open the PR. |
| G7 | Claude asked for a newer base. Update from the base branch, or open the PR. The page shows another text when the base has no new commits: Claude asked for a newer base, but the base has no new commits. Look at the change, then open the PR. |
| G10 | No checks ran in <repo>. Look at the change, then open the PR. |
| G11 | Claude moved a plan task to your checklist. Look at it, then open the PR. |
| G12, no review at the commit | No own review covers the newest commit. Look at the change, then open the PR. |
| G12, the review failed | The own review of <repo> failed. <error> Look at the change, then open the PR. |
| G12, incomplete | The own review of this part is not complete. <causes: MCP server <name>: <status>. Its check did not finish. <error>> Look at the change, then open the PR. |
| G12, unsettled blocker | The own review has a possible blocker that it could not confirm. Look at it, or open the PR. |
| G12, unsettled major point | The own review has a possible problem that it could not confirm. Look at it, or open the PR. |
| G12, open question | The own review has an open question. Answer it in Tell Claude, or open the PR. |
| G12, without fixes | You went on without fixes for some review points. Look at them, then open the PR. |
| G13, one file | The checks used a new file that is not in the commit: <file>. The PR will not have it. If it belongs to the change, tell Claude to add it. If not, open the PR. |
| G13, more files | The checks used new files that are not in the commit: <files>. The PR will not have them. If they belong to the change, tell Claude to add them. If not, open the PR. |
| G13, one tracked file (AC-PRG266) | The change in <file> is not in the commit. The PR will not have it. If it belongs to the PR, click Run the checks again in More. If not, open the PR. |
| G13, more tracked files | The changes in <files> are not in the commit. The PR will not have them. If they belong to the PR, click Run the checks again in More. If not, open the PR. |
| G13, one file of the setup or check commands that changed after them, and git tracks it (AC-PRG47) | The change in <file> is not in the commit. The PR will not have it. If it belongs to the PR, tell Claude to add it. If not, open the PR. |
| G13, new files and tracked files (AC-PRG268) | The checks used a new file that is not in the commit: <file>. The change in <file> is not in the commit. The PR will not have them. If they belong to the PR, tell Claude to add them. If not, open the PR. |
| G13, spec part at another commit (AC-PRG264) | The folder of <repo> is not at the last commit of the app. The spec PR will have only that commit. To go on, open the PR. |
| G13, spec part with changes (AC-PRG264) | The folder of <repo> has changes that are not in a commit. The spec PR will not have them. To go on without them, open the PR. |
| G4, the reason of the failed opening is old, and no other guard holds (AC-PRG261) | The app tries to open a PR by itself only once. Open the PR to go on. |
| The line end repair | The app changed line endings after the checks. Look at the change, then open the PR. |
| Stop during the opening | You stopped or changed the task while the app opened its PRs. Look at the PRs, then open the rest. |

A refused pre-flight fails the row of the repository that it names (AC-PRG263). A later good update or move ends the reason, and the next guard then holds the part (AC-PRG261). These reasons are the error of the row, so `grantHold` is empty and the page puts "The app could not open this PR:" before them:
- The branch <branch> of <repo> is not at the commit that the app pushed. Look at the branch, then open the PR.
- Someone else pushed to <branch> of <repo>. The status of the task says what to do. (The app then runs the base check, and the status offers "Get their commits", AC-PRG255.)
- The app could not read the branch <branch> of <repo> on the server. Open the PR to go on.
- PR #<n> of <repo> from the branch <branch> is open already. Look at it, then open the PR. The app then uses PR #<n> and opens no second one. (AC-PRG259)
- <base> no longer exists in <repo>. Open the PR to pick another base branch. (AC-PRG260)
- The change in <repo> starts from a commit that the branch <base> on the server does not have. The PR would show commits that are not part of the change. Look at the branch, then open the PR.
- The PR goes into the branch <base> of <repo>, but the server does not have that branch. Bring the branch back, then try again.

Two waits have no sentence here, because the page shows another reason. A failed push or create has the error of its row. A part that waits for something else (G2) has that wait.

**Transitions** (derived states; the part machine does not change)

| From | Event | Guard | To | Action |
|---|---|---|---|---|
| off | Approval with the tick | approval accepted | armed | Store `autoOpen` |
| armed | Any task change | G1 to G8, and G10 to G16 | text | Start the missing text runs |
| armed | Any task change | one of G1 to G3 fails | armed | Nothing. The page shows the work or the wait |
| armed | Any task change | one of G4 to G8 or G10 to G16 fails | armed | Nothing. The normal button and notice show, with the sentence of the hold |
| text | Runs done, failed, or refused | G1 to G17 | opening | `openRows` with Claude's text, else the plan text |
| text | New commit, Stop, or reason | - | armed | Nothing is pushed |
| opening | Version changed after the pre-flight | - | armed | Nothing is pushed; check again |
| opening | Pre-flight refuses | - | yours | Write a failed push step with the sentence |
| opening | The line end repair changed a head | - | yours | Nothing is pushed. Write a failed push step with the reason |
| opening | A Stop, or another head, before the next push or create | - | yours | Nothing more is sent. Write a failed push step with the reason |
| opening | The branch is not at the pushed commit right before a create, or the read fails | - | yours | Nothing more is sent. Write a failed push step on the row |
| opening | The target branch does not hold the start commit, is not on the server, or the read fails | - | yours | Nothing more is sent. Write a failed push step on the row |
| opening | The create finds a PR that the app did not create | - | opening | Link it, write nothing into it, and go on |
| opening | Push or create refused | - | yours | The existing failed step |
| opening | The new PR is not at the pushed commit | - | opening | Store the line of the row, and go on |
| opening | Main PR created | - | open | Existing `PR_OPENED`, plus a notice |
| opening | App restart | - | yours | The existing "Continue" reason |
| yours | Your click | existing checks | open | Existing path |
| any | Revoke | - | off | A running opening finishes its rows |

**Refusals.** The app never tries twice. The Task view shows "The app could not open this PR: <sentence>" with the normal button. The sentence is already in the PR row (`repos.ts:484`, `:502`).

**Restart**

| The app stops | Today |
|---|---|
| Before the push | Nothing was sent. With no step row yet, the grant checks again |
| After the push is recorded | Your click pushes nothing new and creates the PR |
| After the create | The app finds the open PR and uses it (`src/server/bitbucket/provider.ts:447-454`) |
| After Bitbucket took the push, before the app recorded it | Your click finds the branch at the commit of the part, records the push, and creates the PR (G1) |

Before G1, the last row was a dead end, also for manual clicks: "already exists on the server". The app now accepts a remote branch that is exactly at our commit, also at a later push. It refuses another commit, the target branch, and a branch with a PR that the app tracks but did not create. Git reports that ref as up to date before it checks the lease (upstream `remote.c`, `set_ref_status_for_push`).

**Revoke.** A Task view button "Stop opening PRs by itself" sets `autoOpen` to false. Turning it on again later is left out, because D1 covers only the approval.

**Several repositories and stacks**
- A changed added repository keeps the whole part for your click (G10).
- One try opens all rows of the part. If some fail, "Try again" stays yours.
- Upper parts still wait for the review of the lower PR (`schedule.ts:40`).
- The spec PR is included. Your two-click answer of 2026-12-11 was to a question that left this open (`spec-pr-path.md:499`, `:543`).

## 4. Never covered

- Later pushes, late repositories (`late-pr`), and "Try again".
- A part with a changed repository for which no check ran, and a commit that the opening itself made.
- PR text or target changes, and "Push and move". One exception: the links between PRs that the same opening just created (`pr.ts:764`).
- "Point at the merged commit", replies, Jira moves, approvals, declines, and merges.
- Force pushes. `push.ts:99` refuses them in every path.

## 5. Work packages

They run in this order, because G1 and G2 share `pr.ts`.

| WP | Size, tier | Files and functions | Main risk |
|---|---|---|---|
| G0 Wording (built) | S, implementer | BRIEF, CLAUDE.md, `spec.md` section 6.38 (new criteria replace AC-TB23), `task-builder-v2.md`, `tasks.md`, smoke part PG | Starts only after your answers |
| G1 Same commit (built) | S, implementer | `preflight.ts` `preflight`; its callers in `pr.ts` | A weaker branch check |
| G2 Server (built) | M, implementer-high | new `grant.ts`; `tasks.ts` `approve`; `loop.ts` (export the GO check); `pr.ts` `openRows`; `notify.ts` `noteTaskWaits`; `src/server/live.ts` (listener); `routes.ts` (wiring, revoke); `src/shared/dto.ts` | A push while a guard should hold |
| G3 Web (built) | M, implementer | `PlanTab.tsx`, `plan-form.ts`, `TaskView.tsx`, `model.ts`, `data.ts`, e2e, screenshots, and the user documents of section 6 | A tick that is easy to miss |

**Notices (G2).** Today "Part 1 is ready for its PR" would fire while the app still prepares the PR (`notify.ts:138`). The grant sends it only when it hands the part back. The "PR opened" notice reuses the kind `part_ready` with its own ref prefix, so the table needs no rebuild. A refused or failed opening has one notice in the same way: "The app could not open a PR of part k of n." It takes the place of the ready notice and of the notice "a PR did not open" for that head.

**What G2 gives to G3**
- `POST /api/tasks/:id/plan` takes `autoOpen`. Absent means off. "Add to plan" keeps the grant, and only `false` ends it there.
- `TaskPlanDto.grant`: null while the switch is off. `reviewers` holds the logins per repository.
- `TaskDto.settings.autoOpen`: the grant is on.
- `TaskPartDto.grantHold`: the ready sentences that say why the app waits for the click (section 3). Absent: show nothing.
- `TaskPartDto.grantProblems`: the titles of the blocker and major points that the check step could not settle. With open questions too, `grantHold` names the problem, and both lists are there.
- `TaskPartDto.grantQuestions`: the texts of the open questions of the own review. Both lists are absent for each other hold. No route answers a question of an own review. The user answers with Tell Claude, and the new commit gets a new review.
- `TaskPrDto.noReview`: the own review of this commit failed two times, and the build went on without a complete one. It shows without the grant too: in the row or box of the PR, and in each confirm that pushes.
- `progress.waits[].auto` of `TaskDto` and `TaskRowDto`: the app still opens the PRs of this part by itself. `rowStatus` already leaves such a wait out and says "Opening the PR".
- `DELETE /api/tasks/:id/auto-open` with the task version is "Stop opening PRs by itself".
- A refused opening is a failed row of `TaskDto.prs` with its sentence in `error`. Its sentence has no "Needs you: ". For the line end repair and a Stop, `error` of the main row and `grantHold` hold the same sentence, so show it once.

| Test | Control mutation that must turn it red |
|---|---|
| Without the tick, nothing is pushed | Ignore `autoOpen` |
| Each guard alone stops the opening | Remove that guard |
| Follow-up stopped after its commit: no PR | Replace G5 with the state check |
| Refused create: one POST, then the button | Remove G4 |
| Revoke or Stop during the pre-flight: no push | Remove the version check |
| Remote at our commit opens; at another commit refuses | Accept any commit |
| Two repositories: submodule first, one PR each | Reverse the order |
| Push arguments have the lease and no `+` | Add `+` |
| One repository through `openRows` equals the dialog result | Drop the text |
| A changed added repository, or a gate whose commands were all skipped: no push, the reason shows, and no step row | Remove G10 |
| A changed submodule with green checks of the main repository: the PRs open | Treat a submodule row as not covered |
| The line end repair makes a commit during the opening: no push in any repository, one failed push step, no second try. A click then pushes | Remove the head check after the repair |
| A new file of Claude's Bash is not in the commit: no push, also after a restart. A click then pushes | Remove G13 |
| The check step of the own review gave no verdict: no push and no new review | Remove the check of the unsettled points and the run status check of G12 |
| "Go on without these fixes": no push | Remove the `skipFix` check of G12 |
| A clean update from the base: no push | Remove the head check of G12 |
| The own review of a submodule failed: Continue runs it again. A reviewed submodule gets no second one | Remove the submodule check of `reviewDue` |
| A Stop between two pushes, also with a Continue: no push and no create more | Remove the check before each push and create |
| A plan task on the checklist: no push | Remove G11 |
| Change on a decision, then Stop: the decision is an assumption again, and no push. A newer request ends the hold | Remove G14, then remove the revert |
| Tell Claude during the preparation, then Stop: no push | Remove G14 |
| The file of Claude's Bash is gone after the checks: no push until new checks run | Read only the disk |
| A blocker that became a question: no push, and its text shows | Remove the question check of G12 |
| A blocker with the verdict "unsure": no push, and its title shows. Refuted, minor, and discarded points do not hold | Remove each condition of the unsettled points of G12 |
| A Stop during the own review after the commit: the sentence names the click, and the click opens the PR | Give no sentence for G5 |
| An app end between two pushes: the sentence names each repository | Give no sentence for G4 |
| Two failed own reviews at one commit: Continue goes on, and the grant holds. A cancelled one does not count | Count one failure, then count cancelled ones, then never give up |
| While the app prepares the PR, the row is no "Needs you". After a hold it is | Make `opensItself` always false, then ignore the hold |
| A refused opening: one notice | Remove the rule for "a PR did not open" |
| A lock after the commit of a submodule, or a hand commit there: the row, the own review, and the push follow HEAD | Remove the check of the rows in `gateDone`, then in `commitTask` |
| A lost row: your click and a later push send nothing in any repository. "Run the checks again" repairs it | Remove the call of `strayPointer` in `runRows`, then in `pushChanged` |
| A pointer to a commit on the server of a read-only submodule opens the PRs | Let `onServer` always answer no |
| A command-made file that Claude changed: no push, also after new checks | Remove `rewrittenFiles` from `leftFiles` |
| A request without a change, and a declined lower PR: no push | Remove that guard |
| A newer base for one part, then the update of another part: no push | Match the task again |
| Start again with a moved read-only submodule: it is at its locked commit | Remove its reset |
| A push that comes during Start again: each repository keeps its commits | Remove the way back |
| A hand commit, amend, reset, merge, and rebase: no push, also after a restart. The click opens the PRs | Remove G16 |
| A hand commit during the checks: a second run judges it | Write the new head into the gate row |
| A hand merge moves a submodule pointer: the part waits, and the pointer stays | Remove `pointerBack` |
| A hand commit, then "Point … at the merged commit": nothing moves | Remove the check of `unrecorded` in `commitGitlink` |
| An app end at each step of Start again: the commits come back | Write no guard row |
| A paused rebase and a detached checkout: the grant check changes nothing | Open the worktrees without `look` |
| A submodule at a commit of its base branch: no push and no PR for it, and the main PR opens | Keep its row |
| A hand commit during a Claude run: a backup ref keeps it | Write no backup ref |
| A refused Start again names the patch | Leave the patch out |
| A hand commit while an update reads the server: the update row names the repository, and an abort keeps the commit | Remove the second read of HEAD, then the new abort head |
| A hand commit in a submodule that the update moves: a backup ref keeps it, and a note names it | Leave `keep` out of `followGitlinks` |
| A hand commit in a read-only submodule, then Update or Tell Claude: the same. A normal reset writes no ref | Leave `keepLocked` out, then keep each head |
| A hand pointer in the parent, then Update: it stops, and the pointer stays | Remove `pointerBack` from `driveUpdate` |
| An app end after the commit of a plan change: one commit and no hold. A hand commit with the same file is not the commit of the app | Remove the second proof of `committedChange`, then its message check |
| A pointer click with files that are not committed: they stay, and only a staged file, a changed submodule file, or a collision stops it | Clean the submodule, then leave each refusal out |
| The switch is off: no tick, 400 for a tick, and a stored grant opens nothing | Ignore the switch in `grantOn` |
| The switch is on, and the plan has no tick or is older than the switch: no push and no PR, also after a restart, a base check, and a later part | Ignore the missing tick at the approval, then count an absent `autoOpen` as a grant |
| The tick is off each time | Bring the remembered choice back |
| A push of a colleague before a create: no PR of it, then your click opens it | Remove `notAtPushed` |
| A push of a colleague during a create, with the grant and with your click: one line, and the PR stays | Remove `otherHead` |
| An app end after the server took a push: "Push not confirmed" | Read no cut step |
| A stored grant of an older version is gone, and each other setting stays | Leave migration 078 out |
| A start commit that is not on the target, a target that the app cannot read, and a lower branch that is gone or rewritten: no push | Leave `offTarget` out |
| A target that only moved ahead, and a part after a squash merge, an update, and a move: the PR opens | Compare the start commit with the head of the target |
| A PR of somebody else: no write under the grant | Leave `theirs` out |
| A commit of a colleague that you took in: the push goes on with the read lease. A commit that you did not take in: 409 | Leave the merge base check out |
| A deleted branch: the click pushes it again with an empty lease | Keep the old lease |
| A click for one repository while the branch of another one is taken | Give the pre-flight all rows |

**Other risks**
- If the app opens the PR while you edit its text in the dialog, the PR gets the text of Claude (`pr.ts:600`). The task page then shows your text with copy buttons until you discard it (AC-PRG290).
- Small review points leave the "Fix these too" list when the PR opens (`tasks.ts:1114`).
- The checks of the main repository can pass without a build of a changed submodule. The app cannot see that, and G10 counts the submodule as covered.

## Your choices

1. **May a PR go out with a text that you did not read?** Recommended: yes, and change `BRIEF.md:247` to say so. Without this, the feature saves no click.
2. **Should a PR wait when Claude made its own decision during the build?** Recommended: yes. You never saw that decision. Decisions from the plan do not count, because you approved them.
3. **May the app invite reviewers by itself?** Recommended: yes, the reviewers of your newest PR in that repository, as the dialog fills in today (`tasks.ts:1143`). The names show beside the tick, but the list is read again at the opening.

**Decided later on 2026-12-24:** a part waits when no check ran for a changed repository of the push (G10). An opening never pushes a commit that it made itself after the checks.

**Unverified:** how often Claude makes such decisions, so how often choice 2 holds a PR; the same-commit push on the installed git and a real Bitbucket; `openRows` with one repository, for which I found no test.

## 6. Texts for G3

G3 put these texts into the files together with the code. "Old" is the sentence before G3. "New" replaced it. The files have the new sentences since the switch went on (2026-12-28). The section of tasks.md there is newer than the text below: it also names files without a commit and the work that the app does not notice. `git show 6553045c:docs/guide/tasks.md` shows the small sentences that point to the new section.

**SECURITY.md, line 28**
- Old: "PR Review Inbox pushes only on your click."
- New: "PR Review Inbox pushes only on your click, with one exception. You can tick "Open the PRs when they are ready" when you approve the plan of a Jira task. The app then pushes and opens the first pull requests of each part by itself, once. A pull request can then go out with a text that you did not read."

**README.md, line 27**
- Old: "The pull request opens only when you click."
- New: "The pull request opens when you click, or by itself when you ticked that at the plan approval."

**README.md, line 40**
- Old: "Only Build a Jira task changes code or pushes, and only the task branch, on your click."
- New: "Only Build a Jira task changes code or pushes. It pushes only the task branch, on your click or for the first pull requests that you allowed at the plan approval."

**docs/guide/tasks.md, line 3**
- Old: "The pull request opens only when you click."
- New: "The pull request opens when you click, or by itself when you [allowed that at the plan approval](#let-the-app-open-the-pull-requests)."

**docs/guide/tasks.md, "Tell Claude", line 410**
- Old: "Pushes and other git actions stay buttons."
- New: "Your text never starts a push or another git action."

**docs/guide/tasks.md, line 519**
- Old: "the app pushes only on your click."
- New: "the app pushes only on your click, or once per part when you ticked "Open the PRs when they are ready"."

**docs/guide/tasks.md, a new section after the pictures of "Open the pull request"**

```markdown
### Let the app open the pull requests

Tick "Open the PRs when they are ready" when you approve the plan. The app then pushes each part and opens its first pull requests without a click. The tick is off each time.

- The app waits until your commands pass and its own review of the last commit is clean. The pull request of a plan has no such checks.
- The pull request gets the title and the description that Claude wrote, or the plan text when Claude could not write them. **It can go out with a text that you did not read.**
- The app invites the reviewers of your newest pull request in that repository. Their names show beside the tick. The app reads the list again when it opens the pull request.
- The app tries once per part. If the pull request does not open, the Task view says "The app could not open this PR: <reason>" and shows the normal button.
- In a task with several parts, an upper part still waits for the review of the part below it.

While the app works on the pull request, the Tasks list says "Opening the PR", and you do nothing. Sometimes the app leaves the pull request to you. The list then says "Needs you: push and open the PR", and the Task view shows the reason and the normal button "Push and open the PR…". The app waits for your click in these cases:

- Claude made its own decision during the build of the part. Look at "Decisions Claude made". Then click the button, or click Change.
- Claude asked for a newer base branch, and you did not update yet. When the base has no new commits, look at the change and open the pull request.
- You stopped the last request for the part, or it failed. Send it again, or open the pull request.
- Claude changed no file for your last request, for example because it was a question. Look at the answer, then open the pull request.
- The pull request of the part below was declined.
- Claude moved a planned step to your checklist.
- You changed the commits in the folder of the part, for example with a commit, a merge, or a rebase by hand. A check command that commits counts too. Look at these commits, then open the pull request.
- The folder of the part is not on its branch, for example during a rebase by hand. End that work first.
- The app's own review did not finish.
- The own review has an open question, or a possible blocker or major problem that it could not confirm. The Task view lists these problems and questions under the reason. "Show the points of the own review" goes to the full points. Answer a question in "Tell Claude".
- The setup, the checks, or the own review are not up to date. Click "Run the checks again" in More.
- You clicked "Go on without these fixes".
- No own review covers the last commit, for example after an update from the base branch.
- The checks used a new file that is not in the commit. The pull request will not have it. The Task view names the file and shows its folder with a copy button. If the file belongs to the change, tell Claude to add it. The same holds for a file that your setup or check commands made and that Claude changed after them.
- No checks ran in a changed repository. This is always so for a repository that you added to the task. The checks of the main repository also count for its submodules.
- The app corrected line endings after the checks.
- You stopped or changed the task while the app opened its pull requests.
- Somebody else pushed to the branch before the app opened the pull request, or the app could not read the branch. Look at the branch, then open the pull request.
- The part goes on with a branch that was already on the server.

In a task with several parts, the other parts still open by themselves. The line beside "Stop opening PRs by itself" names a part that waits for your click. While the task is stopped or needs you, only the button shows. While the app works on another part, your click must wait for the end of that work.

To end this, click "Stop opening PRs by itself" on the Task view. Each later part then waits for your click.

The tick covers only the first push and the first pull requests of each part. New commits, changes of a pull request, replies, Jira moves, and merges always wait for you.
```

**docs/guide/tasks-multi-part.md, line 31**
- Old: ""Open the spec PR…" pushes it and opens its pull request into the target branch."
- New: ""Open the spec PR…" pushes it and opens its pull request into the target branch. With "Open the PRs when they are ready", the app does this by itself."

**docs/guide/tasks-multi-part.md, line 175**
- Old: "Nothing goes to the server until you push."
- New: "Nothing goes to the server until you push, also with "Open the PRs when they are ready": no checks run in an added repository."

**docs/guide/safety-and-privacy.md, line 22**
- Old: "Nothing goes to Bitbucket until you click."
- New: "Nothing goes to Bitbucket until you click. One tick at a plan approval can cover the first pull requests of a Jira task (see [Build a Jira task](#build-a-jira-task))."

**docs/guide/safety-and-privacy.md, line 40**
- Old: "and every git action stays a button."
- New: "and your text never starts a git action."

**docs/guide/safety-and-privacy.md, line 44**
- Old: "Nothing goes to Bitbucket before "Push and open PR" or "Push and open 2 PRs"."
- New: "Nothing goes to Bitbucket before "Push and open PR" or "Push and open 2 PRs", unless you ticked "Open the PRs when they are ready" at the plan approval. The app then opens the first pull requests of each part by itself, once. You may not have read their text. "Stop opening PRs by itself" ends this."

**CHANGELOG.md, "Unreleased"**
- New: "Build a Jira task: tick "Open the PRs when they are ready" when you approve the plan. The tick is off each time. The app then pushes each part and opens its first pull requests by itself, after the checks and its own review pass. The text can go out unread. Sometimes a pull request still waits for your click, and the task then says why. "Stop opening PRs by itself" ends it."

**Texts in the app**
- Beside the tick, with the reviewers: "Sometimes a PR still waits for your click. The task then says why. The button "Stop opening PRs by itself" on the task page turns the tick off."
- Task view and part row, while a part waits: the sentence of `grantHold` (section 3), without other words before it. This includes the line end repair and the Stop.
- Task view and part row, after another refused opening: "The app could not open this PR: <error of the row>"
- The form "Add a repository" keeps "Nothing goes to the server until you push." It stays true, because G10 keeps such a part for the click.
