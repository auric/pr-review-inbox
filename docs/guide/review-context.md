# Review context

This page tells you what each run reads besides the pull request: project instructions, feedback memories, linked repositories, and your PR notes.

## Project instructions

Open Settings, Instructions and linked repositories. Each run can read these sources:

- The CLAUDE.md files of the target branch.
- The files that you tick in your clone.
- Extra text from Settings.
- The checks that you keep (see [Suggested checks](#suggested-checks)).
- Your global CLAUDE.md.
- Your feedback memories (see [Feedback memories](#feedback-memories)).

Rules for the files:

- When the target branch has no CLAUDE.md and no .claude/CLAUDE.md, the run reads its AGENTS.md and .claude/AGENTS.md, as Claude Code does.
- An AGENTS.md that a CLAUDE.md imports loads once.
- For each folder on the path of a changed file, the run also reads the CLAUDE.md of that folder. When the folder has no CLAUDE.md, it reads its AGENTS.md. Such a file applies only to the files in its folder.
- AGENTS.md in your clone is a check box too.
- CLAUDE.md files in the pull request do not load as instructions.

Settings lists each loaded file with its source, its size, and the file that imports it. "Show the text" shows the full text that a run gets. When your clone has a CLAUDE.md or AGENTS.md that the target branch does not have, Settings tells you to tick it.

The list also shows the repositories of your Build tasks, also when the inbox has no pull request of that repository. Without a clone folder, "Set a clone folder…" opens the clone dialog of the repository. It needs a pull request of that repository in the inbox.

Build a Jira task gives the same instructions to the interview, the plan, the own review, and every Claude step of the build.

### Suggested checks

Claude can look for mistakes that your team pointed out more than once. Open Settings, Instructions and linked repositories, and open a repository. Click "Suggest checks" under "Extra text".

1. The app reads the 50 newest pull requests that merged in the last 180 days. It takes the comments whose line changed later, and at most 30 of one pull request. It only reads from Bitbucket and posts nothing.
2. Claude reads these comments and suggests at most 5 checks. Each one needs the same point in two pull requests. This takes a few minutes and uses some of your Claude limit.
3. You decide on each suggestion: "Keep", "Edit", or "Dismiss". Its links open the comments in Bitbucket, and each quote shows the start of a comment.

![Settings, Suggested checks: one suggestion with links to its comments, and one check in use](../screenshots/settings-checks.webp)

- Only the checks that you keep go into runs. The next reviews and task builds of this repository use them.
- A repository can have 10 checks. "Edit" and "Remove" change them at any time. "Dismissed" holds the checks that you dismissed or removed, and "Keep" brings one back.
- Under a kept check, the page shows its reviews and its findings, and how many of them you posted or discarded. It tells you when a check brought nothing.
- "Claude missed 1 of them" means: a review by Claude read the same file before the comment and did not show the point. "Not known" means: the app has no finished review that shows it. Most often the app did not review that pull request.
- Many repositories get no suggestion. The page then says why, and "Run log" names each suggestion that the app left out.
- A new search replaces the suggestions that you did not decide on. Kept and dismissed checks stay.
- The search uses a place of "Runs at once". When each place is in use, the search waits, and "Cancel" ends the wait.

### Feedback memories

Claude Code keeps memories for each project in `<config folder>/projects/<project>/memory/`. When a repository has a clone folder, each run also reads the memories of type `feedback` of that clone.

- The run removes their front matter.
- All worktrees of one repository share one memory folder.
- Project, reference, and user memories stay out, and so does the MEMORY.md index.
- The memories come after all other sources, so the size cap drops them first.
- Settings lists each loaded memory file under "Feedback memory".
- A memory file that cannot be read or has no valid front matter does not load. The app log names it.

"Use your feedback memories" in Settings is on by default and applies to all repositories.

## Linked repositories

A review of QA tests must often read the product that they test. To let runs read another repository:

1. Open Settings, Instructions and linked repositories.
2. In the row of the repository, find the list "Repositories Claude may read".
3. Add other repositories of the same Bitbucket server. The limit is 10.
4. Set the branch rule of each entry.

The search lists the repositories of your pull requests and tasks first. Past 1000 repositories, type 2 or more characters, and the app searches all repositories on Bitbucket. When you add a repository, the app checks that your token can read it. If it cannot, the list stays as it was, and the reason shows under the field.

Each run of a pull request in that repository then gets a read copy of each listed repository in its run folder.

- Claude uses the copies to check that the change matches their names, APIs, messages, and behavior.
- Findings and edits stay in the files of the pull request.
- A copy is a sanitized, read-only snapshot, as for the pull request itself.
- Claude never changes a copy and never reads your local clones.
- The run log footer names each copy with its branch and commit.

![Settings, Instructions and linked repositories: Repositories Claude may read, with the branch rule of each entry](../screenshots/settings-read-repos.webp)

### Branch rules

| Rule | Branch that the run reads |
|---|---|
| Default branch | The default branch of the linked repository. |
| Same branch name | The branch with the same name as the pull request. |
| Task ID | The only branch that names a task ID of the pull request. |

A rule that finds no single branch falls back to the default branch. The run log gives the reason.

### Pick a branch for one pull request

The pull request view shows one line per linked repository, such as "PROJ1/app at: same branch name as the pull request".

1. Select the value to search the branches.
2. Pick one for this pull request only.
3. "Use the rule" goes back to the rule.

![The pull request header with a branch picked for one linked repository](../screenshots/pr-read-repos.webp)

### Read an open pull request of a linked repository

When your pull request waits for an open pull request of a linked repository, add a note with "Waits for PR" (see [PR notes](#pr-notes)).

- Runs then read the code of that pull request, also when it comes from a fork.
- The line shows "PROJ1/app at: PR #12 (from your note)".
- The app tells Claude that the pull request is not merged.
- A branch that you pick for this pull request still wins.
- When the pull request is merged or declined, runs use the rule again.
- With two open ones, the newest note wins.

## PR notes

The Notes block under the description holds your notes for the pull request, such as "No retry in the client" or "Ship after the scheduler PR".

To add a note:

1. Click "Add a note".
2. Write the note.
3. Optional: fill "Waits for PR". It takes a number such as 45, "PROJ/repo#45" for a pull request of another repository, or a pull request link of your Bitbucket server.

When the note text holds such a link, the app fills the empty field with it. You can clear it.

- Your unsaved text stays when you open another pull request or restart the app. "Add a note" or "Edit" shows it again. Cancel or Esc drops it.
- A note has no length limit, and a pull request can hold any number of notes.
- A linked PR shows a chip with its state: open, merged, declined, or not found.
- Delete asks no confirm and offers Undo for 10 seconds.

Claude reads your notes before each review, reply, fix, and Ask run, and follows them. It says so when the code or a newer message contradicts a note.

![The Notes block with a kept note that waits for a merged PR, and a suggestion with Keep, Edit, and Dismiss](../screenshots/notes.webp)

### Notes that wait for a PR of another repository

When a kept note waits for an open PR of another repository, reviews and Ask runs also read that PR.

- Claude gets its description and its unresolved comments as background.
- It also gets the changed lines when the repository is in "Repositories Claude may read", or when the app already has a copy of it. They show the same head as the copy that Claude reads. When you picked another branch for that copy, they show what the copy lacks.
- The app never clones a repository only for this. For a repository that is not in the list, the fetch stops after 60 seconds, and the run goes on without the changed lines.
- Claude checks that your change fits that PR. It gives no finding on that PR.
- A run reads at most 3 such PRs, newest note first.
- The Log footer of the run shows "PRs of your notes" with each PR, and tells what the app did not read.

### Suggested notes

Draft replies can suggest a note when a thread shows your agreement or a wait for another pull request.

- A suggestion needs a message of yours in its thread.
- It shows on the draft card and in the Notes block with Keep and Dismiss.
- Claude uses it only after you keep it.

## The map of the pull request

Each run also gets a short map of the pull request:

- The linked tasks.
- The build state of the head.
- Every thread with its outcome line.
- Other open pull requests in your inbox that change the same files.

So a decision in one thread can change the reply in another. A draft that relies on another thread says "Based on the thread of" with a link to it.

![A reply draft that cites another thread and suggests a note](../screenshots/reply-note.webp)
