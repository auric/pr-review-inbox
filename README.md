# PR Review Inbox

Local-first PR review inbox for Bitbucket Server and Data Center, with AI code review by your own Claude Code CLI.

[![CI](https://github.com/auric/pr-review-inbox/actions/workflows/ci.yml/badge.svg)](https://github.com/auric/pr-review-inbox/actions/workflows/ci.yml) [![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE) [![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/auric/pr-review-inbox)

PR Review Inbox runs your own Claude Code CLI on your machine and can read the linked Jira issues. One inbox shows the pull requests that need you. AI runs draft review comments, replies, and fix proposals. Nothing posts until you click. Support for other forges may follow.

Repository: https://github.com/auric/pr-review-inbox

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.webp">
  <img alt="PR Review Inbox: the inbox, a pull request, and its AI review with the drafts under the summary" src="docs/screenshots/inbox-light.webp">
</picture>

The name says what the app does: one inbox for the pull requests that you review or wrote. Each round of the review loop stays in one place. Its earlier names were Review Loop and Kierto.

## What it does

- **Inbox.** One list shows every open pull request that needs you, with unread marks and a reason per row. The app tracks each discussion per message and shows the Bitbucket build status. It notifies you once when someone replies or pushes. A chip such as "3 new commits" opens the review brief for those commits. See [Getting started](docs/guide/getting-started.md#the-inbox).
- **Reviews.** Claude Code reviews a sanitized snapshot of the pull request. It reads the whole repository, not only the diff. A check step reads the code of each finding again and confirms or refutes it. The review lists what it did not check, so a gap never looks like a pass. See [Reviews](docs/guide/reviews.md).
- **Your rules.** Review profiles set the model, the checks, the skills, and the MCP servers of a run. Each run also reads your project instructions, linked repositories, and PR notes. See [Review profiles](docs/guide/review-profiles.md) and [Review context](docs/guide/review-context.md).
- **Drafts and replies.** Findings become drafts with a severity. You accept, edit, or discard each one, then post them as inline comments. Claude drafts replies to the threads where it is your turn, and re-checks the findings that you posted. See [Posting and replies](docs/guide/posting-and-replies.md).
- **Explain this PR.** A walkthrough page gives what to read first, diagrams, and the risks on their code. Its links open the diff. You can also talk with Claude about each finding. See [Reviews](docs/guide/reviews.md#explain-this-pr).
- **Fix it.** On your own pull request, Claude proposes fixes that you review before they touch your clone. You can also ask questions about the change or consult your own Claude Code session. See [Fix, Ask, and consult](docs/guide/fix-and-consult.md).
- **Write description, Approve, Needs work.** Claude writes the title and the description of your own pull request. They go to Bitbucket only when you click. As a reviewer, you approve or mark "Needs work" from the header. See [Posting and replies](docs/guide/posting-and-replies.md#write-the-description-of-your-pull-request).
- **Build a Jira task.** Claude asks a few questions and writes a short plan. Then it builds the code with tests in a copy that the app owns. It handles sub-tasks, submodules, and stacked part pull requests. The pull request opens when you click, or by itself when you ticked that at the plan approval. See [Build a Jira task](docs/guide/tasks.md).

![A review with its summary and the open line How this review ran: the Not checked list, the refuted points, and the risk list](docs/screenshots/review.webp)

![The review brief with the checks and the volume](docs/screenshots/brief.webp)

The review brief holds the task, your note, the checks, and the volume. The volume decides how much you see: "Only what matters", "Balanced", or "Show everything". Points that the volume hides wait in a fold, and nothing posts by itself.

## Safety

- The app listens on 127.0.0.1 only. It checks the Host and Origin of each request, and each change needs a session token.
- Runs use your own Claude Code CLI with your claude.ai login. The app removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child process.
- Nothing goes to Bitbucket until you click. One tick at a plan approval can cover the first pull requests of a Jira task. The app posts your accepted drafts. Claude never posts.
- Claude never runs in your clone. Reviews run on a sanitized snapshot with read-only tools. Only Build a Jira task changes code or pushes. It pushes only the task branch, on your click or for the first pull requests that you allowed at the plan approval.
- Your Bitbucket, Jira, and Jenkins tokens go into the OS secret store. They never go into the database, logs, URLs, or prompts. The app sends only GET requests to Jenkins and never gives a token to Claude.
- In a Jira task, Claude edits files only in a worktree of the app. It runs only the commands that you allowed. The app pushes only the task branch, never the target branch.

Read the full model in [Safety and privacy](docs/guide/safety-and-privacy.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Requirements

- Windows or Linux.
- The `claude` CLI 2.1.302 or later, logged in with a claude.ai subscription. Check with `claude --version` and `claude auth status`.
- `git` on the PATH. On Windows, Git for Windows (Git Bash), only when Claude runs commands in a Jira task.
- A Bitbucket Server or Data Center personal access token with Project read and Repository write. The app needs write only to post comments and to resolve or reopen threads. A Jira task also needs it to push and open its pull request.
- Optional: a Jira Server, Data Center, or Cloud account, and a Jenkins account.
- Bun 1.x, only to build from source.

## Install

No release is published yet. Build PR Review Inbox from source with Bun 1.x:

```sh
bun install
bun run build
bun run start
```

For one self-contained binary, run `bun run compile`. It writes `dist/bin/pr-review-inbox-<os>-<arch>` for this host.

When a release is published on the GitHub Releases page, download the binary for your system and start it. Each release holds one binary per target, `SHA256SUMS`, and the license files.

To try the app without a Bitbucket server, run `bun run demo` from source and open http://127.0.0.1:7399. The demo uses synthetic data, a temp data folder, and memory secrets.

## First run

1. Open http://127.0.0.1:7317.
2. Enter your Bitbucket URL and access token, then click Save. The app tests the connection first.
3. Optional: in Settings, connect Jira and Jenkins. See [Connect Jira](docs/guide/getting-started.md#connect-jira).
4. The inbox lists the pull requests on your Bitbucket dashboard. To follow another one, paste its URL into the filter.
5. Open a pull request and press `r` to open the review brief. Add a note, then click Start review or press `Ctrl+Enter`.
6. Triage each draft: `a` accepts, `e` edits, `d` discards. Press `p` to post the accepted drafts. The app shows a confirm first.

The app keeps its data in a local folder. To change the port, the data folder, or the secret store, see [Configuration](docs/guide/getting-started.md#configuration).

## Documentation

- [User guide](docs/guide/README.md)
- [Getting started](docs/guide/getting-started.md)
- [Reviews](docs/guide/reviews.md), [Review profiles](docs/guide/review-profiles.md), and [Review context](docs/guide/review-context.md)
- [Posting and replies](docs/guide/posting-and-replies.md)
- [Fix, Ask, and consult your session](docs/guide/fix-and-consult.md)
- [Build a Jira task](docs/guide/tasks.md), [Large and multi-part tasks](docs/guide/tasks-multi-part.md), and the [Task reference](docs/guide/tasks-reference.md)
- [Keyboard and narrow screens](docs/guide/keyboard.md)
- [Safety and privacy](docs/guide/safety-and-privacy.md)
- [Troubleshooting](docs/guide/troubleshooting.md)
- [Changelog](CHANGELOG.md)

## Contributing

Bug reports, ideas, and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the tests, and the rules.

## License

PR Review Inbox is free software under the GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`). See [LICENSE](LICENSE). [NOTICE.md](NOTICE.md) states the copyright and the section 7 additional terms. These terms require attribution and marked, renamed modified versions. They grant no trademark rights to the name "PR Review Inbox". Third-party material keeps its own license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists it.
