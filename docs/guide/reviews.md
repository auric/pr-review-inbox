# Reviews

A review runs your Claude Code CLI on a sanitized snapshot of the pull request. The review reads the whole repository, not only the diff. Each finding becomes a draft. Only you see drafts until you post them.

## Start a review

1. Open a pull request and press `r` to open the review brief.
2. Check the task, add a note, and set the checks and the volume.
3. With two or more review profiles, pick one.
4. Click Start review, or press `Ctrl+Enter`. When the review does not start, the reason stays above the button.

On your own open pull request without a review by Claude, a hint offers "Review now". One click starts the review with the profile that the hint names, without the brief. "Dismiss for this pull request" hides the hint for that pull request in this browser. The hint does not show when the review of a Jira task already covered the newest commit.

To review only the commits since the last review, press `c` ("Review changes since").

The brief holds the task, your note, the checks, and the volume. A change of a check or of the volume applies to this run only. Click "Save to the <name> profile" to use it in later reviews too.

A cancelled review shows "Start again". It starts the same kind of review with the same profile and the same choices, and with your newest note.

The row of a cancelled Ask, reply drafts, Judge comments, or Fix run has "Start again" too. See [Start a cancelled run again](fix-and-consult.md#start-a-cancelled-run-again).

| Volume | Main list | Fold "More" |
|---|---|---|
| Only what matters | Blockers and majors | Everything else |
| Balanced | Everything else | Unsure points and nits |
| Show everything | Everything | No fold |

The profile picker lists only the review profiles, because Explain has its own page. The line "Profile" names the switches of the profile that are on, such as "Thorough review. 2 experimental switches." See [Review profiles](review-profiles.md) for the profile settings.

![The review brief with the checks and the volume](../screenshots/brief.webp)

## Review all waiting pull requests

A line above the list counts the pull requests that have no review by Claude of their newest commit. It shows in Needs you, Reviewing, and My PRs. An example: "3 pull requests wait for your review. 5 of yours have no review of the newest commit."

1. Click "Review them…".
2. Remove the tick from each pull request that you do not want now. All have a tick at first, except your own ones with a dismissed hint or with a review by their Jira task of the same commit.
3. With two or more review profiles, pick one. The confirm estimates the usage from your last reviews with this profile.
4. Click "Review N pull requests", or press `Ctrl+Enter`.

The reviews start from top to bottom. They leave one run slot free for your fixes. Questions have their own slots. The findings become drafts. Nothing posts to Bitbucket.

- The line then says, for example, "2 reviews run, 6 wait." A row in the list says "Reviewing" or "Waits 3 of 6".
- "Cancel" on the page of a pull request ends its wait. "Cancel all" ends the wait of all. A running review goes on.
- "Start review", "Review now", and "Start again" wait too when they cannot begin now. They go before the reviews of this list. See [Runs on one pull request](tasks-reference.md#runs-on-one-pull-request).
- At most 50 reviews can wait.
- A pull request leaves the list when it merges or is declined, when you archive it, and when you set Approve or Needs work. The line gives the reason until you click OK.
- A usage limit empties the list. Start the reviews again when the limit is over.
- A restart of the app empties the list too, and nothing starts by itself. "Review them…" offers the same pull requests again.

## The main button

The header of a pull request has one filled button, the main button. It names your next step. The first line that applies wins:

| State | Main button |
|---|---|
| Drafts, questions, or reply drafts wait for your decision | "Check N drafts" (`2`). It goes to the first one. |
| Accepted drafts can post | "Post to Bitbucket" (`p`). It opens the confirm. |
| A review runs | None |
| Your pull request has proposed edits with a tick, and the Judge comments panel is closed | "Apply N edits" |
| Your pull request has reviewer comments without a current verdict | "Judge comments · N" (`F`) |
| The pull request belongs to a Jira task, and comments wait for you | "Judge comments · N" (`F`). It opens the task and starts the sort. When the task cannot sort now: "Comments in the task · N". |
| New commits came after your last review | "Review changes since" (`c`) |
| Everything else | "Review" (`r`) |

- N leaves out the drafts in the folds "More" and "Pre-existing".
- The other buttons stay in the header as outlines. Approve never becomes the main button.
- In a narrow page, Ask and Explain show only their icon. With one pane, More holds them, and also Review while another button is the main button.

## How a review runs

A review has two steps. The run line says "Finding problems…" and then "Checking 9 findings…". A finished review shows the time of each step.

- Claude looks for the answer in the code, the tests, and the task text before it asks a question.
- The check step reads the code of each finding again.
- The check step also takes each question of the review:
  - An answered question drops.
  - A question whose answer shows a defect becomes a finding.
  - Only a question for the author stays.
- "How this review ran" under the summary then has a line such as "2 questions answered by the check". It opens each question and the answer of the check.

Before these steps, a review also re-checks your posted findings and reads the answers to your questions. See [Posting and replies](posting-and-replies.md#answers-to-your-questions).

## Read the results

The drafts come right under the summary of the review. The closed line "How this review ran" between them tells what the review read, refuted, and did not check. The line itself names an incomplete run, the number of gaps, and the dropped findings, for example "How this review ran · Incomplete · Not checked: 2". Click it for the details. Replies, Ask, and other runs show below the drafts under "Other runs".

Each draft shows:

- Its title, its code, and its severity.
- A chip when the check did not confirm it: "Low confidence", "Not checked", or "Refuted". Point at "Not checked" to see why. The open draft shows the reason too. A draft without a chip passed the check. For an old review without a check step, the Drafts header says "This run had no check."
- The case that triggers it ("When:").
- The reason of the check and its evidence.

The Drafts list shows the blockers first, then major, minor, and nit. Inside each severity, bugs come first: security, concurrency, resource handling, and behavior changes, in that order. The other findings of that severity follow. The order never hides a finding.

The Drafts header counts the open drafts with the card words, for example "1 blocker · 2 minors · 4 more". Click a count to go to its first draft. The volume of the run decides what waits in the fold "More". A run keeps its view after a volume change.

![A review with its summary and the open line How this review ran: the Not checked list, the refuted points, and the risk list](../screenshots/review.webp)

### Pre-existing problems

A blocker or major problem in unchanged code that the change touches waits in the fold "Pre-existing". The app does not post it by itself. Click "Post anyway" on its card to remove the mark and accept it. It then moves to the main list and posts with the next Post.

### Refuted points

"How this review ran" lists the points that the check refuted or found twice, with the reason of the check and Restore. A restored point goes back into the Drafts list and says "You restored it".

A refuted point about security, concurrency, resource handling, or a behavior change never leaves the Drafts list. It shows last, with the chip "Refuted" and the reason of the check. At "Only what matters" and "Balanced" it waits in the fold. At "Show everything" it is in the main list.

### What the review did not check

The review lists what it did not check, so a gap never looks like a pass.

- When the check does not finish, the record says how many findings are not checked.
- "How this review ran" names the number of gaps and dropped findings also while it is closed. Click it to see what was not checked and why a finding was dropped.
- When a full review did not open every changed file, "Details" on its run line shows "Coverage: N changed files that no agent read." It lists up to 20 paths, and each path opens its file in Files. A longer list says how many paths it leaves out. A run from before this list shows only the count. A binary file does not count. A re-review shows no count. The count costs no Claude usage.

### Risks

The check step also takes each risk that the reviewer notes. In "How this review ran", the toggle "Risks: 1 found, 1 cleared, 1 same as a finding, 1 open" opens one entry per risk:

- A cleared risk shows the reason.
- A risk that makes the same point as a finding names that finding.
- An open risk says why it stays open.
- A confirmed risk with a place in the change becomes a draft. Its entry names the state and title of the draft. "Show draft" opens it in the Drafts list.

A risk never posts by itself. Reviews from before the risk check keep the list "Risk areas: N".

### Where a finding goes

- A finding that quotes code from another changed file moves to that file when the code is there exactly once.
- A finding outside the diff posts in the general comment with its file and line.

## Triage drafts

| Key | Action |
|---|---|
| `a` | Accept |
| `e` | Edit |
| `d` | Discard |
| `p` | Post the accepted drafts |

![The Drafts list with its counts, check chips, accept, edit, and discard, and the More fold](../screenshots/drafts.webp)

After you discard a finding, its card offers optional reasons: Not a bug, Not worth fixing, Duplicate, Intended, and Wrong place. One click saves the reason. The reasons leave on your next triage action.

![A discarded finding with the reason chips](../screenshots/discard-reason.webp)

To post, see [Posting and replies](posting-and-replies.md).

## Ask Claude about a finding or a question

To talk about one draft:

1. Click "Ask Claude about this" on the finding or question card, or press `t`.
2. Ask why, push back, or add context.
3. Press "Ask" or `Ctrl+Enter`.

Each message is one run, and Claude reads the code again before it answers. `Esc` closes the talk. The talk stays for the next open. The text that you did not send stays in the box, also after a reload. A talk takes up to 100 messages.

On a finding, the answer starts with one of these:

| Answer | Result |
|---|---|
| Claude keeps this point | The finding stays. |
| Claude changed this point | The card shows the new text as a word diff against your text. "Use the new text" makes it the finding, not accepted. "Keep mine" drops it. |
| Claude withdrew this point | The point moves to the discarded drafts with its reason. Restore brings it back. |

On a question, Claude keeps it ("Claude keeps this question"), rewords it ("Claude reworded this question"), or withdraws it when the code answers it ("Claude withdrew this question"). A reworded question shows the new text and the new reason as a word diff, with "Use the new text" and "Keep mine". A withdrawn question moves to the discarded drafts, and the answer stays in the talk. A posted question has no talk.

When the finding changes while Claude works, the answer applies nothing and says so. "Ask again" sends the message once more.

You can talk about several findings and questions at the same time. Each talk runs one message at a time. While Claude answers, the talk keeps your next message in the box until the answer comes.

![A finding with the talk under it: the answer changed the point, and the card shows the new text as a word diff](../screenshots/discuss.webp)

### Talk about a posted finding

- On a posted inline finding, the More menu of its thread has "Ask Claude about this comment". The answer can draft a reply in the thread, marked "from your talk with Claude". Nothing posts until you accept and post it.
- A finding that you posted in a general comment has a talk too. The More menu of that comment has one "Ask Claude about" item for each finding in it. A reply draft from such a talk names the finding. It never resolves the comment, because the comment holds other drafts. While the comment has an open reply draft, the talk makes no new draft and says so.

## Explain this PR

To get a walkthrough of a pull request:

1. Press `w`, or click "Explain this PR". The page starts nothing by itself.
2. Click its one button. It starts a run with the Explain profile. While the run runs, the page says what Claude does.

The result gives:

- The change in one line, and the files in the order to read them.
- A walkthrough by theme with Mermaid diagrams.
- The risks, the role of each file, and the project terms.

Use the page:

- A link in the walkthrough or a risk opens the Files diff at that line. Back returns to the page. A link that does not match the change shows as plain text.
- Click a diagram, or "Zoom" under it, to open a large view. "Zoom in", "Zoom out", "Fit", and "100%", the keys `+` `-` `0` `1`, and Ctrl+wheel change the zoom. Drag or scroll to move the diagram.
- Questions for the author go to Drafts, marked "From Explain".
- A risk with a place in the diff has "Add as draft". It becomes a minor finding in Drafts, marked "From Explain" and "Not checked", and the button changes to "In Drafts". Nothing posts until you accept the draft and click Post.
- When the pull request changes, the page says so and offers "Explain again".
- "Copy as Markdown" under More copies the page.
- `Esc` or "Back to the pull request" returns to the pull request where you left it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/explain-dark.webp">
  <img alt="The Explain page: the summary, the reading order, and the walkthrough with links into the diff and a flowchart" src="../screenshots/explain-light.webp">
</picture>

![The large view of a diagram with Zoom out, the zoom in percent, Zoom in, Fit, and 100%](../screenshots/diagram-zoom.webp)

## See only the changes since your review

After the author pushes to a pull request that you reviewed, Files opens on "Since your review". It shows only what changed after your last review. The head of Files shows for example "3 of 12", and a line under the switch names the commit of your review. Click "All changes" to see the whole diff.

- Your last review is the newer of two things: your last posted review comments, and your last Approve or Needs work. A review by Claude alone does not count.
- Changes that only came from the base branch do not show. This also works after a rebase or a force push.
- A comment on a line that the author changed shows on the old line, next to the new code. After an update from the base branch, it shows at the top of the file instead.
- "Show in diff" goes to all changes when the line did not change since your review. A line under the files counts the open threads and drafts in the other files.
- The view keeps its start commit while the pull request is open, also when you post. Select the pull request again to start from your newest review.

| Files says | What it means |
|---|---|
| "No file changed since your review of …" | The new commits make no net change, for example a merge of the base branch. |
| "Your reviewed version conflicts with the new base, so lines that you saw can show again." | The author solved a conflict in code that you reviewed. Files shows the whole change there. |
| "The local cache does not have this commit, so Files shows all changes." | Click "Get that commit". |
| "Bitbucket did not give commit …" | The commit is gone, for example after a force push. Review all changes. |
| "Git cannot compare with your review of …" | Install git 2.43 or later. |

## The run log

The run log shows each tool call of the review and of its subagents. The calls of the check step show under "Check". Press `3` to go to the run log.

![The run log](../screenshots/run-log.webp)

## Review quality

Settings, Review quality, counts your triage of the last 30 days per profile and prompt version:

- Shown findings per run, and the accepted share of the shown findings.
- Discarded by reason, posted, resolved or fixed, and outdated.
- From prompt version 2.7, the Check column also counts the questions: asked, answered by the check, turned into findings, and kept.
- From prompt version 2.9, it also counts the risks by outcome, and the posted and discarded risk findings.

Accepts from a fold count apart. "Resolved or fixed" means that the thread of a posted finding is resolved or has a "Fixed in" draft. "Outdated" means that the commented code changed after the post.

The table "Addressed by a later change" shows, per prompt version and severity, "Addressed: X of Y posted findings (Z%)".

- A posted finding is addressed when a later commit changed its line or its thread is resolved.
- It stays pending, and out of Y, until the pull request gets new commits, is merged, or is declined.
- A finding that you withdrew in its thread is not addressed. It is out of Y and shows as "N withdrawn".

The table "What you did with the findings" counts your own decisions. Pick how to split it: by the check result, the severity, the file kind (product code, tests, documents), or the topic (what the review looked for). Pick the last 30 days or all time.

- Shown: the findings of the Drafts list, not those of a fold. A finding from a fold that you posted or discarded shows as "N more from a fold".
- Posted: you posted it and did not withdraw it.
- Discarded or withdrawn: you discarded it, or you withdrew it in its thread.
- Not decided: all other shown findings. They include the ones that you accepted and did not post, and the ones that a later commit or review closed.
- A refuted finding is hidden, so it counts only after you restored it.
- Percentages show from 10 findings.

These counts never hide or change a finding.

![Settings, Review quality](../screenshots/settings-quality.webp)

## What a review reads

Besides the code and the task text, each run reads:

- The project instructions and your feedback memories. See [Review context](review-context.md#project-instructions).
- Read copies of linked repositories. See [Review context](review-context.md#linked-repositories).
- Your PR notes and a short map of the pull request. See [Review context](review-context.md#pr-notes).
