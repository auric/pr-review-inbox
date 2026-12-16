# PR Review Inbox

Local-first PR review inbox for Bitbucket Server and Data Center, with AI code review by your own Claude Code CLI.

[![CI](https://github.com/auric/pr-review-inbox/actions/workflows/ci.yml/badge.svg)](https://github.com/auric/pr-review-inbox/actions/workflows/ci.yml) [![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)

PR Review Inbox is a local-first review loop for Bitbucket Server and Data Center pull requests. It runs your own Claude Code CLI on your machine and can read the linked Jira issues. One inbox shows the pull requests that need you, and AI runs draft review comments, replies, and fix proposals. Nothing posts until you click, and support for other forges may follow.

Repository: https://github.com/auric/pr-review-inbox

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.webp">
  <img alt="PR Review Inbox: the inbox, a pull request, and its AI review with a plain-word count, the refuted points, and a Not checked list" src="docs/screenshots/inbox-light.webp">
</picture>

## Why "PR Review Inbox"

The name says what the app does. It is one inbox for the pull requests that you review or that you wrote. A review is a loop: you review, the author changes the code and replies, and you check again. The app keeps each round of that loop in one place. The name names no forge, because other forges may follow. Its earlier names were Review Loop and Kierto.

## What it does

- Shows every open pull request that needs you in one inbox, with unread marks and a reason per row.
- Tracks each discussion per message: new comments, edits, replies, and deletions. Read state survives restarts.
- Notifies you once when someone replies to you or pushes new commits.
- Notifies you when a review, a re-review, or an Explain run ends, so you can work in another window. The notification names the pull request and the result, such as "review done, 3 findings" or "review failed (the reason)". A run that you cancel gives no notification. A Jira task notifies you when it needs you, for example for a question or red tests, when a part is ready for its pull request, and when the next app start stops a task that the app left in the middle of a step, for example after a crash. A click opens the pull request or the task.
- Shows the Bitbucket build status of each open pull request. A row says "Build failed" or "Build running". The pull request header names the failed build, links to its build page, and shows the counts. When the build of your own pull request fails or passes, the app notifies you.
- Lets you approve a pull request or mark it "Needs work" from its header when you are a reviewer. A second click on the pressed button clears your status. The app sends the status to Bitbucket only on your click, and the header shows your current status.
- Shows a chip such as "3 new commits" on the row of a reviewed pull request that got new commits since the review; the chip opens the review brief for those commits.
- Runs a Claude Code review on a sanitized snapshot of the pull request. The review reads the whole repository, not only the diff.
- Turns findings into drafts with a severity. You accept, edit, or discard each one, then post them as inline comments.
- Drafts replies to the threads where it is your turn. On your own pull request, it proposes fixes that you review before they touch your clone.
- Explains a pull request on its own page: what to read first, a walkthrough with links into the diff and diagrams, and the risks on their code.
- Writes the title and the description of your own pull request. You edit the proposal. It goes to Bitbucket only when you click "Update on Bitbucket".
- Builds a Jira task: Claude asks a few questions, writes a short plan, and builds the code with tests in a copy of the repository that the app owns. The pull request opens only when you click.
- Lists what the review did not check, so a gap never looks like a pass.

## Safety model

- PR Review Inbox runs on your machine and listens on 127.0.0.1 only. It checks the Host and Origin of each request, and each change needs a session token.
- Reviews use your own Claude Code CLI with your claude.ai login. PR Review Inbox removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child process.
- Nothing goes to Bitbucket until you click. PR Review Inbox posts your accepted drafts. Claude never posts.
- Claude never runs in your clone. Reviews run on a sanitized snapshot with read-only tools. PR Review Inbox never pushes your branches.
- Build a Jira task is the only part that changes code or pushes. Claude edits files only in a worktree that the app owns, the app runs only the commands that you approved, Claude runs only the commands that you allowed for the repository, and the app pushes only the branch of the task when you click "Push and open PR". It never pushes to the target branch.
- Your Bitbucket token goes into the OS secret store. It never goes into the database, logs, URLs, or prompts.
- Your Jenkins token also goes into the OS secret store, under its own name. PR Review Inbox sends only GET requests to the Jenkins URL in Settings, follows no redirect, and never gives the token to Claude.

## Requirements

- Windows or Linux.
- The `claude` CLI 2.1.302 or later, logged in with a claude.ai subscription. Check with `claude --version` and `claude auth status`.
- On Windows, Git for Windows, only when Claude runs commands in a Jira task (Git Bash).
- A Bitbucket Server or Data Center personal access token with Project read and Repository write. PR Review Inbox needs write only to post comments, to resolve or reopen threads, and to push the branch and open the pull request of a Jira task.
- `git` on the PATH.
- Bun 1.x, only to build from source.

## Install

No release is published yet. Build PR Review Inbox from source with Bun 1.x:

```sh
bun install
bun run build
bun run start
```

For one self-contained binary, run `bun run compile`. It writes `dist/bin/pr-review-inbox-<os>-<arch>` for this host.

Release binaries: when a release is published on the GitHub Releases page, download the binary for your system and start it. Each release holds one binary per target, `SHA256SUMS`, and the license files. `bun run release` makes them.

```sh
./pr-review-inbox-0.2.0-linux-x64       # Linux: chmod +x it first
pr-review-inbox-0.2.0-windows-x64.exe   # Windows
```

To try PR Review Inbox without a Bitbucket server, run `bun run demo` from source and open http://127.0.0.1:7399. The demo uses synthetic data, a temp data folder, and memory secrets.

## First run

1. Open http://127.0.0.1:7317.
2. Enter your Bitbucket URL and access token, then click Save. PR Review Inbox tests the connection first.
3. Optional: in Settings, Jira, connect Jira. The review brief can then fetch the task text. Each review also fetches it at its start. The task text of reviews and Build a Jira task also holds the full text of up to 3 Duplicate and Clone links of the issue, with their status, description, and newest 10 comments. Other linked issues get one line each. The task chips show when the app fetched the text, or why not, for example "not fetched: no such issue". Skip or Clear text keeps a task out of the runs until the next Fetch. For Jira Server or Data Center, enter a personal access token and leave the email empty. For Jira Cloud, enter your Atlassian account email and an API token without scopes. The email stays in `config.json`, and the token goes into the OS secret store. The first "Include in runs" on a task attachment, or the first attachment box of a Build task, asks you to confirm your company AI policy. "Ask before Claude reads a Jira attachment" in the same section asks again.
4. Optional: in Settings, CI server, connect Jenkins. Enter the Jenkins URL that the browser shows after login, your user name, and an API token from your Jenkins user page. Save and Test check the login first. A token works only on the Jenkins server that made it. Use https; plain http works only on localhost. The URL, the user name, and the CA file stay in `config.json`, and the token goes into the OS secret store. No feature reads build logs yet.
5. The inbox lists the pull requests on your Bitbucket dashboard. To follow another one, paste its URL into the filter.
6. Open a pull request and press `r` to open the review brief. Add a note. With two or more review profiles, pick one.
7. Click Start review, or press `Ctrl+Enter`.
8. Triage each draft: `a` accepts, `e` edits, `d` discards.
9. Press `p` to post the accepted drafts. PR Review Inbox shows a confirm first.

Settings shows its sections in five groups, in this order:

- Review: Review profiles, Posted comments, Review quality.
- Repositories: Instructions and linked repositories, Clone folders and sessions.
- Tasks: Task defaults, Repository commands and rules.
- Connections: Bitbucket, Jira, Task IDs, CI server.
- App: Inbox updates, Run limits, Appearance.

Changes save by themselves. The connection forms have a Save button, because Save tests the connection first.

## Features

### Review profiles

A profile sets the prompt, the checks, the volume, the model, the effort, the advisor, the reviewer agents, the check step, the skills, and the MCP servers of a run. PR Review Inbox ships Review and Explain. An update removes the old Security and Over-engineering profiles when you never edited them, and keeps them when you did. Skills and MCP servers come from your Claude Code config. A review gets only the skills that you tick. Claude reads a ticked skill when it applies to the change. A skill marked Always use is read first in every run. Tick the skill before you mark it. When a picked MCP tool reads your issue tracker, a review reads the acceptance criteria of the linked tasks with it, read only. The MCP dialog also lists your claude.ai connectors under "claude.ai connectors". Claude Code connects them with your login, and PR Review Inbox never reads that login. A connector that needs a sign-in shows the sign-in command and no tools. Sign in, then select "Check again". Connector tools follow the same rules as other MCP tools. A tool marked as a write is blocked. A tool without a read-only mark needs one confirm. A read-only tool starts ticked. A run goes on without a picked connector that is gone or not connected, and the run coverage names it. The run log lists the extra skills of a Build a Jira task step as available. Build a Jira task steps get all your skills and the repository's skills. A run never gets key or credential files from a skill folder, such as `id_*`, `*.pem`, `*.ppk`, `.env`, or a file that holds a private key. A skill whose SKILL.md holds a private key stays out. "Improve prompt" proposes a clearer prompt, and you see the changes before you apply them.

When you edit Review or Explain, the app keeps only the fields you changed. The other fields get each shipped update. Each changed field shows a small reset button next to its label. Its tooltip shows the shipped value, and a click sets the field back. Profiles that you add or duplicate have no reset buttons. The header of each profile shows "Shipped", "Shipped, N edits", or "Yours". A line at the top of the open profile names your changed fields. An update can change the shipped value of a field that you edited. Then the header adds "1 update", and the line names the field. "See the changes" shows both versions. "Duplicate" on a profile adds a copy of it named "<name> copy", opens it, and you can change it freely. Agent model and Agent effort default to "Same as the main run", and show its model or effort when the app knows it. "Advisor" is Off by default. With a model there, a stronger model gives Claude advice at hard points in every run of the profile, also in task steps. It uses more of your plan. The advisor must not be a Haiku model, and it must rank at or above the model of the profile and of the check step. The run log shows each advisor call, and the run details name the advisor model.

The checks add checklists to the review: Security, Threads and races, Performance, Tests, Compatibility, Simplify (what to delete), Docs and comments, Project rules, Matches the task, and the language checklists for C++, C, Python, and C#. The check step reads the code of each finding again and confirms it, refutes it, or marks it low-confidence. You can turn it off or give it its own model and effort.

"Include the Jira parent and sub-tasks" is on in the shipped profiles and in a new profile. With it on, each run of the profile adds the parent and the sub-tasks of each fetched Jira issue to the task text. An issue without a parent gets its epic instead. The parent or epic shows its key, summary, status, and description. Each sub-task shows its key, summary, and status. The run reads the parent from Jira once when it starts. When that read fails, the run continues without the parent. The task text also holds the type, fix versions, components, labels, text fields such as acceptance criteria, the linked issues, and other pull requests that name the same task.

"Stacked PRs" and "Submodule changes" are off by default. With "Stacked PRs" on, a review run of a PR that is stacked on another open PR gets the parent and child PRs and can read the parent change. With "Submodule changes" on, a review run of a PR that moves a submodule gets the commits of the moved submodule. Both apply to review runs only.

"Thorough review" is off by default. With it on, the first full review of a PR runs twice at once and merges the findings. When both runs raise the same point, the app shows it once and hides the other copy. "Details" on the run line shows "Thorough review: 2 runs at once" and the number of hidden copies. It uses about twice the Claude usage. A re-review after new commits, the own review of a Build task, Explain, and every other run kind run once.

One profile is open at a time. Settings opens the first profile, or the profile of "Edit <profile>" in the review brief. A click on the header of a profile opens it and closes the open one. A closed profile shows its kind, its shipped badge, its note, and one summary line. The summary names the model, effort, opt-in context, skills, MCP servers, and Experimental switches that are on. A closed profile also names a field that is not saved and a missing skill or MCP server.

"Kind" sets Review or Explain. Review gives findings. Explain gives a walkthrough and no findings. An Explain profile hides Checks, Show, Reviewer agents, and the check step. They keep their values, so a change back to Review brings them back.

An open profile has three groups. "What to check" holds the prompt, the checks, and "Show". The checks use the groups of the review brief: "Docs and comments", "Project rules", "Matches the task", and the language checklists wait in the closed fold "More checks". "What the review reads" holds "Public documentation", the Jira parent and sub-tasks, "Stacked PRs", "Submodule changes", the skills, and "MCP servers and claude.ai connectors". "How the review runs" holds the model, the effort, the reviewer agents, and "Uses more of your Claude usage" with "Thorough review". Its closed fold "Advanced" holds the advisor, the check step, and the turn cap. The fold summary names their values, such as "Advisor off, Check step on, Turn cap 100", or a field problem. Each switch shows a short chip with its measured result, such as "Gain not proven yet. Usage 1.25 times." Point at a switch to read the full result.

"Git history" is off by default. With it on, a review run reads the commits that wrote the changed lines, and their commit subjects. It reports a change that brings back a problem that an earlier commit fixed. It works best with a Jira MCP server in the profile. Explain does not use it.

"Show low-confidence findings" is a check box in the check step, next to "Refuted findings". It is off by default and acts only at the "Balanced" volume: a low-confidence finding above nit shows in Drafts at minor, not in the fold "More".

"Copy tools and switches to other profiles…" gives the other profiles the skills, the MCP servers, the refuted findings choice, "Show low-confidence findings", and "Blind-spot checks" of the profile. It asks first and names each profile that changes.

"Experimental" at the bottom of each profile is closed by default. Its first line says: "No switch here has a proven gain. Each chip shows the measured result." Its switches are off by default. The full result of each switch shows: the change in known problems found, the case count, and the usage, or why it is not measured. The measured switches come first. "Blind-spot checks" makes a risk that the code proves a finding. The review also checks changed tests for hangs, compares the documents of a spec PR with each other, and checks the functions behind a stated property. It costs more usage. "What else?" asks Claude once more in the same session for defects that it did not report: PR claims, spec contradictions, stated goals, and weak tests. "Thorough review" turns it off. "Companion edits and criteria" checks the edits that must come with the change and the acceptance criteria of the task. "Spec checks" makes the review check changed specs, designs, and plans for contradictions, unsupported claims, and broken goals. "Design rules" adds rules for design problems. "Helper handoff" makes the helper agents report their open questions and risks to the main run. The closed fold shows how many switches are on.

When a full review did not open every changed file, "Details" on its run line shows "Coverage: N changed files that no agent read." It lists up to 20 of the paths, and each path opens its file in Files. A longer list says how many paths it leaves out. A run from before this list shows only the count. A binary file does not count. A re-review shows no count. The count costs no Claude usage.

![Settings, Review profiles: the open Review profile with its badges, its status line, the kind, and the prompt](docs/screenshots/settings-profiles.webp)

The review brief holds the task, your note, the checks, and the volume: "Only what matters", "Balanced", or "Show everything". A change of a check or of the volume saves to the profile at once. The profile picker shows when you have two or more review profiles. It lists only the review profiles, because Explain has its own page. The line "Profile" names the switches of the profile that are on, such as "Thorough review. 2 experimental switches." A review starts only from the brief.

![The review brief with the checks and the volume](docs/screenshots/brief.webp)

### Drafts and posting

A review has two steps. The run line says "Finding problems…" and then "Checking 9 findings…". Claude looks for the answer in the code, the tests, and the task text before it asks a question. The check step also takes each question of the review. An answered question drops, a question whose answer shows a defect becomes a finding, and only a question for the author stays. The review record then has a line such as "2 questions answered by the check". It opens each question and the answer of the check. A finished review shows the time of each step. Each finding becomes a draft with its title, its code, its severity, a check chip ("Checked", "Low confidence", or "Not checked"), the case that triggers it ("When:"), the reason of the check, and its evidence. Only you see drafts until you post them. The Drafts list shows bugs first: security, concurrency, resource handling, and behavior changes, in that order. The other findings follow in the order of the run. The order never hides a finding. A posted nit starts with "Nit:". A posted low-confidence finding starts with "Can you check this?". The post confirm shows the exact text. A draft that you edited posts as you wrote it.

The Drafts header and the review record count the open drafts with the card words, for example "1 blocker · 2 minors · 4 more". The volume of the run decides what waits in the fold "More". "Balanced" puts unsure points and nits there. "Only what matters" puts everything but blockers and majors there. "Show everything" has no fold. A run keeps its view after a volume change. A blocker or major problem in unchanged code that the change touches waits in the fold "Pre-existing". The app does not post it by itself. Click "Post anyway" on its card to remove the mark and accept it. It then moves to the main list and posts with the next Post. A finding outside the diff posts in the general comment with its file and line.

The review record lists the points that the check refuted or found twice, with the reason of the check and Restore. A restored point goes back into the Drafts list and says "You restored it". A refuted point about security, concurrency, resource handling, or a behavior change never leaves the Drafts list. It shows last, with the chip "Refuted" and the reason of the check. At "Only what matters" and "Balanced" it waits in the fold, at "Show everything" it is in the main list. Set "Refuted findings" to Show last in the Check step of a review profile to keep every refuted point that way. A finding that quotes code from another changed file moves to that file when the code is there exactly once. When the check does not finish, the record says how many findings are not checked. The record also lists what was not checked and why a finding was dropped.

The check step also takes each risk that the reviewer notes. The toggle "Risks: 1 found, 1 cleared, 1 same as a finding, 1 open" opens one entry per risk with what the check found: the reason of a cleared risk, the finding that makes the same point, or why the risk stays open. A confirmed risk with a place in the change becomes a draft. Its entry names the state and title of the draft, and "Show draft" opens it in the Drafts list. A risk never posts by itself. Reviews from before the check keep the list "Risk areas: N".

![A review with its plain-word count, the refuted points, the risk list, and the Not checked list](docs/screenshots/review.webp)

![The Drafts list with check chips, accept, edit, and discard, and the More fold](docs/screenshots/drafts.webp)

After you discard a finding, its card offers optional reasons: Not a bug, Not worth fixing, Duplicate, Intended, and Wrong place. One click saves the reason. The reasons leave on your next triage action.

![A discarded finding with the reason chips](docs/screenshots/discard-reason.webp)

Settings, Review quality, counts your triage of the last 30 days per profile and prompt version: shown findings per run, the accepted share of the shown findings, discarded by reason, posted, resolved or fixed, and outdated. From prompt version 2.7, the Check column also counts the questions of the reviews: asked, answered by the check, turned into findings, and kept. From prompt version 2.9, it also counts the risks by outcome and the posted and discarded risk findings. Accepts from a fold count apart. Resolved or fixed means that the thread of a posted finding is resolved or has a "Fixed in" draft. Outdated means that the commented code changed after the post. The table "Addressed by a later change" shows, per prompt version and severity, "Addressed: X of Y posted findings (Z%)". A posted finding is addressed when a later commit changed its line or its thread is resolved. It stays pending, and out of Y, until the pull request gets new commits, is merged, or is declined. A finding that you withdrew in its thread is not addressed. It is out of Y and shows as "N withdrawn". These counts never hide or change a finding.

![Settings, Review quality](docs/screenshots/settings-quality.webp)

A review and "Review changes since" also read the answers to the questions that you posted. An answer that settles a question gets a reply draft with "Resolve after posting" proposed. The app looks for Claude's quote in the thread message and shows if it found the quote. It ticks the box only when it did. A partial answer gets a reply draft with the next question. An answer that shows a real problem gets a new finding and a reply draft that points to it. The general comment with several questions gets one reply, and it proposes the resolve only when every question is settled. Unanswered questions get no draft. Explain does not read the answers.

A review and "Review changes since" also check again the inline findings that you posted when nobody answered their threads. This step comes first: the run line says "Re-checking posted findings…", and the run log shows its calls under "Re-check". A finding that a newer commit fixed gets the reply draft "Fixed at <short hash>. Thanks." with "Resolve after posting" ticked. A finding that was wrong from the start gets a withdrawal reply draft in your voice, with the box ticked. Read this text before you post it. When Claude no longer finds the code of a finding, the card says so and names the commit that it checked. Click "Resolve thread" to resolve the thread at once, or "Keep open" to hide the card. The same commit does not bring the card back. Each other card says "from the re-check" and shows the proof of Claude. The card sits in the thread of the finding, under "Waiting on others". That thread stays closed until you open it. The run line counts the cards, for example "2 posted threads to resolve, 1 to withdraw". Nothing goes to Bitbucket before you accept a card and click Post, or click "Resolve thread". The reply posts first, then the thread resolves. Discard a card to keep the thread open. When the next run finds the point still open, it removes a card that you did not change. A thread where another person wrote the newest message gets no re-check. A finding in a general comment gets none either. One run checks at most 100 threads. Explain does not check them.

The run log shows each tool call of the review and of its subagents. The calls of the check step show under "Check".

![The run log](docs/screenshots/run-log.webp)

### Ask Claude about a finding or a question

Each finding card and each question card has "Ask Claude about this". The key `t` opens the same talk under the card, with the focus in its box. Ask why, push back, or add context, then press "Ask" or `Ctrl+Enter`. Each message is one run, and Claude reads the code again before it answers. The answer starts with "Claude keeps this point", "Claude changed this point", or "Claude withdrew this point", and gives the reason.

A changed point shows the new text on the card as a word diff against your text. "Use the new text" makes it the finding, not accepted. "Keep mine" drops it. A withdrawn point moves to the discarded drafts with its reason, and Restore brings it back. On a posted finding, the More menu of its thread has "Ask Claude about this comment". The answer can draft a reply in the thread, marked "from your talk with Claude". Nothing posts until you accept and post it. A talk takes up to 100 messages. When the finding changes while Claude works, the answer applies nothing and says so, and "Ask again" sends the message once more. `Esc` closes the talk. The talk stays for the next open, and the text that you did not send stays in the box, also after a reload.

A finding that you posted in a general comment has a talk too. The More menu of that comment has one "Ask Claude about" item for each finding in it. A reply draft from such a talk names the finding. It never resolves the comment, because the comment holds other drafts. While the comment has an open reply draft, the talk makes no new draft and says so.

You can talk about several findings and questions at the same time. Each talk runs one message at a time: while Claude answers, the talk keeps your next message in the box until the answer comes.

On a question, Claude keeps it ("Claude keeps this question"), rewords it ("Claude reworded this question"), or withdraws it when the code answers it ("Claude withdrew this question"). A reworded question shows the new text and the new reason as a word diff, with "Use the new text" and "Keep mine". A withdrawn question moves to the discarded drafts, and the answer stays in the talk. A posted question has no talk.

![A finding with the talk under it: the answer changed the point, and the card shows the new text as a word diff](docs/screenshots/discuss.webp)

### Replies

Draft replies judges each thread where it is your turn: valid, partly valid, not valid, or a question. It drafts a reply for each one, and the draft says where it came from. You edit the reply and post it. A new run never replaces a draft that you edited, accepted, or discarded. The button counts the threads that still need a reply, and the run drafts only these threads. One run takes at most 25 threads. When new messages arrive after a draft, the draft cannot post, so it shows no Accept and no Edit. The key a says why.

When new messages arrive after a draft, the draft says so. "Reply to the newest as is" answers the newest message with the same text, without a run. On a draft that you edited or accepted, "Draft again" becomes "Revise my reply": the run gets your text, keeps your points and tone, and changes only what the new messages need. The revision shows under your draft as a word diff against your text. "Use revision" makes it the draft, not accepted. "Keep mine" drops it, and your exact text stays. Draft replies revises your out-of-date drafts the same way. A fix commit puts its "Fixed in" text under your draft as a revision too.

When you post your own reply in a thread with a Claude draft, the ticked box "Also discard Claude's draft reply in this thread" discards that draft once Bitbucket confirms your reply.

Each thread with a draft or a fix shows one outcome line on top, such as Answered, To fix, Fix proposed, Fixed in X, Partly fixed in X, Already done, Won't fix, Needs your decision, Resolve proposed, or Settled. Marks on the line say "Out of date", "Resolved since the draft", "Code changed", "Waiting for push", or "Revision waiting". "Code changed" means that a push outdated the comment after the draft. It never blocks the post. When the reply and the fix disagree, for example a "Not valid" reply next to a ticked edit, a note says so. "Keep the reply" or "Keep the fix" settles it with one click.

Each thread footer has "Resolve", or "Reopen" on a resolved thread. The key x does the same on the current thread. The change goes to Bitbucket at once. A thread that another person started asks first. Tick "Resolve after posting" to resolve the thread after the reply. Bitbucket takes no reply in a resolved thread, so PR Review Inbox reopens a resolved thread first. The confirm says "Reopen thread, post reply". When someone resolved the thread after Claude drafted the reply, the draft says "Resolved since the draft", and the post leaves it out until you reopen the thread.

The post confirm lists the drafts that cannot post now in groups by reason: out of date (new messages after the draft), resolved since the draft, a fix commit that is not pushed, a commit that is not on the branch, or a review on an older commit. Each group says what to do. Each reply draft links to its thread and has its action: "Reply to the newest as is", "Reopen thread", or "Post as plain reply". A draft on an older commit shows its file line, the reviewed commit, and "Discard". Post sends the other drafts. The confirm updates while it is open. The post bar counts the out-of-date drafts and the drafts on an older commit. Its Discard discards the drafts on an older commit, and the toast offers Undo. The next "Review changes since" carries them to the new head. Ready to post also lists pull requests with only drafts that cannot post. The inbox row says "2 reply drafts out of date" when new messages or a resolve after the draft keep your drafts from posting. A draft that you accepted or edited also gives one notification when another person does that.

### PR notes

The Notes block under the description holds your notes for the pull request, such as "No retry in the client" or "Ship after the scheduler PR". "Add a note" opens a box with an optional "Waits for PR" field. It takes a number such as 45, "PROJ/repo#45" for a pull request of another repository, or a pull request link of your Bitbucket server. When the note text holds such a link, the app fills the empty field with it, and you can clear it. A note has no length limit, and a pull request can hold any number of notes. A linked PR shows a chip with its state: open, merged, declined, or not found. Delete asks no confirm and offers Undo for 10 seconds. Claude reads your notes before each review, reply, fix, and Ask run, and follows them. It says so when the code or a newer message contradicts a note.

When a kept note waits for an open PR of another repository, reviews and Ask runs also read that PR. Claude gets its description and its unresolved comments as background. It also gets the changed lines when the repository is in "Repositories Claude may read", or when the app already has a copy of it. They show the same head as the copy that Claude reads. When you picked another branch for that copy, they show what the copy lacks. The app never clones a repository only for this. For a repository that is not in the list, the fetch stops after 60 seconds, and the run goes on without the changed lines. Claude checks that your change fits them, and it gives no finding on that PR. A run reads at most 3 such PRs, newest note first. The Log footer of the run shows "PRs of your notes" with each PR, and tells what the app did not read.

![The Notes block with a kept note that waits for a merged PR, and a suggestion with Keep, Edit, and Dismiss](docs/screenshots/notes.webp)

Each run also gets a short map of the pull request: the linked tasks, the build state of the head, every thread with its outcome line, and other open pull requests in your inbox that change the same files. So a decision in one thread can change the reply in another. Draft replies can suggest a note when a thread shows your agreement or a wait for another pull request. A suggestion needs a message of yours in its thread, and Claude uses it only after you keep it. It shows on the draft card and in the Notes block with Keep and Dismiss. A draft that relies on another thread says "Based on the thread of" with a link to it.

![A reply draft that cites another thread and suggests a note](docs/screenshots/reply-note.webp)

### Thread history

The More menu of a thread has "Show history". It opens one time-ordered list under the thread: the messages, the drafts of each writer, your changes to a draft with "Show changes", the revisions, the fix results and commits, the posts that did not finish, and the current resolve. Each line from Claude links to its run log. "Hide history", or Esc in the list, closes it. Bitbucket keeps no record of reopens or earlier text, and PR Review Inbox keeps only the time of your last change to a draft.

![The thread history: a reply draft, your edit with its word diff, the fix commit, the revision, the post, and the resolve](docs/screenshots/thread-history.webp)

### Fix it

On your own pull request, the Fix list holds the open threads and the review findings. Valid threads and accepted findings start ticked. A read-only run checks each ticked point and proposes exact edits. You review each edit. Apply commits the edits into your clone and drafts "Fixed in X: <what changed>" in each fixed thread. It keeps the answer that Claude drafted there. A reply that you edited or accepted stays as it is, and the "Fixed in" text waits under it as a revision. A commit with only a part of the edits of a thread says "Partly fixed in X" and proposes no resolve. You push. Before the push, Undo removes the commit and brings back the reply draft that it replaced.

![The Fix list](docs/screenshots/fix-list.webp)

When the run gives no fix, the card says why: Already done, Not valid, Out of scope, Unclear, or Needs your decision. For the first four, the run drafts your answer to the commenter, and the card points to the draft. A decision or a risk card offers "Fix anyway", which asks the run for edits despite the note. "Don't fix…" asks for your reason, drafts a "Won't fix" reply, and folds the proposal until you Undo it. The Fix list shows the outcome of each row, and a row without a fix starts unticked.

![A thread with its outcome line, the reply draft, and the fix card](docs/screenshots/fix-thread.webp)

### Ask

Press `q` to ask a question about the pull request. The answer stays in PR Review Inbox. Nothing posts from Ask itself.

After an answer, the box is "Follow up". Claude then sees the last three questions and answers of the conversation, so a question such as "and its callers?" works. A follow-up uses the profile of the answer that it follows. "New question" starts a new conversation that does not see the earlier answers. Earlier conversations stay below under "Earlier questions". While Claude answers, a follow-up waits for that answer, but "New question" asks at once: several questions run at the same time. An answer from an older head says "The head changed since this answer." Each earlier conversation has "Follow up", which makes it the current conversation again.

A failed, cancelled, or outdated answer has "Ask again". It sends the same question once more, with the same profile, as the next turn of its conversation. Near the limit of 4,000 characters, the box counts the characters. When a paste is longer than the limit, the box keeps the first 4,000 characters and says so.

"Add as draft" makes a draft from an answer. When the answer is about one place in the change, Claude names that place, and the draft becomes a finding there: pick its severity, then "Add finding". Else the draft becomes a question for the author. The draft shows in Drafts with "From Ask" and waits for you. It posts only after you accept it and post it, as every draft. An answer from an older head offers "Ask again" instead, because its draft could not post.

### Explain this PR

Press `w`, or click "Explain this PR", to open the walkthrough page of the pull request. The page starts nothing by itself. Its one button starts a run with the Explain profile. While the run runs, the page says what Claude does. The result gives the change in one line and the files in the order to read them. Then it gives a walkthrough by theme with Mermaid diagrams, the risks, the role of each file, and the project terms. Click a diagram, or "Zoom" under it, to open it in a large view. There, "Zoom in", "Zoom out", "Fit", and "100%", the keys `+` `-` `0` `1`, and Ctrl+wheel change the zoom. Drag or scroll to move the diagram. A link in the walkthrough or a risk opens the Files diff at that line. Back returns to the page. A link that does not match the change shows as plain text. Questions for the author go to Drafts, marked "From Explain". A risk with a place in the diff has "Add as draft". It becomes a minor finding in Drafts, marked "From Explain" and "Not checked", and the button changes to "In Drafts". Nothing posts until you accept the draft and click Post. When the pull request changes, the page says so and offers "Explain again". "Copy as Markdown" under More copies the page. `Esc` or "Back to the pull request" returns to the pull request where you left it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/explain-dark.webp">
  <img alt="The Explain page: the summary, the reading order, and the walkthrough with links into the diff and a flowchart" src="docs/screenshots/explain-light.webp">
</picture>

![The large view of a diagram with Zoom out, the zoom in percent, Zoom in, Fit, and 100%](docs/screenshots/diagram-zoom.webp)

### Write description

On your own open pull request, click "Write description" beside the Description heading. Claude runs on a sanitized snapshot with read-only tools. It reads the diff, the commit messages, the linked Jira task, and your current description. It proposes a title and a Markdown description. When the project instructions give pull request rules for a format or a length, Claude follows them. Else the description has three sections: what changed and why, how to test, and risks. The prompt tells Claude to keep the parts of your description that are still true. It also tells Claude to base each statement on the code, the commits, or the task. You edit the title and the text in the form under the description. "Update on Bitbucket" writes both to the pull request. It adds the AI mark when that setting is on, and it keeps the plan link, the part list, and the related links of a task pull request. "Discard" closes the proposal and posts nothing. Someone can change the pull request in Bitbucket after the app read it. Then the app says so and loads the current text. Check it, then click "Update on Bitbucket" again.

The app records the commit that a posted description was written for. It does this at "Update on Bitbucket" and when it opens a task pull request. Then the chip "Description may be out of date" can show beside "Write description". It shows when the pull request has new commits since that record. It also shows when a reviewer asked for a change to the PR text. Hover the chip to see why. Click it to run "Write description" again. Claude then also applies reviewer requests about the PR text. "Keep as is" closes the chip and posts nothing. A pull request without a record shows no chip.

![The proposed title and description under the Description heading of an own pull request, with Update on Bitbucket and Discard](docs/screenshots/describe.webp)

### Build a Jira task

Open Tasks in the sidebar and use "Build a Jira task" with a key and a repository. "Main repository" lists the repositories of your pull requests and tasks first, then every repository that your token can push to. Type to search it. The list stops at 1000 repositories. Past it, type 2 or more characters, and the app searches all repositories on Bitbucket. No repository starts picked. The "Profile" select starts on the profile of your last task in that repository, else your default profile. Every step of the task uses that profile: its model and the MCP tools that you ticked. The "Workflow" select starts on "App steps": Claude makes each change itself. "Lead and agents" lets Claude give the build, fix, and message work to agents of the app. These agents write files and run commands. Most of these agents use Opus, so a step can cost more. The Task view header then shows "Workflow: Lead and agents". The optional "Note for Claude" box takes rules that the Jira task does not hold, such as "Read the ponytail skill first." Claude reads the note in every step of the task, after the project instructions. The note never lifts the limits of a step. The Task view header shows the note with "Edit the note". An edit applies from the next step that starts. Every step also gets all your skills and the skills in `.claude/skills` of the repository, from the base branch. A repository skill wins over your skill with the same name. Claude reads a skills index and opens only the skills that apply. The steps that write code also get the read-only git tools and no web tools. They run only the commands of "Commands Claude may run" (see below). A CodeGraph server in the profile indexes the task worktree before each step. "Read the task" shows the summary and the attachments of the issue, each with a box. Claude gets the ticked files in every step: images and PDFs up to 5 MB, and text files. Office files and archives stay listed by name only. With "Ask before Claude reads a Jira attachment" off in Settings, Jira, every box starts ticked. Else the first tick asks you to confirm your company AI policy. "Build this task" downloads the ticked files into the task. The Attachments tab of the task has the same boxes and "Include all", and a change applies from the next step. Claude reads the task and the code, then asks a few questions. Each question says why it matters and offers options, and the recommended option starts selected. "Send answers" sends your choices. After you change a choice, the form also shows "Use the recommended answers", which sends the recommended options instead. "Copy as Markdown" and "Save .md" above the questions give you the open questions as Markdown. Paste them into your own Claude Code session for a deeper answer, then answer in the app.

![The Build form with the key, the main repository, the profile, the Workflow select on Lead and agents, and the Note for Claude box](docs/screenshots/task-form.webp)

![The Task view with the step strip, the status sentence, and the questions with the recommended options](docs/screenshots/task-questions.webp)

Then Claude writes the plan. Its form follows the size. A small plan is a task card: the goal, acceptance, tests, and tasks. The card stays out of the repository and becomes the pull request description. A medium plan is one short brief in `specs/<KEY>/brief.md`: the code to change with file and line, the pattern to copy, the tests to extend, and the tasks. The brief goes into the pull request with the code. A large plan has `design.md`, `spec.md`, and `tasks.md`. The plan screen shows the size, the line count, the branch that the task will use, and the commands that the plan proposes. When the estimate is over your line limit, only large fits. "Change the limit" then sets a higher limit for this task, and the smaller sizes unlock. The plan takes them from your project instructions first, else from the repository files, and it knows the operating system of your machine. The "Branch type" chips pick the branch prefix of this task from your list in Settings, Task defaults (default `feature/`, `bugfix/`, `hotfix/`; the first one starts selected). "Other…" takes any prefix that git accepts. Branch names use the full Jira summary, cut at a word boundary over 100 characters. "Base branch" starts at your last pick in that repository, else at its default branch on Bitbucket. Type in it to search the branches of the repository. A new base after the plan exists asks once, then writes the plan again and keeps your answers. When the branch already exists on the server, you pick "Continue on" it (the default: the app builds on top of its commits and never overwrites them) or "Start a new branch" with the next free name, such as `-2`. You pick the commands, edit a name, kind, time limit, or command line, move a command up or down, remove a command, or add one, and approve the plan. The commands show in run order: setup, build, test, then lint. Inside a kind, the saved commands of the repository come first, then the new ones of the plan, and a move keeps a command inside its kind. Setup runs once per worktree. A failed build skips the test and lint commands. Each row says "Runs here" or "Not found on this computer". A path in the repository, such as `build/unittests`, gets its check when it runs. The approval refuses a ticked command that this computer does not have, and two commands with the same name. A saved command that Claude did not use starts unticked. A placeholder such as `<dir>` gets a warning. "Time limit (min)" is 60 minutes for setup and build and 10 minutes for test and lint by default, and 4 hours at most. Claude proposes a longer limit only for a command that downloads or builds much, and the row shows its reason. Settings, Repository commands and rules edits the saved commands of each repository. Edit changes a plan file before the approval.

![The plan screen with the size, the branch type chips, the base branch, and the commands that the app runs, each with Runs here](docs/screenshots/task-plan.webp)

Before you see a new plan, a second read-only Claude run checks it against the code at the base commit of the plan. The task row shows "Checking the plan", and the plan waits until the check ends. A blocker or major problem starts one more plan run that fixes the plan. That run starts no further check. The plan screen then says what the check found, for example "Claude wrote the plan again to fix 1 problem of the check." The Plan tab lists the contracts and risks of the plan, each problem of the check with its fix and the answer of the repair, and the app checks. In a task with sub-tasks, a problem shows the key of its sub-task. Problems never block the approval. A failed or stopped check says "You can still approve the plan." The Log tab names the runs "Plan check" and "Plan again after the check". Turn "Check each plan with a second Claude run" off in Settings, Task defaults to skip the check.

![The Plan tab with the contracts and risks, the plan check with the answer of the repair, and the app checks](docs/screenshots/task-plan-check.webp)

The Spec tab shows the plan files. Each file has a Copy button, and "Copy all" copies every file under its file name, such as `# card.md`. The task key in the task header opens the Jira issue in a new tab when you set "Task link" in Settings, Task IDs.

![The Spec tab with card.md, its Copy button, and Copy all](docs/screenshots/task-spec.webp)

One Claude run builds the open tasks of a part. Claude writes the tests of each task first, then the code, and ticks the task in the plan file. "Test files" in Settings, Repository commands and rules sets which files count as tests, one glob per line, with .gitignore rules. Empty means the defaults. The defaults are the folders `test/`, `tests/`, `unittest/`, `unittests/`, `__tests__/`, `spec/`, and `testing/`, and the names `*_test.*`, `*_tests.*`, `test_*.*`, `*.test.*`, `*.spec.*`, `*Test.*`, `*Tests.*`, and `*_unittest.*`. Your list replaces the defaults. A part that changed no test file gets the note "Claude added or changed no test file." After the run, the app runs your approved commands and shows each exit code and output in the Log tab. The output of a running command shows there while it runs. A command that cannot start shows why, such as "Not found: .venv/bin/python". A test or lint command after a failed build shows "Skipped: build <name> failed" and counts as red. A command that runs past its time limit stops and shows "time limit 10 min". When a setup command reaches its limit, the task says so, and "Change the time limit" opens the commands with that limit selected. After a save, click Continue or "Run setup again". A check that reaches its limit stops the same way, and Claude gets no fix run for it. After a save, click "Run the checks again". Before the first step of a part, the app runs the build, test, and lint commands once on the part base. The Log tab shows this run first, as "Red before this task" when a command already fails there. When checks fail, Claude gets their output in a fix run, and each failing command is marked "Also red on the part base" or "New". A command is "Also red on the part base" only when it failed there with the same error lines. An output over 64 KB also keeps its first error lines above its end. When every failing command has the same failure on the part base, the task stops once and asks you. When the app version or the setup commands changed since that run, the app does not compare with it. After an app update with the same setup commands, the same errors still stop the task once, and the app does not run the part base again. When the part has no work yet, the app runs the checks on the part base again after such a change, and after a change of the check commands. Continue in More lets the fix runs start. A fix run that changes no file stops the task too. A command that cannot start on this computer, or that reaches its time limit on the part base too, stops the task with no fix run. Change the command in Settings, Repository commands and rules, then click "Run the checks again". When the command is a path that setup makes, such as `.venv/bin/python`, the stop also offers "Run setup again". Each stop with red checks has "Run the checks again" in More, which starts no fix run. When a fix run reports a broken command, a missing tool, or a network fault, and the check output holds the line that Claude quotes, the fixes stop too. Green checks give one commit with your name and email, with the ticked tasks in its message. A part over its line budget gets a note on the commit and does not stop. A commit holds Claude's changes and the plan files. A tracked file that only your setup or check commands changed, such as a build stamp, stays out of the commit. New files from your setup or check commands, such as `.venv/`, stay out too. These files stay on disk as the commands left them, and the commit row names them. A file that Claude wrote with its Write or Edit tool goes in, also when a command rewrote it later. A tracked file that a Claude Bash command changed goes in, unless your setup or check commands changed it first. So a stamp that a Claude Bash build writes before any check rewrote it goes in, as before. This happens after "Start this part again", because the checks on the part base do not run again. A command that rewrites a file that the app never commits, or a file of a read-only repository, still stops the commit, as before. The setup commands run before the first step, again when you change them, and again after a reset removed a file that they made. A reset that restores a tracked file that they changed runs them again too. "Run setup again" in More runs them at once. On Windows, when a failed setup or check prints a file lock error such as "Access is denied", the task tells you to run it again. If setup often fails with "Access is denied" on Windows, ask your IT team to exclude the `tasks` folder in the data folder from antivirus scans. The switch "Shared task folder" in Settings, Repository commands and rules gives each command the variable `REVIEW_LOOP_TASK_CACHE`: one folder per task, shared by all its parts, so a setup script can keep its downloads there. Each command gets an empty home folder, so caches in the home folder do not survive. The app sets no CI variable, as a normal clone has none. The part repo has a .git folder, as a normal clone has. A hook that your build installs never runs on the app's commits. At the end, Claude reviews its own change and fixes the points that its check confirms. The task view always says in one sentence who must act, with one main button. Hold stops a part while Claude builds or fixes it and keeps its work. Continue on the part row goes on. Stop works at any step. Continue goes on from where the build stopped and keeps the work: the next Claude run reads the earlier work in context/continue.md, and a task that Claude ticked is not built again. A failed run, a run that reached its turn cap twice, and a run that sent nothing for 15 minutes wait on their part with Continue; the task does not stop. A run at its turn cap goes on once by itself. A long command output can go to the ./scratch folder of the part. A file that Claude leaves for you in the ./out folder of the part stays: the app keeps a copy of up to 20 files per run, each up to 10 MB, and never copies a link. The Log tab lists them under "Files from Claude" with a Download link, and names the files that it did not keep. After a step changed a path that Claude may not change, the app undoes only that file and keeps the other work, and Continue goes on from there. After an app restart, each part that worked waits with "Needs you: the app restarted" in the Tasks list and "Needs you: the app stopped during the work on part 1. Continue goes on from there." in the task view. Continue keeps the work when the git state and the files pass the app checks. Else Continue starts the step again from the last commit and keeps the dropped changes as a patch file. When Claude changes the plan, "Review the change" shows it. "Accept the change" commits it. "Reject" runs the step again and tells Claude that you rejected the change. After the PR opened, a reason such as red tests or a review blocker has "Leave it". It brings back the reason before your instructions, or clears it.

Claude never plans a step that it cannot do in its sandbox. Examples are a merge, a Jira move, a CI job, or a secret. The plan file lists these steps under "Outside Claude", each with its owner: you or the app. After the approval, the Task view shows them in a checklist. A build run can find that an open task needs you or the app. Then the app marks the task `[-]` in the plan file and adds it to the checklist. The part goes on without it. Click Done or Waive on each step, or Reopen to undo. The task ends when its PRs merged and each step is done or waived.

Claude decides a small detail itself when the code, the plan, or your answers settle it. It also decides when a later change is cheap. It goes on and lists each such detail under "Decisions Claude made" on the Task view. Each row shows Claude's reason and the other way. Nothing waits for your answer. If you disagree with a decision, click Change. It opens the other options and a note, and sends your choice to Claude as a Tell Claude message. Change works while Claude builds the task and when the task is ready. Claude asks only when a choice changes behavior that users see, a contract, data, or the scope. Such a question waits in the Questions form. A new task of the same Jira key reads the answers of the earlier tasks of that key. Claude lists each earlier answer that it uses under "Decisions Claude made".

![The change is ready and checked by Claude, with Push and open the PR, the build progress, the decisions Claude made with their reasons and Change, the Outside Claude checklist, and the Log tab](docs/screenshots/task-build.webp)

"Push and open the PR…" opens a dialog. Claude then writes the title and the description of the pull request. Claude reads the diff, the commit messages, the task text, and the plan. It follows the pull request rules of the project instructions, as "Write description" does. It runs on a sanitized snapshot with read-only tools. While it writes, the fields hold the plan text. The title keeps the key, such as "ABC-12:", as fixed text. The key text follows the PR title format of the repository. Edit the title and the description as you like. "Push and open PR" works at any time and sends the text that the fields show. Below your text, the app adds the plan link or the task list, and the related pull requests. If Claude cannot write the text, the dialog says why. The dialog keeps the text of Claude for each commit, so a second open starts no new run. "Write the text again" starts a new run, for example after you change the project instructions. It drops your edits, and the fields keep the last text of Claude until the new text comes. The spec pull request of a plan keeps its plan text.

![The open-PR dialog of a task part: the key as fixed text before the title that Claude wrote, the description with What changed and why, How to test, and Risks, and the reviewers](docs/screenshots/task-open-pr.webp)

![The Log tab with a Code run that left one file in ./out, listed under Files from Claude with its size and Download](docs/screenshots/task-files.webp)

The Log tab lists the commands that Claude ran in a run with the Bash tool. Each command shows the end of its output folded, with a Copy button, and the list updates while Claude works. The app keeps the last 4 KB of the output of each Claude command. Each command row of your approved checks has a Copy button too, which copies the last 64 KB of its output.

![The Log tab with the commands that Claude ran, one output open, and its Copy button](docs/screenshots/task-shell-output.webp)

When setup or a check fails, "Let Claude find a fix" asks Claude for the cause. It is in More of a failed setup or failed checks. When the failing checks also failed on the part base, it is the main button. Claude reads the output and may run the failing command. It changes no file, because it has no Edit or Write tool. The app puts back each file that a Bash command of the run changed, and a new file of the run goes. It keeps a patch file of those changes and notes it in the Log tab. After an app restart in the run, the app does the same before Continue. When the output holds the line that Claude quotes, the task says the cause. The cause is a fault of this computer, or the change of the part. Else the task says "Claude found no fix." The Log tab shows the run as "Find a fix", with the cause, the quote, and what Claude says. A part gets three of these runs after its last start. Then the button goes, and the task says "Change the commands in Settings, Repository commands and rules."

![Let Claude find a fix as the main button, and a Find a fix row with its cause in the Log tab](docs/screenshots/task-repair.webp)

Claude can also find that an approved command is wrong, such as its argument list or its time limit. Then it proposes a new command, and the task says "Claude proposes a command change." The panel shows the old and the new argument list, with each removed item struck through and each added item marked. It also shows the time limits, each variable that an `env` command sets, and why Claude proposes the change. Pick Approve or Discard for each change, then click Continue. The app saves a command only after you approve it, and it runs nothing before that. The change applies to every task of the repository, as in Settings, Repository commands and rules. After an Approve, the part goes on and runs the changed commands. When you discard each change, the task asks you again as before. A change goes when you stop the task or start the part again. Approve gives an error when the command changed in Settings after Claude proposed it. A proposed command cannot name a path in the folders scratch, context, or out of the task. Its program cannot be a file of the repository that the task added or changed, or that git does not track. An `env` command in a proposal cannot set the variable CI. Claude cannot remove a command or add a command other than a setup command. The app drops such a change with a note in the Log tab. The app never changes your repository to make a command work.

![The panel of a command change with the old and the new argument list, the time limits, and Approve or Discard](docs/screenshots/task-command.webp)

#### Run limits

Settings, App, Run limits holds "Run time limit" and "Runs at once". Settings, Task defaults, Task run limits holds the other limits. "Plan turns", "Session context cap", and "Session run turns" are in its closed fold "Advanced limits". Each value applies to runs that start after the change.

- "Run time limit": Claude stops a review, Explain, Ask, Fix, interview, or plan run after this time. Default 60 minutes, from 10 to 240. A review that passes this time keeps the findings in its notes so far: a short run of at most 5 minutes reads the notes, and the check then checks those findings. The message of a run that passes this time links to this setting.
- "Interview rounds": Claude can ask questions in this number of rounds before it writes the plan. Default 2, from 1 to 5. Round 1 asks at most 8 questions, each later round at most 4.
- "Test-fix tries": Claude tries to fix red tests this number of times. Then the task waits for you. Default 3, from 1 to 10.
- "Plan turns": the plan run stops after this number of turns. Default 80, from 20 to 500.
- "Session context cap": when the Claude session of a task part has a larger context, its next run starts a new session. Default 100,000 tokens, from 20,000 to 500,000.
- "Session run turns": one Claude run of a task part stops after this number of turns, and the app continues it once by itself. Default 500, from 50 to 1000.
- "Runs at once": Claude runs at most this number of runs at the same time. Reviews, Explain, Ask, talks, Fix, and task steps share it. Default 3, from 1 to 10. Builds of 2 or more sub-tasks at once run beside it. More runs use your Claude usage faster. One Thorough review uses one slot but runs two Claude processes.

A review, Fix, reply drafts, Explain, Write description, or "Ask the session" run holds its pull request alone. Questions and talks share a pull request: several of them run at the same time. While a run holds a pull request, these buttons of that pull request are off and say why: Start review, Ask, the Explain button, "Propose fixes for <n>" in the Fix list, Ask in a talk, and "Ask the session". An example: "Claude is reviewing this pull request." While a question or a talk runs, Start review and the other buttons that hold the pull request wait too. An example: "Claude is answering a question on this pull request." When every slot is in use, the same buttons of the other pull requests are off too. Their note names the limit and up to 3 running runs, for example "Claude runs 3 runs at once, your limit. Running: Review of PROJ/repo #12, Ask of PROJ/repo #14, and Build step of ABC-7." The buttons come back when a run ends. Another start, such as Draft replies, that finds no free slot says so in a message. A task step that finds every slot in use waits with "Waiting for a free run slot" and starts when a run ends.

![Settings, Task defaults: the branch prefixes, the plan check switch, the task run limits, and the closed fold Advanced limits](docs/screenshots/settings-tasks.webp)

#### Commands Claude may run

Some steps need a command of their own, such as a build on a remote Linux host over ssh. Each repository has a list "Commands Claude may run". Each entry is a pattern, such as `ssh build1 *`, with a reason. A `*` matches any text. Only the tests, code, fix, and Tell Claude steps can run these commands. The questions, the plan, the conflict step, and the own review never run a command.

The plan proposes the commands that the steps need, each with Claude's reason. The plan screen lists them with a tick each, after the patterns that the repository has already ("approved before"). Untick a pattern, edit it to make it narrower, or add one. The ticked patterns join the list of the repository when you approve the plan.

![The plan screen with the commands that Claude proposes, each with a tick, its reason, and the warning of an interpreter pattern, then the first-use warning of the app commands](docs/screenshots/task-plan-commands.webp)

When Claude Code refuses a command that a step needs, the step stops and the task says "Claude asks to allow a command.". The row shows the pattern, the refused command, and Claude's reason. Pick one choice for each command, then click "Continue". The step runs again from the last commit.

- "Allow once": only the next run of this step can run it. This is the default.
- "Allow for this repository": the pattern joins the list, so each later step can run it.
- "Refuse": Claude does the step without it, or asks you a question. Claude does not ask for that pattern again in this task.

![A task that waits: Claude asks to allow a command, with the refused command, the reason, and the three choices](docs/screenshots/task-allow.webp)

Settings, Repository commands and rules also shows the task rules of each repository under "Plan and pull request rules": "Plan folder" (the folder of the plan files of a new task, `{key}` stands for the task key, default `specs/{key}/`), "Line budget" (the changed lines of one part PR; over it, the commit row gets a note), "Approvals needed" (a part PR passes its gate with this many approvals and no failed or running build), "Open PRs at most" (how many stacked part PRs of a large plan that you approve yourself can be open at once), and "Excluded files" (globs that do not count against the line budget; empty means the lock files). Each rule saves as you type. A value out of bounds shows its problem at the field and stays unsaved. A value that a task sets for itself wins over the rule.

Settings, Repository commands and rules edits the list of each repository. A closed repository row shows a summary, such as "3 commands, Allowlist, 2 patterns". "Repository settings" in the task header opens the row of the task repository. Each pattern says where it came from: a plan, a request, or you. "Longest command" sets how long one command can run (10 minutes by default, 60 at most). The mode switch has three modes. The line under it names what the mode blocks.

- "Allowlist" (the default): Claude runs only the commands that match a pattern of the list. Claude can always run grep, rg, and read-only commands such as ls and cat. Claude cannot run `cd` or read files outside the folder of the step, so it uses a folder option, such as `make -C repo`.
- "Most commands": Claude runs every command, except the fixed deny list. Only a saved pattern for ssh lifts the block of its program, and then every ssh command runs. Claude can run `cd repo` before a command, such as `cd repo && bun test`.
- "Unrestricted": Claude runs every command as you, except git and commands that name the Bitbucket or Jira host. Claude can read and write any file that you can, also your keys and the app data. Claude can run `cd repo` before a command.

The deny list matches the command text only. So a command such as `bash -c 'git ...'` can still run git in Most commands and Unrestricted. The app guards the result. Before each step, it saves HEAD, every branch and ref of its copy of the repository, and its git config files. After the step, it compares them before any other git command runs. When a step changed one of them, the app restores it and keeps the files that pass the path check. The task then waits with "Needs you: Claude changed git state during the run. The app restored it." The Log tab lists what changed. Continue goes on with the kept files. A commit that Claude made never reaches a push. Git in a step reads no system git config. It reads an empty file of the app in place of your global git config. So your stored git login does not apply by mistake.

A change of the mode applies to the next step. A running step keeps its mode. The switch "Claude may run the approved checks" lets the tests, code, fix, and Tell Claude steps run the build, test, and lint commands, also with an empty list. It is off by default and shows the warning first. A command with a character other than letters, digits, and `_ . / : = @ % + , -`, or one that the deny list refuses, gets no rule, and the step notes name it. The task header says which list applies, such as "Commands: allowlist, 2 patterns, 1 approved check", "Commands: most commands", or "Commands: unrestricted". The Log tab lists the commands that Claude ran in each step. The run log shows each command with the end of its output. A refused command says why: "Refused by the allowlist" (allowlist mode only), "Refused by the deny list", or "Refused by a Claude Code safety check" when Claude Code refuses it for its own reasons, also in Most commands mode. Claude changes files only with its Edit and Write tools. A new file that a Bash command writes stays out of the commit. The step notes name it, and the next step gets the line "Write <path> with the Write tool, so it is committed."

![Settings, Repository commands and rules: the section heading, the repository row with its summary, the plan and pull request rules, the commands that the app runs with their time limits and the shared task folder, the test files field with the default globs, and the commands that Claude may run with the mode and its help, the switch of the approved checks, the patterns, and the longest command time](docs/screenshots/settings-commands.webp)

Read this before you allow a command:

- Claude runs each allowed command as you, with your files, your SSH keys, and your network. A pattern can match more than you expect.
- A pattern for an interpreter, such as `python`, `node`, `bun`, or `make`, lets Claude run any code. The list marks such a pattern.
- Text in a Jira task, an attachment, or a comment can tell Claude to run a harmful command. The deny list and the Log tab only reduce mistakes. They do not stop an attacker.
- In allowlist and Most commands mode, the deny list refuses git, the Bitbucket and Jira hosts, the credential-store tools, network programs that no pattern names, and reads of the app data and `~/.ssh`. With Most commands, only an ssh pattern lifts a network program. Unrestricted refuses only git and the Bitbucket and Jira hosts. The deny list checks only the text of the command.
- The first pattern of a repository, or the first use of "Claude may run the approved checks", asks you to confirm this warning. "Most commands" and "Unrestricted" ask each time you turn them on. Use them only for repositories and tasks that you trust.
- Stop ends each command that Claude started on your machine. A process on a remote host goes on, so the app tells Claude to wrap each remote command in `timeout`.

The task stops and says why when it needs you: the tests stay red after 3 fixes, a failing check also failed before the task, a fix step changed no file, its own review still finds a point after 2 fixes, the change is over your line limit ("Keep one PR" or "Change the limit"), Claude asks a question, Claude wants to change the plan, or a step wrote a file that the app does not commit. "Fix the small points too" fixes the minor points of its own review. When the change is ready, "Push and open the PR…" shows the branch, the target, the reviewers, and the line count. "Push and open PR" pushes the branch and opens the pull request. While the task waits for the review, the status also gives the Bitbucket build: "The build runs." or "The build passed.". When the build fails, the status says "The build of your PR failed: <name>." and the task needs you. A build line under the status links to the build page. "Close the task" ends it. Its branch and pull request stay. A message with "Undo" shows for a few seconds after Close. Press F6 to reach it with the keyboard. A closed task shows "Reopen the task". Undo and "Reopen the task" put the task back in the state before Close, with its plan, its work, and its reason. Each part then starts a new Claude session. A task whose pull requests merged cannot open again. A new build of the same key makes a new task.

Each wait after the build started has the box "Tell Claude" under the main button. Write what Claude should change, then click "Send to Claude" or press Ctrl+Enter. Claude makes one change step. The app then runs your commands, commits the change, runs its own review, and waits for you again. When you ask a question, Claude answers it in the Log tab and changes no file. The box keeps your text and waits while a step runs. Stop ends the step, puts the files back at the last commit, and puts your text back in the box. The app never runs a command from the text, such as "push" or "rebase": pushes and other git actions stay buttons. The Log tab shows each send as one group "Your instructions" with your text, the result, and its steps.

When the base branch of the task has new commits since the branch point, the view says how many and offers "Update from <base>", for example "Update from release/2.1". The update always uses the base that you picked for the task, never the default branch. The view also offers it when Bitbucket reports conflicts in the pull request, or when Claude says that a change needs the newest base. The app checks the base when a build or a send ends, when you open the task, and when you click "Push and open the PR…". When the base moved, "Push and open the PR…" shows the update first, and "Push and open the PR as is…" in More still opens the dialog. Before the first push, the update rebases the task branch on the new base. After the first push, it merges the base into the branch, so the next push needs no force. Claude resolves conflicts in a step that may change only the files with conflicts. When a conflict marker stays, or Claude cannot resolve a file, the update stops and says "The branch is as it was." with "Try again". When your tests fail after the update, "Undo the update" in More puts the branch back. The update pushes nothing.

When the base branch of a task is deleted on the server, the build stops with "Needs you: develop no longer exists in PROJ/repo." and "Pick a base branch". Pick another branch in the field under the status. This works until the first push or PR of that repository. Before the first part, the build starts from the new branch. After that, the view says "The base branch is now main." and the PR waits for "Update from main". The update moves only your commits onto the new branch, also when it is behind the old one.

![The change is ready, the base branch has a new commit, and the Tell Claude box waits under Update from the base](docs/screenshots/task-update.webp)

When colleagues comment on the pull request of a task, the view says "3 comments on the PR wait for you." with "Sort the comments". Claude then drafts a reply for each thread and puts threads with one cause into one group. The view lists the groups. Each group has the choice Fix, Push back, or Reply only. Fix is the default for a valid comment, Push back for a comment that is not valid, and Reply only for a question. "Send 2 groups to Claude" sends the Fix groups to the Claude session of the part. Claude fixes each thread or pushes back with a reason. The app runs your commands, commits the fix, and runs its own review, as for "Tell Claude". Each fixed thread gets the reply draft "Fixed in <commit>: <what changed>", and each push-back gets Claude's reason as its draft. Accept or edit the drafts in the pull request as usual. Then the view offers "Push and post 2 replies". One confirm shows the branch and each reply. The app pushes first, then posts the replies. A "Fixed in" reply waits until Bitbucket shows its commit. The comment text never goes into the Tell Claude box, and Stop does not put it there. On the pull request of a task, Fix opens the Task view, because the task owns the branch. When a comment asks for a change to the PR text, the part row in the Plan tab shows "Description may be out of date". Its click opens the pull request, where the chip starts "Write description".

When the build of a task pull request fails, the view says "The build of your PR failed: <name>." with "Let Claude fix the build". Paste the end of the build log into the dialog and click "Send to Claude". The app reads no build server. Claude reads the log as data in the session of the part and finds the cause. When the code is at fault, Claude fixes it, and the app runs your commands, commits the fix, and runs its own review. Then the view offers "Push to <branch>". Nothing pushes before that click. When the cause is outside the code, Claude changes no file. The view then says "Claude says the build failed outside the code: <line>." with "Go to the build", which opens the build page in your browser. The Log shows the cause and the line that Claude quotes, and says when the app did not find that line in the log. The app keeps only the last 64 KB of the log.

A task can change more than one repository. When the main repository has submodules, the plan screen lists each repository of the task. Each row says what Claude may do there: "Can change", "Read only", or "Not available", with the reason. A first-level submodule on the same Bitbucket server can change when your token can push to it. A nested submodule stays read only, and a submodule of another server stays an empty folder. Each repository that the task changes has its own "Base branch". The plan can also need another repository that your token can push to. Then the plan screen says "Claude proposes another repository: <name>." with the reason. "Add" takes it into the task and writes the plan again. "Skip" keeps it out.

![The plan screen of a task with a submodule: each repository with its access, a base branch for each one that can change, and a proposal with Add and Skip](docs/screenshots/task-repos-plan.webp)

When the build changes several repositories, "Push and open 2 PRs…" opens one dialog with a row per repository, the submodules first. Each row shows the branch, the base, the file and line counts, and its own reviewers. The title and the description of Claude go to the pull request of the main repository. "Push and open 2 PRs" pushes every branch first. Then it opens the pull requests, the submodules first. Each description links the other pull requests. The rows show "Pushing", "Opening the PR", "PR #12 open", or "Failed: <reason>". An open row also shows its build status. A failed row has its own "Try again", and a retry never opens a second pull request. When a submodule pull request merges, the view says that the main repository still points at the task branch commit. It offers "Point <repository> at the merged commit". The click commits the new pointer and pushes the main branch with a lease. When Bitbucket does not name the merge commit, the view asks to point at the newest commit of the submodule base instead.

![The dialog that pushes and opens the pull requests of a repository and its submodule, with the title and the description of Claude, and one row each with its reviewers](docs/screenshots/task-repos-prs.webp)

A Jira task with sub-tasks builds each sub-task as its own branch and pull request. "Read the task" says how many sub-tasks the issue has, such as "ABC-10 has 4 sub-tasks: 2 open, 1 in progress, 1 done.". "Build the sub-tasks, one PR each" starts selected when one sub-task is not done. "Build ABC-10 as one task" keeps the normal flow. The form lists the attachments of each open sub-task with a box each. The Attachments tab of the task groups the files by issue: the parent first, then each sub-task in plan order. Each group shows the key, the summary, and the file count. A sub-task without files has no group. Claude writes one plan for all sub-tasks. The plan screen has one row per sub-task in Jira order. A done sub-task says "Done in Jira. The app skips it.". A sub-task with an open pull request says "In review outside the app: PR #41 from <branch>. The app tracks it.": the app follows that pull request and never pushes to its branch. With two open pull requests, you pick the one that the app tracks. Each other row shows its line count, its branch, and a "Starts" select: from the base, on top of another sub-task, or after another sub-task merges. Claude says why under each row. A sub-task starts from the base only when Claude says why it touches no code of the earlier sub-tasks. Else it starts on top of the sub-task before it in Jira order, and a line under the list says so. You can change each select. "Open PRs at once" (1 to 20) limits how many pull requests of the task can be open. Claude proposes a number with its reason. "Parts that build at once" (1 to 3, default 2) sets how many sub-tasks Claude builds at the same time. 1 builds one sub-task after the other. The Tasks list names each part that builds, such as "Building parts 2 and 3 of 4". "Ask Claude again" in More writes the plan again with your text. The approval pushes nothing.

![The plan screen of a task with sub-tasks: a done sub-task, and three sub-tasks with their start, the reason of Claude, and the branch](docs/screenshots/task-subtasks-plan.webp)

The build makes sub-tasks that do not wait for each other at the same time, up to "Parts that build at once". A sub-task on top of another one waits for the pull request of that sub-task. With 2 or more, each build runs beside your reviews, so a review never waits for a build. When one sub-task needs you, the other builds halt after their current step. A sub-task that needs you too keeps its reason, and its row says so with "Who acts: You". You act on the reasons one after another, and one "Send answers" answers the questions of all sub-tasks. The build goes on when no reason is left. Continue goes on with all of them. Stop stops every build of the task. The task view lists every sub-task with one sentence, who acts, and its Jira status, such as "Ready. Open its PR.", "In review by Anna.", or "Waits for ABC-12 to merge.". The status, the main button, and the Tell Claude box belong to the sub-task that the view shows. A click on a row shows that sub-task. A part that waits for a review of the part below has "Start now", after one confirm. When the part below merges, the view says what comes next: "Move ABC-13 to develop" after a merge commit, or "Update from develop" first after a squash merge, then "Push and move to develop". Each step asks one confirm before it changes a pull request. The app never force-pushes. New commits after the push go to the server with "Push to <branch>". A row says when Jira does not fit the pull request, such as "Jira says To Do, but the PR is open.". "Move in Jira…" in the More menu of each row lists the moves that Jira offers. The status changes only when you click "Move in Jira" in that dialog. "Read Jira again" reads the texts and statuses again. The app reads the Jira statuses when you open the task and during the sync, at most every 5 minutes. A sub-task that someone adds in Jira after the approval gets the row "ABC-17 is new in Jira." with "Add to plan". After one confirm, Claude plans a pull request for the new sub-task only, and the view shows the changed plan with "Approve the changed plan". The app adds the part only after that approval, and the other parts stay as they are. A sub-task that Jira no longer lists says "Removed in Jira.". A part that waits for its build then has "Drop". An open pull request stays open: close it in Bitbucket.

![The task view of a task with sub-tasks: the shown sub-task is ready, and the list gives each sub-task with its sentence, who acts, and its Jira status](docs/screenshots/task-subtasks.webp)

In My PRs, the row of a task pull request names the task, the part, and the task status, such as "Task ABC-42: part 2 of 4 · waiting for review". A status that needs you is bold, with a mark. The pull request of a spec has no part number.

![My PRs with the pull request of a task part: the row names the task, the part, and the task status](docs/screenshots/task-pr-row.webp)

What keeps this safe:

- Claude edits files only in a git worktree in the data folder of the app, never in your clone. It has no web access, and it runs only the commands of "Commands Claude may run". It can start one agent of the app, rl-explorer, which only reads and searches files. A task with "Lead and agents" can also start its agents in the build, fix, and message steps. These agents write files and run commands with the limits of the step. They cannot start other agents. The run log shows the calls of each agent under its call. The worktree hides `.claude/`, `.mcp.json`, CLAUDE.md, AGENTS.md, and git hook folders. A step that writes such a file, or a file outside the worktree, loses only that file. A patch file holds it, and the task waits for you.
- The app runs only the commands that you approved, as argument lists without a shell, with no token in their environment. The first build in a repository asks you to confirm a warning: the commands run code that Claude wrote, and on Windows nothing limits what that code can read or reach.
- Nothing goes to Bitbucket before "Push and open PR" or "Push and open 2 PRs". The app pushes only the branch of the task, never the target branch, and always with a lease, so it never overwrites the push of someone else. "Point <repository> at the merged commit" pushes only after its click.
- Claude never runs git. "Tell Claude" sends your text to Claude only, and every git action stays a button. When you ask in "Tell Claude" to rebase, merge, or update from the base, the box shows "Update from <base>" and "Send to Claude anyway". A failed update puts every repository of the task back at its commit before the update.

This version builds small, medium, and large tasks. Small and medium give one pull request with the code in each changed repository. A small pull request lists the tasks of its card below the dialog text. A medium one links the brief. A medium or large plan shows "Plan review" under its size. "I approve the plan myself. Colleagues review only the code PRs." builds a large plan as stacked part pull requests, one after another. Part 1 starts from the target branch. Each later part builds on the branch of the part before it, and its pull request targets that branch. A part waits for the review of the part below it, and "Start now" overrides the wait. Each part gets the task card of its own part of the plan. Its pull request lists the tasks of that card. The Task view lists the parts, such as "ABC-10 (2 of 3)", under "Parts: 3, one PR each". "Colleagues review the plan first, in a spec PR." first commits the plan files on the branch `<prefix><KEY>-spec`. The Task view lists it as "ABC-10 (plan)" above the code parts. "Open the spec PR…" pushes it and opens its pull request into the target branch. Colleagues comment on the plan there, and "Tell Claude" or the PR comments change only the plan files. The approvals that the repository needs start code part 1 on the spec branch, and its pull request targets that branch. "Start without approval" starts it before, and "Build without a spec PR" builds it on the target branch instead. When an update from the target branch changes the parts of the plan, the spec part waits with "Needs you: main changed the parts of the plan of ABC-10.": stop the task, or build without a spec PR. An open spec PR needs a decline in Bitbucket first. When code part 1 already has its pull request on the spec branch, "Build without a spec PR" moves that pull request to the target branch after your confirm. Bitbucket can remove its approvals. When the spec PR merged and the target branch changed the parts, Stop is the only exit. A large plan changes one repository only. The task notices no merge by itself yet: close it when its pull request is done. A commit after the pull request opened, from "Tell Claude", the PR comments, or an update, stays local until you click "Push to <branch>" or "Push and post N replies".

![A medium task that colleagues review first: the plan part ABC-10740 (plan) is in review as a spec PR, and the code part waits for its approval](docs/screenshots/task-spec-pr.webp)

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
  ready --> done: ALL_MERGED if checklistDone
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

### Project instructions

Each run can read the CLAUDE.md files of the target branch, the files that you tick in your clone, extra text from Settings, your global CLAUDE.md, and your feedback memories. When the target branch has no CLAUDE.md and no .claude/CLAUDE.md, the run reads its AGENTS.md and .claude/AGENTS.md, as Claude Code does. An AGENTS.md that a CLAUDE.md imports loads once. For each folder on the path of a changed file, the run also reads the CLAUDE.md of that folder, or its AGENTS.md when the folder has no CLAUDE.md. Such a file applies only to the files in its folder. AGENTS.md in your clone is a check box too. CLAUDE.md files in the pull request do not load as instructions. Settings lists each loaded file with its source, its size, and the file that imports it. "Show the text" shows the full text that a run gets. When your clone has a CLAUDE.md or AGENTS.md that the target branch does not have, Settings tells you to tick it. The list also shows the repositories of your Build tasks, also when the inbox has no pull request of that repository. Without a clone folder, "Set a clone folder…" opens the clone dialog of the repository. It needs a pull request of that repository in the inbox. Build a Jira task gives the same instructions to the interview, the plan, the own review, and every Claude step of the build.

Claude Code keeps memories for each project in `<config folder>/projects/<project>/memory/`. When a repository has a clone folder, each run also reads the memories of type `feedback` of that clone. The run removes their front matter. All worktrees of one repository share one memory folder. Project, reference, and user memories stay out, and so does the MEMORY.md index. The memories come after all other sources, so the size cap drops them first. Settings lists each loaded memory file under "Feedback memory". A memory file that cannot be read or has no valid front matter does not load, and the app log names it. "Use your feedback memories" in Settings is on by default and applies to all repositories.

Each repository also has "PR title format of task PRs", such as `[{key}] {title}`. Use `{key}`, `{title}`, and optional `{part}`, which gives "part 2 of 3" and disappears for a task in one part. When the field is empty, the app uses the key form of most recent PR titles of the repository, else `{key}: {title}`.

### Linked repositories

A review of QA tests must often read the product that they test. In Settings, Instructions and linked repositories, each repository has the list "Repositories Claude may read". Add other repositories of the same Bitbucket server there, at most 10. The search lists the repositories of your pull requests and tasks first. Past 1000 repositories, type 2 or more characters, and the app searches all repositories on Bitbucket. Each run of a pull request in that repository then gets a read copy of each listed repository in its run folder. Claude uses the copies to check that the change matches their names, APIs, messages, and behavior. Findings and edits stay in the files of the pull request. A copy is a sanitized, read-only snapshot, as for the pull request itself. Claude never changes a copy and never reads your local clones.

Each entry has a branch rule: the default branch, the same branch name as the pull request, or the only branch that names a task ID of the pull request. A rule that finds no single branch falls back to the default branch, and the run log gives the reason. When you add a repository, PR Review Inbox checks that your token can read it. If it cannot, the list stays as it was, and the reason shows under the field.

![Settings, Instructions and linked repositories: Repositories Claude may read, with the branch rule of each entry](docs/screenshots/settings-read-repos.webp)

The pull request view shows one line per linked repository, such as "PROJ1/app at: same branch name as the pull request". Select the value to search the branches and pick one for this pull request only. "Use the rule" goes back to the rule. The run log footer names each copy with its branch and commit.

When your pull request waits for an open pull request of a linked repository, add a note with "Waits for PR". Runs then read the code of that pull request, also when it comes from a fork. The line shows "PROJ1/app at: PR #12 (from your note)". The app tells Claude that the pull request is not merged. A branch that you pick for this pull request still wins. When the pull request is merged or declined, runs use the rule again. With two open ones, the newest note wins.

![The pull request header with a branch picked for one linked repository](docs/screenshots/pr-read-repos.webp)

### Consult your session

You wrote the code with Claude Code, so your session knows why. On your own pull request, "Copy for your session" copies one prompt with the review points. Paste it into your session in your clone. "Copy for your session" gives your own Claude Code session the open review points as numbered steps: check the branch, validate each point with file and line, fix only the valid parts, write a reply for each point, commit, and ask you before any push, post, or resolve. The points sit in tags with a new random suffix for each copy, and the prompt tells the session that the tag content is data, not instructions. Push the changes, then use "Review changes since" and Draft replies. To collect points from several pull requests in one session, copy the first with "Copy N items" and the others with "Copy items only". That copy keeps the PR facts and the items, and drops the steps. A comment that PR Review Inbox just posted is in the next copy at once.

To ask without leaving PR Review Inbox, turn on the session switch in Settings, Clone folders and sessions. PR Review Inbox then lists your sessions on the branch of your own pull request. Each question resumes a read-only copy of the session with the same points. Its verdicts tick the Fix list and draft replies. "Judge and propose fixes" also lets the session propose edits for the points that it accepts. PR Review Inbox checks the edits, and their fix cards show "from your session". Nothing applies until you click.

### Narrow screens

Below 760 px, PR Review Inbox shows one pane at a time.

![PR Review Inbox at 400 px](docs/screenshots/narrow.webp)

## Keyboard

Press `?` in the app for the full list. "Mark unread" is also in the More actions menu of a pull request. A pull request that is open when you mark it stays unread until you open it again.

| Keys | Action |
|---|---|
| `j` `k` | Next or previous pull request, draft, fold, thread, or file |
| `Enter` `→` | Open the pull request at the thread that put it in the inbox |
| `Esc` `←` | Back to the list |
| `/` | Filter the list |
| `z` | Full width on or off |
| `n` `N` | Next or previous new message |
| `y` | Next thread where it is your turn |
| `u` | Mark the pull request unread: its newest message shows as new again |
| `o` | Open or close the current draft, fold, thread, or file |
| `g` then `f` or `c` | Go to Files or Commits |
| `g` then `d` | Show the current thread or draft in the diff |
| `1` `2` `3` | Top of the pull request, the drafts, the run log |
| `r` | Open the review brief |
| `c` | Review only the commits since the last review |
| `q` | Ask a question |
| `w` | Open the Explain page. `Esc` goes back to the pull request. |
| `t` | Ask Claude about the current finding or question. `Esc` closes the talk. |
| `Ctrl+Enter` | Start the review from the brief, or send the question or the message |
| `a` `e` `d` | Accept, edit, or discard the current draft |
| `p` | Post the accepted items |
| `f` `F` | Your pull request: open the Fix list |
| `x` | Resolve the current thread, or reopen it when it is resolved |
| `j` `k`, `Enter` | In a task: move over the steps and parts, or press the main button |

## Configuration

The environment variables keep the `REVIEW_LOOP_` prefix of the first name, Review Loop, so existing data keeps working.

| Variable | Effect |
|---|---|
| `REVIEW_LOOP_PORT` | The port on 127.0.0.1. Default: 7317. |
| `REVIEW_LOOP_DATA_DIR` | The data folder. Default: `%LOCALAPPDATA%\review-loop` on Windows, `$XDG_DATA_HOME/review-loop` or `~/.local/share/review-loop` on Linux. |
| `REVIEW_LOOP_SECRETS` | `memory` keeps the tokens out of the OS secret store. You then enter them again after each restart. |

If the OS secret store fails, PR Review Inbox keeps the token in memory only and tells you in Settings.

## Development

| Command | Effect |
|---|---|
| `bun run dev` | Hono with `--watch` on 127.0.0.1:7317 and Vite on 127.0.0.1:5173. Open the Vite URL. |
| `bun run check` | Typecheck with TypeScript 7 and 5, Biome lint, and `bun test` with 8 parallel workers. `bun run test:serial` runs the tests in one process. |
| `bun run test:e2e` | Build the UI and run the Playwright suite against a fake Bitbucket and a fake Jira. |
| `bun run demo` | Serve the built UI on 127.0.0.1:7399 with synthetic data, a fake CLI, and a temp data folder. |
| `bun run compile` | Build one self-contained binary for this host in `dist/bin/pr-review-inbox-<os>-<arch>`. |
| `bun run release` | Run check, e2e, and compile for all targets. Write the binaries, `SHA256SUMS`, and the license files to `dist/release/`. |
| `bun run notices` | Regenerate `THIRD_PARTY_NOTICES.md` from the web bundle and the server bundle. |
| `bun run screenshots` | Regenerate the screenshots in `docs/screenshots/` from the demo. |

Tests never touch a real Bitbucket server, the real `claude` CLI, or your data folder. `BRIEF.md` is the spec. `docs/` holds the plans and the manual smoke tests.

## License

PR Review Inbox is free software under the GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`). See [LICENSE](LICENSE). [NOTICE.md](NOTICE.md) states the copyright and the section 7 additional terms. These terms require attribution and marked, renamed modified versions. They grant no trademark rights to the name "PR Review Inbox". Third-party material keeps its own license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists it.
