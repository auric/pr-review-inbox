# Large and multi-part tasks

This page covers tasks with more than one pull request: medium and large plans, Jira sub-tasks, and several repositories. Read [Build a Jira task](tasks.md) first.

## Medium and large plans

The app builds small, medium, and large tasks.

- Small and medium give one pull request with the code in each changed repository.
- A small pull request lists the tasks of its card below the dialog text.
- A medium pull request links the brief.
- A large plan can change several repositories. Each part then has one pull request in each repository that it changes. The next part waits until those changes merged, and then starts by itself. For a submodule, first click "Point <repository> at the merged commit" in the part below. When one of these pull requests was declined, open it again. Or tell Claude to take its change back, and push the part.

A medium or large plan shows "Plan review" under its size, with two choices.

### I approve the plan myself

"I approve the plan myself. Colleagues review only the code PRs." builds a large plan as stacked part pull requests, one after another.

- Part 1 starts from the target branch.
- Each later part builds on the branch of the part before it. Its pull request targets that branch.
- A part waits for the approvals of the part below it. "Start now" overrides the wait. A failed or running build of the part below does not hold the part.
- Each part gets the task card of its own part of the plan. Its pull request lists the tasks of that card.
- The Task view lists the parts, such as "ABC-10 (2 of 3)", under "Parts: 3, one PR each".

### Colleagues review the plan first

"Colleagues review the plan first, in a spec PR." first commits the plan files on the branch `<prefix><KEY>-spec`.

1. The Task view lists it as "ABC-10 (plan)" above the code parts.
2. "Open the spec PR…" pushes it and opens its pull request into the target branch. With "Open the PRs when they are ready", the app does this by itself.
3. Colleagues comment on the plan there. "Tell Claude" or the PR comments change only the plan files.
4. The approvals that the repository needs start code part 1 on the spec branch. Its pull request targets that branch.

Other ways to start:

- "Start without approval" starts code part 1 before the approvals.
- "Build without a spec PR" builds it on the target branch instead. An open spec PR needs a decline in Bitbucket first.
- When code part 1 already has its pull request on the spec branch, "Build without a spec PR" moves that pull request to the target branch after your confirm. Bitbucket can remove its approvals.

When an update from the target branch changes the parts of the plan, the spec part waits with "Needs you: main changed the parts of the plan of ABC-10.". Stop the task, or build without a spec PR. When the spec PR merged and the target branch changed the parts, Stop is the only exit.

![A medium task that colleagues review first: the plan part ABC-10740 (plan) is in review as a spec PR, and the code part waits for its approval](../screenshots/task-spec-pr.webp)

## Jira sub-tasks

A Jira task with sub-tasks builds each sub-task as its own branch and pull request.

### Start

"Read the task" says how many sub-tasks the issue has, such as "ABC-10 has 4 sub-tasks: 2 open, 1 in progress, 1 done.".

- "Build the sub-tasks, one PR each" starts selected when one sub-task is not done.
- "Build ABC-10 as one task" keeps the normal flow.
- The form lists the attachments of each open sub-task with a box each.
- The Attachments tab groups the files by issue: the parent first, then each sub-task in plan order. Each group shows the key, the summary, and the file count. A sub-task without files has no group.

### The plan

Claude writes one plan for all sub-tasks. The plan screen has one row per sub-task in Jira order.

| Row | Meaning |
|---|---|
| "Done in Jira. The app skips it." | The sub-task is done. |
| "In review outside the app: PR #41 from <branch>. The app tracks it." | The app follows that pull request and never pushes to its branch. With two open pull requests, you pick the one that the app tracks. |
| Other rows | The line count, the branch, and a "Starts" select. |

The "Starts" select:

- From the base, on top of another sub-task, or after another sub-task merges.
- Claude says why under each row.
- A sub-task starts from the base only when Claude says why it touches no code of the earlier sub-tasks. Else it starts on top of the sub-task before it in Jira order, and a line under the list says so.
- You can change each select.

Limits on the plan screen:

| Field | Range | Effect |
|---|---|---|
| Open PRs at once | 1 to 20 | How many pull requests of the task can be open. Claude proposes a number with its reason. |
| Parts that build at once | 1 to 3, default 2 | How many sub-tasks Claude builds at the same time. 1 builds one sub-task after the other. |

"Ask Claude again" beside "Approve the plan" writes the plan again with your text. The approval itself pushes nothing.

![The plan screen of a task with sub-tasks: the empty tick Open the PRs when they are ready, a done sub-task, and the next sub-tasks with their start, the reason of Claude, and the branch](../screenshots/task-subtasks-plan.webp)

### The build

The build makes sub-tasks that do not wait for each other at the same time, up to "Parts that build at once".

- A sub-task on top of another one waits for the pull request of that sub-task and its approvals. A failed or running build of that pull request does not hold it.
- With 2 or more, each build runs beside your reviews, so a review never waits for a build.
- The Tasks list names each part that builds, such as "Building parts 2 and 3 of 4".

When one sub-task needs you:

- The other builds halt after their current step.
- A sub-task that needs you too keeps its reason, and its row says so with "Who acts: You".
- You act on the reasons one after another. One "Send answers" answers the questions of all sub-tasks. When you look at a sub-task that must wait for another one, "Go to ABC-13" shows the one that needs you first.
- The build goes on when no reason is left. Continue goes on with all of them. Stop stops every build of the task.

### The task view

The task view lists every sub-task with one sentence, who acts, and its Jira status, such as "Ready. Push it and open its PR.", "In review by Anna.", or "Waits for ABC-12 to merge.".

- The status, the main button, and the Tell Claude box belong to the sub-task that the view shows. A click on a row shows that sub-task.
- A part that waits for a review of the part below has "Start now", after one confirm.
- A part waits while an earlier part works on another commit of the same submodule. The part says which one, and what ends the wait. Then it starts by itself.
- New commits after the push go to the server with "Push to <branch>".

![The task view of a task with sub-tasks: the shown sub-task is ready, and the list gives each sub-task with its sentence, who acts, and its Jira status](../screenshots/task-subtasks.webp)

### When the part below merges

The view says what comes next:

- After a merge commit: "Move ABC-13 to develop".
- After a squash merge: "Update from develop" first, then "Push and move to develop".

Each step asks one confirm before it changes a pull request. The app never force-pushes.

### When a pull request merges into the branch of the part below

The pull request of ABC-13 goes into the branch of ABC-12 at first. When somebody merges it there, develop does not have ABC-13 yet. The row of ABC-13 then says what comes next:

| The row says | What to do |
|---|---|
| "… develop gets it when ABC-12 merges." | Nothing. The part is done when the pull request of ABC-12 merges. |
| "… The app checks whether develop has it." | Nothing. The app reads the commits in the next sync. |
| "… but develop does not have ABC-13. Move ABC-13 to develop, then open a new PR." | Click "Move ABC-13 to develop", then "Push and open the PR…". After a squash merge, "Update from develop" comes first. |
| "… but the PR of ABC-12 is declined." | Open the pull request of ABC-12 again on Bitbucket, or finish the task. |
| "… Commit <commit> in that branch took the change out again." | Somebody reverted ABC-13 there. Revert that commit on Bitbucket, or move ABC-13 to develop after ABC-12 merged. When the move cannot work, the page says what to do. |
| "… the PRs of these parts merged into each other. …" | Merge the named branch into develop on Bitbucket. Then click "Move ABC-13 to develop". |
| "… Open a PR from <branch> to develop on Bitbucket." | The app did not create this pull request, so it cannot move it. Open the new one on Bitbucket. When develop has the change, drop the part. |

- A part on top of ABC-13 waits until develop has ABC-13.
- When develop has the change already, "Move ABC-13 to develop" marks the part as merged and opens no pull request.
- After the move, the row keeps "Move ABC-13 to develop" beside "Push and open the PR…". Click it when develop got the change in another way.
- While the pull request of ABC-13 is in the branch of ABC-12, Claude does no work on ABC-13. The page then offers no "Tell Claude", update, checks, setup, or build fix for it.
- When a part merged before the app pushed all its commits, the page names the commits, the branch, and the folder. They exist only on your computer.
- "Skip this part" in More ends a part whose branch is on the server and that has no pull request. It does not show while a started part builds on that part.
- "Skip this part" removes the folder of the part. When the folder has files that git ignores, such as build output or your notes, the app moves the folder to the patches folder of the task instead.

### Jira status

- A row says when Jira does not fit the pull request, such as "Jira says To Do, but the PR is open.".
- "Move in Jira…" in the More menu of each row lists the moves that Jira offers. The status changes only when you click "Move in Jira" in that dialog.
- "Read Jira again" reads the texts and statuses again.
- The app reads the Jira statuses when you open the task and during the sync, at most every 5 minutes.

### Sub-tasks added or removed in Jira

A sub-task that someone adds in Jira after the approval gets the row "ABC-17 is new in Jira." with "Add to plan".

1. Click "Add to plan" and confirm.
2. Claude plans a pull request for the new sub-task only.
3. The view shows the changed plan with "Approve the changed plan".

The app adds the part only after that approval. The other parts stay as they are.

A sub-task that Jira no longer lists says "Removed in Jira.". A part that waits for its build then has "Drop". An open pull request stays open: close it in Bitbucket.

## Several repositories

A task can change more than one repository.

### Submodules

When the main repository has submodules, the plan screen lists each repository of the task. Each row says what Claude may do there, with the reason:

| Access | When |
|---|---|
| Can change | A first-level submodule on the same Bitbucket server, when your token can push to it. |
| Read only | A nested submodule. |
| Not available | A submodule of another server. It stays an empty folder. |

Each repository that the task changes has its own "Base branch".

### Another repository

The plan can also need another repository that your token can push to. Then the plan screen says "Claude proposes another repository: <name>." with the reason.

- "Add" takes it into the task and writes the plan again.
- "Skip" keeps it out.

![The plan screen of a task with a submodule: each repository with its access, a base branch for each one that can change, and a proposal with Add and Skip](../screenshots/task-repos-plan.webp)

### Claude asks for another repository during the build

Claude can find during the build that the change also needs another repository. Then the task waits and says "Needs you: Claude needs another repository: PROJ/lib." The form below it shows the reason. The changes of the run stay in the copy of the app.

![The form of a task that waits: the reason, the repository and its base branch, and the buttons Add the repository and Go on without it](../screenshots/task-repo-ask.webp)

1. Check "Repository" and "Base branch". The app fills them when exactly one repository that you can push to has the name that Claude gave. Otherwise, pick the repository yourself.
2. Click "Add the repository". The app copies it and creates the task branch in its own copy. The first copy can take some minutes, and "Stop" stops it. Then Claude goes on and can change both repositories.
3. Or click "Go on without it". Claude then finishes the change without that repository.

- Nothing goes to the server until you push, also with "Open the PRs when they are ready": no checks run in an added repository. The pull request dialog then has a row for each changed repository.
- No checks run in the added repository. The commands of the task run only in the main repository. The row of the added repository in the pull request dialog says "No checks ran in this repository."
- Claude follows the instructions and skills of the added repository, so add only a repository that you trust.
- The Log tab keeps the request, the reason, and your answer.

Claude can also ask while the pull request is open: from your message, from a run on the comments, or from a build fix. The form is the same.

- After "Add the repository", that run starts again. When it changes the new repository, "Push and open the PR for PROJ/lib…" opens the missing pull request.
- After "Go on without it", that run starts again without the new repository.
- When the pull request merged or was declined before your answer, the app adds nothing. "Go on without it" then only removes the request.

In a task with sub-tasks, Claude can ask in each sub-task, also after an earlier sub-task merged.

- The other sub-tasks that build halt until your answer, as for each reason.
- The repository joins the whole task, so a later sub-task can change it too. It keeps its base branch, so a second form shows that branch and no picker.
- "Go on without it" counts only for the sub-task that asked. A later sub-task can ask again.
- Each sub-task starts from the newest commit of the base branch of the added repository. It gets the change of another sub-task there only after that pull request merges. This also holds for a sub-task that builds on another one, and its page then says so.

### See the change in a submodule

The Diff tab of the task shows one group of files per repository. The main repository comes first, then each submodule that the part changes. The gitlink row of the main repository has "See the changes in <path>", which moves to the group of that submodule.

### Push and open the pull requests

When the build changes several repositories, "Push and open 2 PRs…" opens one dialog with a row per repository, the submodules first.

- Each row shows the branch, the base, the file and line counts, its own title and description, and its own reviewers.
- Claude writes one text per pull request. The text of a submodule is about the change in that submodule. Each row has its own "Write the text again".
- The text of the main repository names the submodule change, because Claude gets the commits and the files of each changed submodule.
- The app adds the merge order to the end of the main text: "Merge order: Merge the <submodule> PR first. This PR then moves the pin to its merged commit." You can edit it like the rest of the text.
- Line counts do not count a submodule pin. A row whose only change is a pin shows "Moves the <path> pin (<old>..<new>)". A row with files and a pin shows "3 files, 42 lines, and the <path> pin".
- "Push and open 2 PRs" pushes every branch first. Then it opens the pull requests, the submodules first.
- The app pushes nothing while the main repository points at a submodule commit that is not on the server. The message names the commit and says what to do. A commit that you made by hand in a submodule goes in with "Run the checks again" in More. For a task without a check command, see [Somebody else changed the task branch](tasks.md#somebody-else-changed-the-task-branch).
- Each description links the other pull requests.
- Before the send, each row shows "Not pushed" or "Pushed, no PR yet". "Push not confirmed" means that the app ended during the push, so the branch can be on the server. "PR not confirmed" means that the app ended while it opened the pull request. After the send, a row shows "Waiting", "Waits for <submodule>" while its submodule is not on the server yet, "Pushing", "Opening the PR", "PR #12 open", or "Failed: <reason>". An open row also shows its build status.
- When a repository changes for the first time after the main pull request opened, the button says "Push and open the PR for PROJ/lib…". The dialog then shows only that repository. Open its pull request first, then push the main repository. When a submodule with a declined pull request has new commits, the main repository waits. Open that pull request again first, or tell Claude to take the change of the submodule back.
- After the main pull request merged, the button also shows for each other repository. See [After the main pull request merged](#after-the-main-pull-request-merged).
- A failed row has its own "Try again". A retry sends the text of its row again and never opens a second pull request. After a new commit or an update, the reason starts with "The last try was before the newest change of this part:" until you try again. When a new try cannot help yet, the row has no "Try again" and says what you must do first.
- To get the texts before you open the dialog, turn on "Write the PR texts when the build ends" in Settings, Task defaults.

![The dialog that pushes and opens the pull requests of a repository and its submodule, with a title and a description of Claude in each row, and the reviewers of each row](../screenshots/task-repos-prs.webp)

### Another repository changes again after its pull request merged

You can ask for more changes in a submodule or in an added repository after its pull request merged. The app then opens a second pull request there.

| The view says | What you do |
|---|---|
| "PR #12 of PROJ/lib merged. PROJ/lib has new commits and needs a new PR." | Click "Push and open the PR for PROJ/lib…". When the view says so, the button also pushes the new commits of the main repository when they can go out. When they stay, "Push to <branch>" shows after it. |
| "PR #12 of PROJ/lib merged. Update from main first. The new PR then has only the new commits." | Click "Update from main". The view shows this after a squash or a rebase merge. |
| "… The app reads main of PROJ/lib before it offers the PR." | Nothing. The button shows after the next sync. |
| "… already exists on the server. Look at its commits there." | Look at that branch. When nobody needs it, delete it on the server and click the button again. |

- The new pull request comes from a new branch, `<branch>-2`. The next one comes from `<branch>-3`. The branch in the task folder keeps its name.
- The row of the repository links the merged pull request: "PR #12 merged before."
- For a submodule, click "Point <repository> at the merged commit" after the new pull request merged.
- The next part of the task waits until the new pull request merged and the pointer moved.
- When the main pull request merged first, the new pull request still opens. The main repository does not get the change by itself.
- "Open the PRs when they are ready" opens only the first pull requests. The second one waits for your click.

### Only another repository changed

The app pushes no branch and opens no pull request in a repository without a change.

- When the main repository has no change, the view says "PROJ/app has no change, so it gets no PR." The button names the other repository: "Push and open the PR for PROJ/lib…".
- The part then follows the pull requests of the other repositories. You sort, answer, and fix their comments in the task, as for a main pull request.
- The part is done when these pull requests merged. When some merged and others were declined, the view names both. When all were declined, open one again on Bitbucket, or drop the part with the button beside "Go to the PR". In a task with one part, "Finish the task" is in More.
- The part stays open while its folder has changes that no commit holds, or commits that the task does not have. The view names the repository, the folder, and what to do. After you cleaned the folder, click "Check again". When only a commit that you made by hand is left, the main button is "Run the checks again". It takes the commit into the task.
- The part also stays open while a colleague has commits on its branch. Click "Get their commits".
- When the app cannot read a repository any more, for example without access, finish the task.
- When the target branch of a repository has the change already, the view says "main already has the change of PROJ/lib, so it gets no PR."
- When Claude changes the main repository later, the button says "Push and open the PR for PROJ/app…".
- When no repository of a part has a change, the button is "Skip this part". In a task with one part, it is "Finish the task". While a started part builds on it, the button is "Tell Claude".

### After the main pull request merged

The task goes on until the pull request of each other repository merges or is declined. This is the same for a submodule and for a repository that you added. The task then ends by itself. Finish an open checklist first.

| The view says | What you do |
|---|---|
| "The main PR merged. PROJ/lib has commits and no PR yet." | Click "Push and open the PR for PROJ/lib…". |
| "The main PR merged. PROJ/lib has new commits that are not on the server yet." | Click "Push to <branch>". The app pushes nothing to the main repository. |
| "The main PR merged. Waiting for the PROJ/lib PR." | Nothing, or click "Go to PROJ/lib #8" to see the pull request. The task list says "Waiting for review". |

- Answer and fix the comments of that pull request on its own page. The task takes no comments after the main pull request merged.
- A submodule change does not reach the main repository by itself, because the merged pull request cannot take a new pin. The view says so. At the end, it says "The app did not move the pin of lib in PROJ/app." Move the pin in a new pull request when the main repository needs the change.
- A declined pull request of another repository does not hold the task. The view says "Done. The main PR merged. The PROJ/lib PR was declined."
- When the base branch of the other repository changed before its pull request opened, the app cannot open it. The message after the click gives the steps to do it by hand.

### When a submodule pull request merges

The view says that the main repository still points at the task branch commit. It offers "Point <repository> at the merged commit".

- The click commits the new pointer and pushes the main branch with a lease.
- When Bitbucket does not name the merge commit, the view asks to point at the newest commit of the submodule base instead.
- When the submodule has commits that are not in its merged pull request, the click moves nothing. A dialog lists these commits. "Point at the merged commit and leave these commits out" takes them out of the task branch. The app keeps them in its copy of the repository. The step in the Log tab names the old commit and its ref.
- New files, and changes in the main repository that are not committed, do not stop the click. They stay on disk and out of the commit.
- The click removes the files that your setup or check commands made in the submodule. The app first saves them to a patch, because an edit of yours can be among them. The step in the Log tab names the patch. A git repository that a command made there moves to the patches folder as a whole.
- The click moves nothing in three cases: you staged changes in the main repository, a tracked file of the submodule has a change that is not committed, or the merged commit would replace a new file of the submodule. The text names the files and the folder.
- When the main repository already points at a newer commit that holds the merged commit, the pointer stays. When that commit is not on the server of the submodule, the click moves nothing and names the commit. Push that commit first.
- The submodules inside the submodule move with it.
- You can stage or commit files in the main repository while the click works. They never get into the pointer commit. After a commit of yours, click "Run the checks again" in More, then click again.
- When something stops the click in the middle, the app repairs the files of the submodule before its next action. When a file is in the way, the text names the file and what to do.
- The click and "Update from <base>" do not run at the same time. Wait until the first one is done.
- When the main repository has a commit that you made by hand and that the checks did not see, the click moves nothing. Click "Run the checks again" in More first.
