# Fix, Ask, and consult your session

This page covers three ways to work with Claude on a pull request: Judge comments and Fix it, Ask, and your own Claude Code session.

## Judge comments and Fix it

On your own pull request, "Judge comments · N" in the header checks the reviewer comments against the code. N counts the reviewer comments without a current verdict. It is the [main button](reviews.md#the-main-button) when no draft waits for you. Claude never runs in your clone. Each run is read-only.

1. Press `F`, or click "Judge comments". The sheet lists the groups "Reviewer comments", "Your own threads", and "Findings".
2. Check the ticks. Reviewer comments without a current verdict start ticked. One run judges at most 25 comments, so the rows after 25 start unticked.
3. Keep "Then propose fixes for the valid comments" on, and click "Judge K comments".
4. A read-only run judges each ticked comment. Then a second run proposes edits for the Valid and Partly valid comments.
5. On the Verdicts screen, pick Fix, Push back, or Reply only for each row. Then use the batch buttons.
6. Push the commit yourself. Before the push, Undo removes the commit and brings back the reply draft that it replaced.

![The Judge comments sheet with three reviewer comments ticked](../screenshots/judge-comments.webp)

On the first screen:

- A comment with a current verdict starts unticked, and its verdict waits on the Verdicts screen. When you tick it, it goes to a fix run without a new verdict.
- Your own threads and findings need no verdict. "Propose fixes for M" sends them to a fix run.
- "Judge with" picks the app run with its profile. With the session switch on, it also offers your session (see [Ask the session from the app](#ask-the-session-from-the-app)).
- "Verdicts (N)" opens the Verdicts screen without a new run.

The thread button "Fix" (key `f`) opens the same sheet with only that thread ticked. On a finding draft, `f` ticks only that finding.

### The Verdicts screen

Each row shows the author, the place, the comment, the verdict, and the reason. The arrow before the author opens the full comment, the reply draft, and the count of proposed edits.

- Verdicts: Valid, Partly valid, Not valid, Already done, Out of scope, Needs your decision, and Question.
- When the verdict cites the code, the app looks for the quote in the file at the head commit. The row shows "Quote found at path:line" or the warning "Proof not found". A found quote proves only that the text exists, not that the argument is right.
- Default choice: Fix for Valid and Partly valid, and Reply only for Question. Push back is the default only for a verdict that refuses a fix and has a found quote. A row with "Proof not found" or "Needs your decision" has no default.

![The Verdicts screen with a found quote, a missing proof, and a proposed fix](../screenshots/judge-verdicts.webp)

The choices:

- Fix: the row joins "Propose fixes for K" or "Apply K fixes…". Fix on a row that refuses a fix asks for edits anyway. One run takes all such rows.
- Push back: the row keeps its reply draft, which says why the comment is wrong. On a Valid row with a proposed fix, Push back asks for your reason, drafts a "Won't fix" reply, and declines the fix.
- Reply only: the row keeps its reply draft and gets no fix.

The batch buttons:

- "Propose fixes for K" starts one fix run for the Fix rows without edits.
- "Apply K fixes…" opens the Apply dialog. It commits the edits of the Fix rows into your clone in one commit.
- The bottom bar follows the same choices: "Apply N edits" leaves out the edits of a comment on Push back, on Reply only, without a choice, or out of date.
- The bottom bar shows no Apply while the sheet is open, because the sheet has its own. Edits of findings and of your session also wait. Close the sheet (Esc), and "Apply N edits" comes back.
- Your choices stay when you switch to another pull request or reload the page. A new message from another person in a thread clears the choice of that thread.
- "Accept K replies" accepts the reply drafts of the Push back and Reply only rows. They go to Ready to post.

Nothing posts from the sheet. A reply posts only when you confirm the post, as every draft.

Other row states:

- "Out of date": the thread got a new message after the verdict. The row leaves the batch buttons and counts in N again.
- "Code changed": the head moved and the commented line is gone.
- "Not judged: <reason>": the run gave no verdict for the comment. The app runs one second pass for such comments, then shows the reason.
- "Judge more comments" goes back to the first screen with the comments that need a verdict ticked.

Apply and the reply drafts:

- Apply keeps the answer that Claude drafted in the thread.
- A reply that you edited or accepted stays as it is. The "Fixed in" text waits under it as a revision.
- A commit with only a part of the edits of a thread says "Partly fixed in X" and proposes no resolve.

The clone folder:

- Set one folder per repository: the top folder of your clone. Settings, Clone folders and sessions lists them.
- When a git worktree of that clone has the source branch checked out, Apply commits in that worktree. The Apply dialog shows its folder and "A worktree of <clone>." Open folder opens it.
- Two worktrees with the source branch block Apply. Keep the branch in one worktree.

On the pull request of a Jira task, Judge comments opens the Task view, because the task owns the branch. On a pull request of another author, the sheet does not open.

### When the run gives no fix

The card says why: Already done, Not valid, Out of scope, Unclear, or Needs your decision.

- For the first four, the run drafts your answer to the commenter. The card points to the draft.
- A decision or a risk card offers "Fix anyway". It asks the run for edits despite the note.
- "Don't fix…" asks for your reason, drafts a "Won't fix" reply, and folds the proposal until you Undo it.
- Judge comments shows the outcome of each row.

![A thread with its outcome line, the reply draft, and the fix card](../screenshots/fix-thread.webp)

## Ask

Press `q` to ask a question about the pull request. The answer stays in the app. Nothing posts from Ask itself. "Show the answer" on the "Ask done" row opens Ask at the newest answer.

Conversations:

- After an answer, the box is "Follow up". Claude then sees the last three questions and answers of the conversation, so a question such as "and its callers?" works.
- A follow-up uses the profile of the answer that it follows.
- "New question" starts a new conversation that does not see the earlier answers.
- Earlier conversations stay below under "Earlier questions". Each one has "Follow up", which makes it the current conversation again.
- While Claude answers, a follow-up waits for that answer. "New question" asks at once, so several questions run at the same time.
- An answer from an older head says "The head changed since this answer."

A failed, cancelled, or outdated answer has "Ask again". It sends the same question once more, with the same profile, as the next turn of its conversation.

Near the limit of 4,000 characters, the box counts the characters. When a paste is longer than the limit, the box keeps the first 4,000 characters and says so.

### Make a draft from an answer

"Add as draft" makes a draft from an answer.

- When the answer is about one place in the change, Claude names that place. The draft becomes a finding there: pick its severity, then "Add finding".
- Else the draft becomes a question for the author.
- The draft shows in Drafts with "From Ask" and waits for you. It posts only after you accept it and post it, as every draft.
- An answer from an older head offers "Ask again" instead, because its draft could not post.

## Consult your session

You wrote the code with Claude Code, so your session knows why. Two ways use it.

### Copy for your session

On your own pull request:

1. Click "Copy for your session". It copies one prompt with the open review points.
2. Paste it into your session in your clone.
3. Push the changes.
4. Use "Review changes since" and Draft replies.

The prompt gives your session numbered steps:

1. Check the branch.
2. Validate each point with file and line.
3. Fix only the valid parts.
4. Write a reply for each point.
5. Commit.
6. Ask you before any push, post, or resolve.

The points sit in tags with a new random suffix for each copy. The prompt tells the session that the tag content is data, not instructions. A comment that the app just posted is in the next copy at once.

To collect points from several pull requests in one session, copy the first with "Copy N items". Copy the others with "Copy items only". That copy keeps the PR facts and the items, and drops the steps.

### Ask the session from the app

1. Turn on the session switch in Settings, Clone folders and sessions.
2. The app lists your sessions on the branch of your own pull request.
3. Click "Ask the session". Each question resumes a read-only copy of the session with the same points.

In Judge comments, "Judge with" can pick "Your session · <title>". The session then judges the ticked comments, your own threads, and findings. The answer opens with a verdict and a checkbox for each row. Apply takes only the ticked rows. Items past the text size limit of 200 KB show "Not judged: over the size limit."

Its verdicts tick the points in Judge comments and draft replies. "Judge and propose fixes" also lets the session propose edits for the points that it accepts. The app checks the edits, and their fix cards show "from your session". Nothing applies until you click.
