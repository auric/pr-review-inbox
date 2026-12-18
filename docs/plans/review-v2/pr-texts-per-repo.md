# PR texts per repository, the pin count, clear PR states, and early texts

Status: designed and approved on 2026-12-18 (user answers: a title and text in each card; "write early" is a setting, off by default). WP-PT1, WP-PT2, WP-PT3, and the docs are built.

Line numbers are of main at 4aab31c4.

## 1. Facts

- The dialog is `OpenPrsDialog` (src/web/tasks/OpenPrDialog.tsx:315). `prRowLook` (src/web/tasks/model.ts:1531-1550) gives waiting, running ("Pushing", "Opening the PR"), open ("PR #N open/merged/declined"), and failed. "Waiting" is the default for every row without a PR.
- Pushes go submodules first (src/server/tasks/pr.ts:612-647). A parent fails with "<main> waits, because <sub> is not on the server yet" (pr.ts:625-629). That text shows only as a failure.
- One `startPrText` run per part and head, key `task:X:part:Y:describe:<head>` (src/server/tasks/pr-text.ts:53, 107-135). `submodules.md` goes only into this run (pr-text.ts:139-164, 211). The comment at pr-text.ts:138 says the submodule PR gets its own run; that run does not exist.
- pr.ts:669 gives the submodule PR the plan template, not a text about its own change. The dialog `onSend` text goes to the main PR only (OpenPrDialog.tsx:329, 344).
- `withRelated` adds "Related PRs:" (pr.ts:331-336). `linkRows` updates the open PRs (pr.ts:756-786). No merge-order line exists for submodule PRs.
- `changedLines` uses `--ignore-submodules=all` (src/server/tasks/loop.ts:373-374; spec.md 6.16.6: gitlinks do not count). A pin-only parent gets files 0 and lines 0, and the card shows "0 files, 0 lines" (repos.ts:410-411, model.ts:1553).
- The text run starts only when the dialog opens, for a part in `self_reviewed` without a PR (OpenPrDialog.tsx:32-38, pr-text.ts:118). A new head hides the old text (OpenPrDialog.tsx:39-42).

## 2. Design

### 2.1 One text per PR (WP-PT1)
- The run key adds the task repository: `describe:<taskRepo>:<head>`. The main repository keeps its old key shape for a part with one repository, so stored runs stay valid.
- A submodule run gets its own base..head of the submodule worktree and no `submodules.md`.
- The main run keeps `submodules.md` and adds one line under Risks or a new "Merge order" line: "Merge the <sub> PR first. This PR then moves the pin to its merged commit."
- The dialog shows a title field and a description field in each repository card. "Write the text again" sits in each card. The note "Below this text, the app adds the plan link or task list, and the links to the other PRs." stays once, above the cards.
- `onSend` sends `{ repo, title, text }` per row. pr.ts uses the text of each row. A row without a text falls back to the plan template, as today.
- Fix the comment at pr-text.ts:138.
- Tests: a two-row run gives two different create bodies; the main body has the merge-order line; the submodule body has no `submodules.md` facts. Fake CLI only.

### 2.2 The pin count (WP-PT2)
- The line budget stays as spec.md 6.16.6 says: lines do not count a gitlink.
- The card of a repository whose only change is a pin shows "Moves the <sub> pin (<old7>..<new7>)" from `movedSubs`, not "0 files, 0 lines". A repository with files and a pin shows "N files, M lines, and the <sub> pin".
- Test: a pin-only parent row shows the pin text.

### 2.3 Clear PR states (WP-PT2)
- Before the first send: "Not pushed".
- Pushed, no PR: "Pushed, no PR yet".
- A sent parent whose submodule is not on the server: "Waits for <sub>".
- A sent row with no step yet: "Waiting".
- Running, open, and failed keep their texts.
- Unit test per branch of `prRowLook`.

### 2.4 Write the PR texts early (WP-PT3)
- New task default (Settings, Task defaults): switch "Write the PR texts when the build ends", off by default.
- On: when a part enters `self_reviewed` and has no PR, the app starts the text run of each repository row. A full run pool or a refusal is ignored; the dialog starts the run as today.
- A later fix or update gives a new head, and the old text hides, as today.
- No state machine change: the run is a side effect of the existing transition to `self_reviewed`, with no new state or event. Test: with the switch on, the transition starts one run per repository; with it off, none.

## 3. Acceptance criteria

- AC-PT1: In a part with a submodule, each card shows its own title and text. The submodule text is about the submodule change. The main text names the submodule change and the merge order.
- AC-PT2: "Push and open 2 PRs" creates two PRs with their own titles and texts, plus the related links.
- AC-PT3: A pin-only card shows the pin text, not "0 files, 0 lines".
- AC-PT4: Before the send, the cards show "Not pushed". A parent that waits for its submodule shows "Waits for <sub>".
- AC-PT5: With "Write the PR texts when the build ends" on, the texts exist when the dialog opens. Off, nothing changes.

## 4. Work packages

1. WP-PT1 (implementer-xhigh): per-repository runs, dialog cards, send per row, tests, e2e in tests/e2e/task-repos.e2e.ts.
2. WP-PT2 (implementer): pin text and state labels, unit tests.
3. WP-PT3 (implementer): the task default switch and the start at `self_reviewed`, tests.
4. Docs: docs/guide/tasks-multi-part.md, tasks-reference.md (the switch), CHANGELOG, screenshots.
