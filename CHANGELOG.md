# Changelog

## Unreleased

- Review profiles: "Show low-confidence findings" is now on by default. At the "Balanced" volume, a low-confidence finding above nit shows in Drafts at minor, not in the fold "More". The shipped Review profile gets it also when you changed other fields, and each new profile has it. Your own profiles keep their setting. Older versions did not record that you turned it off again, so turn it off once more if you do not want it.
- Inbox: a row says how many drafts wait for your decision, such as "36 drafts to check". The number is the one of "Check N drafts" in the pull request, and it goes away when you handled all drafts.
- Judge comments: "Accept N replies" now accepts the "Fixed in" replies too. A reply whose commit is not on the pull request still waits for the push.
- Notifications: the end of Draft replies, Fix, Ask, a talk about a finding, and Write description now notifies you too. You get none for a run that you cancel, or while you look at its pull request.
- Notifications: on your first run that takes over a minute, the list offers to turn notifications on. "No thanks" ends the offer for good.
- Threads: a thread with a reply that you did not post yet says "Reply drafted" and not "Answered".
- Build a Jira task: "Find the commands" keeps your unsaved edits. Its proposals show above the list, and you take the ones that you want. When you close the dialog, the task shows that the search runs and how it ended, with a button back to the result, "Run log", and "Stop".
- Build a Jira task: when "Approve the plan" cannot go on, the reason shows at the button and at the field, and the focus goes to the field. "Read the plan" opens the Spec tab.
- Build a Jira task: you can close a finished task that you do not want, also before its pull request and with sub-tasks. "Close the task" first says which pull requests stay open and which work is only on this computer.
- Build a Jira task: when Jira is not set up, the form says so before you fill it in, and "Set up Jira" opens the setting.
- A wrong or expired Claude login now names the command that signs you in, also in the result of a run.
- The browser tab title also counts the tasks that need you.
- Judge comments: "Ask Claude about this" under each judged comment opens a talk about its verdict, with Log and Cancel. When Claude proposes a new verdict, you see the old and the new verdict and reply, and you pick "Use this verdict" or "Keep mine".
- Build a Jira task: on the pull request of a task, one click on "Judge comments" now opens the task at the right part and starts the sort of the comments. When the task cannot sort now, the button is "Comments in the task · N", and it only opens the task.
- Build a Jira task: when comments wait and you cannot sort them yet, a line under the status now says how many wait and what comes first. It also names comments that arrive after a sort, and comments on another part.
- Build a Jira task: "Fix" on a review finding of such a pull request now tells you to describe the finding in "Tell Claude".
- Build a Jira task: the sorted comments now show the author and the text of each comment. Claude's text below has the label "Reply draft:". "Show all" opens a long text.
- Build a Jira task: while Claude sorts the comments of a pull request, the task shows "Claude sorts 3 comments", the time, "Log", and "Stop". This stays after a reload and in each tab. The Log tab keeps the log of each sort. New comments get "Sort N new comments" beside your groups.
- Build a Jira task: the comments of a task pull request keep their state one by one. A stopped or failed "Send N groups" brings its groups back, so you do not pay for a second sort. "Draft reply" on one thread keeps the other groups, and a new message moves only its own thread.
- Build a Jira task: a reply draft that you discarded no longer brings "Sort the comments" back.
- Build a Jira task: an accepted reply that is out of date no longer keeps "Post N replies" up with the wrong reason. An accepted reply no longer hides "Send N groups".
- Build a Jira task: a comment that arrives while Claude works on its thread no longer looks answered. The row says who wrote again.
- Build a Jira task: when you pick "Fix" for a comment, Claude now fixes it, also when the plan or an earlier answer says otherwise. When Claude cannot, no reply is written. The comment comes back with "Claude could not fix this" and the reason, and you choose again.
- Build a Jira task: your choice Fix wins over the plan and older answers for the whole task. The page says before the send which one the fix goes against. The next runs, Claude's own review, and the next sort then use your choice in place of the old text. When Claude finds new proof against a fix, it changes nothing for that comment and shows you the reason, and you pick "Fix anyway" or "Use the reply".
- Build a Jira task: you now answer the comments of a pull request in the task itself. Pick Fix or Reply, edit or discard a reply, and click once: "Push and post N replies" shows each text with its pull request, pushes the fix, and posts. When a text or a comment changed meanwhile, nothing goes out, and you see the new state.
- Build a Jira task: the Task view no longer repeats its status in the small line above it.
- Inbox: the row of a task pull request now starts with the status, so a narrow list does not cut it. A narrow list shows out-of-date drafts as an icon with a count, so the repository and the number stay readable.
- Pull request: "Judge comments" and "Comments in the task" show no number when no comment waits.
- Settings: the Review quality table wraps its cells, so the last column stays readable.
- Build a Jira task: reply drafts on the pull requests of a task now use a record of the build. Claude sees which decisions it took alone, and such a decision cannot back a push-back. When both ways work, the comment gets "Needs your decision". A verdict can name the plan, your answers, or the task text, and the app checks the quote.
- Reviews: the drafts now come right under the summary of the review. The closed line "How this review ran" holds what the review did not check, the refuted points, the risks, and the read files. The closed line still names an incomplete run, the number of gaps, and the dropped findings.
- Reviews: the counts by severity now show in one place, the Drafts header. A click on a count goes to its first draft. The runs of the other kinds moved below the drafts, under "Other runs".
- Drafts: Major has its own color, and Minor and Nit are quieter. A finding shows a check chip only when the check did not confirm it. For an old review without a check step, the Drafts header says so.
- Pull request: the header now has one filled main button, and it names the next step: "Check N drafts", "Post to Bitbucket", "Apply N edits", "Judge comments · N", "Review changes since", or "Review". The other buttons are outlines. Approve never becomes the main button.
- Pull request: "Post to Bitbucket" moves from the bottom bar into the header when no draft waits for your decision. A click still opens the confirm first.
- Pull request: "Check N drafts" and key 2 go to the first draft that waits for your decision. While that button shows, the line below the header does not repeat the count.
- Pull request: Ask and Explain show only their icon in a page narrower than 1100 px. In the one-pane layout, Review is in More while another button is the main button.
- Settings: in a wide window, the middle pane shows the menu of the sections in place of the list. The menu marks the section on screen, and the page stays one page. The list comes back at its old place when Settings closes. A narrow window keeps the links in the page header.
- Keyboard: `/` now closes Settings and goes to the filter field. `j` and `k` do nothing while the menu of Settings shows.
- Inbox: a row no longer repeats the task key in the title when the line above shows it.
- Judge comments: the bottom bar now applies only the edits of comments whose choice is Fix, as the panel does. Before, it also took the edits of comments on Push back or Reply only.
- Judge comments: while the panel is open, the bottom bar shows no Apply, because the panel has its own. The Apply of the bar comes back when you close the panel.
- Judge comments: "Proof not found" is now a warning in color with a warning icon, also in the answer of your session and in the Task view.
- Judge comments: one desktop notification now tells you that the whole run ended, and what waits for you, such as "comments judged, 3 fixes are ready, 2 need your decision". A click opens the panel on the verdicts. A run that you cancel gives no notification.
- Judge comments: your choices (Fix, Push back, Reply only) now stay after a switch to another pull request and after a reload.
- Unread marks: a message that shows only for a moment, for example while the page loads, now stays unread.
- Review runs: a click on a finished review now goes to its findings. A click on the notification of a finished review does the same.
- Ask: the "Ask done" row of a pull request now has "Show the answer", which opens Ask at that answer.
- Drafts: the findings now sort by severity first: blocker, major, minor, nit. Inside each severity, security, concurrency, resource, and behavior bugs come first. No finding is hidden.
- Language checks now cover Rust. A review of .rs files gets a Rust checklist, such as unsafe code, C and C++ calls, panics, integer overflow, async tasks, and locks.
- Language checks: corrected the advice on C++ atomics, Windows handles in C++, and C# struct copies.
- Build a Jira task: the Task view now shows the status and the main button first. The profile, the workflow, the allowed commands, "Repository settings", and the note for Claude are in the closed line "Task setup". The line says when the task has a note. A task that may run more than the allowlist still shows its warning above the status.
- Build a Jira task: "Save the note" no longer says "The task changed on another page" when only a step of the task started or ended.
- Build a Jira task: the commit in "Your change" is now a short link that opens the Diff tab.
- Build a Jira task: the Task view now lists, sorts, and sends the comments of every pull request of a task, also of a submodule pull request. Each "Fixed in" reply names the commit of its own repository and goes to its own pull request. After a failed push, the app posts no reply.
- Build a Jira task: a group of PR comments with "Not valid" or "Already done" starts at Reply only when the app did not find the quote that proves it.
- Build a Jira task: each sorted PR comment in the Task view now shows Claude's verdict, such as "Already done" or "Needs your decision", and whether the app found the quote that proves it.
- Build a Jira task: a group with a comment that needs your decision now starts at Reply only. Claude fixes it only after you pick Fix.
- Build a Jira task: Draft replies on a submodule PR of a part now reads the approved plan and your answers, as on the main PR of the part.
- Build a Jira task: Claude now always reads your answers in runs on a task PR. Before, a very long plan could push them out.
- Build a Jira task: the "Note for Claude" of a task now also goes to Draft replies, Ask, and the talk about a finding on the main PR of a part.
- Build a Jira task: when Claude pushes back on a PR comment in the part session, its reply replaces the earlier draft of "Sort the comments", so the reply no longer agrees and refuses at once. The draft reason names Claude's cite, or says that the app did not find it.
- Build a Jira task: after the pull request opened, the task list, the count, and the notification say what waits for you, for example "Needs you: the PR build failed" or "Needs you: 3 comments". Before, the row said "Waiting for review". You get one notification for each new reason.
- Build a Jira task: "Ask Claude again" now stands beside "Approve the plan" for each plan size. Before, only a task with sub-tasks had it.
- Build a Jira task: the plan screen keeps your edits, ticks, and typed values while you look at another task or pull request. A command pattern that you unticked stays unticked.
- Build a Jira task: after "Let Claude find a fix" ran for a check that was red before the task, the main button is "Continue: fix the checks".
- Build a Jira task: when a reviewer asks for changes, the main button of a task with one pull request is "Tell Claude".
- Build a Jira task: an older approved plan that waits for a spec PR shows its approval form again. Before, "Approve the plan" did nothing for it.
- Tasks: another task that moves to the top of the list no longer replaces the task on screen.
- Tasks: a change of the task no longer takes the focus out of a field, a dialog, or the run log.
- Runs and profiles on Opus 5.6, Sonnet 5.6, and Fable 5.2 now show their default effort.
- Fix it: each fix run now reads the fix commits that you did not push yet, so a second batch of fixes builds on the first. When the app has no exact copy of such a commit, it asks you to push the commit or undo it first.
- Fix it: a second fix of the same thread is a new commit on top of the first. The reply draft says "Fixed in X and Y", and Undo of Y goes back to X.
- Fix it: Apply and Undo now wait up to 3 s when another program holds the git index of your clone.
- Fix it: Undo now also closes a fix commit that you already reset away in your clone.
- Reply drafts: Claude now judges each comment by the code. It pushes back only with proof: a quote of the code at the head commit, which the app checks. In Judge comments, the judge step can also give "Already done", "Out of scope", or "Needs your decision".
- Fix it: when a git worktree of your clone has the source branch checked out, Apply commits in that worktree. The Apply dialog shows the folder and "A worktree of <clone>.", and Open folder opens it. Two worktrees on the same branch block Apply.
- Review profiles: the new switch "Wait for the Jira task". With it on, a pull request run waits up to 100 s for each task text. It tries again after errors, and a stored copy counts. Off by default.
- Pull request runs: with "Wait for the Jira task" on, a run without the task text stops before Claude starts. The run line shows, for example, "Failed. This profile needs the Jira task text. The run has none. Task ABC-12: Jira has no such issue, or the token may not see it. Start the run again, or click Fetch on the task chip. If the key is no task, skip it."
- Settings, Jira: the new switch "Include Jira attachments in pull request runs". With it on, each review gives the task images, PDFs, and text files to Claude. Off by default. It needs the company AI policy answer. A warning says: turn it on only when your team alone creates the issues. In the review brief, turn off the switch of a file to keep it out of runs.
- Pull request runs now read up to 10 task keys (before 3).
- Your pull requests: "Judge comments" replaces the Fix button. One click judges the reviewer comments, then proposes fixes for the valid ones. The Verdicts screen shows each verdict with its reason and checked quote, and you pick Fix, Push back, or Reply only per comment. Nothing posts before your confirm.
- The run log and the Judge comments panel no longer cover the page. The page gets narrower beside them.
- Judge comments shows its progress: the step, the tool calls, the time, the call that runs now, Log, and Cancel. The strip shows in the panel, and in the bottom bar while the panel is closed. It comes back after a reload or a switch to another pull request. When verdicts wait for you, the bottom bar shows them.
- "Tell Claude…" on a proposed fix, a fix commit, or a comment without a fix: say what does not work, and paste build or test output if you have it. Claude checks your message against the code. It proposes new edits, or keeps its fix and shows the evidence. "Change it anyway" asks for the change despite that evidence. The button is on the fix card and on each row of the Judge comments panel. "Something does not work…" in the panel sends one message about all fixes.
- New edits for a fix that you committed go into a second commit on top. The thread then reads "Fixed in X and Y". Undo removes the newest commit only.
- The fix card, the panel row, and the thread history show your messages about a fix and each answer. A failed run keeps the earlier fix, and "Send again" repeats your message.
- Judge comments: Esc in "Why not fix it?" leaves the field and keeps its text. The next Esc closes the panel.
- Ask your session: a session run and the fix run of its Apply now name their profile in the run line and the run log.
- Review profiles: the switch Git history is removed. Line history and the default git tools still let Claude read the history of any line.
- Build a Jira task: the open-PR dialogs and "Let Claude fix the build" now have one scroll region. The title and the main button stay in view, and each text box grows with its text.
- Build a Jira task: "Push and open N PRs" now has a title and a description in each repository row. Claude writes the text of a submodule PR from the submodule change, not from the plan template. Each row has its own "Write the text again".
- Build a Jira task: the PR text of the main repository ends with the merge order, such as "Merge the PROJ/lib PR first. This PR then moves the pin to its merged commit."
- Build a Jira task: a row whose only change is a submodule pin now shows "Moves the lib pin (<old>..<new>)", not "0 files, 0 lines". A row with files and a pin names the pin after its counts.
- Build a Jira task: the rows of "Push and open N PRs" now show "Not pushed" or "Pushed, no PR yet" before the send, and "Waits for <submodule>" while a submodule is not on the server yet.
- Settings, Task defaults: the new switch "Write the PR texts when the build ends" starts the PR text runs when a part is ready, so the texts are there when you open the PR dialog. It is off by default.
- Review profiles: the new Experimental switch "Line history" gives Claude the earlier commits of any line, with full messages and task keys. It works in reviews, the check step, Ask, and talks. It is off by default.
- Reviews: when the check does not finish, a second check now starts by itself. It checks the findings that got no verdict, so fewer drafts show "Not checked". The review record names it, and Details shows its time and usage as "Checking again".
- Reviews: the "Not checked" chip now says why. Point at it, or open the draft. For example: "Not checked: the check reached its turn limit (25)", "Not checked: the check is off in this profile", or "Not checked: added after the check".
- Build a Jira task: "Commands of this task" now has "Find the commands". A read-only Claude run reads the repository files, such as the CI configuration. It proposes commands to add, change, or remove. You approve each one, then click "Save the choices".
- Settings: "Repository commands and rules" moved to the Repositories group, after "Instructions and linked repositories".
- Build a Jira task: on Linux, the saved patch of a full reset could miss a changed file. It now holds every change.
- Build a Jira task: the push-back form now has "Run log" next to "Ask for a second opinion". It shows what Claude read, also while the second opinion runs.
- Build a Jira task: each task keeps its own command list from its plan approval. A command change in one task no longer changes another task. More, "Commands of this task" edits the list, and "Also save it for new tasks" also updates Settings. A built part has "Run the checks again" in More.
- Build a Jira task: a stop with push-backs now has the main button "Send decisions", which sends your choices. "Ask for a second opinion" lets a read-only Claude run advise on each push-back. You still decide.
- The README is now short. The user guide is in docs/guide/.
- Build a Jira task: the Diff tab now shows the changed files of each changed submodule under its own heading, not only the "Subproject commit" line. The PR description of the main repository can name the submodule change.
- Build a Jira task: the own review of a part no longer reads the task again through a Jira tool of the profile. The task text, its acceptance criteria, and the plan are in the review context. Claude uses a Jira tool only for a linked issue that the context does not hold.
- Build a Jira task: the points of the own review now have "Fix all (N)", which fixes them in one run. Clear the check box of a point to leave it out ("Fix selected (N)").
- Build a Jira task: the note for Claude now takes long documents, such as a pasted spec, up to 512 KB. Before, the Build form cut a pasted note at 4,000 characters. A note over 512 KB shows its size and cannot be saved. Claude reads a note over 8 KB from a file in each step.
- Settled answers: the quote check now finds a quote of a bulleted message without its list markers, accepts a short last part after "...", and ignores a quoted file line after a file citation. "Resolve after posting" is then ticked as expected.
- Re-check of posted findings: when Claude no longer finds the code of a finding, the card now names the checked commit and has two buttons. "Resolve thread" resolves the thread at once. "Keep open" hides the card, and a later re-check can still propose a resolve. The thread reads "Resolve proposed", not "Settled".
- Re-check of posted findings: a finding that Claude calls still open no longer gets a resolve proposal that says "The code of the finding is gone." The next re-check that finds the point still open removes such a card, unless you accepted or changed it.
- Reviews: the button "Run setup" on each run line is now "Details", and the line "Run setup" in the review brief is now "Profile". Both work as before.
- Reply drafts from a review: the app now looks for Claude's quote in the thread message that Claude names. The card shows "Quote found in message N." or "Quote not found in message N.", not "Unverified." "Resolve after posting" starts ticked only when the app found the quote. You can still tick it yourself. A reply draft from a talk shows its reason without "Unverified."
- Linked repositories: a note can now pick the code that runs read. When "Waits for PR" names an open pull request of a linked repository, runs read that pull request. This also works for a fork. The header shows "PR #12 (from your note)". The app tells Claude that the pull request is not merged. A branch that you pick still wins. After the merge, runs use the rule again.
- Notes: a pull request link in the note text now fills the empty "Waits for PR" field. You can clear it.
- PR notes: when a kept note waits for an open PR of another repository, reviews and Ask runs now read that PR. Claude gets its description and its unresolved comments as background. It also gets the changed lines when the app already has a copy of that repository, or when the repository is in "Repositories Claude may read".
- Write description: the chip "Description may be out of date" shows on your own pull request and on its task part row. It shows after new commits, or when a reviewer asks for a change to the PR text. Click it to write the text again, or click "Keep as is".
- Build a Jira task: "Write the text again" in the open-PR dialog now also shows after Claude wrote the PR text. Use it after you change your project instructions or feedback memories. The fields keep the last text until the new text comes.
- Build a Jira task: each repository has a PR title format for task PRs, such as `[{key}] {title}`, in Settings, Project instructions. When it is empty, the app uses the key form of recent PR titles.
- Build a Jira task: setup now runs again before the checks after a reset removed its files, such as a Python `.venv/` that git does not ignore. Before, "Update from <base>" could remove them, and the checks failed with "Not found". Red checks now offer "Run the checks again", which starts no fix run. When a check command that setup makes is not found, the stop also offers "Run setup again".
- PR descriptions that Claude writes now have the 🤖 mark on its own line. A heading at the start of the text shows as a heading in Bitbucket and in the app.
- Project instructions: runs now also read the feedback memories that Claude Code keeps for the clone of a repository. Project, reference, and user memories stay out. Settings lists each loaded memory, and "Use your feedback memories" turns them off for all repositories. "Write description" and the PR text of a task part now follow the pull request rules of your project instructions for a format or a length. The sections What changed and why, How to test, and Risks are only the default now.
- Build a Jira task: Claude now writes the title and the description of a task PR from the change. The open-PR dialog starts the run, and you can edit both fields. The title keeps the key, and the app adds its own lines below your text. "Push and open PR" works at any time. Without Claude's text, the dialog sends the plan text as before.
- Build a Jira task: a new build command now gets a time limit of 60 minutes by default, not 10. Saved commands keep their limits.
- Review profiles: the help of "Thorough review" now says that it applies to the first full review of a PR. A re-review after new commits and the own review of a Build task run once.
- Build a Jira task: "See why" in the More menu now moves the focus to its step in the Log tab. Before, the focus could go back to the More button.
- Build a Jira task: the plan no longer gives you false "run it yourself" steps for a remote build. Claude now knows that only its own git commands are refused, and that git in a build script or on a build host still runs. The tree copy to a build host now leaves out the `.git` link, so `git init` on the host works.
- Build a Jira task: a check that reaches its time limit now stops with "Change the time limit", as a setup command does. Claude gets no fix run for a timeout. After you save the new limit, click "Run the checks again". "Run the checks again" also never starts a fix run now. When the checks stay red, the task waits, and Continue starts the fix runs.
- Build a Jira task: a check output that is longer than 64 KB now keeps its first error lines too. The Log tab shows them above the end of the output, and the fix run of Claude reads them. So a cause early in a large build log is no longer lost.
- Build a Jira task: "Also red on the part base" now needs the same error lines as on the part base. A check that failed there for another reason is a new failure, and Claude tries to fix it. When the app version or the setup commands changed, the app does not compare with the checks on the part base. If the part has no work yet, those checks run again, also after a change of the check commands.
- Build a Jira task: after an app update, checks that fail with the same errors as on the part base under the older app version now ask you once before any fix run. The app does not run the part base again.
- Build a Jira task: when a fix run changes no file and each failure is the same on the part base, the part now waits with "Needs you: the checks of part N also fail on the part base, and Claude changed no file." It shows the line of the output that Claude names. Claude's line can now skip text with "...".
- Build a Jira task: on Windows, the file lock hint now also shows for a Python "[Errno 13] Permission denied" on a file, and for checks that also fail on the part base.
- Build a Jira task: files that setup makes, such as `.venv/` and a pip cache, now stay out of the commits and out of the diff that a new Claude session reads. This is also true when setup runs again or fails first.
- Build a Jira task: new files of your check commands now stay out of the diff that a new Claude session reads. They also stay out of the patches that a reset saves. This applies to build output that .gitignore does not list. A file that Claude edits there stays Claude's work.
- Build a Jira task: new files of your check commands no longer stop "Point <parent> at the merged commit" with "has changes that are not committed". They no longer stop the checks on the part base from running again. A fix run that only rebuilds that output now counts as a run that changed no file. "Let Claude find a fix" on the ask after an app update now gives Claude the checks on the part base of the older app version.
- Project instructions: a folder of a changed file that has no CLAUDE.md now gives its AGENTS.md to the run, as Claude Code does. The file applies only to the files in that folder.
- Build a Jira task: "Build without a spec PR" on a declined spec PR now also works when the code part has its own pull request on the spec branch. After your confirm, the app moves that pull request to the target branch. The confirm names the pull request and both branches. Bitbucket can remove its approvals. When a merged spec PR changed the parts of the plan, the task now offers only Stop.
- Jira: the task text of reviews and Build a Jira task now holds the full text of up to 3 Duplicate and Clone links of each issue: the status, the description, and the newest 10 comments. Other linked issues keep one line each.
- Build a Jira task: on Windows, a failed setup or check that prints a file lock error, such as "Access is denied", now tells you to run it again. Antivirus scans of new files often cause this error.
- Build a Jira task: skills marked "Always use" now apply to every task step. A follow-up run of a part session and the quick review after the first build commit now also read them.
- Build a Jira task: the Build form has an optional "Note for Claude" box under "Workflow". Claude reads the note in every step of the task, for example "Read the ponytail skill first." The Task view header shows the note, and "Edit the note" changes it for the next steps.
- Settings, "Repositories Claude may read", and the "Main repository" field of "Build a Jira task": when your token reaches more than 1000 repositories, type 2 or more characters to search all of them on Bitbucket. "Add a repository" lists the repositories of your pull requests and tasks first. It says when the typed name is the repository of the row or is already in the list.
- Build a Jira task: build checks that read git with GitPython no longer fail with an invalid repository error.
- Project instructions: when the target branch has no CLAUDE.md, runs now read its AGENTS.md, as Claude Code does. AGENTS.md in your clone is a check box. Settings lists each loaded file with its source, size, and importer, and tells you when a clone CLAUDE.md or AGENTS.md is not ticked.
- Build a Jira task: when you ask in "Tell Claude" to rebase, merge, or update from the base, the box shows a note with "Update from <base>" and "Send to Claude anyway". Claude does not run git. When the branch already has the newest base, or the update cannot start now, the note says so.
- Build a Jira task: Claude now decides small details itself and goes on. The Task view lists them under "Decisions Claude made", each with Claude's reason and the other way. Nothing waits for your answer. Change sends Claude another option or a note, while Claude builds the task or when it is ready. A new task of the same Jira key reads the answers of the earlier tasks of that key, and lists each answer that Claude uses as an assumption.
- Build a Jira task: after "Start without approval", "Build without a spec PR" on a declined spec PR now moves the code part to the target branch. This works when the code part is ready and has no pull request. After the spec PR merges, the code part takes the plan files of the target branch. It waits when they hold other parts.
- Build a Jira task: the Build form has a "Workflow" select under "Profile". "App steps" stays the default. "Lead and agents" lets Claude give the build, fix, and message work to agents of the app. These agents write files and run commands with the limits of the step. Most of these agents use Opus, so a step can cost more. The Task view header shows "Workflow: Lead and agents", and the run log shows the calls of each agent under its call.
- Build a Jira task: "Colleagues review the plan first, in a spec PR." now works for medium and large plans. The app commits the plan on its own branch, and "Open the spec PR…" opens its pull request. The Task view shows it as "ABC-10 (plan)" above the code parts. Colleague comments and "Tell Claude" change only the plan files. The approval starts the code on the spec branch. "Start without approval" starts it before, and "Build without a spec PR" builds it on the target branch. When an update from the target branch changes the parts of the plan, the spec part waits for you: stop the task, or build without a spec PR. An open spec PR needs a decline in Bitbucket first.
- Jira: the task text of each run now holds the type, fix versions, components, labels, text fields such as acceptance criteria, the linked issues, and other pull requests that name the same task.
- Review profiles: "Include the Jira parent and sub-tasks" is now on in the shipped Review and Explain profiles and in a new profile. It also adds the epic of an issue without a parent. A shipped profile where you did not change it turns it on. Your own setting stays, and your own profiles keep their value.
- Explain: when the shown result is for an older commit, "Add as draft" on a risk is off, and a line above the risks says to run Explain again.
- Review profiles: one profile is open at a time. A click on its header opens it. A closed profile shows its kind, "Shipped", "Shipped, N edits", or "Yours", and one summary line. It also names a field that is not saved and a missing skill or MCP server. "Kind" (Review or Explain) replaces the check box "Explain only". An Explain profile hides Checks, Show, Reviewer agents, and the check step, and keeps their values. A line at the top of the open profile names your edits of a shipped profile. When a shipped value of an edited field changes, the header shows "1 update". "See the changes" replaces "View". Add and Duplicate open the new profile.
- Review profiles: an open profile has three groups: "What to check", "What the review reads", and "How the review runs". Model, effort, reviewer agents, skills, MCP servers, and the context switches leave the Advanced fold. "Advanced" now holds the advisor, the check step, and the turn cap, and its summary names their values. "Docs and comments", "Project rules", "Matches the task", and the language checklists wait in "More checks", as in the review brief. "Show unsure findings" is now "Show low-confidence findings", next to "Refuted findings" in the check step. "Documentation" is now "Public documentation". Each switch shows a short chip with its measured result, and the full result shows on hover. The Experimental fold lists its six switches with the measured ones first, and a first line says that none has a proven gain. "Copy to all profiles" is now "Copy tools and switches to other profiles…".
- Review brief: the "Balanced" line says "low-confidence points", the word of the PR view. The profile picker lists only the review profiles, because Explain has its own page. "Run setup" names the switches of the profile that are on, such as "Thorough review. 2 experimental switches."
- My PRs: the row of a task pull request shows its task, part, and status, such as "Task ABC-42: part 2 of 4 · waiting for review". A status that needs you is bold.
- Build a Jira task: a failed build of a task pull request now offers "Let Claude fix the build". Paste the end of the build log. Claude fixes the code when the code is at fault, and the fix waits for "Push to <branch>". When the cause is outside the code, the view says so and offers "Go to the build".
- Build a Jira task: the plan form follows the size. A small plan is a task card with the goal, acceptance, tests, and tasks. The card stays out of the repository, and the pull request description is the card. A medium plan is one short brief in `specs/<KEY>/brief.md`, and its pull request description gives the goal and acceptance. A large plan keeps `design.md`, `spec.md`, and `tasks.md`. Each part of a parts plan gets the card of its own part. A task that already has a plan keeps its files.
- Review profiles: "Show unsure findings" is now a check box under "Show", with the same setting. The Experimental fold lists its six switches with the measured ones first, and a first line says that none has a proven gain. The helps of "Stacked PRs", "Submodule changes", and "Thorough review" show the measured result.
- Review brief: the profile picker lists only the review profiles, because Explain has its own page. "Run setup" names the switches of the profile that are on, such as "Thorough review. 2 experimental switches."
- Settings, Review quality: a posted finding that you withdrew in its thread no longer counts as addressed or as resolved. The table "Addressed by a later change" shows these findings apart as "N withdrawn".
- Review and "Review changes since" now check again, by default, each inline finding that you posted when nobody answered its thread. A fixed finding gets the reply draft "Fixed at <short hash>. Thanks." with "Resolve after posting" ticked. A finding that was wrong gets a reply draft in your voice that withdraws it, with the box ticked. A finding whose code is gone gets a resolve proposal with the box not ticked. The cards say "from the re-check". The run line counts them, for example "2 posted threads to resolve, 1 to withdraw". Nothing posts before you accept a card and click Post. The run line says "Re-checking posted findings…" during this step, and the run log shows its calls under "Re-check". The next run removes a card that you did not change when the point is still open. "Review changes since" no longer proposes a resolve by itself: this re-check replaces it.
- Settings: each closed row of "Repository commands and rules" shows a summary, such as "3 commands, Allowlist, 2 patterns". Inside a row, the task rules are now "Plan and pull request rules". "Repository settings" in the task header opens the row of the task repository. A row of "Instructions and linked repositories" without a clone folder has the button "Set a clone folder…". "Task defaults" keeps Plan turns, Session context cap, and Session run turns in the closed fold "Advanced limits". "Review run time" is now "Run time limit", also in the limit messages. The turn cap message of a task build run names "Advanced limits".
- Settings: the sections now come in five groups, in this order: Review, Repositories, Tasks, Connections, and App. New titles say what each section holds: "Posted comments" (was Posts), "Instructions and linked repositories" (was Project instructions), "Clone folders and sessions" (was Clones, now in Repositories), "Task defaults" (was Tasks), and "Repository commands and rules" (was Commands). "Inbox updates" holds the check interval and the desktop notification switch. The page says once how changes save. "Open settings" on a rejected token opens the connection form. Messages that name a section use the new titles.
- Ask and talks: "Add as draft" turns an Ask answer into a finding at the place that the answer names, or into a question for the author. The draft waits in Drafts until you accept and post it. "Ask again" sends a failed, cancelled, or outdated question once more, and a talk turn that applied nothing has it too. "Follow up" continues an earlier Ask conversation. The text of a talk that you did not send stays after a reload. The boxes count characters near the limit and say when a paste was cut. A finding in a general comment now has its own talk.
- Explain: "Add as draft" on a risk refuses an Explain result from an older head, because that draft could never post. Run Explain again, then add the new risk.

- Review profiles: the Experimental switches "Three focused passes", "Second look", and "Check scope" are removed. None showed a measured gain. A profile that had one of them drops it and keeps its other settings.
- Reviews: a check that reaches its turn cap or its time limit keeps the verdicts that it found so far. A short run reads its notes, and only the findings without a verdict stay "Not checked". The run line says that the check reached its limit.
- Reviews: a review that passes its time limit keeps the findings that it found so far. A short run of at most 5 minutes reads its notes, and the check then checks those findings. The run line says that the review passed its time limit.
- Reviews and tasks: the messages about the Review run time, the turn cap of a review, and the turn cap of a task build run name the setting that raises the limit, with a link to that setting in Settings.
- Explain: a risk with a place in the diff has "Add as draft". It becomes a draft in Drafts, marked "From Explain" and "Not checked". It posts only after you accept it and click Post.
- Drafts: a pre-existing finding has "Post anyway". The click removes the mark and accepts the finding, and it posts with your next Post. A finding outside the diff posts in the general comment.
- Tasks: "Close the task" now shows a message with Undo for a few seconds, and a closed task has "Reopen the task". Both put the task back in its state before Close, with its plan, work, and reason.
- Reviews: the check gets more turns for risks, so reviews with many risks show fewer "Not checked" findings. In a Thorough review, the run line names the half whose check did not finish.
- Linked repositories: Settings, Project instructions has the new list "Repositories Claude may read" for each repository. Each run of a pull request in that repository gets a read-only copy of each listed repository, so Claude can check the change against the product that it tests. Each entry picks its branch by a rule: the default branch, the same branch name as the pull request, or the only branch that names a task ID of the pull request. The pull request view shows each linked repository and can pick another branch for one pull request. The run log names each copy with its branch and commit.
- Review: "N changed files that no agent read" in Run setup now lists up to 20 of the paths, and each path opens its file in Files. A longer list says how many paths it leaves out.
- Draft replies: the run now drafts only the threads that still need a reply. The cap of 25 threads counts only them, so threads that already have a draft no longer block the run.
- Files: a diff over 32 MB no longer stops at "The diff is too large to show". Files lists the changed paths, and each file opens on its own. Only one file over 32 MB stays too large.
- Settings: Commands shows the task rules of each repository: plan folder, line budget, approvals needed, open PRs at most, and excluded files. A value out of bounds shows its problem at the field and stays unsaved.
- Review profiles: the first CodeGraph index of a repository gets the run time limit of Settings, Run limits, so a big repository gets its index and its cache. A sync of the cache keeps the 120 s limit.
- Tasks: interview answers, the Tell box, and "Ask Claude again" keep your text after a reload. A successful send clears it.
- Tasks: the Build task form and Settings show the note when Claude Code is missing or has the wrong login.
- Tasks: done sub-tasks no longer use up the 20 places of the sub-task list. The app leaves them out first, and the form says how many done and open sub-tasks it leaves out.
- Review profiles: a failed list of skills or MCP servers shows the reason and a "Check again" button.
- Settings: when runs are going, Connection shows "N runs will stop" next to Save before you save a new URL, or a token that can sign in as another user.
- Inbox: "Mark unread" in the More actions menu of a pull request, and the key u, show its newest message as new again. The open pull request keeps it unread until you open it again.
- Ask and talks: several questions and talks on one pull request now run at the same time, up to "Runs at once". Each talk runs one message at a time, and a follow-up waits for the answer above it. A question card now has "Ask Claude about this" (key `t`) too. Claude keeps the question, rewords it, or withdraws it when the code answers it.
- Review profiles: the turn cap of a profile now goes up to 2000 turns, for reviews of very large PRs.
- Review profiles: an MCP server that does not answer no longer leaves a temp folder and running processes on Windows.
- Review profiles: the new Experimental switch "Blind-spot checks" makes the review also check changed tests for hangs, the documents of a spec PR, and the functions behind a stated property. It is off by default and costs more usage. "Copy to all profiles" also copies it.
- Security: the server uses hono 4.13.23, and release builds use Bun 1.4.5. Both fix security advisories.
- Settings: a new Jira URL also moves the "Task link" setting when the link starts with the old Jira URL. Task links in the Task view and the task chips of each PR then open the new Jira. A link to another host stays.
- Attachments: after a move to another Jira, the app reads the issue again before it downloads a file. Thus an old attachment ID never gets the wrong file. When the file list changed, the app shows "The attachment list changed in Jira. Pick the file again." and the new list. Files that you downloaded before stay.
- Settings: the Task IDs preview shows "The task worker did not start in time. Try again" when the task worker does not start. The server log no longer shows an error stack for it.
- Tasks: the Spec tab has a Copy button on each plan file and a "Copy all" button. "Copy all" copies every plan file under its file name.
- Tasks: the task key in the task header is a link that opens the Jira issue in a new tab. It uses the "Task link" setting.
- Tasks: each command row in the Log tab has a Copy button for its output. The app keeps only the last 64 KB of a command output.
- Tasks: the Log tab shows the output of each command that Claude ran, folded, with a Copy button. The list updates while Claude works. The run log Output folds have a Copy button too.
- Tasks: the part repo has a .git folder, so builds that write to .git/hooks work.
- Tasks: hooks that a build installs never run on app commits. Each part has its own hooks folder. The app removes a hook that a Claude step wrote, also after an app restart.
- Tasks: the app no longer sets CI=1 for your setup and check commands.
- Tasks: tracked files that your setup or check commands rewrite, such as a build stamp, stay on disk and out of task commits. The commit row names them.
- Tasks: a new file that Claude writes through a long Windows path (`\\?\`) goes into the commit. A step that writes a file that git ignores now fails also when Claude names the file with `./repo/`.
- Tasks: "Let Claude find a fix" on a failed setup or failed checks asks Claude for the cause. Claude changes no file. The app puts back each file that its commands changed, also after an app restart. A part gets three of these runs. When the checks also failed on the part base, it is the main button, and Continue moves to More.
- Tasks: "Let Claude find a fix" can propose a change of an approved command, such as a new argument list or time limit, or a new setup command. The panel shows the old and the new command. The app saves the change only after you click Approve, and it changes nothing in your repository.

- Review profiles: the MCP dialog lists your claude.ai connectors, with their tools and the same tool rules as other MCP servers. A connector that needs a sign-in shows how to sign in, and "Check again" lists the connectors again. Runs load the picked connectors and allow only the ticked tools.
- Review profiles: the new Experimental switch "Show unsure findings" shows unsure findings above nit in Drafts at the "Balanced" volume. It is off by default. "Copy to all profiles" also copies it.
- Review profiles: the help of each "Experimental" switch now shows its measured result: the change in known problems found with its 90% range, the case count, and the usage. A switch without a measurement says why.
- Copy for your session: a comment that you just posted is in the copy at once. Before, it showed only after the next check.
- Copy for your session: the new button "Copy items only" copies the PR facts and the items without the steps. Use it to add the points of more pull requests to one session.
- Ready to post: the view counts only pull requests with something to post. Drafts that cannot post now show under "Cannot post now".
- Inbox: the list header shows the same count as the sidebar.
- Inbox: an empty filter shows "Clear filter" and a link to matches in another view.
- Review profiles: the rarely changed controls are under "Advanced". The fold summary names a field problem and a missing skill or MCP server.
- Settings: the sections are in four groups: Connections, Review, Tasks, and App. Run limits is its own App section with "Review run time" and "Runs at once". Tasks keeps the task limits.
- Review profiles: each profile has a closed "Experimental" section at the bottom. It has switches for "Three focused passes", "Helper handoff", "Design rules", and "Companion edits and criteria". Each switch has one line that says what it does.
- Review profiles: the new Experimental switch "What else?" asks Claude once more in the same session for defects that it did not report. It is off by default. Run setup shows how many more candidates it found.
- Review profiles: the new Experimental switch "Check scope" makes the check keep a finding that it cannot disprove and treat a contradicting doc as a defect. It is off by default.
- Review profiles: the new Experimental switch "Spec checks" checks changed specs, designs, and plans for contradictions, unsupported claims, and broken goals. It is off by default.
- Review: the run details show "N changed files that no agent read." when a review did not open every changed file. The count costs no Claude usage.
- Review profiles: the new switch "Git history" lets a review run read why the changed lines were written, from the git history. It is off by default.
- Replies: when you post your own reply in a thread with a Claude reply draft, the confirm offers "Also discard Claude's draft reply in this thread", ticked by default. The draft goes after your reply posts, so it no longer counts as out of date.
- Keys: in the post confirm and the run log, pull request keys such as q (Ask) and w (Explain) no longer act. Before, they moved the focus out of the confirm. Only Esc and ? work there.
- Dialogs: a dialog taller than the window now scrolls inside the window. The keyboard help ("?") opens at its top, so you can read every key on a low screen.
- Dialogs: a long dialog title now wraps before the close button. Before, the close button covered the end of the title.
- Previews: comment previews in threads, the diff, drafts, the run line, Fix, history, the Outbox, the inbox list, and "Posts to Bitbucket" now show plain text. Before, they showed Markdown marks such as **Blocker:**.
- Speed: the app loads faster on first open. Settings, the Tasks view, the help sheet, and the Ask panel load on demand.
- Review profiles: the Experimental section has the new switch "Second look". After the review, one more run looks only for the problems that the first run missed.
- Review: a run whose coverage gaps repeat a run above no longer shows them in amber. Run setup lists the subagents.
- Review: "N drafts out of date" in the post bar is a button that goes to the draft's thread.
- Review: the run log shows expected sandbox refusals in grey as "Blocked by design".
- Review: the review brief says which profile a change saves to, above the checks.
- Fix: each Fix list row says why it starts ticked or not.
- PR view: on a narrow screen, Ask, Explain, and Draft replies are in the More menu.
- Build a Jira task: when a server branch blocks the planned branch name, the plan screen warns and stops plan approval until you pick another branch type.
- Build a Jira task: the questions step has one "Send answers" action. "Use the recommended answers" shows after you change a choice.
- Build a Jira task: "Open the PR" is now "Push and open the PR…", and the Tasks list says "Needs you: push and open the PR".
- Build a Jira task: the Build form no longer preselects a repository.
- Build a Jira task: the Task view header shows the same state words as the Tasks list, with a spinner while a step runs.
- Build a Jira task: the plan fields are locked while the plan check or a new plan runs.
- Build a Jira task: sub-task counts use one base. The header, the step strip, and the part labels count the same PRs.
- Build a Jira task: the task details tabs have a "Details" heading and open on the tab of the current step.
- Tasks: a task link opened on a narrow screen now shows the task. Before, it showed the Tasks list and the address lost the task.
- Review profiles: "Improve prompt" now writes prompts in the style that Anthropic recommends for Opus 5.5. It uses calm wording, gives the reason for a rule, and keeps the finder broad, because a separate check step filters the findings.
- Settings: a new Bitbucket token for the same server and user no longer cancels running reviews and task steps. A new server URL or another user still cancels them.
- Archive: at start, the app now clears the tool calls and the raw output of the runs of pull requests archived more than 30 days ago. The findings, drafts, and summaries stay. The Log of such a run says that the app cleared it.
- PR view: the header has "Approve" and "Needs work" buttons on a pull request where you are a reviewer. They show your current review status, and a second click clears it.
- Inbox: the row of a reviewed pull request with new commits since the review shows a chip such as "3 new commits". The chip opens the pull request with the review brief for those commits.
- Build a Jira task: when a build run ends with open tasks, the app now continues it by itself up to two times. "Needs you" with Continue shows only at the third stop, or at once when the part used its cost limit. The Log notes "Continued by the app (1 of 2)." A failed, stopped, or cut run never continues by itself.
- Build a Jira task: a failed push now shows one plain sentence with a next step. The git output is in the Log only. A branch on the server that blocks the new branch name is named, for example "The server has the branch feature".
- PR view: the new "Write description" button on your own open pull request asks Claude for a title and a description. Claude uses the diff, the commits, and the linked task. You edit the text, and "Update on Bitbucket" posts it. The text gets the 🤖 mark when the mark setting for drafted comments is on. On a task PR, the app keeps the plan link, the part list, and the related PR links.
- Build a Jira task: the questions screen has "Copy as Markdown" and "Save .md". They give you the open questions with their options, so you can answer them in your own Claude Code session first.
- My PRs: your open pull request that nobody has answered now shows under "Waiting on others" with "Waiting for review.", or "Approved." when every reviewer approved. Before, it showed under Done with "No new messages."
- Inbox: the "1 updated · re-sort" chip no longer stays for a pull request that you opened from a link outside the view. Before, a click on the chip did not clear it.
- Review profiles: the new switch "Thorough review" runs a full review twice at once and merges the findings. A point that both runs raise shows once. It uses about twice the Claude usage.
- Review profiles: the new switch "Stacked PRs" gives a review run the parent and child PRs of a stacked PR. The new switch "Submodule changes" gives a review run the commits of each moved submodule. Both are off by default.
- Review: Ctrl+Enter on the "Include <file> in runs" switch of an attachment now starts the review and keeps the file included. Before, it also turned the attachment off, so the run got no attachment.
- Notes: "Waits for PR" now also takes a pull request of another repository. Write "PROJ/repo#45" or paste the pull request link. A bad value or a link of another server shows an error under the field.
- Explain: Explain looks in the code and the linked task before it asks you a question.
- Review and Build a Jira task: the CodeGraph guidance now names each tool by the name that Claude can call. Before, Claude sometimes called a CodeGraph tool by its short name, and the call failed with "No such tool".
- Review and Build a Jira task: the CodeGraph tools of a run can no longer open the index of another project, such as your own clone. They read only the index of the run's code.
- Build a Jira task: a second read-only Claude run now checks each new plan against the code before you approve it. A blocker or major problem starts one more plan run that fixes the plan. The plan screen says what the check found, and the Plan tab lists the contracts, the risks, and each problem with its fix. "Check each plan with a second Claude run" in Settings, Tasks turns the check off.
- Build a Jira task: after Hold or another action in the More menu, the focus now stays on the new main button, for example Continue. Before, it sometimes went back to More.
- Build a Jira task: a medium plan now builds right after you approve it. It gives one pull request with the plan and the code. Before, a medium plan waited after its approval.
- Build a Jira task: a large plan now builds. "Plan review" under the large size offers "I approve the plan myself. Colleagues review only the code PRs." The plan then builds as part pull requests, one after another. Each part builds on the branch of the part before it, and its pull request targets that branch. The Task view lists the parts under "Parts: 3, one PR each", with "Drop this part" and "Skip this part".
- Build a Jira task: the comments on the pull request of a task now get "Sort the comments". Claude drafts the replies and groups the threads. Pick Fix, Push back, or Reply only for each group, then "Send N groups to Claude". Claude fixes the code in the session of the part or pushes back with a reason, and drafts "Fixed in <commit>" or the reason as the reply. "Push and post N replies" pushes the branch and posts the accepted replies after one confirm.
- Build a Jira task: Stop of a comment run no longer puts the comment text into the Tell Claude box. The Log names the run "PR comments" and counts the fixed and pushed-back threads.
- Review: Fix on the pull request of a task now opens the Task view.
- Review, replies, Fix, and finding discussions: Claude now also knows the other open pull requests of the repository that change the same files, also when they are not in your inbox. Before, it knew only the pull requests in your inbox.

- Review: a review now also reports a blocker or major problem in unchanged code that the change touches or relies on. Such findings show in the folded "Pre-existing" group, at most 5 per run. The app does not post them.
- Review: the check step now also checks each risk area that the reviewer notes. A confirmed risk with a place in the change also becomes a draft finding.
- Review: the run line now lists each risk with what the check found: found, cleared, same as a finding, or open, with the reason. A found risk names its draft and its state, and "Show draft" opens it in Drafts. Review quality counts the risks and the posted and discarded risk findings.
- Review: the app now fetches the Jira task text at the start of each review, re-review, and Explain. Ask, replies, Fix, and discuss fetch only tasks without text.
- Review: the task chips now show when the app fetched the text, or why it did not, for example "not fetched: no such issue". A hint shows the full reason. A failed refresh keeps the old text and says "refresh failed".
- Review: Clear text and the new Skip button skip a task. Runs do not read a skipped task. Fetch ends the skip.
- Build a Jira task: a plan over the line limit now shows "Only large fits." with "Change the limit". A new limit for the task unlocks the smaller sizes before you approve the plan.
- Build a Jira task: "Change size" in the More menu now shows only when another size fits. It moves the focus to the picked size and shows the focus ring.
- Review: an accepted draft on an older commit no longer blocks the other posts of the PR. The Post bar names it and offers Discard, and the next Review changes carries it.
- Review: Claude can now read earlier commits of the PR in a re-review, also by HEAD~1 or BASE^.
- Review: your note for a review now also reaches the reviewer agents that read parts of a large PR.
- Review: the Review profile now has the advisor Fable by default. A stronger model gives Claude advice at hard points in each run of the profile, also in task steps. It uses more of your plan. A profile whose advisor you changed keeps your value.
- Review: the fold of the Drafts list at "Balanced" is now "More", as at "Only what matters". It holds unsure points, nits, and refuted points, so "Low confidence" was wrong. The Drafts header counts it as "4 more".
- Review: the Review profile now runs at medium effort by default, and its reviewer agents too. A review costs about 40% less and takes about 40% less time. A profile whose effort or reviewer agents you changed keeps your values.
- Review: a refuted finding that stays in the Drafts list now waits in the fold at "Only what matters" and "Balanced", last, with the chip "Refuted". This applies to the protected classes and to profiles with "Refuted findings: Show last". "Show everything" keeps it in the main list. Older runs show the same way.
- Runs: a run is now "incomplete" only when the app finds a gap, for example a value that it cut, a dropped verdict, a failed check, or an MCP server that did not connect. The notes of Claude about what it skipped or could not reach still show, but the run stays done. Older runs keep their status.
- Settings, Review profiles: the "Use my default" choice of the model and the effort is now "Default". Runs send `--restricted`, so Claude Code ignores your Claude Code settings file, and the app no longer reads the model or the effort from it. The run setup says "(default)" instead of "(your default)".
- Build a Jira task: one Claude run now builds all open tasks of a part. Claude writes the tests first, then the code, and ticks each task in the plan file when its tests pass. The app then runs your approved checks. Red checks get up to "Test-fix tries" fix runs, and green checks give one commit with the ticked tasks in its message. The separate tests step and the commit per task are gone.
- Build a Jira task: a part over its line budget no longer stops. Its commit gets the note "This PR has 520 changed lines, over your 400 limit." A part that changed no test file gets the note "Claude added or changed no test file."
- Build a Jira task: a failed Claude run, a run that reached its turn cap twice, a run that the stall or loop guard stopped, and a usage limit now wait on their part with a reason and Continue. The task no longer stops. A run at its turn cap goes on once by itself. After an app restart, the task keeps its state, and each part that worked waits with "Needs you: the app stopped during the work on part 1. Continue goes on from there." Continue goes on with the kept work.
- Build a Jira task: each new Claude run of a part reads context/continue.md with the commits, the ticked and open tasks, and the notes of the last run, and context/continue-diff.md with the changes that are not committed. A long command output can go to the ./scratch folder of the part.
- Settings, Tasks, Run limits: "Task step time" and "Part time" are gone. A Claude run of a task stops only at the process limit of 4 hours, the stall guard, or the loop guard. New fields: "Session context cap" (default 100,000 tokens) and "Session run turns" (default 500).
- Build a Jira task: a Claude step now stops when Claude sends nothing for 15 minutes and no command runs. A running command gets its time limit plus 5 minutes first, and another open tool call gets 30 minutes. A step also stops when Claude makes the same call 5 times with the same result. A call that takes more than 10 seconds does not count, so a step that waits in a loop for a result goes on. At 3 equal calls, the Log of the step shows a note. Before, such a step ran until its time limit. Resume keeps the work of the step.
- Build a Jira task: Continue of a stopped task whose PRs all merged now ends the task as done.
- Build a Jira task: Hold stops Claude on one part and keeps its work, while the other parts go on. A part on hold offers Continue, "Skip this part" for a sub-task, and "Start this part again" before its first push. Start again keeps the old work in a backup ref and starts the part from its base with a new Claude session.
- Build a Jira task: a usage limit now shows its reset time. Continue before that time arms a resume, and the step runs again once at the reset time. "Cancel the resume" turns it off. The new switch "Resume by itself after a usage limit" in Settings, Tasks, Run limits arms it at once. It is off by default.
- Build a Jira task: Tell Claude and "Fix these too" now run in the same build loop as the part. Continue after the PR opened runs the step that each reason of a built part needs.
- Build a Jira task: a Tell Claude or "Fix these too" run can fail, reach its turn cap twice, or hit the usage limit. The part then waits with that reason and keeps the work. Continue runs it again.
- Build a Jira task: after the first commit of a part, a quick review (Opus at low effort) runs once. Claude fixes the points that it confirms. The full own review still runs. After an app restart, the quick review runs again.
- Build a Jira task: when Claude disagrees with a point of its own review, you get a question with Claude's reason and proof. "Accept" drops the point, and the next review does not raise it again. "Fix it anyway" makes Claude fix it.
- Build a Jira task: "Start this part again" also drops the push-backs that you accepted before.
- Build a Jira task: a push-back proof such as repo/src/file.ts:12 now counts as found.
- Build a Jira task: after an app restart, the Tasks row and the notification say "Needs you: the app restarted".
- Build a Jira task: after an update from the base branch, the build of the other parts goes on.
- Build a Jira task: Continue on a task whose only working part is on hold, and Tell Claude on a held part, now say to continue the part first.
- A review start while Claude builds a task now says to start your run when its step ends.
- Build a Jira task: each later run of a part goes on in the same Claude session, so Claude remembers the earlier work. A run that was cut or stopped also goes on in its session.
- Build a Jira task: when a reviewer withdraws "Needs work" and the PR gate still fails, the part now shows "PR open" again, not "Changes asked".
- The review result now has a line such as "2 questions answered by the check". Open it to read each question that the check answered and its answer. These questions are not posted.
- Review and task subagents now always run on the model and effort of their definition. Claude can no longer change them per call. When Claude tries, the Log shows a note that the app refused the change.
- The server uses hono 4.13.16, which fixes a CSRF check gap.
- Reviews ask fewer questions. Claude now looks for the answer in the code, the tests, and the task text first. The check step also checks each question of the review: an answered question drops, a question whose answer shows a defect becomes a finding, and only a question that the author must answer stays.
- When a review profile has an MCP tool that reads your issue tracker, the review now reads the acceptance criteria of the linked tasks with it, read only. Settings, Review quality now shows per profile how many questions the reviews asked, answered, turned into findings, and kept.
- Build a Jira task: a task that still waits for you no longer notifies again after 30 days and an app restart.
- After a new Bitbucket URL is saved, the other open tabs of the app refresh too. Before, they could show the runs and run slots of the old server.
- The app now deletes the temporary output files of Claude Code subagents after each run, also after Stop. Claude Code 2.1.322 and later write them to a temp folder per session.
- Build a Jira task, allowlist mode: Claude Code asks before a command such as `touch` changes files. The app now shows that refusal as "Refused by the allowlist", and it can become an allow request. Before, the run log called it a Claude Code safety check.
- Language checks now cover C#. A review of .cs and .csx files gets a C# checklist. It covers async misuse, disposal, nulls, LINQ, exceptions, and thread safety. It also covers equality, string culture, time zones, EF Core queries, event leaks, and Unity objects.
- A new Bitbucket URL saved during a run no longer leaves that run shown as running. Ask, Fix, Explain, and Consult no longer show the end of a run before the start buttons are free.
- Ask and the other start buttons are ready as soon as the run row shows that a run ended. Before, Ctrl+Enter could say "The question was not sent" for a moment after Cancel.
- Settings has a CI server card for Jenkins: the URL, your user name, an API token, and an optional CA file. Save and Test check the login with Jenkins first. The token goes only into the OS secret store, and Claude never gets it. No feature reads build logs yet.
- Build a Jira task: the app now notifies you when a part is ready for its pull request, such as "Part 2 of 4 is ready for its PR.", and when the next app start stops a task that the app left in the middle of a question or plan step, for example after a crash. A task that builds keeps its state and notifies with the wait of its part. Each part notifies on its own, also when two parts build at the same time. The old note "Needs you: open the PR" is gone.
- The Tasks list now names each part that builds, such as "Building parts 2 and 3 of 4". Before, it named only the first open part.
- The Jira task chips of a pull request no longer have a "Build" button. Open Tasks in the sidebar and use "Build a Jira task".
- A Jira task chip with fetched text now has a "Clear text" button instead of an X. It still asks before it deletes the stored text.
- Settings, Review profiles: "Your edits to the shipped profile" no longer has a "Reset to shipped" button for each field. The small reset button next to each field does the same.
- The skills index of a task step now says "1 file left out" and "1 key file left out". Before, it said "1 files" and "1 key files".
- Build a Jira task: Resume now keeps the work. A step that Claude finished is not run again, and a step that stopped early (Stop, its time limit, its turn cap, or a failed run) continues with its earlier changes. The next try reads the list and the diff of those changes. Tests that stay red after the fix tries get new fix tries with the earlier fixes kept. Before, Resume dropped every change since the last commit into a patch file and ran the step again from the start.
- Build a Jira task: when a step changes a path that Claude may not change, the app now undoes only that file and keeps the other work. A patch file holds the undone file. When a step changes git state, the app restores the git state and keeps the files. After an app restart in a step, the work now stays when the git state and the files pass the app checks. A step in Most commands or Unrestricted can change any file, so its work does not stay after a restart. In the other cases, and after Reject of a plan change, the app resets to the last commit, with the dropped changes in a patch file. The next try reads that patch. When Claude asks to run a command, its changes now stay for the next try.
- An invalid task rule pattern is now always refused, also when the computer is busy.
- Settings, Review quality has a new table "Addressed by a later change". It shows, per prompt version and severity, how many of your posted findings a later commit addressed: "Addressed: 3 of 5 posted findings (60%)". A finding counts when a later commit changed its line or its thread is resolved. A finding waits as pending until the pull request gets new commits, is merged, or is declined. In the main table, the old "addressed" count of the Posted column is now called "resolved or fixed".
- Fix now checks the claim of a comment in the code first. It fixes only a confirmed defect. It makes the smallest fix and adds no extra flag, option, or special case. A comment can ask for a special case around a rule that applies by design. Fix then gives "Won't fix" and names the place of the rule. A thread where you or the author already decided against the change gets no fix. A request for more than the pull request or its task asks gets "Won't fix" as out of scope. The reply then proposes it as a follow-up. A defect that the change adds is always in scope.
- A posted nit now starts with "Nit:" also when the severity mark is off. A posted low-confidence finding starts with "Can you check this?". A draft that you edited posts as you wrote it.
- Review profiles have a new field "Advisor": Off (the default), Fable, Opus, or another model ID. With an advisor, a stronger model gives Claude advice at hard points in every run of the profile, also in task steps. It uses more of your plan. The app refuses a Haiku advisor and an advisor below the model of the profile or of the check step. The run log shows each advisor call as "Advisor reviewed", "declined", or "unavailable", and the run details name the advisor model.
- Build a Jira task: Resume after a stop no longer runs setup, the final checks, or Claude's own review again when nothing changed. Setup runs again only when a reset removed a file that setup made. The final checks run again when the commit, the worktree, or the command list changed.
- Claude now runs several runs at once: reviews, Explain, Ask, Fix, and task steps on different pull requests no longer wait for each other. Settings, Tasks, Run limits has the new field "Runs at once" (default 3, from 1 to 10). Each pull request still has one run at a time. While a run works on a pull request, or while every slot is in use, Start review, Ask, Explain, Fix, the talk about a finding, and Ask the session are off and say why. With every slot in use, the note names the limit and up to 3 running runs. The buttons come back when a run ends.
- A Claude result that is longer than an app limit no longer fails the run. The app keeps the first entries or cuts the text, and the run says what it cut, for example "Claude returned 140 findings; the app kept the first 100." Edit texts, commands, paths, and names still must fit.
- A diagram in Explain, Ask, and other answers now opens in a large view on a click or with "Zoom". The view has Zoom in, Zoom out, Fit, and 100%, the keys + - 0 1, and Ctrl+wheel. Drag or scroll to move the diagram.
- PR notes have no length limit and no limit on their number. Before, a note had at most 500 characters, and a PR had at most 30 notes.
- Higher limits: a talk about a finding takes up to 100 messages (before 20). A Fix run takes up to 100 threads and findings (before 25). Settings, Tasks takes up to 50 branch prefixes (before 10). A sub-task plan takes up to 30 parts (before 12) and up to 20 open PRs at once (before 5). Task ID rules find up to 50 keys per pull request (before 10).
- Settings, Tasks has a new part "Run limits": Review run time (default 60 minutes), Interview rounds (default 2), Test-fix tries (default 3), and Plan turns (default 80). Each field names its bounds. A change applies to the runs that start after it.
- Build a Jira task: each Claude step can now start rl-explorer, a read-only agent for wide searches over many files. It can only read and search files, and it uses the model of the reviewer agents of the profile. The run log of a step shows the calls of rl-explorer under its call.
- Build a Jira task: in Most commands and Unrestricted, a command such as `bash -c 'git ...'` could run git past the deny list. The app now saves the git state before each step. It holds HEAD, every branch and ref of its copy of the repository, its git config files, the exclude file, the list of worktrees, and the files of a paused merge or rebase. The app never commits the work of a step while a merge or rebase is paused. After the step, the app restores each change and saves the changes of the step as a patch. The task then waits with "Needs you: Claude changed git state during the step: <list>. The app restored it." Resume starts the step again from the last commit. A commit that Claude made in a step never reaches a push.
- The help of Most commands and Unrestricted, and the Unrestricted dialog, now say that a command such as bash -c can still run git, and that the app checks and restores the git state after each step.
- Build a Jira task: a command of a step that writes a file with a protected name now fails the path check, also in a folder that git ignores. Examples are CLAUDE.md, CLAUDE.local.md, AGENTS.md, .claude/settings.local.json, .mcp.json, and hook configs. These files hold rules for Claude Code or git. A package install in a step can write such a file into an ignored dependency folder and then fails the step too.
- The Bitbucket token of the app now goes only to the Bitbucket server. A fetch or push now stops when the app copy has a git setting that the app did not write. A URL rewrite is an example. The error names the setting. The git of the app also never runs a git hook.
- Reviews and tasks of repositories with submodules work again. Before, a fetch stopped with "holds the key submodule.<subsection>.active" after a command in a task folder ran `git submodule update`. For a setting that the app still refuses, the message now tells you to delete it in a text editor.
- Git in a command of a step no longer reads your system or global git config. So your stored git login does not apply by mistake.
- Build a Jira task: a commit now keeps the line endings of each file (LF or CRLF), so a file that Claude wrote with other line endings no longer shows every line as changed. New files follow the repository's `.gitattributes`. The line limit no longer counts a change of line endings only, so a task that stopped at the line limit for this reason gets the right count when it goes on. When a part already holds commits that changed only line endings, the app adds one commit "Match the line endings of the base" before the next size check, push, or PR, so the PR shows only real changes. It never rewrites or force-pushes your branch, and it leaves a PR that the app did not create alone.
- Review profiles have a new choice under Check step: "Refuted findings". Hide keeps today's behavior. Show last keeps a refuted finding in the Drafts list, last in its group, with the chip "Refuted" and the reason of the check.
- A refuted finding about security, concurrency, resource handling, or a behavior change now always stays in the Drafts list, last in its group. Before, the check could hide it.
- Copy to all profiles now also copies the refuted findings choice.
- A finding that quotes code from another changed file now moves to that file when the code is there exactly once. The card says "Moved from <path>:<line>". Before, the app dropped the finding.
- The C++, C, and Python checklists now name points not to report, such as linter warnings, formatting, generated files, and common false alarms of each language.
- Build a Jira task: when two sub-tasks build at the same time and both need you, the app now keeps both reasons. Before, the reason of the second sub-task was dropped, and Claude ran its step again after Resume. The sub-task list shows each reason with "Who acts: You", and the Tasks row says "Needs you: a question, and 1 more".
- The Questions form now shows the questions of all sub-tasks with the sub-task name, and one "Send answers" answers them all. When you act on the first reason, the next one shows, and the build goes on only when no reason is left.
- A sub-task whose reason waits says "Act on ABC-13 (1 of 2) first." A sub-task that only waits says "ABC-14 (2 of 2) waits until you act on ABC-13 (1 of 2)." Tell Claude and "Run setup again" wait until you act on each reason.
- Build a Jira task: the tests step now accepts usual test files, such as `src/unittest/foo_tests.cpp`, `parser_test.go`, or `tests/a.py`. Before, it refused every file that the plan did not name by its path, and the task stopped with "The step changed files that are not tests".
- Settings, Commands has a new field "Test files": one glob per line sets the files that the tests step may change. Empty uses the defaults, which the help lists.
- Build a Jira task: "Reject" of a plan change now tells Claude that you rejected it. The step runs again with the line "The user rejected your change to <files>." and Claude's reason. So Claude does not propose the same change again. The Log tab shows "Runs again without the plan change."
- "Accept the change" and "Reject" of a plan change from Tell Claude now run your instructions again with the same text. When they change nothing, the reason that the task had before comes back. Before, the instructions did not run again, and the box closed.
- After the PR opened, a reason from Tell Claude now has "Leave it". Examples are red tests, a review blocker, and a refused path. Leave it brings back the reason before your instructions, or clears the reason. Before, only Stop was left.
- In allowlist mode, the run log now shows "Claude Code refuses a command that starts with cd. Claude should give paths instead." for each refused `cd`.
- A CodeGraph server in a run, and its index, no longer download a program bundle from GitHub or check for updates.

- Build a Jira task: Settings, Commands has a third mode, "Unrestricted". Claude can then run every command as you, except git and commands that name the Bitbucket or Jira host. Claude can read and write any file that you can. A dialog warns you each time you turn it on. The task header then shows "Commands: unrestricted".
- With Most commands and Unrestricted, Claude can now run `cd repo` before a command that must run in the repository, such as `cd repo && bun test`. In allowlist mode, Claude Code refuses every `cd`, so Claude gives paths and uses a folder option, such as `make -C repo`. The run log of a refused cd says "Claude Code refuses a command that starts with cd. Claude should give paths instead." The line under the mode switch now names what each mode blocks.
- Claude now changes files only with its Edit and Write tools. A new file that a Bash command writes stays out of the commit, as before. Now the step notes name it, and the next step gets the line "Write <path> with the Write tool, so it is committed."
- Build a Jira task: before the first step of a part, the app now runs the build, test, and lint commands once on the part base. The Log tab shows this run first, as "Red before this task" when a command fails there.
- When each failing check also failed before the task, the task now stops at once with "Needs you: the check "lint" of part 1 also failed before this task. See why. Continue lets Claude try to fix it." Claude tries only after you click Continue. The output for Claude marks each failing command "Also red before this task" or "New".
- A fix step that changes no file now stops the task with "Needs you: the fix step of part 1 changed no file. See why." Before, Claude used up all 3 tries. Claude also stops with a question when the output shows a broken command, a missing tool, or a network fault.
- Settings, Commands: the new switch "Claude may run the approved checks" lets the tests, code, fix, and Tell Claude steps run the build, test, and lint commands, also with an empty list. It is off by default and shows the warning before the first use. A command that cannot get a rule is named in the step notes.
- The run log now says "Refused by a Claude Code safety check" when Claude Code refuses a command for its own reasons. "Refused by the allowlist" shows only in allowlist mode. Only such commands become allow requests.
- In allowlist mode, Claude can now always run grep and rg.
- With Most commands, only a saved pattern for ssh now lifts the block of its program. curl, scp, rsync, and the other network programs stay blocked. Before, a saved pattern for them lifted their block too. The line under the mode switch names everything that Most commands still blocks, and the help says that a running step keeps its mode.

- Build a Jira task: the Log tab now shows the output of a setup, build, test, or lint command while it runs, about once per second. Before, the output showed only after the command ended.
- The plan screen now lists the saved commands of the repository first, then the new commands that Claude proposes. The commands run one at a time, top to bottom, and setup runs first. Claude now gives the setup commands in the order in which they must run.
- Each command now has a "Time limit (min)" field, on the plan screen and in Settings, Commands. Setup gets 60 minutes by default, build, test, and lint get 10 minutes, and 4 hours is the maximum. Claude can propose a longer limit for a command that downloads or builds much, and the plan screen shows its reason. A saved setup command with the old 10-minute limit now gets 60 minutes, so setup runs once more in each worktree.
- A command that reaches its time limit now shows "time limit 10 min" in the Log tab, not "stopped". A setup command that reaches it says "Needs you: the setup command "venv" of part 1 reached its time limit of 10 min." "Change the time limit" opens the commands with that time limit selected. After a save, Resume or "Run setup again" runs setup with the new limit.
- Settings, Commands: the new switch "Shared task folder" gives each command the variable `REVIEW_LOOP_TASK_CACHE`. It names one folder per task, shared by all its parts, so a setup script can keep its downloads there. It is off by default.
- Settings now has its own Commands section, with its heading and its link at the top of Settings. The commands of each task repository, "Commands Claude may run", the time limits, and the shared task folder are there. Before, they were at the end of Tasks without a link of their own.
- Build a Jira task: Claude can now run commands in the tests, code, fix, and Tell Claude steps, such as a build on a remote host over ssh. Each repository has a list "Commands Claude may run" in Settings, Commands. Git, a shell, the Bitbucket and Jira hosts, and the credential-store tools stay refused.
- The plan screen lists the commands that Claude proposes, each with its reason and a tick. The ticked patterns join the list of the repository when you approve the plan. A saved pattern shows as "approved before".
- When Claude Code refuses a command that a step needs, the task says "Claude asks to allow a command." Pick "Allow once", "Allow for this repository", or "Refuse" for each command, then "Continue" runs the step again.
- The first command pattern of a repository shows a warning first: Claude runs each matching command as you, with your files, keys, and network, and a pattern for an interpreter such as python lets Claude run any code. The list only reduces mistakes. It does not stop an attacker.
- Settings, Commands: "Most commands" lets Claude run every command except the fixed deny list. It asks you to confirm each time you turn it on. "Longest command" sets how long one command can run: 10 minutes by default, 60 at most.
- The task header now shows "Commands: allowlist, N patterns" or "Commands: most commands". The Log tab lists the commands that Claude ran in each step and your choices for each request. The run log shows each command with the end of its output.
- Claude Code 2.1.302 or later is now required.
- When the setup commands of a Jira task fail during the build and "Run setup again" then passes, the build now goes on by itself. Before, the task stayed at "Claude is building your change." and did nothing.
- The answers and notes under the questions of a Jira task, and the text of "Ask Claude again", can now be up to 100,000 characters. Before, the text stopped at 2,000 characters.
- Stop and the end of a run now end all programs that the run started, also programs in the background. This includes the build, test, and lint commands of a task.
- A skill that you tick in a review profile is now read only when it applies to the change, also with 5 skills or fewer. Only Always use makes Claude read a skill first in every run. The Choose… skills dialog shows the Always use box on every row, disabled until you tick the skill, and says what a tick means. The run log of a Build a Jira task step lists the skills that the profile does not tick as available, not as loaded.
- Settings, Review profiles: each field of Review or Explain that you changed now shows a small reset button next to its label. Its tooltip shows the shipped value, and a click sets only that field back. Your own profiles have no reset buttons.
- The app now notifies you when a review, a re-review, or an Explain run ends. The notification names the pull request and the result, such as "review done, 3 findings", or says why the run failed or is incomplete. A run that you cancel gives no notification. The notifications switch in Settings applies.
- A Jira task now notifies you when it needs you, for example for a question, red tests, or a plan to approve. A click opens the task. Your own Stop gives no notification.
- "Move up" and "Move down" on each command, on the plan screen and in Settings, Commands, change the order of the commands. The commands run in list order.
- Reviews and Build a Jira task steps never get key or credential files from a skill folder, such as `id_*`, `*.pem`, `*.ppk`, `.env`, or a file that holds a private key. The skills index counts the files left out. A skill whose SKILL.md holds a private key stays out.
- Build a Jira task now commits only the files that Claude changed or wrote, and the plan files. New files from your setup or check commands, such as `.venv/` or `build/`, stay out of the commit. The commit row in the Log tab names them.
- The setup commands of a task now run again when you change them, and after the app removed files from the worktree. "Run setup again" in the More menu of a task runs them at once.
- When a step needs a command that the app does not run, Claude now asks you and names the setup command that it needs.
- A Jira task with sub-tasks now builds sub-tasks that do not wait for each other at the same time. "Parts that build at once" on the plan screen sets how many, from 1 to 3. The default is 2, and 1 builds one sub-task after the other. With 2 or more, these builds run beside your reviews, so a review never waits for them. Stop stops every build of the task.
- When Claude does not say why a sub-task needs no other sub-task, the plan now puts it on top of the sub-task before it in Jira order. A line on the plan screen says so, and you can change the start.
- Build a Jira task steps now get all your skills and the skills in `.claude/skills` of the repository, read from the base branch. A repository skill wins over your skill with the same name. Each step gets a skills index and opens only the skills that apply. Reviews still get only the skills that you tick.
- A review profile can now include the Jira parent and sub-tasks. Turn on "Include the Jira parent and sub-tasks" in Settings, Review profiles. The review then reads the parent summary, status, and description, and the key, summary, and status of each sub-task. It is off by default.
- Jira Cloud now works. In Settings, Jira, enter your Atlassian account email and an API token without scopes. For Jira Server or Data Center, leave the email empty and use a personal access token. A login form that does not fit the Jira type shows a clear message.
- The app is now named PR Review Inbox. Its old name was Kierto. The repository is now github.com/auric/pr-review-inbox. Your data, settings, and stored tokens stay.
- An Ask answer now shows Mermaid flowchart, sequence, and class diagrams as pictures, with "Show code" and "Copy code". A diagram that does not render shows its code and the first error line. Other diagram types show as code.
- Ask now keeps a conversation. The "Follow up" box under the newest answer sends the last three questions and answers with your question, so Claude knows what "it" means. "New question" starts fresh. Earlier conversations show under "Earlier questions".
- The app now builds and runs on Bun 1.4.4. The third-party notices in Settings show the Bun 1.4.4 license. A database upgrade step that fails now stops the upgrade and keeps all data.
- "Include in runs" on a Jira attachment asks about your company AI policy only the first time. The new switch "Ask before Claude reads a Jira attachment" in Settings, Jira, brings the question back.
- The review brief shows the profile picker only when you have two or more review profiles. Explain has its own page.
- "Keep" and "Dismiss" of a note suggestion on a reply draft now stay together on one line.
- A review no longer shows "incomplete" only because the app could not read the build status.
- A finding that cites a project rule from another folder now stays in the list. Only a quoted rule that no instruction file holds drops the finding.
- The turn cap of a profile now goes up to 1000 turns.
- A review that reaches its turn cap now keeps the findings from its notes so far. A short second run turns the notes into findings, and the check step checks them. The coverage says that the review reached its turn cap.
- When the profile of a review brief is deleted, the review now uses your first review profile, never the Explain profile.
- An edited Review or Explain profile now keeps getting shipped updates for each field that you did not edit. Your edits stay as they are.
- Settings, Review profiles, lists your edits to a shipped profile. "Reset to shipped" sets one field back. "A newer shipped version exists" shows when an update changed a field that you edited, and "View" shows both versions.
- "Duplicate" on a profile adds a copy of it with all its settings.
- Agent model, Agent effort, and Check model now say "Same as the main run" and name its model or effort when the app knows it. A help line under each pair says which agent it sets.
- Settings now save while config.json is open in an editor or another program. When the save still cannot write the file, the message tells you to close it there.
- The app now shows the build status that your CI posts to Bitbucket for each open followed PR. A list row shows "Build failed" or "Build running". The PR header shows the build counts and links to the named build. A task shows "The build of your PR failed: <name>." or that the build runs or passed, also on each PR row of a task with several repositories. Your own PRs notify you when a build fails or passes, but not while a build runs.

### Build a Jira task

- A new Tasks view in the sidebar lists your tasks with their status, such as "Building part 1 of 1" or "Needs you: tests stay red". "Build a Jira task" there starts a task from a key and a repository. "Build" on a task chip of a pull request starts it in one click. A second click opens the same task.
- The Build form has a "Profile" select. It starts on the profile of your last task in that repository, else your default profile. Every step of the task uses that profile: its model, its skills, and its MCP tools. The task page shows the profile name in its header. "Build" on a task chip uses the same profile choice.
- The steps that write code now get the read-only git tools, the skills of the profile, and the MCP tools that you ticked in the profile. A CodeGraph server in the profile indexes the task worktree before each step. They still get no shell and no web tools.
- Each task has its own page with the steps "Questions › Plan › Build › Done", one sentence that says who must act now, and one main button. The tabs Questions, Spec, Plan, Log, and Diff hold the details. Each step with a run links to its run log.
- A Jira task with sub-tasks now builds each sub-task as its own branch and pull request. "Build the sub-tasks, one PR each" starts selected when a sub-task is not done, and the Build form lists the files of each open sub-task. The plan screen tracks an open pull request of a sub-task, skips a done one, and has a "Starts" select per sub-task and "Open PRs at once". The task view lists each sub-task with one sentence, who acts, and its Jira status, and the main button belongs to the shown sub-task. After the part below merges, "Move <key> to <base>" or "Update from <base>" and "Push and move" follow, each after one confirm. "Move in Jira…" changes a Jira status only after its confirm, and "Read Jira again" reads the statuses again. A sub-task that is new in Jira gets "Add to plan": Claude plans it, and its part comes only after you approve the changed plan. A sub-task that Jira no longer lists says "Removed in Jira." with "Drop".
- A sub-task row now shows its new Jira status and review state right after the app opens its pull request, without a wait of up to 5 minutes.
- An approved sub-task that loses its approval, gets a failed build, or gets new commits goes back to "in review". A sub-task that builds on it waits again.
- The Attachments tab of a task with sub-tasks groups the files by issue: the parent first, then each sub-task in plan order, each with its key, summary, and file count. A tick on a sub-task file that is not downloaded yet downloads it.
- Claude first reads the task and the code, then asks up to 8 questions as a form. Each question says why it matters, and the recommended option starts selected. "Use the recommended answers" sends them all. Claude asks a second round at most once.
- Claude then writes a short change plan into `specs/<KEY>/plan.md`: the code to change with file and line, the pattern to copy, the tests, and the tasks. A map line that names code that does not exist is marked. You can edit the plan files before the approval. A line of the tasks list that does not parse is named, and the old text stays.
- The plan screen shows the size with its meaning. A database or API change makes the plan at least medium, and an estimate over your line limit makes it large. You pick the commands that the app may run. The first build in a repository asks you to confirm a warning about the code that these commands run.
- The plan screen also shows the branch that the task will use, such as `feature/<KEY>-<title>`. The "Branch type" chips pick its prefix, and "Other…" takes your own prefix, such as `task/`. The name changes as you pick. The app refuses a prefix that git does not accept.
- A click right after a task shows that it waits for you no longer gets "The build still ends its step." The app finishes its base check, then runs the click.
- A base branch that is deleted on the server no longer leaves only "Try again". "Pick a base branch" changes it until the first push or PR of that repository. When the task has commits already, "Update from <base>" moves only your commits onto the new branch before the PR, also when the new branch is behind the old one.
- "Main repository" in the Build form is now a search field. It lists the repositories of your pull requests and tasks, and every repository that your token can push to, also one with no pull request in the inbox.
- The plan no longer marks a map line in a submodule or in an added repository as code that does not exist. The app checks each line in the repository that the line names.
- Settings has a new section "Tasks" with your list of branch prefixes (default `feature/`, `bugfix/`, `hotfix/`). Add, remove, and reorder up to 10. The first one starts selected on the plan screen.
- Branch names use the full Jira summary. A name over 100 characters is cut at a word boundary.
- The base branch of a new task is the repository's default branch on Bitbucket, or your last pick in that repository while it still exists. The New task form no longer asks for a target branch.
- "Base branch" on the plan screen searches the branches of the repository as you type and marks the default branch. A new base after the plan exists asks once, then writes the plan again and keeps your answers.
- When the task branch already exists on the server, the plan screen offers "Continue on" it (the default) or "Start a new branch" with the next free name. Continue builds on its commits, and the first push uses the fetched commit as its lease. An open PR from that branch stays the PR of the task.
- The build writes the failing tests first, then the code of each task. After each step, the app runs your approved commands as argument lists without a shell and keeps each exit code and output. A task first runs only its own tests, and the end of the build runs all approved commands. Each finished task is one commit with your name and email, and the plan ticks the task.
- The Log tab says "Red as expected" for the checks after the tests step, because the new tests must fail before the code exists. A real failure still says "Failed".
- Claude then reviews its own change with the check step. Red checks get at most 3 fixes, and confirmed blocker and major points of the review get at most 2. "Fix the small points too" fixes the other points.
- The build stops with one sentence and one button when it needs you: red tests, review points that stay, a question, a change to the plan, a file that the app does not commit, or a time limit ("Continue with 60 more minutes"). Stop and Resume work at any step. Resume starts the stopped step again from the last commit and keeps the dropped changes as a patch file.
- Stop now ends the running Claude step at once.
- Claude edits files only in a worktree that the app owns, with no shell, no web access, and no agents. The worktree hides the .claude folders, .mcp.json, CLAUDE.md, AGENTS.md, and git hook folders. A step that writes such a file is undone and stops the task.
- "Push and open the PR…" shows the branch, the target, the reviewers, and the line count. Nothing goes to Bitbucket before "Push and open PR". The app pushes only the task branch, never the target branch, and always with a lease, so it never overwrites the push of someone else. It opens one pull request, says which reviewers Bitbucket did not add, and follows the pull request in the inbox.
- "Close the task" ends a task. Its branch and pull request stay.
- This version builds small tasks: one pull request with the plan and the code. A medium or large plan waits after its approval.
- Before the build and before each push, the app checks that the token can push to the repository, that the base branch still exists, and that no branch rule it can read forbids the task branch. A failed check stops the task with one sentence that says what to fix, and Claude starts no step.
- Claude now gets the Jira attachments of the task, also for a task without a pull request. "Build a Jira task" first shows "Read the task": it lists the attachments of the issue with a box each, before Claude starts. With "Ask before Claude reads a Jira attachment" off, every box starts ticked. Else the company AI policy question comes once at the first tick.
- The new Attachments tab of a task has the same boxes and "Include all". A change applies from the next step. A tick downloads the file from Jira once.
- Every Claude step of a task gets the ticked files: the questions, the plan, the tests, the code, the fixes, and its own review.
- PDFs now go to Claude as files, up to 5 MB each and 20 MB per run, also with "Include in runs" in the review brief. Office files and archives stay listed by name only.
- Each wait after the build started has the box "Tell Claude" under the main button. One send starts one change step with the checks, one commit, and the own review, then the task waits for you again. Ctrl+Enter sends. A question gets an answer and changes no file. The box keeps your text and waits while a step runs. Stop puts the files back at the last commit and puts your text back in the box. The app never reads the text for commands: pushes and other git actions stay buttons.
- The Log tab shows each send as one group "Your instructions" with your text, the result, and its steps. "Show the diff" on its commit opens the Diff tab. A send that you stop before Claude starts says "Stopped before Claude started."
- "Update from <base>" brings the new commits of the base branch that you picked, for example release/2.1, into the task branch. It rebases before the first push and merges after it, so no push needs force. The view offers it when the base has new commits, when Bitbucket reports conflicts in the pull request, or when Claude says that a change needs the newest base. The app checks the base when a build or a send ends and when you click "Open the PR". When the base moved, "Open the PR" shows the update first, and "Open the PR as is" in More still opens the dialog. With several repositories, each one updates from its own base, and the view lists one line per repository.
- Claude resolves the conflicts of an update in a step that may change only the files with conflicts. A remaining conflict marker, a question, or another changed file stops the update and puts every repository back: "The branch is as it was." with "Try again". Red tests after an update offer "Undo the update". The update pushes nothing.
- A commit after the pull request opened stays local for now. The view says "Your change has new commits that are not on the server yet.", and this version has no button to push them.
- Every Claude step of a build now follows your project instructions from Settings: the CLAUDE.md files of the target branch, your clone files, and your extra text. With submodules, each repository adds its own instructions for its folder.
- Settings, Project instructions now lists the repositories of your tasks, also without a pull request in the inbox.
- The plan now takes its commands from your project instructions first. It knows your operating system, so on Windows it proposes `.venv/Scripts/python.exe` and a setup command that creates the venv.
- You can now edit the commands on the plan screen: change the name, the kind, or the command line, remove one, or add one. Settings, Tasks, Commands edits the saved commands of each repository.
- The Log tab now says why a command did not start, such as "Not found: .venv/bin/python", instead of "stopped".
- A task can now change a repository and its submodules. The plan screen lists each repository of the task with "Can change", "Read only", or "Not available" and the reason, and a "Base branch" for each one that can change.
- When the plan needs another repository that your token can push to, the plan screen says "Claude proposes another repository: <name>." with the reason. "Add" takes it into the task and writes the plan again. "Skip" keeps it out.
- When the build changes several repositories, "Open 2 PRs" opens one dialog with a row per repository, the submodules first. Each row has its branch, base, size, and reviewers. "Push and open 2 PRs" pushes all branches first, then opens the pull requests. Each description links the others. Each row shows its state. A failed row has its own "Try again", and the status names the failed repository, such as "1 of 2 PRs are open. The PR for PROJ/lib failed."
- When a submodule pull request merges, "Point <repository> at the merged commit" commits the new submodule pointer in the main repository and pushes it with a lease.
- A check before the build that fails now offers "Try again" instead of "Resume".

### Ask Claude about a finding

- Each finding card has "Ask Claude about this". The key `t` opens the same talk under the card, with the focus in its box. Ask why, push back, or add context. Each message is one run, and Claude reads the code again before it answers.
- Each answer says "Claude keeps this point", "Claude changed this point", or "Claude withdrew this point", with the reason. It can suggest a note and name the threads that it relies on, as reply drafts do.
- A changed point never replaces your text. The card shows the new text as a word diff, with "Use the new text" and "Keep mine".
- A withdrawn point moves to the discarded drafts with "Withdrawn after your talk" and its reason. Restore brings back its earlier state and keeps the mark.
- On a posted finding, the More menu of its thread has "Ask Claude about this comment". The answer can draft a reply in the thread, marked "from your talk with Claude". Nothing posts.
- A talk takes up to 20 messages. When the finding changes while Claude works, the answer applies nothing and says so. While another run works, the talk names it and offers "Open it".
- The new text of a finding is not a finding of its own. Ready to post, the post, the draft counts, and the review history leave it out.

### Explain this PR

- An Explain run now writes a walkthrough of the change: a one-line summary, the files in reading order, the role of each file, the risks with their code, a glossary, and questions for the author. It gives no findings.
- The shipped Explain profile has the new walkthrough prompt, runs at medium effort, and stops after 60 turns. An Explain profile keeps each field that you edited. The other fields get the new values.
- The app checks each link of the walkthrough into the diff. A link to a file or a line that the diff does not show becomes plain text, and the run says how many links did not match. The same check removes paths outside the change from the reading order and the file list.
- A walkthrough keeps at most 3 Mermaid diagrams. Other diagram blocks show as code. Diagram lines with a `%%{` directive are removed.
- An Explain run reads no notes, no PR context, no earlier review, and no posted questions, and it uses no reviewer agents. A second start for the same head and profile gives the stored walkthrough and starts no run.
- The PR view has an "Explain this PR" button, and the key `w` opens the same page. The page has its own address, and Back or `Esc` returns to the pull request at its place.
- The Explain page shows the summary, the reading order, the walkthrough with its diagrams, the risks, the files with their roles, and the words used. Opening the page starts no run. Its one button starts the run, and the page says what Claude does while it runs.
- A link in the walkthrough, a risk, or a file path opens the Files diff at that file and line. A link that does not match the change shows as plain text.
- When the pull request changes after a walkthrough, the page says so and offers "Explain again". A walkthrough that runs, failed, or was cancelled keeps the earlier one on the page. With two or more Explain profiles, the page lets you pick one.
- The questions of the newest walkthrough show in Drafts again, marked "From Explain". The run record has an Explain row with "Open the walkthrough".
- "Copy as Markdown" under More on the Explain page copies the whole walkthrough.
- "Improve prompt" on an Explain profile now keeps the lines of the walkthrough prompt.

### PR notes and PR context

- The PR view has a new Notes block under the description. Add a note, edit it, or delete it with Undo. A note can wait for another PR, and its chip shows when that PR is open, merged, declined, or not found.
- Claude reads your notes before each review, reply, fix, and Ask run, and follows them. Explain runs do not read them.
- Draft replies can suggest a note when a thread shows your agreement or a wait for another PR. A suggestion shows on the draft card and in the Notes block with Keep and Dismiss. Claude uses it only after you keep it.
- Each run now sees every thread of the PR with its outcome, the build state of the head, and other open PRs in your inbox that change the same files. A decision in another thread can change a reply.
- A reply draft that relies on another thread shows "Based on the thread of" with a link to that thread.

### Consult your session

- The copied points and the points of "Ask your session" sit in tags with a new random suffix each time. The prompt says that the tag content is data from the pull request, not instructions.
- "Paste the answer" is gone. Push the changes of your session, then use "Review changes since" and Draft replies.
- "Copy for your session" gives your own Claude Code session the open review points as numbered steps: check the branch, validate each point with file and line, fix only the valid parts, write a reply for each point, commit, and ask you before any push, post, or resolve.
- Cancel now stops an "Ask your session" run while it fetches the pull request. Before, the fetch could hold the run slot for minutes.

### Reviews

- A review now checks each finding in a second step of the same run. The check runs at medium effort. The verifier setting of the review profile sets its model and effort, or turns it off.
- A finding that the check refutes, or that repeats another finding at the same place, leaves the Drafts list. The review record lists it with the reason of the check, and Restore brings it back. The card then says "You restored it".
- The review brief shows the checks of the profile as checkboxes, with more under "More checks", and the volume: "Only what matters", "Balanced", or "Show everything". A change saves to the profile at once.
- The Drafts list follows the volume of the run. "Balanced" puts unsure points and nits into a "Low confidence" fold. "Only what matters" puts everything but must-fix points into a "More" fold. "Show everything" has no fold. A run keeps its view after a volume change.
- The Drafts header, the review summary, and the review record count the open drafts with the card words, for example "1 blocker · 2 minors · 1 more".
- Each finding card shows a check chip ("Checked", "Low confidence", or "Not checked"), the case that triggers the problem ("When:"), and the reason of the check. The cards in the diff show the chip too.
- While a review runs, the run line says "Finding problems…" and then "Checking 9 findings…". A finished review shows the time of each step, and Run setup adds their tokens. The run log shows the calls of the check under "Check".
- When the check does not finish, the review record says how many findings are not checked, with "Show log". A complete review without findings says "No problems found in the checked areas".
- Settings, Review profiles, sets the checks, the volume, and the check step with its own model and effort for each profile.
- The dropped findings under "Not checked" now say why: a code reference that does not match, a place outside the change, or a quoted rule that the project instructions do not hold.
- A finding that the check cannot confirm is at most minor. A finding without a concrete case becomes a question for the author.
- A finding on code that the change does not touch is dropped, unless it names the changed line that causes it. A rule finding is dropped when the quoted rule is not in the project instructions for its path. The dropped list says why.
- When the check does not finish, for example at a usage limit, the run is incomplete, and its findings stay unchecked.
- "Review changes since" also checks the open findings that it carries over. A finding that you accepted or edited keeps its state.
- After you discard a finding, its card offers the optional reasons "Not a bug", "Not worth fixing", "Duplicate", "Intended", and "Wrong place".
- Settings has a new "Review quality" table for the last 30 days. Each row shows one profile and prompt version: runs, shown findings per run, check results, accepted of shown, discarded by reason, posted, addressed, outdated, median time, and cost per run. Accepts from a fold count apart, so the accepted share never exceeds 100%.
- The "General" profile is now named "Review". It has a new prompt and runs at high effort. Its reviewer agents also run at high effort.
- A review now reports each problem with a title, a concrete case, a severity, and a confidence. It reports only what the change adds, and it skips style, linter output, and behavior that the pull request or the task asks for.
- "Review" checks security, threads and races, compatibility, the project rules, and the task goal. Each finding names the check that found it.
- Reviewer agents with "Auto" now join only a large change: 1,200 changed lines or 30 changed files. "Always" uses them on every change.
- Reviewer agents now read the pull request text, the task, and the earlier findings, as the main review does. They do not raise a finding that you discarded again.
- A CLAUDE.md in a folder of a changed file on the target branch now joins the project instructions. It applies only to the files in its folder.
- Improve prompt now knows the review checks and the new review rules, so the proposal does not repeat them.
- An update removes the shipped Security and Over-engineering profiles only when you never edited them. An edited one stays as your own profile.
- A review and "Review changes since" now read the answers to the questions that you posted. Each answered question gets one outcome.
- An answer that settles the question gets a reply draft, such as "Thanks, clear.", with "Resolve after posting" proposed. The box is ticked on threads that you started.
- A partial or unclear answer gets a reply draft with the next question. An answer that shows a real problem gets a new finding and a reply draft that points to it.
- The general comment with several questions gets one reply. It proposes the resolve only when every question is settled. Else the reply names the open questions.
- Unanswered questions get no draft. Every draft waits for your Accept. A draft that you edited, accepted, or discarded stays. When new messages came after your edited or accepted draft, the new reply waits under it as a revision.
- The run line counts the answered threads. Explain does not read the answers.
- An answered question about a finding counts as settled only when the head commit fixes the finding or the answer proves it wrong. A promise to fix it later gets a follow-up draft.

### Replies

- A reply that you posted from a reply draft now shows "Posted from a reply draft". "Posted from a Claude Code review" stays on posted review findings and questions.
- Draft replies checks each thread against the new code and the answer in the thread. When the point is settled, it proposes to resolve the thread and shows its proof.
- "Resolve after posting" on each reply draft. The reply posts first, then the thread resolves. A draft without text only resolves the thread. Claude ticks the box only on threads that you started.
- "Review changes since" proposes to resolve the threads of your posted findings that the new commits fix. A Fix commit proposes it on its "Fixed in" reply.
- Resolve or reopen any thread with the "Resolve" or "Reopen" button in its footer, or with the key x. A thread that another person started asks first.
- A reply that Bitbucket refuses because the thread is resolved again says "This thread is resolved. Reopen it first."
- A resolve that fails after the reply keeps the reply and offers "Resolve again". It never posts the reply twice.
- On threads where you made the point or asked the question, reply drafts show "Settled", "Not settled", or "Follow-up question". Only a settled thread gets a resolve proposal, with the answer quoted as proof.
- A partly answered question gets a reply that asks the open part again. A thread with several questions resolves only when each one has an answer.
- Draft replies can propose to resolve a thread of another person where you replied. The box stays unticked there.
- A reply to a resolved thread reopens the thread first, because Bitbucket takes no reply there. The post confirm and Ready to post say "Reopen thread, post reply". A ticked draft resolves the thread again after the reply.
- A reply draft says "Resolved since the draft" when someone resolved its thread after Claude drafted it. The post leaves that reply out until you reopen the thread.
- The post confirm lists the drafts that cannot post now, with the thread and the reason: new messages after the draft, a thread resolved since the draft, or a "Fixed in" commit that is not on the pull request yet. Post sends the other drafts. Before, one such draft stopped the whole post.
- An out-of-date reply draft no longer shows Accept or Edit, because it cannot post. The key a says why.
- A "Fixed in" draft whose commit left your branch, for example after a rebase or a squash, offers "Post as plain reply" in the post confirm.
- The post confirm groups the drafts that cannot post by reason. Each group says what to do. Each draft links to its thread and has its action: "Reply to the newest as is", "Reopen thread", or "Post as plain reply". Your accepted draft is never discarded there.
- The post confirm updates its lists when the drafts change while it is open. When the list to post changes, it asks you to read it again before you post.
- The post bar counts the out-of-date drafts. Ready to post also lists pull requests with only drafts that cannot post, with "N cannot post". Screen readers announce count changes.
- If the reply fails after the reopen, the post says so. Retry posts the reply without a second reopen.
- Claude never replaces a reply draft that you edited, accepted, or discarded. The run says "kept your draft" for that thread. Draft reply in that one thread replaces a discarded draft.
- "Draft again" on a draft that you edited or accepted is now "Revise my reply". Claude gets your text, keeps your points and tone, and changes only what the new messages need. The revision shows under your draft as a word diff against your text. "Use revision" makes it the draft, not accepted, and keeps your resolve tick. "Keep mine" drops it, and your exact text stays.
- Draft replies revises your out-of-date drafts the same way. Your current drafts stay as they are. The outcome line says "Revision waiting".
- "Reply to the newest as is" on an out-of-date draft answers the newest message with the same text. It runs no AI and keeps your accept. A thread resolved after the draft must open again first.
- A "No reply needed" draft of a reply run no longer counts as your decline. Draft replies now writes a new draft there when new messages arrive.
- A Fix commit keeps a reply draft that you edited or accepted. Its "Fixed in" text waits under your draft as a revision. Undo of a Fix commit brings back the draft that its "Fixed in" draft replaced.
- A "Fixed in" draft of an undone commit can no longer come back with Restore.
- Post again of a reply no longer fails when the pull request got new commits.
- When a fix run gives no fix for a thread, it drafts your answer to the commenter with the reason: already done, not valid, out of scope, or unclear. The draft says "from the fix run" and posts only after your Accept.
- An "already done" draft names the code that does it and proposes to resolve the thread. A choice that only you can make, or a risky fix, gets no draft.
- A fix run never replaces a reply draft that you edited, accepted, or discarded, or a "Fixed in" draft. Draft replies keeps a "Fixed in" draft and a draft of a fix run too. Draft reply in that one thread replaces them.
- A "Fixed in" draft keeps the answer that Claude drafted in the thread and adds "Fixed in X: <what the commit changes>".
- A Fix commit with only a part of the edits of a thread drafts "Partly fixed in X" and proposes no resolve.
- Draft replies sees the fix note, the fix commit, and the current draft of each thread. It no longer claims a fix without a commit.
- Each thread with a reply draft or a fix card shows one outcome line on top: Open, Answered, To fix, Fix proposed, Fixed in X, Partly fixed in X, Already done, Won't fix, Needs your decision, Follow-up asked, Settled, Waiting on them, or Resolved. Marks say "Out of date", "Resolved since the draft", "Waiting for push", or "Revision waiting".
- When the reply draft and the fix disagree, a note says so, for example a "Not valid" reply next to a ticked edit, or a valid reply next to "Already done". "Keep the reply" and "Keep the fix" settle it with one click.
- A session accept without a reply now says "To fix", not "No reply needed".
- Each reply draft names where it came from: the review, the reply run, your fix commit, the fix run, the re-review, or you.
- The Draft replies button counts only the threads that still need a reply: no draft yet, or a draft that is out of date and has no revision for the newest message.
- A "Fixed in" draft whose commit left your branch offers "Post as plain reply" on its card too.
- The inbox row says "N reply drafts out of date" when new messages or a resolve after the draft keep your reply drafts from posting. Groups and sort stay the same.
- A reply draft that you accepted or edited gives one notification, "1 reply draft out of date", when another person's message or resolve does that. It joins the new comments of the same check.
- A reply draft says "The code at this comment changed after this draft." when a push outdated the comment later. The outcome line says "Code changed". An untouched draft offers "Draft again". A draft that you accepted or edited offers "Show in diff". It never blocks the post.
- A reply draft in a thread whose messages are all deleted now says "Out of date".
- "Show history" in the More menu of a thread lists the thread in time order: the messages, the drafts of each writer, your changes to a draft with "Show changes", the revisions, the fix results and commits, the posts that did not finish, and the current resolve. Each line from Claude links to its run log. "Hide history" or Esc closes it.

### Fix

- When a fix run gives no fix, its card names the reason: Already done, Not valid, Out of scope, Unclear, Needs your decision, or Risky. When the fix run drafted your answer, the card says "Reply drafted" and takes you to the draft.
- "Needs your decision" shows the options of the fix run, with "Fix anyway" and "Don't fix…".
- When PR Review Inbox cannot apply any edit of a proposed fix, the card says "Edits could not be applied" with the reasons, and offers "Fix again" and "Copy prompt". It drafts no reply.
- "Don't fix…" on a proposed fix asks for your reason. It drafts a "Won't fix" reply and folds the proposal, also after a reload. Undo brings the proposal and the earlier reply draft back until the reply posts.
- The Fix list shows the fix outcome of each row: Fix proposed, Fixed in, Partly fixed in, Already done, Won't fix, Follow-up asked, Needs your decision, or Declined. A row without a fix or with a declined fix starts unticked.
- "Fix anyway" tells the fix run that you chose the fix, so it proposes edits despite the decision or risk note.
- A finding that your session rejected, with its fix edits still ticked, gets a note with "Keep the reject" and "Keep the fix".
- A fix run and an "Ask your session" fix change only the lines that the fix needs. They do not reformat or refactor other code.
- Commit refuses an edit that another fix commit of the same run already holds. Undo that commit first.

### Fixes

- After you resolve or reopen a thread, an edit of its first comment from before the resolve still arrives and shows as new.
- The next pull request opens at the top. A key press after a scroll no longer keeps the old position or marks messages below the fold as read.
- Cancel stops a review while it fetches the repository. A fetch can now take up to the 60-minute run limit, and a stopped fetch does not start a second one.
- A comment can no longer pose as another message in the pull request text that Claude reads.
- An invalid profile or rule in config.json no longer gets lost silently on the next save. PR Review Inbox keeps a copy in config.json.bak and logs what it ignored.
- A key that you press right after a dialog opens no longer acts on the page behind the dialog.
- Keyboard and screen reader fixes. When a sync puts a reply draft out of date, the focus moves from Accept or Edit to "Draft again", and the change is read out once. The "drafting a reply" line takes the focus from the button that started it. Small text buttons have a 24 px target. A discarded reply draft shows its full line on hover. A blocked clipboard shows the runner prompt in a field, selected for Ctrl+C. Failure messages name the next step. The post confirm says why Post is off.
- More small text buttons and links have a 24 px target, such as Restore, Move, the quote above a reply, "Go to the draft", Log, and the jumps under the pull request title. The layout does not move. More failure messages name the next step, such as a review or a question that did not start.
- Many open tabs no longer block each other. All tabs share one live connection, so a seventh tab loads and actions stay fast. When the tab with the connection closes, another tab takes it over.
- Slow actions no longer fail after 30 seconds with a lost connection. Examples are a Jira fetch, an attachment download, a settings save, Post, and Post again.
- When Bitbucket answers "too many requests" or "unavailable", the sync stops for this round and shows "The last check failed: Bitbucket asks to slow down." The next sync waits as long as Bitbucket asks. The check time stays at the last full sync.
- A followed pull request that was deleted on Bitbucket moves to the archive with its messages. The app no longer checks it each round.
- Merged and declined pull requests get a check for new messages at most once per hour.

### Runs

- The run row and the run log name the subagents of a run, with counts and models, for example "Subagents: rl-reviewer ×3 (claude-sonnet-5-5)".
- In the run log, each subagent row shows its model, tokens, and duration, with its tool calls nested under it. An agent that PR Review Inbox did not define shows "built-in".

### Safety

- A user-added MCP server that redirects to another host or port no longer connects. Give its final URL in Settings.

## 0.2.0

The first public version. Kierto is a local-first inbox for Bitbucket Server and Data Center pull requests, with AI reviews by your own Claude Code CLI.

### Inbox

- One inbox for every open pull request that needs you, with unread marks and a reason per row.
- Per-message tracking of new comments, edits, replies, and deletions. Read state survives restarts.
- One notification when someone replies to you or pushes new commits.
- Follow any pull request: paste its URL into the filter.
- Full keyboard control. Press `?` for the list. Below 760 px, one pane shows at a time.

### Reviews

- Claude Code reviews a sanitized snapshot of the pull request and reads the whole repository, not only the diff.
- The review brief holds the task, your note, the profile, and the run setup. A review starts only from the brief.
- Review profiles set the prompt, model, effort, reviewer agents, skills, and MCP servers. General, Over-engineering, Security, and Explain ship with the app. "Improve prompt" shows its changes before you apply them.
- Each run can read the CLAUDE.md files of your clone, extra text from Settings, and your global CLAUDE.md. Settings shows the full text a run gets.
- The review record counts findings per severity and lists what was not checked. The run log shows each tool call of the review and its subagents.
- Review only the commits since the last review.

### Drafts and posting

- Each finding becomes a draft with its code, severity, and evidence. Accept, edit, or discard each one.
- Post the accepted drafts as inline comments after a confirm. Only you see drafts until you post them.

### Replies

- Draft replies judges each thread where it is your turn: valid, partly valid, not valid, or a question. You edit each reply and post it.

### Fix

- On your own pull request, the Fix list holds the open threads and the review findings.
- A read-only run proposes exact edits for the ticked points. You review each edit. Apply commits the edits into your clone. You push.

### Ask and sessions

- Ask a question about a pull request. The answer stays in Kierto.
- Consult the Claude Code session that wrote the code. Kierto resumes a forked, read-only copy of it on your own pull request.
- "Judge and propose fixes": your session judges each item and proposes edits for the ones it accepts. Kierto checks the edits and shows them as fix cards marked "from your session".
- "Copy for your session" gives the same review points as text.

### Settings

- Bitbucket URL and token, with a connection test before save.
- Optional Jira connection, so the review brief can fetch the task text.
- Clones, review profiles, project instructions, and the session switch.
- About shows the version, the license, and the third-party notices.

### Safety

- The server listens on 127.0.0.1 only. It checks Host and Origin, and each change needs a session token.
- Tokens go into the OS secret store, never into the database, logs, URLs, or prompts. `REVIEW_LOOP_SECRETS=memory` keeps them in memory only.
- Reviews use your claude.ai login. Kierto removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child process.
- Claude never runs in your clone and never posts. Nothing goes to Bitbucket until you click. Kierto never pushes.
