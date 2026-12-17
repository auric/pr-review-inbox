# Fix, Ask, and consult your session

This page covers three ways to work with Claude on a pull request: Fix it, Ask, and your own Claude Code session.

## Fix it

On your own pull request, Fix proposes edits for review comments and findings. Claude never runs in your clone. The fix run is read-only.

1. Press `f` to open the Fix list. It holds the open threads and the review findings. Valid threads and accepted findings start ticked.
2. Click "Propose fixes for <n>". A read-only run checks each ticked point and proposes exact edits.
3. Review each edit.
4. Click Apply. It commits the edits into your clone and drafts "Fixed in X: <what changed>" in each fixed thread.
5. Push the commit yourself. Before the push, Undo removes the commit and brings back the reply draft that it replaced.

![The Fix list](../screenshots/fix-list.webp)

Apply and the reply drafts:

- Apply keeps the answer that Claude drafted in the thread.
- A reply that you edited or accepted stays as it is. The "Fixed in" text waits under it as a revision.
- A commit with only a part of the edits of a thread says "Partly fixed in X" and proposes no resolve.

On the pull request of a Jira task, Fix opens the Task view, because the task owns the branch.

### When the run gives no fix

The card says why: Already done, Not valid, Out of scope, Unclear, or Needs your decision.

- For the first four, the run drafts your answer to the commenter. The card points to the draft.
- A decision or a risk card offers "Fix anyway". It asks the run for edits despite the note.
- "Don't fix…" asks for your reason, drafts a "Won't fix" reply, and folds the proposal until you Undo it.
- The Fix list shows the outcome of each row. A row without a fix starts unticked.

![A thread with its outcome line, the reply draft, and the fix card](../screenshots/fix-thread.webp)

## Ask

Press `q` to ask a question about the pull request. The answer stays in the app. Nothing posts from Ask itself.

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

Its verdicts tick the Fix list and draft replies. "Judge and propose fixes" also lets the session propose edits for the points that it accepts. The app checks the edits, and their fix cards show "from your session". Nothing applies until you click.
