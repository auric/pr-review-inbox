# Posting and replies

Nothing goes to Bitbucket until you click. The app posts your accepted drafts. Claude never posts.

## Post drafts

1. Accept or edit each draft (`a`, `e`).
2. Press `p`, or click "Post to Bitbucket", to post the accepted items.
3. Check the post confirm. It shows the exact text.
4. As a reviewer, you can also pick [Approve or Needs work](#approve-or-needs-work) for the same click.
5. Click Post.

"Post to Bitbucket" is in the bottom bar while a draft still waits for your decision. When no draft waits, it is the main button in the header. It only opens the confirm.

What posts:

- A draft that you edited posts as you wrote it.
- A posted nit starts with "Nit:".
- A posted low-confidence finding starts with "Can you check this?".
- A finding outside the diff posts in the general comment with its file and line.

### Drafts that cannot post

The post confirm lists the drafts that cannot post now, in groups by reason. Each group says what to do. The reasons are:

- Out of date: new messages after the draft.
- Resolved since the draft.
- A fix commit that is not pushed.
- A commit that is not on the branch.
- A review on an older commit.

Each reply draft links to its thread and has its action: "Reply to the newest as is", "Reopen thread", or "Post as plain reply". A draft on an older commit shows its file line, the reviewed commit, and "Discard".

- Post sends the other drafts.
- The confirm updates while it is open.
- The post bar counts the out-of-date drafts and the drafts on an older commit. Its Discard discards the drafts on an older commit, and the toast offers Undo.
- The next "Review changes since" carries the drafts on an older commit to the new head.
- It does not carry the drafts that you made from an Ask answer or from Explain. Ask or explain again and add the new draft, or discard the old one.
- When you moved a comment to another line, "Review changes since" keeps your line. If the app cannot find that line for sure in the new commits, the draft is no longer accepted and says "Check the line". Move it, or accept it as it is.
- The talk about a finding or a question, and a new text that waits for you, move with the draft.
- Ready to post also lists pull requests with only drafts that cannot post.
- The inbox row says "2 reply drafts out of date" when new messages or a resolve after the draft keep your drafts from posting. A narrow list shows only the count with a clock icon.
- A draft that you accepted or edited gives one notification when another person makes it out of date.

## Answers to your questions

A review and "Review changes since" also read the answers to the questions that you posted. Explain does not read them.

| Answer | Draft |
|---|---|
| Settles the question | A reply draft with "Resolve after posting" proposed. |
| Partly answers it | A reply draft with the next question. |
| Shows a real problem | A new finding, and a reply draft that points to it. |
| No answer | No draft. |

The app looks for Claude's quote in the thread message and shows if it found the quote. It ticks "Resolve after posting" only when it found the quote. See [Troubleshooting](troubleshooting.md#resolve-after-posting-is-not-ticked).

The general comment with several questions gets one reply. It proposes the resolve only when every question is settled.

## Re-check of posted findings

A review and "Review changes since" also check again the inline findings that you posted when nobody answered their threads. This step comes first. The run line says "Re-checking posted findings…", and the run log shows its calls under "Re-check".

| Result | Card |
|---|---|
| A newer commit fixed it | The reply draft "Fixed at <short hash>. Thanks." with "Resolve after posting" ticked. |
| It was wrong from the start | A withdrawal reply draft in your voice, with the box ticked. Read this text before you post it. |
| Claude no longer finds its code | The card says so and names the commit that it checked. Click "Resolve thread" to resolve the thread at once, or "Keep open" to hide the card. The same commit does not bring the card back. |

- Each other card says "from the re-check" and shows the proof of Claude.
- The card sits in the thread of the finding, under "Waiting on others". That thread stays closed until you open it.
- The run line counts the cards, for example "2 posted threads to resolve, 1 to withdraw".
- Nothing goes to Bitbucket before you accept a card and click Post, or click "Resolve thread". The reply posts first, then the thread resolves.
- Discard a card to keep the thread open.
- When the next run finds the point still open, it removes a card that you did not change.

Limits:

- A thread where another person wrote the newest message gets no re-check.
- A finding in a general comment gets none either.
- One run checks at most 100 threads.
- Explain does not check them.

## Draft replies

Draft replies judges each thread where it is your turn: valid, partly valid, not valid, or a question. It drafts a reply for each one, and the draft says where it came from. You edit the reply and post it.

Claude judges each comment by the code, not by who wrote it. It pushes back only with proof: a quote of the code at the head commit. The app checks that the quote is in the file. A comment that the code already handles, or that belongs outside the pull request, gets a "not valid" draft.

- The button counts the threads that still need a reply. The run drafts only these threads.
- One run takes at most 25 threads.
- A new run never replaces a draft that you edited, accepted, or discarded.

### On the pull request of a Jira task

While the task is open, you check and post these replies [in the task](tasks.md#comments-of-colleagues). Their cards on the pull request have no Accept, Edit, or Discard, and "Open in the task" opens the task at that comment. The keys `a`, `e`, and `d` say so too. The post bar and "Ready to post" leave these replies out. Your own replies, findings, and questions work as on each pull request.

### When new messages arrive after a draft

The draft says so. It cannot post, so it shows no Accept and no Edit. The key `a` says why.

- "Reply to the newest as is" answers the newest message with the same text, without a run.
- On a draft that you edited or accepted, "Draft again" becomes "Revise my reply". The run gets your text, keeps your points and tone, and changes only what the new messages need.
- The revision shows under your draft as a word diff against your text. "Use revision" makes it the draft, not accepted. "Keep mine" drops it, and your exact text stays.
- A new verdict from "Ask Claude about this" waits in the same place. Its button is "Use this verdict". It changes the verdict and the draft, and the reply is not accepted yet.
- Draft replies revises your out-of-date drafts the same way.
- A fix commit puts its "Fixed in" text under your draft as a revision too.

### Post your own reply

When you post your own reply in a thread with a Claude draft, the ticked box "Also discard Claude's draft reply in this thread" discards that draft once Bitbucket confirms your reply.

## The outcome line

Each thread with a draft or a fix shows one outcome line on top:

- Reply drafted, To fix, Fix proposed, Fixed in X, Partly fixed in X, Already done, Won't fix, Needs your decision, Resolve proposed, or Settled.

Marks on the line:

| Mark | Meaning |
|---|---|
| Out of date | New messages came after the draft. |
| Resolved since the draft | Someone resolved the thread after the draft. |
| Code changed | A push outdated the comment after the draft. It never blocks the post. |
| Waiting for push | The fix commit is not pushed. |
| Revision waiting | A revision waits under your draft. |

When the reply and the fix disagree, for example a "Not valid" reply next to a ticked edit, a note says so. "Keep the reply" or "Keep the fix" settles it with one click.

## Resolve and reopen threads

- Each thread footer has "Resolve", or "Reopen" on a resolved thread. The key `x` does the same on the current thread. The change goes to Bitbucket at once.
- A thread that another person started asks first.
- Tick "Resolve after posting" to resolve the thread after the reply.
- When someone wrote in the thread after your reply, the app does not resolve it. The row says so. Read the messages, then click "Resolve again".
- Bitbucket takes no reply in a resolved thread. So the app reopens a resolved thread first. The confirm says "Reopen thread, post reply".
- When someone resolved the thread after Claude drafted the reply, the draft says "Resolved since the draft". The post leaves it out until you reopen the thread.

## Thread history

To see everything that happened in a thread:

1. Open the More menu of the thread.
2. Click "Show history".

One time-ordered list opens under the thread:

- The messages, and the drafts of each writer.
- Your changes to a draft, with "Show changes".
- The revisions, the fix results, and the commits.
- The posts that did not finish, and the current resolve.

Each line from Claude links to its run log. "Hide history", or `Esc` in the list, closes it. Bitbucket keeps no record of reopens or earlier text. The app keeps only the time of your last change to a draft.

![The thread history: a reply draft, your edit with its word diff, the fix commit, the revision, the post, and the resolve](../screenshots/thread-history.webp)

## Write the description of your pull request

On your own open pull request:

1. Click "Write description" beside the Description heading.
2. Edit the proposed title and text in the form under the description.
3. Click "Update on Bitbucket" to write both to the pull request, or "Discard" to post nothing. Your edits stay until then, also when you open another pull request or restart the app. A new "Write description" run replaces them.

Claude runs on a sanitized snapshot with read-only tools. It reads the diff, the commit messages, the linked Jira task, and your current description. It proposes a title and a Markdown description.

- When the project instructions give pull request rules for a format or a length, Claude follows them.
- Else the description has three sections: what changed and why, how to test, and risks.
- The prompt tells Claude to keep the parts of your description that are still true.
- It also tells Claude to base each statement on the code, the commits, or the task.

"Update on Bitbucket" adds the AI mark when that setting is on. It keeps the plan link, the part list, and the related links of a task pull request.

Someone can change the pull request in Bitbucket after the app read it. Then the app says so and loads the current text. Check it, then click "Update on Bitbucket" again.

![The proposed title and description under the Description heading of an own pull request, with Update on Bitbucket and Discard](../screenshots/describe.webp)

### Description may be out of date

The app records the commit that a posted description was written for. It does this at "Update on Bitbucket" and when it opens a task pull request.

The chip "Description may be out of date" shows beside "Write description" in these cases:

- The pull request has new commits since that record.
- A reviewer asked for a change to the PR text.

Hover the chip to see why. Click it to run "Write description" again. Claude then also applies reviewer requests about the PR text. "Keep as is" closes the chip and posts nothing. A pull request without a record shows no chip.

## Approve or Needs work

When you are a reviewer, the pull request header has Approve and Needs work.

- A click sends your status to Bitbucket.
- The app first checks that the pull request has no commits that you did not see. When it has some, the status does not go out. A line at the bottom says so, and its button sets the status.
- A second click on the pressed button clears your status.
- The header shows your current status.
- The app sends the status only on your click.

You can set the status together with your comments. The post confirm shows "Your review status" when you are a reviewer of an open pull request:

- "No status" is the default. When you have a status already, "Keep Approved" or "Keep Needs work" is the default.
- The button then says what it does, for example "Post 3 and set Needs work".
- The status goes out last, and only when every comment is posted. The app first checks that the pull request has no commits that you did not see.
- When a comment fails or its outcome is unknown, the status does not go out. A line at the bottom says why, and its button sets the status.
- When Bitbucket refuses the status, your comments stay posted.
- Keep the page open until the status shows in the header. When you close or reload the page before that, the status does not go out. The line on the pull request then tells you, and its button sets the status.
