# Getting started

This page tells you how to install PR Review Inbox, connect it, and use the inbox.

## Requirements

- Windows or Linux.
- The `claude` CLI 2.1.302 or later, logged in with a claude.ai subscription. Check with `claude --version` and `claude auth status`.
- `git` on the PATH.
- On Windows, Git for Windows (Git Bash). You need it only when Claude runs commands in a Jira task.
- A Bitbucket Server or Data Center personal access token with Project read and Repository write.
- Bun 1.x, only to build from source.

The app needs write access only for these actions:

- Post comments.
- Resolve or reopen threads.
- Push the branch and open the pull request of a Jira task.

## Install

No release is published yet. Build PR Review Inbox from source with Bun 1.x:

```sh
bun install
bun run build
bun run start
```

For one self-contained binary, run `bun run compile`. It writes `dist/bin/pr-review-inbox-<os>-<arch>` for this host.

When a release is published on the GitHub Releases page, download the binary for your system and start it. Each release holds one binary per target, `SHA256SUMS`, and the license files. `bun run release` makes them.

```sh
./pr-review-inbox-0.2.0-linux-x64       # Linux: chmod +x it first
pr-review-inbox-0.2.0-windows-x64.exe   # Windows
```

### Try the demo

To try the app without a Bitbucket server, run `bun run demo` from source. Then open http://127.0.0.1:7399. The demo uses synthetic data, a temp data folder, and memory secrets.

## First run

1. Open http://127.0.0.1:7317.
2. Enter your Bitbucket URL and access token, then click Save. The app tests the connection first.
3. Optional: connect Jira (see [Connect Jira](#connect-jira)).
4. Optional: connect Jenkins (see [Connect Jenkins](#connect-jenkins)).
5. The inbox lists the pull requests on your Bitbucket dashboard. To follow another one, paste its URL into the filter.
6. Open a pull request and [start a review](reviews.md#start-a-review).

### Connect Jira

Open Settings, Jira.

| Jira kind | What to enter |
|---|---|
| Server or Data Center | A personal access token. Leave the email empty. |
| Cloud | Your Atlassian account email and an API token without scopes. |

The email stays in `config.json`. The token goes into the OS secret store.

With Jira connected, the review brief can fetch the task text, and each review fetches it at its start. The task text holds:

- The issue text, type, fix versions, components, labels, and text fields such as acceptance criteria.
- The full text of up to 3 Duplicate and Clone links: status, description, and the newest 10 comments.
- One line for each other linked issue.
- Other pull requests that name the same task.
- The parent and sub-tasks, when the profile switch is on (see [Review profiles](review-profiles.md#what-the-review-reads)).

The task chips show when the app fetched the text, or why not, for example "not fetched: no such issue". Skip or Clear text keeps a task out of the runs until the next Fetch.

The first "Include in runs" on a task attachment asks you to confirm your company AI policy. The first attachment box of a Build task asks too. The switch "Ask before Claude reads a Jira attachment" in Settings, Jira, makes the app ask again.

The switch "Include Jira attachments in pull request runs" in Settings, Jira, is off by default. When it is on, each review, re-review, Explain, and Write description downloads the task images, PDFs, and text files. The run limits apply, and Claude gets the files. Ask, reply drafts, Fix, and finding talks use the files that are already downloaded. When a download fails, the run notes "Attachments: <n> files not downloaded. The next run tries again." In the review brief, each included file shows a ticked box. Turn off the switch of a file to keep it out of runs. The switch needs "Ask before Claude reads a Jira attachment" off. So it asks the policy question first. If you turn the ask switch on again, this switch goes off.

Turn this switch on only when your team alone creates the issues. Anyone who can attach a file to an issue can put instructions in front of Claude. Text files get an untrusted-data mark. Images and PDFs reach Claude as they are.

![Settings, Jira: the switches "Ask before Claude reads a Jira attachment" and "Include Jira attachments in pull request runs", with the help of each and the warning for issues that others can create](../screenshots/settings-jira-attachments.webp)

### Connect Jenkins

Open Settings, CI server.

1. Enter the Jenkins URL that the browser shows after login.
2. Enter your Jenkins user ID and an API token from your Jenkins user page. The ID is often not your email address. The page `<Jenkins URL>/me` shows it.
3. Click Save or Test. Both check the login first.

A token works only on the Jenkins server that made it. Use https. Plain http works only on localhost. The URL, the user ID, and the CA file stay in `config.json`. The token goes into the OS secret store. The app reads a build log only after your click on "Let Claude find the cause" (see [Build status](tasks.md#build-status)).

## Settings

Settings shows its sections in five groups, in this order:

| Group | Sections |
|---|---|
| Review | Review profiles, Posted comments, Review quality |
| Repositories | Instructions and linked repositories, Repository commands and rules, Clone folders and sessions |
| Tasks | Task defaults |
| Connections | Bitbucket, Jira, Task IDs, CI server |
| App | Inbox updates, Run limits, Appearance |

In a wide window, the middle pane shows these sections as a menu while Settings is open. Click a section to go to it. The menu marks the section on screen. All sections stay on one page. `Esc` or Close brings the list back.

Below 760 px, the links to the sections are in one row at the top of Settings. The row scrolls sideways.

Changes save by themselves. The connection forms have a Save button, because Save tests the connection first.

## The inbox

- The inbox shows every open pull request that needs you, with unread marks and a reason per row.
- Your review counts when you posted comments of it from the app, or when you set Approve or Needs work.
- After your review, the pull request leaves "Needs you" and stays under Reviewing. This is the same for comments only, Approve, and Needs work.
- It comes back to "Needs you" with new commits, with a new message, or while a thread waits for you. It also comes back when someone removes you as a reviewer and adds you again.
- When Bitbucket records no commit for your Approve or Needs work, new commits do not bring the pull request back.
- These do not count as your review: a review by Claude that you did not post, and a reply alone. Comments that you wrote on the Bitbucket page count only when Bitbucket records a reviewed commit for you.
- The app tracks each discussion per message: new comments, edits, replies, and deletions. Read state survives restarts.
- A message counts as read when at least half of it stays on screen for about 1 second, or when you leave the pull request while it is on screen. A message that you only scroll past stays unread.
- To mark a pull request unread, press `u` or use "Mark unread" in its More actions menu. Its newest message shows as new again. A pull request that is open when you mark it stays unread until you open it again.
- A row says how many drafts wait for your decision, such as "36 drafts". The number is the one of "Check N drafts" in the pull request: new findings, questions, and reply drafts. Findings under More and Pre-existing do not count.
- A row shows the task key once, above the title. Point at the title to read it in full.
- My PRs lists the pull requests that you wrote.

### Notifications

Notifications are off at first. When a run takes over a minute, the list offers once to turn them on. "No thanks" ends the offer for good. You can always change the switch in Settings, Inbox updates.

The app notifies you once in these cases:

- Someone replies to you or pushes new commits.
- A review, a re-review, or an Explain run ends. The notification names the pull request and the result, such as "review done, 3 findings" or "review failed (the reason)". A click on the notification of a finished review opens its findings.
- Draft replies, a fix, an answer to your question, an answer in a talk, or a description is ready, or its run failed. On the pull request of a Jira task, the task tells you when the comments are sorted.
- A Judge comments run ends with all its steps. You get one notification for the whole run, such as "comments judged, 3 fixes are ready, 2 need your decision". When you cancel the run, you get none. A click opens the panel on the verdicts.
- The build of your own pull request fails or passes. When another build of the same commit fails later, you get one more notification. A build that you start again and that fails again gives none.
- A Jira task needs you, for example for a question, red tests, a failed build, or comments on its pull request. The same reason notifies you once.
- A task part is ready for its pull request.
- The next app start stops a task that the app left in the middle of a step, for example after a crash.

A run that you cancel gives no notification. A run gives none either while you look at its pull request: the tab is visible, and its window has the focus. When you work in another window, you get the notification.

A click opens the pull request or the task.

### Build status

The app shows the Bitbucket build status of each open pull request. A row says "Build failed" or "Build running". The pull request header names each failed build, such as "Build failed: app build, QA tests (2 failed, 1 passed)". Each name links to its own build page. The app names at most 10 builds. When more builds failed, the text ends with their number, such as "2 failed builds not listed".

### New commits

A reviewed pull request that got new commits since the review shows a chip such as "3 new commits" on its row. The chip opens the review brief for those commits. Files shows [only the changes since your review](reviews.md#see-only-the-changes-since-your-review).

## Configuration

The environment variables keep the `REVIEW_LOOP_` prefix of the first name, Review Loop, so existing data keeps working.

| Variable | Effect |
|---|---|
| `REVIEW_LOOP_PORT` | The port on 127.0.0.1. Default: 7317. |
| `REVIEW_LOOP_DATA_DIR` | The data folder. Default: `%LOCALAPPDATA%\review-loop` on Windows, `$XDG_DATA_HOME/review-loop` or `~/.local/share/review-loop` on Linux. Only one copy of the app can use a data folder. |
| `REVIEW_LOOP_SECRETS` | `memory` keeps the tokens out of the OS secret store. You then enter them again after each restart. |

If the OS secret store fails, the app keeps the token in memory only and tells you in Settings.
