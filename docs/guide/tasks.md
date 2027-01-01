# Build a Jira task

Build a Jira task turns a Jira issue into a tested change and a pull request. Claude asks a few questions and writes a short plan. Then it builds the code with tests in a copy of the repository that the app owns. The pull request opens when you click, or by itself when you [allowed that at the plan approval](#let-the-app-open-the-pull-requests).

This page covers a task in one repository and one pull request. For sub-tasks, several repositories, and large plans, see [Large and multi-part tasks](tasks-multi-part.md). For limits, commands, and rules, see the [Task reference](tasks-reference.md).

## Start a task

1. Open Tasks in the sidebar.
2. In "Build a Jira task", enter the Jira key.
3. Pick the "Main repository". Type to search it.
4. Check the "Profile" and the "Workflow".
5. Optional: write a "Note for Claude".
6. Click "Read the task". It shows the summary and the attachments of the issue.
7. Tick the attachments that Claude may read.
8. Click "Build this task".

When Jira is not set up, the form says so above the first field. "Set up Jira" opens the setting.

![The Build form with the key, the main repository, the profile, the Workflow select on Lead and agents, and the Note for Claude box](../screenshots/task-form.webp)

### Form fields

| Field | Rule |
|---|---|
| Main repository | Lists the repositories of your pull requests and tasks first, then every repository that your token can push to. The list stops at 1000 repositories. Past it, type 2 or more characters, and the app searches all repositories on Bitbucket. No repository starts picked. |
| Profile | Starts on the profile of your last task in that repository, else your default profile. Every step of the task uses its model and the MCP tools that you ticked. |
| Workflow | "App steps" (the default): Claude makes each change itself. "Lead and agents": Claude gives the build, fix, and message work to agents of the app. |
| Note for Claude | Rules that the Jira task does not hold, such as "Read the ponytail skill first." |

The form keeps your key, repository, profile, workflow, and note after a view switch or a reload. The start of the task and Cancel drop them.

About "Lead and agents":

- These agents write files and run commands.
- Most of these agents use Opus, so a step can cost more.
- "Task setup" in the Task view then shows "Workflow: Lead and agents".

About the note:

- Claude reads the note in every step of the task, after the project instructions.
- Draft replies, Ask, and the talk about a finding also read it on the main PR of a part.
- The note never lifts the limits of a step.
- "Task setup" in the Task view shows the note with "Edit the note". The closed line says "has a note". Your browser keeps an unsaved edit after a reload. An edit applies from the next step that starts.

### What every step gets

- The [project instructions](review-context.md#project-instructions).
- All your skills, and the skills in `.claude/skills` of the repository, from the base branch. A repository skill wins over your skill with the same name. Claude reads a skills index and opens only the skills that apply.
- The ticked attachments.
- The steps that write code also get the read-only git tools and no web tools. They run only the [commands Claude may run](tasks-reference.md#commands-claude-may-run).
- A CodeGraph server in the profile indexes the task worktree before each step.

### Attachments

Claude gets the ticked files in every step:

- Images and PDFs up to 5 MB, and text files.
- Office files and archives stay listed by name only.

With "Ask before Claude reads a Jira attachment" off in Settings, Jira, every box starts ticked. Else the first tick asks you to confirm your company AI policy.

"Build this task" downloads the ticked files into the task. The Attachments tab of the task has the same boxes and "Include all". A change applies from the next step.

## Read the Task view

- The status and the main button come first. The button names your next step.
- When a task stops and needs you, one box under the title holds everything: what happened, what the app needs from you, and one main button. A question, a command to allow, or a change to the plan is in the same box.
- The step strip and the closed line "Task setup" are below the button.
- "Task setup" holds the profile, the workflow, the allowed commands, "Repository settings", and your note for Claude.
- The closed line "Folders on this computer" shows where the repositories of the task are on your disk. See [The folders of a task](#the-folders-of-a-task).
- When Claude may run more than the allowlist, a warning shows above the status.
- When a part is ready, "Commit" with a short hash opens the Diff tab. Hold the pointer on it to see the full hash.

## Answer the questions

Claude reads the task and the code, then asks a few questions.

- Each question says why it matters and offers options. The recommended option starts selected.
- "Send answers" sends your choices.
- "Use the recommended answers" in More sends the recommended options instead of your choices.
- Your choices and notes stay when you look at another part, open another page, or reload.
- "Copy as Markdown" and "Save .md" above the questions give you the open questions as Markdown. Paste them into your own Claude Code session for a deeper answer, then answer in the app.

![The Task view with the step strip, the status sentence, and the questions with the recommended options](../screenshots/task-questions.webp)

Claude asks only when a choice changes behavior that users see, a contract, data, or the scope. Such a question waits in the Questions form. Other details it decides itself (see [Decisions Claude made](#decisions-claude-made)).

A new task of the same Jira key reads the answers of the earlier tasks of that key.

## Review and approve the plan

Then Claude writes the plan. Its form follows the size.

| Size | Plan | Where it goes |
|---|---|---|
| Small | A task card: the goal, acceptance, tests, and tasks. | Stays out of the repository and becomes the pull request description. |
| Medium | One short brief in `specs/<KEY>/brief.md`: the code to change with file and line, the pattern to copy, the tests to extend, and the tasks. | Goes into the pull request with the code. |
| Large | `design.md`, `spec.md`, and `tasks.md`. | See [Large and multi-part tasks](tasks-multi-part.md#medium-and-large-plans). |

The plan screen shows the size, the line count, the branch that the task will use, and the commands that the plan proposes. With "Open the PRs when they are ready", the app [opens the pull requests by itself](#let-the-app-open-the-pull-requests).

When the estimate is over your line limit, only large fits. "Change the limit" then sets a higher limit for this task, and the smaller sizes unlock.

![The plan screen with the empty tick Open the PRs when they are ready and its reviewers, the size, the branch type chips, the base branch, and the start of the commands that the app runs](../screenshots/task-plan.webp)

### Branch

- "Branch type" chips pick the branch prefix of this task from your list in Settings, Task defaults. The default list is `feature/`, `bugfix/`, `hotfix/`. The first one starts selected. "Other…" takes any prefix that git accepts.
- Branch names use the full Jira summary, cut at a word boundary over 100 characters.
- "Base branch" starts at your last pick in that repository, else at its default branch on Bitbucket. Type in it to search the branches of the repository.
- A new base after the plan exists asks once. Then it writes the plan again and keeps your answers.

When the branch already exists on the server, you pick one:

- "Continue on" it (the default). The app builds on top of its commits and never overwrites them. When the branch comes from a task that you finished or abandoned, the folder of that task keeps all its files, and the Log of the new task names the folder. "Reopen the task" of the old task then no longer works.
- "Start a new branch" with the next free name, such as `-2`.

The app checks the name in each repository that the task changes. When a branch or a branch rule of the server stops the name, the message names the repository, and you pick another branch type. When only a branch below the name is in the way, such as `feature/ABC-1-fix/old`, "Start a new branch" also works if the page offers it. The app sees branch rules only when your token can read them.

### Commands that the app runs

The plan takes the setup, build, test, and lint commands from your project instructions first, else from the repository files. It knows the operating system of your machine.

You can:

- Pick the commands.
- Edit a name, kind, time limit, or command line.
- Move a command up or down, remove it, or add one.

Rules:

- The commands show in run order: setup, build, test, then lint.
- Inside a kind, the saved commands of the repository come first, then the new ones of the plan. A move keeps a command inside its kind.
- Each row says "Runs here" or "Not found on this computer". A path in the repository, such as `build/unittests`, gets its check when it runs.
- The approval refuses a ticked command that this computer does not have, and two commands with the same name.
- A saved command that Claude did not use starts unticked.
- A placeholder such as `<dir>` gets a warning.
- Claude proposes a longer time limit only for a command that downloads or builds much. The row shows its reason.

The ticked commands run for this task only. A new command also joins the list for new tasks of the repository. An unticked command stays in that list.

See [Time limits](tasks-reference.md#commands-that-the-app-runs) for the defaults. Settings, Repository commands and rules edits the commands that new tasks of each repository start with. More, "Commands of this task" edits the list of one task.

The plan screen also lists the [commands Claude may run](tasks-reference.md#commands-claude-may-run) that the plan proposes.

Edit changes a plan file before the approval. Your browser keeps an unsaved edit until you click Save or Cancel, also after a page reload. When the file changed since you began, the form shows the newer text, and you pick one of the two. "Ask Claude again" beside "Approve the plan" takes your text, and Claude writes the plan again. Then approve the plan.

"Read the plan" beside "Approve the plan" opens the Spec tab. When the approval cannot go on, the reason shows under the button and at the field, and the focus goes to that field.

For the choices of the approval, the screen keeps your edits, ticks, and typed values while you look at another task or pull request. A new plan of Claude, a page reload, and the approval start it again. A command pattern that you untick does not come back ticked while the plan stays the same.

### The plan check

Before you see a new plan, a second read-only Claude run checks it. It uses the code at the base commit of the plan.

- The task row shows "Checking the plan", and the plan waits until the check ends.
- A blocker or major problem starts one more plan run that fixes the plan. That run starts no further check.
- The plan screen then says what the check found, for example "Claude wrote the plan again to fix 1 problem of the check."
- Problems never block the approval. A failed or stopped check says "You can still approve the plan."
- The Log tab names the runs "Plan check" and "Plan again after the check".

The Plan tab lists the contracts and risks of the plan, and the app checks. It also lists each problem of the check with its fix and the answer of the repair. In a task with sub-tasks, a problem shows the key of its sub-task.

To skip the check, turn off "Check each plan with a second Claude run" in Settings, Task defaults.

![The Plan tab with the contracts and risks, the plan check with the answer of the repair, and the app checks](../screenshots/task-plan-check.webp)

### The Spec tab

The Spec tab shows the plan files. Each file has a Copy button. "Copy all" copies every file under its file name, such as `# card.md`.

Set "Task link" in Settings, Task IDs. Then the task key in the task header opens the Jira issue in a new tab.

![The Spec tab with card.md, its Copy button, and Copy all](../screenshots/task-spec.webp)

## The build

One Claude run builds the open tasks of a part.

1. Claude writes the tests of each task first, then the code, and ticks the task in the plan file.
2. The app runs your approved commands. The Log tab shows each exit code and output.
3. When checks fail, Claude gets their output in a fix run.
4. Green checks give one commit with your name and email, with the ticked tasks in its message.
5. At the end, Claude reviews its own change and fixes the points that its check confirms.

A part that changed no test file gets the note "Claude added or changed no test file." A part over its line budget gets a note on the commit and does not stop. For the details of checks, commits, and setup, see [Checks and commits](tasks-reference.md#checks-and-commits).

The task view always says in one sentence who must act, with one main button.

![The change is ready and checked by Claude: the status with Push and open the PR, the step strip, the closed Task setup and Folders on this computer, the Tell Claude box, the change with its commit, the decisions Claude made with their reasons and Change, and the Outside Claude checklist](../screenshots/task-build.webp)

### Points of the own review

The loop fixes only the blocker and major points that its check confirms. The other points of the own review show under "Your change" when the part is ready. A possible blocker or major problem that the check could not confirm shows as minor there, and the app does not open the PR by itself while it waits.

- Each part lists its own points. With several repositories, the list holds the points of each repository, with the folder in the path.
- "Fix all (N)" sends all listed points of the part to Claude in one fix run. With 1 point, the button says "Fix the point".
- With 2 or more points, each point has a check box. Clear the box of a point to leave it out. The button then says "Fix selected (N)".
- Claude fixes each point, or pushes back with a reason. A push-back waits as a question.
- When a part changes 200 or more test lines, one extra run also reads only the changed tests. The task then says that Claude reads the changed tests. Each repository of the part counts its own lines.
- The step "Own review" in the Log tab shows how many candidates this extra run found, or why it failed. A failed extra run does not stop the task, and the app can still open the PR by itself.
- The extra run raises the usage of the own review. To turn it off, clear [Extra pass over changed tests](review-profiles.md#extra-pass-over-changed-tests) in the review profile of the task.
- The app runs your commands, commits the fix, and runs its own review again.
- While a run works on the task, the button is disabled and says why.

When the PR opens, the points that nobody fixed stay in the closed fold "2 points of Claude's own review" below the pull request. They wait for nothing. To fix one there, tell Claude. A new commit of Claude gets its own review, and the fold then shows only the points of that review. In a part with several pull requests, the points of one repository go when its pull request is merged. The fold goes when the pull request is merged or declined, or when you finish or abandon the task.

### Hold, Stop, and Continue

| Button | Effect |
|---|---|
| Hold | Stops a part while Claude builds or fixes it, and keeps its work. Continue on the part row goes on. |
| Stop | Works at any step, also while the app pushes or opens pull requests. The app then starts no further push and opens no further pull request. What is already on the server stays there. |
| Continue | Goes on from where the build stopped and keeps the work. The next Claude run reads the earlier work in context/continue.md. A task that Claude ticked is not built again. |

These runs wait on their part with Continue, and the task does not stop:

- A failed run.
- A run that reached its turn cap twice. A run at its turn cap goes on once by itself.
- A run that sent nothing for 15 minutes.

After an app restart, each part that worked waits with "Needs you: the app restarted" in the Tasks list. The task view says "Needs you: the app stopped during the work on part 1. Continue goes on from there." Continue keeps the work when the git state and the files pass the app checks. Else Continue starts the step again from the last commit and keeps the dropped changes as a patch file.

After a step changed a path that Claude may not change, the app undoes only that file and keeps the other work. Continue goes on from there.

Keep your own files out of the task folder beside `repo`. After the next step of Claude, the app moves them to the patches folder of the task and waits. The view names the new place.

You can check out a submodule in `repo` yourself and commit in it. When the app moves its folder, your commits move too, and git works in the new place. You can move a task folder away and bring it back: the app keeps its git data. When you continue the part before that, the app makes the folder again from the branch. The `tasks` folder in the data folder can be a link (a junction on Windows) to a folder on another drive. On Windows, delete a task folder by hand with Explorer or `rd /s /q`, not with `Remove-Item` of Windows PowerShell.

### Files from Claude

- A long command output can go to the ./scratch folder of the part.
- A file that Claude leaves for you in the ./out folder of the part stays. The app keeps a copy of up to 20 files per run, each up to 10 MB, and never copies a link.
- The Log tab lists them under "Files from Claude" with a Download link, and names the files that it did not keep.

![The Log tab with a Code run that left one file in ./out, listed under Files from Claude with its size and Download](../screenshots/task-files.webp)

### The folders of a task

"Folders on this computer" is below "Task setup". It has one row for each repository of each part: the name, "Can change" or "Read only", the branch, and the full path. A read-only repository is on no branch.

- "Copy path" copies the path. "Open folder" opens the folder in the file manager.
- These folders belong to the app. You can read the files there at any time. Do not commit in them while Claude works.
- A part that did not start, or whose folder is gone, has no row. The line shows only when at least one folder or old copy exists.
- "Old copies in the patches folder" shows how many files and how much space the copies of this task take. The app saves uncommitted work there before it resets or removes a folder, and it never deletes these copies by itself. "Delete old copies…" deletes them all after a confirm. They are the only backup of that work. You cannot delete them while Claude or the checks work.
- A pull request can merge or be declined while Claude waits for your answer. Your answer then starts no new run. When the folder holds changes that are not committed, the page says so under the status. It also says so when the merge ends the task.

### The Log tab

- The Log tab lists the commands that Claude ran with the Bash tool. Each command shows the end of its output folded, with a Copy button. The list updates while Claude works.
- The app keeps the last 4 KB of the output of each Claude command.
- Each command row of your approved checks has a Copy button too. It copies the last 64 KB of its output.
- The output of a running command shows while it runs.

![The Log tab with the commands that Claude ran, one output open, and its Copy button](../screenshots/task-shell-output.webp)

### Plan changes

When Claude changes the plan, the task stops. The box shows Claude's reason and the changed lines of each plan file. A long change has its own scroll.

- "Accept the change" commits it.
- "Reject" runs the step again and tells Claude that you rejected the change.

### Outside Claude

Claude never plans a step that it cannot do in its sandbox. Examples are a merge, a Jira move, a CI job, or a secret. The plan file lists these steps under "Outside Claude", each with its owner: you or the app.

- After the approval, the Task view shows them in a checklist.
- A build run can find that an open task needs you or the app. Then the app marks the task `[-]` in the plan file and adds it to the checklist. The part goes on without it.
- Click Done or Waive on each step, or Reopen to undo.
- The task ends when its PRs merged and each step is done or waived. While Claude, a check, or an update still works, the task stays open. It also stays open while the folder of the task has changes that no commit holds, or your own commits that the target branch does not have. The page names the folder. Undo the changes, or push your commits to a new branch, or finish the task.
- An ended task leaves its folders as they are, also after an app start. When the app could not undo an update before the end, the page names the folder.

### Decisions Claude made

Claude decides a small detail itself when the code, the plan, or your answers settle it. It also decides when a later change is cheap. It goes on and lists each such detail under "Decisions Claude made" on the Task view.

- Each row shows Claude's reason and the other way.
- Nothing waits for your answer. Only a pull request that the app [opens by itself](#let-the-app-open-the-pull-requests) then waits for your click.
- To disagree, click Change. It opens the other options and a note, and sends your choice to Claude as a Tell Claude message. Your browser keeps an unsent change after a reload. Cancel drops it.
- Change works while Claude builds the task and when the task is ready.
- Claude also lists each answer of an earlier task of the same key that it uses.

## When the task stops

The task stops and says why when it needs you:

- The tests stay red after 3 fixes.
- A failing check also failed before the task.
- A fix step changed no file.
- Its own review fails. After a second failure at the same commit, Continue goes on without a complete own review of that repository. The confirm of the pull request and the pull request in the Task view then say "No complete own review ran at this commit."
- Its own review still finds a point after 2 fixes. "Go on without these fixes" lists the points under [Points of the own review](#points-of-the-own-review).
- Claude asks a question.
- Claude wants to change the plan.
- A step wrote a file that the app does not commit. The app does not see a new file that `.gitignore` names, although your checks can use it.

After the PR opened, a reason such as red tests or a review blocker has "Leave it". It brings back the reason before your instructions, or clears it.

### Push-backs

Claude can decline to fix a point of its own review. It gives a reason and a proof. The task then stops with "Judge it" or "Judge them".

- Each push-back shows the point, the check, Claude's reason, and the proof. No option is picked for you.
- Pick "Accept the push-back" or "Fix it anyway" for each one. Then click "Send decisions". A push-back with no pick shows "Pick one option."
- "Ask for a second opinion" starts one read-only Claude run. It reads the change, the task, and the plan, and judges all open push-backs of the part.
- The advice shows under each push-back, for example "Second opinion: Fix it anyway — <reason>", with its proof. It never picks an option, and you still decide.
- While it runs, the button shows "Getting a second opinion…", and Stop ends it. When it fails, the form shows the reason and "Try again".
- "Run log" next to the button shows what Claude read, while it runs and after it ends.
- You can send your decisions while it runs. The Log tab lists each second opinion with its run log and usage.

### Skip a red check

When checks are red, the box at the top lists each red check. The row says how the check ended. The row also says how the check ended before this part: it passed, it failed in the same way, or it failed with other errors. Click "Skip for this part" when the failure is not about your change, for example because of a tool that your computer does not have.

- The skip accepts this one failure in this one part. The app still runs the check each time.
- When the check fails with a new error, the part stops again.
- When the output has no error line, the app cannot compare it. The row then says that the skip holds only until the next change.
- After you skip the last red check of the list, the app runs the checks once more, and the part goes on. No fix run starts.
- "Undo" in the same row takes the skip back. On a finished part, the app then runs the checks again.
- The status, the pull request dialog, and the Log tab name each skipped check, for example "checks green except Unit tests (skipped)". The text of the pull request does not name it.
- The app opens no pull request by itself for a part with a skipped check, or for a part that builds on it. You open it with a click.

"Skip this part" is another button. It leaves out the whole part. More rules: [Red checks](tasks-reference.md#checks-and-commits).

### Let Claude find a fix

When setup or a check fails, "Let Claude find a fix" asks Claude for the cause. It is in More of a failed setup or failed checks. When the failing checks also failed on the part base, it is the main button until its run ended. Then the main button is "Continue: fix the checks", which lets Claude change the code.

- Claude reads the output and may run the failing command.
- It changes no file, because it has no Edit or Write tool.
- The app puts back each file that a Bash command of the run changed. It removes each new file of the run. It keeps a patch file of those changes and notes it in the Log tab. After an app restart in the run, the app does the same before Continue.
- When the output holds the line that Claude quotes, the task says the cause. The cause is a fault of this computer, or the change of the part. Else the task says "Claude found no fix."
- The Log tab shows the run as "Find a fix", with the cause, the quote, and what Claude says.
- A part gets three of these runs after its last start. Then the button goes, and the task says "Change the commands in More, Commands of this task."

![Continue: fix the checks as the main button after a search, and the Find a fix row in the Log tab](../screenshots/task-repair.webp)

### Command changes that Claude proposes

Claude can find that an approved command is wrong, such as its argument list or its time limit. Then it proposes a new command, and the task says "Claude proposes a command change."

The panel shows:

- The old and the new argument list. Each removed item is struck through, and each added item is marked.
- The time limits, and each variable that an `env` command sets.
- Why Claude proposes the change.

To decide:

1. Pick Approve or Discard for each change.
2. Click Continue.

Rules:

- The app saves a command only after you approve it. It runs nothing before that.
- The change applies to this task only. Tick "Also save it for new tasks of <repo>" to save it for new tasks of the repository too.
- After an Approve, the part goes on and runs the changed commands.
- When you discard each change, the task asks you again as before.
- A change goes when you stop the task or start the part again.
- Approve gives an error when the command of the task changed after Claude proposed it.

The app drops these proposals with a note in the Log tab:

- A command that names a path in the folders scratch, context, or out of the task.
- A program that is a file of the repository that the task added or changed, or that git does not track.
- An `env` command that sets the variable CI.
- A removed command, or an added command other than a setup command.

The app never changes your repository to make a command work.

![The panel of a command change with the old and the new argument list, the time limits, and Approve or Discard](../screenshots/task-command.webp)

## Open the pull request

When the change is ready, click "Push and open the PR…". The dialog shows the branch, the target, the reviewers, and the line count. Claude then writes the title and the description.

- Claude reads the diff, the commit messages, the task text, and the plan.
- It follows the pull request rules of the project instructions, as "Write description" does.
- It runs on a sanitized snapshot with read-only tools.
- While it writes, the fields hold the plan text.
- The title keeps the key, such as "ABC-12:", as fixed text. The key text follows the [PR title format](tasks-reference.md#pr-title-format) of the repository.
- Edit the title and the description as you like. Your browser keeps your text when you close the dialog with Esc, open another task, or reload the page. Cancel drops it.
- When the change gets new commits, the fields keep your text and the dialog says so. "Use the text of Claude" shows the new text.
- When the pull request opens before you send your text, for example because the app [opens it by itself](#let-the-app-open-the-pull-requests), the task shows your text. Copy it, and edit the pull request on your server.
- "Push and open PR" works at any time and sends the text that the fields show.
- When a repository has changes that are not committed, for example after a stopped run, a line names it. These changes stay out of the pull request. The line also shows at "Push to <branch>". Files that your setup or check commands made do not count.
- Below your text, the app adds the plan link or the task list, and the related pull requests.
- If Claude cannot write the text, the dialog says why.
- The dialog keeps the text of Claude for each commit, so a second open starts no new run.
- "Write the text again" starts a new run, for example after you change the project instructions. It drops your edits. The fields keep the last text of Claude until the new text comes.
- The spec pull request of a plan keeps its plan text.

"Push and open PR" pushes the branch and opens the pull request.

When Claude changed nothing, the task says "There is no change to push" and shows what Claude said. Click "Finish the task" when this is correct. If not, tell Claude what to change.

![The open-PR dialog of a task part: the key as fixed text before the title that Claude wrote, the description with What changed and why, How to test, and Risks, and the reviewers](../screenshots/task-open-pr.webp)

In My PRs, the row of a task pull request names the task status, the task, and the part. An example is "Waiting for review · Task ABC-42, part 2 of 4". A status that needs you is bold, with a mark. The pull request of a spec has no part number.

![My PRs with the pull request of a task part: the row names the task status, the task, and the part](../screenshots/task-pr-row.webp)

### Let the app open the pull requests

Tick "Open the PRs when they are ready" when you approve the plan. The app then pushes each part and opens its first pull requests without a click. The tick is off each time. Without it, each pull request waits for your click.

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
- An update kept only one side of a conflict in a file. The task page and the Log name the file. Read that note, then open the pull request.
- You skipped a check in the part, or in a part below it. Look at the change, then open the pull request.
- The folder of the part is not on its branch, for example during a rebase by hand. End that work first.
- You changed a file in the folder, and no commit has the change. If it belongs to the pull request, click "Run the checks again" in More.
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

The app does not notice some work that you do by hand in the folder of the part. The pull request then opens without that work. The opening deletes nothing, and the work stays where you put it:

- You edit a file while a setup or check command runs. The app takes your edit for a change of that command.
- You put your changes away with `git stash`.
- You commit on another local branch and then go back to the branch of the part.
- You change a file that `.gitignore` names.

In a task with several parts, the other parts still open by themselves. The line beside "Stop opening PRs by itself" names a part that waits for your click. While the task is stopped or needs you, only the button shows. While the app works on another part, your click must wait for the end of that work.

To end this, click "Stop opening PRs by itself" on the Task view. Each later part then waits for your click.

The tick covers only the first push and the first pull requests of each part. New commits, changes of a pull request, replies, Jira moves, and merges always wait for you.

## After the pull request opened

The task list, the count in the sidebar, and the notification say what waits for you. The task view shows the button for it. The first match counts:

| Row | Meaning |
|---|---|
| "Needs you: the PR was declined" | A colleague declined the pull request. "Go to the PR" opens it. Open it again on Bitbucket to go on, or finish the task. In a task with several parts, you can also drop the part. |
| "Needs you: move a part to its new base" | The part below merged. |
| "Needs you: a PR did not open" | One pull request of several repositories failed. |
| "Needs you: point at the merged submodule" | A submodule pull request merged. |
| "Needs you: conflicts with the base branch" | Bitbucket reports conflicts. |
| "Needs you: update from the base branch" | You picked another base, or Claude asked for the newest base. |
| "Needs you: push the new commits" | Commits wait for your push. |
| "Needs you: 2 replies to post" | Final replies wait for your click. |
| "Needs you: 3 comment groups" | The sorted comments wait for you. |
| "Needs you: 3 comments" | Comments wait for you. |
| "Needs you: the PR build failed" | The build of the newest pushed commit failed. |
| "Needs you: a reviewer asks for changes" | No other reason waits. |
| "Working on the PR" | Claude or the app works. |
| "Waiting for review" | A colleague acts next. |

With several pull requests, the row names the first one that waits, and then "and 1 more". This also works while Claude builds another part.

A commit after the pull request opened stays local until you click "Push to <branch>" or "Push and post N replies". Such commits come from "Tell Claude", the PR comments, or an update.

### Build status

While the task waits for the review, the status also gives the Bitbucket build: "The build runs." or "The build passed.". A build line under the status links to the build page.

When a build fails, the status names it, for example "The build of your PR failed: app build." With several failed builds, it names each one: "2 builds of your PR failed: app build, QA tests." When the app does not list each failed build, the status gives the number of the others. The build of a submodule pull request counts too. With several pull requests, the repository name comes first. Nothing starts by itself. To let Claude look at a failed build:

1. Click "Let Claude find the cause".
2. With several failed builds, pick one and click "Read the log".

With [Jenkins connected](getting-started.md#connect-jenkins), the app now reads the log of that build, at most its last 2 MB. The dialog says "Reading the log of app build…", and "Cancel" ends the read. The app never reads a log without this click.

Without a CI server in Settings, the dialog asks you for the log at once. When the app cannot read the log, the dialog says why and asks you too, for example when Jenkins refuses the login, when the link has no build number, or when Jenkins still writes the log. Then paste the end of the log and click "Send to Claude". The app keeps only the last 64 KB of a pasted log.

Claude reads the log as data in the session of the part and finds the cause. In this run it can only read files. "Stop" is in More, and "Run log" in the Log tab shows the run.

| The view says | What you can do |
| --- | --- |
| "This PR broke <name>: <reason>." | Click "Let Claude fix it". |
| "Nothing to fix here. Something else broke <name>: <reason>." | Click "Go to the build" to open the build page. "Fix it anyway" is in More. |
| "Claude cannot tell what broke <name>: <reason>." | The same buttons apply. |
| "Claude could not look for the cause of <name>: <reason>." | Click "Try again". The app reads the log again, or you paste it again. |
| "Claude changed no file for <name>: <reason>." | The fix found nothing to change. Click "Go to the build". |

![A task with two failed builds: something else broke the app build, with the log lines and the state of the target branch, and the QA tests wait for "Let Claude find the cause"](../screenshots/task-red-builds.webp)

- Below the text, the view shows the log lines that prove the cause and the builds of the target branch. The app drops a line that is not in the log.
- "Other failed builds" lists each other failed build with its own text and buttons.
- A cause stays until the pull request has a new commit or the build is green. "Look for the cause again" asks once more.
- After "Let Claude fix it" or "Fix it anyway", the app runs your commands, commits the fix, and runs its own review. Then the view offers "Push to <branch>". Nothing pushes before that click.
- When the build is green or runs again at your click, the app says so and starts nothing.

### Tell Claude

Each wait after the build started has the box "Tell Claude" below the steps.

1. Write what Claude should change.
2. Click "Send to Claude", or press `Ctrl+Enter`.

Claude makes one change step. The app then runs your commands, commits the change, runs its own review, and waits for you again.

- When you ask a question, Claude answers it in the Log tab and changes no file.
- The box keeps your text and waits while a step runs.
- Stop ends the step, puts the files back at the last commit, and puts your text back in the box.
- The app never runs a command from the text, such as "push" or "rebase". Your text never starts a push or another git action. When you ask to rebase, merge, or update from the base, the box shows "Update from <base>" and "Send to Claude anyway".
- The Log tab shows each send as one group "Your instructions" with your text, the result, and its steps.

### Comments of colleagues

When colleagues comment on the pull request of a task, the view tells you. An example is "3 comments on the PR wait for you." with "Sort the comments".

You can also start on the pull request. Its header button is "Judge comments · N", and N counts the comments that wait for you. One click opens the task at the part of that pull request and starts the same sort. When the task cannot sort now, the button is "Comments in the task · N". It only opens the task. The task shows the sorted groups, or a line that says what comes first.

The replies to these comments have one place, the task. On the pull request, the card of such a reply shows its text and state, and "Open in the task" opens the task at that comment. "Fix" in the thread does the same. The cards are normal again when the task ends, or when you drop the part. You can always write a reply by hand on the pull request.

![The pull request of a task: each reply draft shows its text and verdict, with Open in the task instead of Accept, Edit, and Discard](../screenshots/task-pr-reply.webp)

1. Click "Sort the comments", or "Judge comments" on the pull request. Claude drafts a reply for each thread and puts threads with one cause into one group. While it works, the task shows "Claude sorts 3 comments", the time, "Log", and "Stop". "Log" opens the live log of the run. You can leave the page: the line is there when you come back.
2. Check the choice of each group: Fix or Reply. Fix is pressed for a valid comment. Reply is pressed for a question, and for a comment that is not valid, already done, or out of scope. No choice is pressed when a comment needs your decision, when the app did not find a quote, or when only the plan speaks against the comment. Such a group waits until you choose. You can also change the text with Edit, or drop the reply with Discard. Restore brings it back.
3. Click "Send 2 groups to Claude". It sends the Fix groups to the Claude session of the part.
4. Claude fixes each thread. Your choice Fix wins over the plan and older answers, and over Claude's own verdict. The app runs your commands, commits the fix, and runs its own review, as for "Tell Claude".
5. Read the final replies in the same list, such as "Fixed in <commit>: <what changed>". Edit and Discard still work.
6. Click "Push and post 2 replies". One confirm shows the branch and each reply with its pull request and its exact text. Click "Push and post": this is your approval of the replies. The app pushes first, then posts them.

![The sorted comments of a task: the comment of each colleague, Claude's verdict with its quote, the reply draft with Edit and Discard, and Fix or Reply for each group](../screenshots/task-comments.webp)

- Each row shows the author and the text of the comment, then Claude's verdict and its reply draft. "Show all" opens a long text. In a thread with several messages, the row shows the newest one from another person.
- Each comment shows Claude's verdict, with the same words as [Judge comments](fix-and-consult.md). A line below shows "Quote found at" with the file and line, or the warning "Proof not found".
- Without a Fix group, steps 3 to 5 drop out, and the button is "Post 2 replies". To answer before the fix is ready, use "Post 2 replies" in the More menu.
- Only the replies of the confirm post. When a reply, a comment, or the pull request changed after the confirm opened, nothing is pushed or posted. A line says what changed, and the list shows the new state.

![The confirm Post 2 replies: each reply with its pull request, its comment, and its exact text](../screenshots/task-post-replies.webp)

- When one reply does not go out, the others do. Its row says why, and "Post 1 reply" sends only that one. "Back to the draft" lets you change it first. When the thread got a newer message in the meantime, the old reply cannot post any more.
- When a reply went out but the thread did not resolve, the row says why. "Resolve again" sends only the resolve, never the reply.
- Tick "Resolve after posting" on a reply to resolve its thread after the post. The confirm names each thread that it resolves.
- A reload keeps your choices. Another browser tab has its own choices, but both tabs show the same replies.
- When you edited a reply and Claude has a newer text, the row shows both. Pick "Use revision" or "Keep mine".
- "Ask Claude about this" under a comment (key `t`) opens a talk about its verdict, as in [Judge comments](fix-and-consult.md). Ask why, push back, or add context. The talk shows "Log" and "Cancel" while Claude reads the code, also when you close it. You can talk about several comments at the same time, and each box keeps its own text after a reload. While another step of the task hides the comments, a line under the status shows the talk with "Log" and "Stop".
- When Claude proposes a new verdict, the comment shows the old and the new verdict and reply. Nothing changes until you pick "Use this verdict" or "Keep mine". After "Use this verdict", the group has the choice of the new verdict, and you can still change it. When a colleague writes in the meantime, the proposal is out of date and its buttons leave.
- When only the plan speaks against a comment, the comment says "This push-back rests on the plan. Check it before you choose." "Is the plan wrong here?" asks Claude at once. When Claude agrees, you see the old and the new plan text. "Change the plan and fix" takes both the new verdict and the new text, and Fix is pressed. "Keep the plan" drops the proposal.
- After a change of the plan, the comment says "You changed the plan here." with the old text and what applies now. "Undo" brings the old text back until Claude starts on it. The verdict stays. No click in a talk posts, pushes, or starts work on the code.
- A medium or large task has plan files on the branch. The app also changes the text there, in one commit before Claude starts on the comments. Your colleagues then read the new text in the pull request. The confirm of "Push and post" names the file. When Claude then cannot make the fix, the change stays. To take it back, tell Claude.
- The plan file keeps the old text in some cases, and the comment says why. Examples are a text that the plan holds twice, a text in a code block, or a new text that breaks the task list. "Fix" without a talk gives no new text, so the file stays too. Your choice still counts for each run of the task.

![The talk about a verdict under a comment: the question, Claude's answer, and the new verdict and reply with Use this verdict and Keep mine](../screenshots/task-comment-talk.webp)

- The Log tab lists each sort with its result and "Run log", also after a failure or a Stop.
- Claude also reads a record of the build: the decisions that it took alone, its earlier verdicts, and its run notes. Such a decision cannot back a push-back. When a comment disagrees with one and both ways work, the comment gets "Needs your decision". The draft names both options.
- When a verdict rests on the plan, your answers, or the task text, a line shows the source and the quote. "Quote not found" means that the app did not find that quote in the text that Claude got.
- When a colleague writes again while Claude works on a thread, its row says so: "Alex Smith wrote again after this draft."
- Each fixed thread gets the reply draft "Fixed in <commit>: <what changed>". When Claude's draft argued against the comment, the new reply holds only the fix.
- When Claude cannot fix a comment, no reply is written, and the other fixes stay. The comment comes back with "Claude could not fix this: <reason>" and no choice. Pick Fix to try again, or Reply to post Claude's first draft. A comment also comes back without a choice when the run changed no file or gave no answer for it.
- When Claude finds new proof against a fix, in the code or in the task text, it changes nothing for that comment. The comment comes back with "Claude found a reason against this fix: <reason>" and the quoted line. "Quote not found" means that the app did not find the line. Pick "Fix anyway", and Claude makes the fix without a second objection. Or pick "Use the reply" to answer with Claude's first draft. When that draft agrees with the comment, you see "Draft reply" instead. The other fixes stay.
- When Claude's push-back rests on the plan or on one of your earlier answers, the page says so when you pick Fix: "Fix goes against the plan. Claude gets your choice as a change of the plan." "Undo" there takes Fix back before the send. After the send, the comment shows the changed text without "Undo". Each run of the task and Claude's own review then read your choice first. The Questions tab shows the change with the PR and the thread. The plan files stay as they are.
- When a later sort still uses the replaced text, no choice is pressed, and the comment shows "You changed this plan text on <date>. Claude used the old text."
- When Claude cannot make the fix or finds a reason against it, the change of the plan goes away. Fix brings it back.
- A "Fixed in" reply waits until Bitbucket shows its commit.
- The comment text never goes into the Tell Claude box, and Stop does not put it there. After a stopped or failed run, the groups come back with Fix, so you can send them again without a new sort.
- Sometimes you cannot sort the comments yet, for example when the build of a part stopped. A line under the status then says how many comments wait and what comes first. An example is "3 comments on the PR wait for you. Act on the message above first. Then you can sort them."
- When comments arrive after the sort, "Sort 2 new comments" shows beside the main button. A thread with a new comment leaves its group, and the other groups and picks stay.
- A task can have a pull request in a submodule or in an added repository too. The view then lists the comments of each pull request under its own heading.
  - "Sort the comments" starts one run per pull request. Each run has its own line with "Log" and "Stop". When one of them fails or cannot start, the view names it and says why. You can send the groups of the other one.
  - "Send 2 groups to Claude" sends the Fix groups of all pull requests in one run. Each "Fixed in" reply names the commit of its own repository.
  - "Push and post 2 replies" pushes the submodule first, then the main repository. When a push fails, the app posts no reply.
- When a comment asks for a change to the PR text, the part row in the Plan tab shows "Description may be out of date". Its click opens the pull request, where the chip starts "Write description".

### Somebody else changed the task branch

A colleague can push to the branch of your task. The Task view then says how many commits your task does not have, and lists the author and the title of the newest five. The app checks this when you open the task, when a build or a send ends, and when the server refuses your push. It never overwrites these commits. It also opens no pull request with them: get their commits first, then click "Push and open the PR…" again.

Click "Get their commits". When your task has something to push, this is the main button. When the pull request only waits for its review, it is the main button too, but the task does not say "Needs you". In each other state, it is in More.

- The app merges the commits into your task. It then runs the setup and the checks when the task has them, and Claude reviews the change again. "Stop" in More puts the branch back.
- The app pushes nothing. When your task has commits of its own, click "Push to <branch>" after it.
- When your tests fail with the new commits, the commits stay. Tell Claude what to fix, or click "Leave their commits out" in More. This works only before the next push. When your colleague pushes a fix in the meantime, click "Leave their commits out" and then "Get their commits". You then get all their commits.
- When your files and their commits change the same lines, Claude resolves the conflicts and keeps the intent of both sides. The view names the files, and "Stop" in More works. Read the result before you push. When Claude cannot resolve a file, the branch stays as it was and the text says why. Click "Try again", or merge by hand with the steps below.
- When your colleague deleted a file that your task changed, Claude decides whether the file goes or stays. The page names the file and the reason until you push.
- When your task deleted a file that your colleague changed, the file comes back with their version. To delete it again, tell Claude.
- When two file names differ only in upper and lower case, most Windows and macOS disks can hold only one of them. When your task has one of the names and the new commits bring the other one, the app stops and names both files. The message says which file to rename. When only your task has one of the names, tell Claude to rename that file, or run `git mv` in the folder and commit. Then update again. Claude can rename a file only when the shell mode of the repository is not Allowlist. When the new commits have both names, rename one of them on the server. Do not merge by hand: git commits both names, and your disk keeps only one text.
- Some conflicts have no lines to merge: an image, or a file that got two new names. When the result would drop the change of your colleague, or Claude does not decide about a deleted file, the app stops and names the file. Merge it by hand.
- Sometimes the result of a text file has only your version. The task then says "In <file>, the result has the version of this task. Check that no change of a colleague is missing." It says the same when the result has only the version of your colleague. Look at that file before you push. "Update from <base>" does the same for the changes of the base branch.
- When somebody rewrote the branch, the server no longer has some commits of your task. The app changes nothing and says how many are gone. Ask your colleague first. Then choose in the folder which commits stay, and click "Run the checks again" in More.
- When you amend or reset commits that are on the server, the task folder loses them. The app then names the folder and the `git merge` command that brings them back. It never replaces them on the server.
- When you already merged the commits in the folder, click "Get their commits" too. The task then takes your merge.
- When a colleague moved a submodule to a newer commit of its base branch, the app can stop and name two clicks: "Update from main", then "Get their commits".
- When a colleague removed a submodule that your task changed, the app stops and changes nothing. Decide together which one stays.
- After the main pull request merged, the app cannot merge commits into the pull request of another repository. The message names the folder. Merge the branch there and push it with git. Then click "Push to <branch>" again.
- After such a stop, "Try again" gets the commits again. "Leave it" in More goes on without them. While the task still builds, click "Stop" in More, then "Continue".

To merge by hand:

1. Open the folder of the repository from "Folders on this computer".
2. Fetch the branch from the server and merge it with git.
3. When the task still shows why it stopped, click "Leave it" in More. Then click "Run the checks again" in More. A task without a check command does not have this item. Click "Run setup again" instead. Without a setup command too, first add a check command with "Commands of this task". For the pull request of the plan, click only "Try again", or "Get their commits" in More when no reason shows.
4. Push again.

When somebody deleted the branch before the pull request opened, click "Push and open the PR…" again. The app then pushes the branch again. It does not do this when somebody else opened a pull request from that branch. When that pull request merged the same commits, the app uses it. Otherwise, the message names the pull request and says what to do.

The app opens no pull request without a change. When the target branch has the change already, for example after a squash merge, the message says so. When the change is complete, click "Finish the task" in More. For a part of a task with several pull requests, click "Skip this part" in More.

When a pull request was declined, you can drop its part with "Drop this part" beside "Go to the PR". When other parts are built on top of it, skip them first with "Skip this part" in More. Start with the top part.

When somebody deleted the branch of an open pull request, the push stops and names the commit. Bring the branch back at that commit, then push again.

When the message says that the branch already exists on the server, look at its commits there. In a task with several repositories, the message names the repository. If nobody needs that branch, delete it on the server, then push again. When you pushed the commits of the task yourself and opened the pull request into the target branch, the app uses that pull request.

When a pull request with the same commits merged or was declined, the app opens no second one. It uses the merged pull request, and the part counts as merged. Open a declined pull request again on the server, then click again. The app then uses it. When the server refuses that and a colleague pushed to the branch, "Push and move" opens no new pull request. Open one on the server and click again. Then use "Get their commits".

When a pull request from the same branch is open into another branch, the app opens no second one. Change its target on the server, then click again. If you want both, open the second one on the server, then click again. The app then uses the one into its target.

When the message says that the app pushed a commit that the task does not have now, merge that commit by hand with the steps above. If nobody needs it and no pull request is open from that branch, delete the branch on the server, then push again.

When somebody moved the branch back to an older commit, your next push sends the newer commits again. A line under the status then tells you. If a colleague took the commits back on purpose, ask them before you merge the pull request.

### Update from the base branch

When the base branch has new commits since the branch point, the view says how many. It offers "Update from <base>", for example "Update from release/2.1".

The view also offers the update in these cases:

- Bitbucket reports conflicts in the pull request.
- Claude says that a change needs the newest base.

The app checks the base when a build or a send ends and when you open the task. It also checks at "Push and open the PR…". When the base moved, "Push and open the PR…" shows the update first. "Push and open the PR as is…" in More still opens the dialog.

How the update works:

- It always uses the base that you picked for the task, never the default branch.
- Before the first push, it rebases the task branch on the new base. When you merged by hand in the task folder, it merges the new base instead, so your merge stays.
- After the first push, it merges the base into the branch, so the next push needs no force.
- Claude resolves conflicts in a step that may change only the files with conflicts.
- When the base branch deleted a file that the task changed, Claude decides whether the file goes or stays, and the app deletes it. When the task deleted a file that the base branch changed, the file comes back. The view names each such file until the push. Read these lines first.
- It moves your files that are not committed into a patch first. A line under the buttons names the repositories with such files before you click.
- After the update, the view shows the path of the patch and the command that brings the files back. When git refuses the patch, add `--3way` after `apply`. Solve each conflict that git marks, then run `git restore --staged .` in that folder.
- The files that changed while a setup or check command ran go into a patch of their own. An edit of yours can be among them.
- A file that is too large for a patch goes to a folder beside the patches. The view names the folder. On Windows, a file with a reserved name, such as `nul`, goes there too.
- A link that you put in the place of a tracked folder or file goes, and the tracked files come back. The files behind the link stay as they are. The view names the link and its target.
- The update, its Undo, and Stop delete no work of yours without a copy. This includes files that git ignores and staged changes. The view names each patch.
- A git repository of its own in the folder moves to the patches folder. The view names its new place. This includes a `.git` folder that you made in the task folder itself.
- When the new commits add a file with the name of a file that git ignores, the update stops. The text names the files and the folder.
- When a conflict marker stays, or Claude cannot resolve a file, the update stops and says "The branch is as it was." with "Try again".
- To go on without the update, click "Leave it" in More. While the task still builds, click "Stop" in More, then "Continue".
- When your tests fail after the update, "Undo the update" in More puts the branch back. This works only before the next push.
- A failed update puts every repository of the task back at its commit before the update.
- When an update moves a submodule that has a commit of you, the app keeps that commit. The Log tab names where.
- When you committed another submodule commit by hand in the main repository, and the submodule folder does not hold it, the update stops first. The text says what to do.
- When the base branch points a merged submodule at a commit of another branch, the app cannot join the two. The text names the merge that you make in the submodule.
- The update pushes nothing.

![The change is ready, the base branch has a new commit, and the Tell Claude box waits under Update from the base](../screenshots/task-update.webp)

### The base branch was deleted

The base branch of a task can be deleted on the server. Then the build, or your click to open the PR, stops with "Needs you: develop no longer exists in PROJ/repo." and "Pick a base branch". The message goes away when the branch is on the server again.

1. Pick another branch in the field under the status. This works until the first push or PR of that repository. When an earlier push failed but its branch is on the server, the message names that branch. If nobody needs it, delete it on the server, then pick again.
2. Before the first part, the build starts from the new branch.
3. After that, the view says "The base branch is now main." and the PR waits for "Update from main".

The update moves only your commits onto the new branch, also when it is behind the old one.

When a part has its branch or its pull request on the server, the task cannot take another base branch. The message then names that pull request or branch. Create the base branch on the server again, then click "Try again". When that pull request merges, or when you drop its part, the message offers the pick.

A click to open a PR checks only the repositories of that PR. A push needs no base branch in a repository that has a pull request and no new commits. When it stops, the other built parts still take messages, updates, checks, and their own PRs.

## Finish or abandon a task

A task ends by itself when all its pull requests merged. To end it before that, use one of these two choices in More:

- "Finish the task": the result is good, and you need nothing more from the app. It shows after you approved the plan, while Claude does not work.
- "Abandon the task": you give the task up. It shows in each open task, also before the build and while Claude works. The app then stops Claude and waits for the end of the work, at most 30 seconds. When the work takes longer, the task stays open, and the page asks you to try again.

"Stop" is only a pause: "Continue" goes on.

- The app asks first. The question names only what applies: the work that stops, the pull requests that stay open, the parts that are not built, the branches whose work is not on the server, and the end of "Open the PRs when they are ready". A line names each repository with changes that are not committed.
- "Finish the task" does not ask when all pull requests merged and all commits are on the server.
- Both choices delete no branch, pull request, or folder, and they write nothing to Bitbucket or Jira. Work that is not on the server stays on this computer. When Claude worked on a message or an update, the app takes that work back, as "Stop" does.
- While a push runs, the app asks you to wait and try again.
- A message with "Undo" shows for a few seconds. Press `F6` to reach it with the keyboard.
- The list then shows "Finished" or "Abandoned". A task whose pull requests merged shows "Done". "Closed" is a task that you ended in an older version of the app.
- Undo and "Reopen the task" put the task back in the state before, with its plan and its work. Each part then starts a new Claude session. When Claude worked at that moment, the task is "Stopped", and "Continue" goes on. The app then opens no pull request by itself.
- A task whose pull requests merged cannot open again. A new build of the same key makes a new task.

## Safety

Claude edits files only in a worktree that the app owns, and the app pushes only on your click, or once per part when you ticked "Open the PRs when they are ready". See [Safety and privacy](safety-and-privacy.md#build-a-jira-task).
