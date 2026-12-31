# Troubleshooting

Each entry gives a problem, its cause, and what to do.

## "Review needs the subscription login"

Cause: `claude auth status` does not report the claude.ai login. The run stops with "authMethod is ... Review needs the claude.ai login." and the command to run.

To fix it:

1. Run `claude auth login --claudeai`.
2. Run `claude auth status` and check that `authMethod` is `claude.ai`.
3. Start the run again.

An API key does not work. The app removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from each run.

## The Claude Code CLI is too old

Cause: the `claude` CLI is older than 2.1.302. The run says "Claude Code `<version>` is older than 2.1.302."

To fix it: update Claude Code, then start the run again.

## The fetch fails for a pull request whose source branch is gone

Cause: a run fetches the pull request ref first. When the server refuses it, the app fetches the source branch by name. When the source branch was deleted too, for example after a merge, both fetches fail. Then the run fails.

## The review shows "Not checked"

A draft with the chip "Not checked" did not get through the check step. Point at the chip to see the reason, or open the draft. The reasons:

- "the check reached its turn limit (25)": the check used all its turns. It gets turns for each finding and each risk, up to the "Turn cap" of the profile.
- "the check stopped (time limit)": the check passed its time limit. Raise "Run time limit" in Settings, App, Run limits.
- "the check did not finish": the check ended without a valid result. The review record says how many findings are not checked.
- "the check is off in this profile": the profile has the check step off.
- "the check gave no verdict for it": the check finished, but it skipped this finding.
- "added after the check": the draft came from Explain ("Add as draft" on a risk) or from an Ask answer. These drafts are always "Not checked".

When the check does not finish, a second check starts by itself. It checks only the findings without a verdict, not the risks or the questions. The review record says how many findings it checked, and Details shows its time as "Checking again".

"How this review ran" under the summary also lists what the review did not check and why. "Details" on the run line shows the changed files that no agent read. See [What the review did not check](reviews.md#what-the-review-did-not-check).

## "Resolve after posting" is not ticked

Cause: the app ticks the box only when it finds Claude's quote of the answer in the thread message. The draft shows if the app found the quote. When it did not, the box stays unticked.

To fix it: read the answer in the thread. When it settles the question, tick "Resolve after posting" yourself, then post.

## Files of setup are gone after an update from the base branch

Cause: files that your setup commands made, such as `.venv/`, can be missing after the update. A check then fails with "Not found: .venv/bin/python".

To fix it: click "Run setup again" in More. Then click "Run the checks again".

## Setup fails with "Access is denied" on Windows

Cause: another program, such as an antivirus scan, locks a file. The task tells you to run it again.

To fix it: run the step again. If it happens often, ask your IT team to exclude the `tasks` folder in the data folder from antivirus scans.

## A command is "Not found on this computer"

Cause: the plan proposes a command that this computer does not have. The approval refuses a ticked command that is not found.

To fix it: untick or edit the command on the plan screen. Or change it later in More, "Commands of this task", then click "Run the checks again".

## A task stopped running a check command

Cause: each task runs its own command list from its plan approval. A command that you did not tick in the plan is not in the list of the task.

To fix it:

1. Open More, "Commands of this task", and click "Find the commands". Approve the lost command, then click "Save the choices". See [Find the commands](tasks-reference.md#find-the-commands).
2. If Claude does not find it, add the command yourself and click Save.
3. Click "Run the checks again" in More of the part.

## A start waits and does not begin

Cause: every run slot is in use, 3 questions run, or another run needs this pull request. The line on the pull request names the reason. See [Runs on one pull request](tasks-reference.md#runs-on-one-pull-request).

To fix it: do nothing, because the start begins by itself. For more runs, raise "Runs at once" in Settings, App, Run limits. The setting does not change the 3 questions at once.

## "PR Review Inbox already runs with this data folder"

Cause: another copy of the app uses the same data folder. Two copies would stop the runs of each other, so the second one does not start, also on another port.

To fix it: open the address in the message, or stop the other copy first. After a crash or a power loss, the next start needs no cleanup.

For a second copy with its own data, set `REVIEW_LOOP_DATA_DIR` to another folder and `REVIEW_LOOP_PORT` to another port.

## "No access to this pull request"

Cause: Bitbucket no longer lets your token read this pull request, for example after a change of the repository permissions. The page shows the data of the last complete check, and the app goes on to check the other pull requests.

To fix it: ask for the permission in Bitbucket, or archive the pull request.

## The token is gone after a restart

Cause: the OS secret store failed, or `REVIEW_LOOP_SECRETS=memory` is set. The app then keeps the token in memory only and tells you in Settings.

To fix it: enter the token again, or fix the OS secret store.
