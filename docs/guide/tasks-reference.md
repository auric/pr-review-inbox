# Task reference

This page lists the limits, commands, and rules of [Build a Jira task](tasks.md). Read it before you change a limit or allow a command.

## Run limits

Settings, App, Run limits holds "Run time limit" and "Runs at once". Settings, Task defaults, Task run limits holds the other limits. "Plan turns", "Session context cap", and "Session run turns" are in its closed fold "Advanced limits". Each value applies to runs that start after the change.

| Limit | Default | Range | Effect |
|---|---|---|---|
| Run time limit | 60 min | 10 to 240 | Claude stops a review, Explain, Ask, Fix, interview, or plan run after this time. |
| Interview rounds | 2 | 1 to 5 | Rounds of questions before the plan. Round 1 asks at most 8 questions, each later round at most 4. |
| Test-fix tries | 3 | 1 to 10 | Tries to fix red tests. Then the task waits for you. |
| Plan turns | 80 | 20 to 500 | The plan run stops after this number of turns. |
| Session context cap | 100,000 tokens | 20,000 to 500,000 | When the Claude session of a task part has a larger context, its next run starts a new session. |
| Session run turns | 500 | 50 to 1000 | One Claude run of a task part stops after this number of turns. The app continues it once by itself. |
| Runs at once | 3 | 1 to 10 | Claude runs at most this number of runs at the same time. |

About "Run time limit":

- A review that passes this time keeps the findings in its notes so far. A short run of at most 5 minutes reads the notes, and the check then checks those findings.
- The message of a run that passes this time links to this setting.

About "Runs at once":

- Reviews, Explain, Write description, Fix, reply drafts, searches for checks, and task steps share it.
- Questions and talks do not use it. Claude answers up to 3 of them at once.
- Builds of 2 or more sub-tasks at once run beside it.
- More runs use your Claude usage faster.
- One Thorough review uses one slot but runs two Claude processes.

![Settings, Task defaults: the branch prefixes, the plan check switch, the PR texts switch, the task run limits, and the closed fold Advanced limits](../screenshots/settings-tasks.webp)

### Runs on one pull request

Questions, Explain, and Write description run beside every other run of the pull request. So you can ask while Claude reviews. Only a second Explain, or a second description, of the same pull request has to wait for the first one.

A review, Fix, reply drafts, a talk, or "Ask the session" needs the pull request for itself, because one of them can change what the other one reads. Talks on different items run at the same time.

A start that cannot begin now waits. Its button stays on, and the note at the button says what happens: "Claude is reviewing this pull request. Your fix starts when the review ends."

After the click, a box above the first section of the pull request has one line for each start that waits:

- "The fix waits. It starts when the review ends." Another run needs the pull request.
- "The fix waits, place 2 of 3. It starts when a run ends. Claude runs 3 runs at once, your limit." Every run slot is in use.
- "The fix waits, place 2 of 2. It starts after the review. Claude runs 1 run at once, your limit." Another run needs the pull request, and a start of another pull request goes first.
- "Cancel" ends the wait.
- "The fix did not start: finding 12 is fixed." The line gives the reason until you click OK.

A question or a message that waits stays in its box. You can read it there, and "Cancel" opens the box for a change. The text also stays after a reload. A restart of the app ends every wait, and nothing starts by itself. Your text is then still in its box.

- Up to 3 questions and talks run at the same time. They have their own slots, so they never wait for a review or a build. A fourth question waits.
- Your own starts go in the order of your clicks. They go before the reviews of "Review all waiting", and they can take the last slot.
- The reviews of "Review all waiting" leave one slot free for your fixes. With "Runs at once" 1, a fix waits for the running review, then it goes before the others. See [Review all waiting pull requests](reviews.md#review-all-waiting-pull-requests).
- Two starts of the same kind never work on the same comment or finding. When you pick one that another start already has, the second start leaves it out, and the page says so. When nothing is left, the start is refused with the reason.
- A task step that finds every slot in use waits with "Waiting for a free run slot". It goes before the reviews of "Review all waiting" and before each start that you clicked later.
- A usage limit or a lost login ends every wait. The line gives the reason.

Two cases do not wait. A button is off while the same review, Explain, or description already runs on the pull request. "Ask the session" is off while another run needs the pull request, or while every run slot is in use.

## Commands that the app runs

The app runs the setup, build, test, and lint commands that you approved in the plan. It runs them as argument lists without a shell, with no token in their environment.

Each task keeps its own command list from its plan approval. A change in one task does not change another task.

- More, "Commands of this task" edits the list of the task. It shows while the task builds or is ready and no step runs.
- The check box "Also save it for new tasks of <repo>" also saves your change in Settings, Repository commands and rules.
- Settings, Repository commands and rules holds the commands that new tasks start with. A change there does not change a task with an approved plan.
- "Run the checks again" in More of a built part runs the build, test, and lint commands of the task. Green checks change nothing. Red checks wait for you and start no fix run.

![More, Commands of this task: the command list of one task with a time limit per row, the text that new tasks start from Settings, and the check box Also save it for new tasks](../screenshots/task-commands.webp)

### Find the commands

"Find the commands" in "Commands of this task" starts one read-only Claude run. Use it when the task lost a command, or when the repository has a new one.

- Claude reads the head of the target branch. It reads the CI configuration first.
- Claude also gets the commands that earlier checks of this task ran and that the list no longer holds.
- Claude proposes commands to add, change, or remove. Each change names the file and the line that show the command.
- While Claude works, the dialog shows "Stop" and "Run log". Nothing starts the run by itself.
- You can close the dialog. The task then shows the search with "Run log", "Stop", and "Show the commands". When it ends, the task shows the result with a button back to it.
- The changes show above the list. Your unsaved edits stay in the list, also when you close the dialog. Only Cancel and Save drop them.
- Click Approve or Discard for each change, then click "Save the choices". Nothing changes before that click.
- A removal shows as "Remove “<name>”: <command>", with its reason. The app refuses a removal that leaves no test command.
- Tick "Also save it for new tasks of <repo>" to save the approved changes in Settings, Repository commands and rules too. Without the box, only the task changes.
- A search that finds nothing shows "Claude found no new command." The Log tab lists each search as "Find the commands".

![More, Commands of this task, after Find the commands: the change that Claude found with its reason, Approve or Discard, the check box Also save it for new tasks, and Save the choices, above the command list with Save](../screenshots/task-commands-found.webp)

The plan screen names each saved command that you did not tick: "“<name>” does not run for this task. It stays in the list for new tasks."

| Kind | Default time limit |
|---|---|
| setup | 60 min |
| build | 60 min |
| test | 10 min |
| lint | 10 min |

"Time limit (min)" is 4 hours at most.

Rules:

- Setup runs once per worktree, before the first step. It runs again when you change the setup commands, after a reset removed a file that they made, and after a reset restored a tracked file that they changed.
- "Run setup again" in More runs them at once.
- A failed build skips the test and lint commands.
- Each command gets an empty home folder, so caches in the home folder do not survive.
- The app sets no CI variable, as a normal clone has none.
- The part repo has a .git folder, as a normal clone has. A hook that your build installs never runs on the app's commits.
- The switch "Shared task folder" in Settings, Repository commands and rules gives each command the variable `REVIEW_LOOP_TASK_CACHE`. It is one folder per task, shared by all its parts, so a setup script can keep its downloads there.

### Checks and commits

Before the first step of a part, the app runs the build, test, and lint commands once on the part base. The Log tab shows this run first, as "Red before this task" when a command already fails there.

Command results in the Log tab:

| Result | Meaning |
|---|---|
| "Not found: .venv/bin/python" | The command cannot start. |
| "Skipped: build <name> failed" | A test or lint command after a failed build. It counts as red. |
| "time limit 10 min" | The command ran past its time limit and stopped. |
| "Also red on the part base" | The command failed on the part base with the same error lines. An output over 64 KB also keeps its first error lines above its end. |
| "New" | The failure is new in this part. |

When checks fail, Claude gets their output in a fix run.

The task stops instead of a fix run in these cases:

- Every failing command has the same failure on the part base. The task stops once and asks you. Continue in More lets the fix runs start.
- A fix run changes no file.
- A command cannot start on this computer, or reaches its time limit on the part base too. Change the command in More, "Commands of this task", then click "Run the checks again". When the command is a path that setup makes, such as `.venv/bin/python`, the stop also offers "Run setup again".
- A fix run reports a broken command, a missing tool, or a network fault, and the check output holds the line that Claude quotes.

Time limits:

- When a setup command reaches its limit, the task says so. "Change the time limit" opens the commands of the task with that limit selected. After a save, click Continue or "Run setup again".
- A check that reaches its limit stops the same way, and Claude gets no fix run for it. After a save, click "Run the checks again".

Each stop with red checks has "Run the checks again" in More. It starts no fix run.

Skip for this part:

- Each red check of a stop has this button. A setup command has none. The next part stops once for the same failure.
- The same failure means the same command, the same exit code or time limit, and no new error line. The same error line one more time is a new failure.
- When the app cannot compare the output, the skip holds only until the next change by Claude or the next update. The row says so.
- A skip ends when you click Undo, when the check passes, when you change its command, or when you click "Start this part again".
- After a skipped build, its tests and lints still do not run. The row names them.
- A skipped check that reaches its time limit still runs for the full time. You can lower the limit.
- Claude cannot skip a check.

When the part base run is old:

- When the app version or the setup commands changed since that run, the app does not compare with it.
- After an app update with the same setup commands, the same errors still stop the task once. The app does not run the part base again.
- When the part has no work yet, the app runs the checks on the part base again after such a change, and after a change of the check commands.

What goes into the commit:

- Claude's changes and the plan files.
- A file that Claude wrote with its Write or Edit tool, also when a command rewrote it later.
- A tracked file that a Claude Bash command changed, unless your setup or check commands changed it first. So a stamp that a Claude Bash build writes before any check rewrote it goes in. This happens after "Start this part again", because the checks on the part base do not run again.

What stays out:

- A tracked file that only your setup or check commands changed, such as a build stamp.
- New files from your setup or check commands, such as `.venv/`.
- These files stay on disk as the commands left them, and the commit row names them.
- A new file that a Claude Bash command writes. The step notes name it, and the next step gets the line "Write <path> with the Write tool, so it is committed."

A command that rewrites a file that the app never commits, or a file of a read-only repository, stops the commit.

### Windows file locks

On Windows, when a failed setup or check prints a file lock error such as "Access is denied", the task tells you to run it again. If setup often fails with "Access is denied", ask your IT team to exclude the `tasks` folder in the data folder from antivirus scans.

### Test files

"Test files" in Settings, Repository commands and rules sets which files count as tests. Write one glob per line, with .gitignore rules. Your list replaces the defaults. Empty means the defaults:

- Folders: `test/`, `tests/`, `unittest/`, `unittests/`, `__tests__/`, `spec/`, `testing/`.
- Names: `*_test.*`, `*_tests.*`, `test_*.*`, `*.test.*`, `*.spec.*`, `*Test.*`, `*Tests.*`, `*_unittest.*`.

## Commands Claude may run

Some steps need a command of their own, such as a build on a remote Linux host over ssh. Each repository has a list "Commands Claude may run".

- Each entry is a pattern, such as `ssh build1 *`, with a reason. A `*` matches any text.
- Only the tests, code, fix, and Tell Claude steps can run these commands.
- The questions, the plan, the conflict step, and the own review never run a command.

### Approve patterns in the plan

The plan proposes the commands that the steps need, each with Claude's reason. The plan screen lists them with a tick each, after the patterns that the repository has already ("approved before").

- Untick a pattern, edit it to make it narrower, or add one.
- The ticked patterns join the list of the repository when you approve the plan.

![The plan screen with the commands that Claude proposes, each with a tick, its reason, and the warning of an interpreter pattern](../screenshots/task-plan-commands.webp)

### When Claude Code refuses a command

The step stops and the task says "Claude asks to allow a command.". The row shows the pattern, the refused command, and Claude's reason.

1. Pick one choice for each command.
2. Click "Continue". The step runs again from the last commit.

| Choice | Effect |
|---|---|
| Allow once | Only the next run of this step can run it. This is the default. |
| Allow for this repository | The pattern joins the list, so each later step can run it. |
| Refuse | Claude does the step without it, or asks you a question. Claude does not ask for that pattern again in this task. |

![A task that waits: Claude asks to allow a command, with the refused command, the reason, and the three choices](../screenshots/task-allow.webp)

### Edit the list

Settings, Repository commands and rules edits the list of each repository.

- A closed repository row shows a summary, such as "3 commands, Allowlist, 2 patterns".
- "Repository settings" in "Task setup" of the Task view opens the row of the task repository.
- Each pattern says where it came from: a plan, a request, or you.
- "Longest command" sets how long one command can run: 10 minutes by default, 60 at most.

### Modes

The mode switch has three modes. The line under it names what the mode blocks. A change of the mode applies to the next step. A running step keeps its mode.

| Mode | Claude runs | `cd` |
|---|---|---|
| Allowlist (default) | Only the commands that match a pattern, plus grep, rg, and read-only commands such as ls and cat. It cannot read files outside the folder of the step. | Not allowed. Claude uses a folder option, such as `make -C repo`. |
| Most commands | Every command, except the fixed deny list. Only a saved pattern for ssh lifts the block of its program, and then every ssh command runs. | Allowed, such as `cd repo && bun test`. |
| Unrestricted | Every command as you, except git and commands that name the Bitbucket or Jira host. Claude can read and write any file that you can, also your keys and the app data. | Allowed. |

The switch "Claude may run the approved checks" lets the tests, code, fix, and Tell Claude steps run the build, test, and lint commands, also with an empty list. It is off by default and shows the warning first.

A command with a character other than letters, digits, and `_ . / : = @ % + , -` gets no rule. A command that the deny list refuses gets no rule either. The step notes name them.

"Task setup" in the Task view says which list applies, such as "Commands: allowlist, 2 patterns, 1 approved check". "Commands: most commands" or "Commands: unrestricted" shows as a warning above the status.

### The deny list

- In Allowlist and Most commands mode, the deny list refuses git, the Bitbucket and Jira hosts, the credential-store tools, network programs that no pattern names, and reads of the app data and `~/.ssh`.
- With Most commands, only an ssh pattern lifts a network program.
- Unrestricted refuses only git and the Bitbucket and Jira hosts.
- The deny list matches the command text only. So a command such as `bash -c 'git ...'` can still run git in Most commands and Unrestricted.

The app guards the git state:

1. Before each step, it saves HEAD, every branch and ref of its copy of the repository, and its git config files.
2. After the step, it compares them before any other git command runs.
3. When a step changed one of them, the app restores it and keeps the files that pass the path check.
4. The task waits with "Needs you: the git state changed during the run, by Claude or by you. The app restored it." The Log tab lists what changed. Continue goes on with the kept files.
5. When the change was a commit, the app keeps it in its copy of the repository. The text names the ref. So a commit that you made by hand during a run is not lost. The app also keeps each `git stash` that you made during the run, but not in the list of `git stash`. The text gives the names and the command that gets a stash back.

A commit that Claude made never reaches a push. Git in a step reads no system git config. It reads an empty file of the app in place of your global git config. So your stored git login does not apply by mistake.

### Command log

- The Log tab lists the commands that Claude ran in each step.
- The run log shows each command with the end of its output.
- A refused command says why: "Refused by the allowlist" (allowlist mode only), "Refused by the deny list", or "Refused by a Claude Code safety check". The last one shows when Claude Code refuses a command for its own reasons, also in Most commands mode.
- Claude changes files only with its Edit and Write tools.

![Settings, Repository commands and rules: the section heading, the repository row with its summary, the plan and pull request rules, the commands that the app runs with their time limits and the shared task folder, the test files field with the default globs, and the commands that Claude may run with the mode and its help, the switch of the approved checks, the patterns, and the longest command time](../screenshots/settings-commands.webp)

### Read this before you allow a command

- Claude runs each allowed command as you, with your files, your SSH keys, and your network. A pattern can match more than you expect.
- A pattern for an interpreter, such as `python`, `node`, `bun`, or `make`, lets Claude run any code. The list marks such a pattern.
- Text in a Jira task, an attachment, or a comment can tell Claude to run a harmful command. The deny list and the Log tab only reduce mistakes. They do not stop an attacker.
- The first pattern of a repository, or the first use of "Claude may run the approved checks", asks you to confirm this warning. "Most commands" and "Unrestricted" ask each time you turn them on. Use them only for repositories and tasks that you trust.
- Stop ends each command that Claude started on your machine. A process on a remote host goes on, so the app tells Claude to wrap each remote command in `timeout`.

## Plan and pull request rules

Settings, Repository commands and rules shows the task rules of each repository under "Plan and pull request rules".

| Rule | Effect |
|---|---|
| Plan folder | The folder of the plan files of a new task. `{key}` stands for the task key. Default `specs/{key}/`. |
| Line budget | The changed lines of one part PR. Over it, the commit row gets a note. |
| Approvals needed | A part PR passes its gate with this many approvals and no "Needs work". Then the next part can start. A failed or running build does not hold it. |
| Open PRs at most | How many stacked part PRs of a large plan that you approve yourself can be open at once. |
| Excluded files | Globs that do not count against the line budget. Empty means the lock files. |

- Each rule saves as you type.
- A value out of bounds shows its problem at the field and stays unsaved.
- A value that a task sets for itself wins over the rule.

### PR title format

Each repository also has "PR title format of task PRs", such as `[{key}] {title}`.

- Use `{key}`, `{title}`, and optional `{part}`.
- `{part}` gives "part 2 of 3" and disappears for a task in one part.
- When the field is empty, the app uses the key form of most recent PR titles of the repository, else `{key}: {title}`.

## PR texts

Claude writes the title and the description of each pull request of a part, one text per repository. By default, the runs start when you open the PR dialog.

Settings, Task defaults has the switch "Write the PR texts when the build ends". It is off by default.

- On: when a part is ready for its pull request, the text runs of all its repositories start. The texts are there when you open the dialog.
- Each text run uses a run slot. A text run that finds no free slot does not wait. The dialog starts it when you open it.
- A later fix or update gives a new commit. The old text then hides, and the dialog starts a new run.

## Task states

<details>
<summary>The states of a task</summary>

```mermaid
stateDiagram-v2
  [*] --> interview
  interview --> interview: ASKED
  interview --> spec_draft: ANSWERED
  interview --> stopped: STOP
  interview --> failed: FAIL
  spec_draft --> implementing: APPROVE if sized
  spec_draft --> stopped: STOP
  spec_draft --> failed: FAIL
  implementing --> implementing: PART_READY
  implementing --> ready: LAST_PR_OPEN
  implementing --> stopped: STOP
  implementing --> failed: FAIL
  ready --> done: ALL_MERGED if nothingLeft
  ready --> done: CLOSE
  ready --> implementing: START_BUILDING
  ready --> stopped: STOP
  ready --> failed: FAIL
  stopped --> interview: RESUME if stoppedFrom interview
  stopped --> spec_draft: RESUME if stoppedFrom spec_draft
  stopped --> implementing: RESUME if stoppedFrom implementing
  stopped --> ready: RESUME if stoppedFrom ready
  stopped --> done: CLOSE
  stopped --> failed: FAIL
  done --> done: CLOSE
  done --> ready: REOPEN if closedFrom ready
  done --> stopped: REOPEN if closedFrom stopped
  failed --> [*]
```

</details>
