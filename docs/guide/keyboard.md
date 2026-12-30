# Keyboard and narrow screens

Press `?` in the app for the full list of keys.

## Keys

| Keys | Action |
|---|---|
| `j` `k` | Next or previous pull request, draft, fold, thread, or file |
| `Enter` `→` | Open the pull request at the thread that put it in the inbox |
| `Esc` `←` | Back to the list |
| `/` | Filter the list. In Settings, it closes Settings first. |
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
| `t` | Ask Claude about the current finding or question, or about the verdict of the current comment in Judge comments or in a task. `Esc` closes the talk. |
| `Ctrl+Enter` | Start the review from the brief, or send the question or the message |
| `a` `e` `d` | Accept, edit, or discard the current draft |
| `p` | Post the accepted items |
| `f` `F` | Your pull request: `f` opens Judge comments with the current thread or finding ticked. `F` opens it with the default ticks. While a judge run works, or when nothing is ticked by default, `F` shows the verdicts. On the pull request of a Jira task, both keys open the task. `F` also starts the sort of the comments, when the task can sort now. |
| `x` | Resolve the current thread, or reopen it when it is resolved |
| `j` `k`, `Enter` | In a task: move over the steps and parts, or press the main button |

More keys:

- In the Judge comments panel, `Ctrl+Enter` runs the filled button. On the Verdicts screen, `↑` `↓` move to the same control of the next row.
- While the focus is in the panel, the letter keys do not act on the pull request. Click the page to use them again.
- `Esc` closes an open text field of the panel first and keeps its text. Then it closes the run log, then the panel.
- In a "Tell Claude…" field, `Ctrl+Enter` sends the message.
- On the large view of an Explain diagram, `+` `-` `0` `1` change the zoom.
- In a text field of Settings, `Esc` leaves the field first. Then it closes Settings.
- In the question of "Finish the task" and "Abandon the task", the focus starts on "Cancel", and `Esc` cancels.
- After "Finish the task" or "Abandon the task", `F6` reaches the message with "Undo".

"Mark unread" is also in the More actions menu of a pull request. A pull request that is open when you mark it stays unread until you open it again.

## Narrow screens

Below 760 px, the app shows one pane at a time.

![PR Review Inbox at 400 px](../screenshots/narrow.webp)
