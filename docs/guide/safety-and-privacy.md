# Safety and privacy

This page describes what the app does to keep your code, tokens, and servers safe. To report a vulnerability, see [SECURITY.md](../../SECURITY.md).

## The local server

- The app runs on your machine and listens on 127.0.0.1 only.
- It checks the Host and Origin of each request.
- Each change needs a session token.

## Claude Code

- Runs use your own Claude Code CLI with your claude.ai login. Before each run, the app checks that the login is claude.ai.
- The app removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child process.
- Claude never runs in your clone. Reviews, Explain, Ask, Fix, and Write description run on a sanitized snapshot with read-only tools.
- Read copies of linked repositories are sanitized, read-only snapshots too. Claude never reads your local clones.
- A run never gets key or credential files from a skill folder.
- MCP and claude.ai connector tools marked as a write are blocked.

## Bitbucket, Jira, and Jenkins

- Nothing goes to Bitbucket until you click. One tick at a plan approval can cover the first pull requests of a Jira task (see [Build a Jira task](#build-a-jira-task)). The app posts your accepted drafts. Claude never posts.
- Outside Build a Jira task, the app never pushes your branches.
- Your Bitbucket and Jira tokens go into the OS secret store. They never go into the database, logs, URLs, or prompts.
- Your Jenkins token also goes into the OS secret store, under its own name. The app sends only GET requests to the Jenkins URL in Settings, follows no redirect, and never gives the token to Claude. It reads the end of a build log only after your click on "Let Claude find the cause" or "Read the log". Claude gets that log as a file. The app removes its own tokens from the log, but it cannot find other secrets that the build printed.
- `REVIEW_LOOP_SECRETS=memory` keeps the tokens out of the OS secret store (see [Configuration](getting-started.md#configuration)).
- A Jira attachment reaches Claude only when you tick it, or when the Settings switch "Include Jira attachments in pull request runs" is on. The first tick and that switch ask you to confirm your company AI policy, unless you turned that question off. A cleared box keeps a file out of runs.

## Build a Jira task

Build a Jira task is the only part that changes code or pushes.

- Claude edits files only in a git worktree in the data folder of the app, never in your clone.
- Claude has no web access. It runs only the [commands Claude may run](tasks-reference.md#commands-claude-may-run).
- Claude can start one agent of the app, rl-explorer, which only reads and searches files.
- A task with "Lead and agents" can also start its agents in the build, fix, and message steps. These agents write files and run commands with the limits of the step. They cannot start other agents. The run log shows the calls of each agent under its call.
- The worktree hides `.claude/`, `.mcp.json`, CLAUDE.md, AGENTS.md, and git hook folders. A step that writes such a file, or a file outside the worktree, loses only that file. A patch file holds it, and the task waits for you.
- The app runs only the commands that you approved, as argument lists without a shell, with no token in their environment.
- The first build in a repository asks you to confirm a warning. One dialog names each command and each point. The commands run code that Claude wrote. On Windows nothing limits what that code can read or reach.
- Claude never runs git. "Tell Claude" sends your text to Claude only, and your text never starts a git action. The app guards the git state of each step (see [The deny list](tasks-reference.md#the-deny-list)).

Pushes:

- Nothing goes to Bitbucket before "Push and open PR" or "Push and open 2 PRs", unless you ticked "Open the PRs when they are ready" at the plan approval. The tick is off each time. With it, the app opens the first pull requests of each part by itself, once. You may not have read their text. "Stop opening PRs by itself" ends this.
- The app pushes only the branch of the task, never the target branch.
- Each push has a lease, so it never overwrites the push of someone else.
- The app never force-pushes after the first push.
- "Point <repository> at the merged commit" pushes only after its click.

Read [Read this before you allow a command](tasks-reference.md#read-this-before-you-allow-a-command) before you allow a command or change the command mode.
