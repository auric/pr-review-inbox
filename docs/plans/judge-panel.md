# Judge panel: the Judge comments sheet without a modal dialog (design, 2026-12-20)

Status: approved on 2026-12-20 (Fable design). Build order: WP1, WP2, WP3, WP5, WP4. WP1 to WP5 are built. The screenshots of WP4 are open. WP6 waits for measured chain times. The user reported: the "fix all" dialog blocks the whole interface while the bugs are checked, it has no log, and the fix proposal step shows nothing while it works.

## 1. Answer

- Make the Judge comments sheet a non-modal side panel and show the run chain in the page (Design 2).
- The block has one UI cause: `judge()` keeps a modal dialog open for the whole chain (src/web/fix/FixBar.tsx:331). The fix start and the session start close it (:350, :312).
- "No log" is a reach fault, not a storage fault. Each run of the flow stores its log live (src/server/review/jobs.ts:1736-1739). The sheet has no Log link, and its backdrop (z-50, src/web/components/ui/dialog.tsx:28) covers the log sheet (z-20, src/web/index.css:748).
- The server needs one change: the chain record must exist from the chain start. Today it exists only after a judge step with a result (jobs.ts:360-362, :2687).

Premise corrections:
- "Fix all (N)", "Send decisions", and "Ask for a second opinion" are in the Task view, and none is a dialog (src/web/tasks/OwnPoints.tsx:41-49; src/web/tasks/Questions.tsx:200, :213-236).
- The only dialog of this flow is `JudgeSheet` in the PR view. It grew from "Fix all valid" and the Fix list (docs/plans/r3.md:293; src/web/fix/FixPicker.tsx:4-7). This plan covers it.
- The files are FixBar.tsx, FixCard.tsx, FixPicker.tsx, Verdicts.tsx, judge.ts, and model.ts in src/web/fix/.

## 2. Current flow

- Component: `JudgeSheet` (FixPicker.tsx:357) is a Base UI `Dialog` with a backdrop (dialog.tsx:7-9, :23-33). One dialog holds both screens: `PickBody` and `PickFooter` (:191, :291), then `VerdictsBody` and `VerdictsFooter` (src/web/fix/Verdicts.tsx:205, :242). `useFix` owns it (FixBar.tsx:130, :696-779). `ApplyDialog` is separate (:780).
- What blocks: the dialog stays open on Verdicts. The page is inert, and shell keys stop (src/web/keys.ts:154-155). Verdicts shows one state line and row spinners (Verdicts.tsx:113-117, :217-219). It has no Log, Cancel, counter, or time.
- Close mid-run works (Close at FixBar.tsx:771, the X, Esc), but the sheet does not say that this is safe. The session dialog does (src/web/consult/Consult.tsx:646-648). The run goes on in the server (jobs.ts:3297-3307), and `advance()` starts the next step at each step end (:2626-2689).
- Reopen on the same page keeps the state (FixBar.tsx:186-205). After a PR switch or a reload the state is partly lost, because `PrDetail` remounts per PR (src/web/App.tsx:924-925). In the judge step `chainView` gives `threads: null` (src/web/fix/judge.ts:56): no row reads "Judging…", the comments count in N again, and F opens screen 1 (FixBar.tsx:278-279). A failed or cancelled judge step leaves no chain trace (jobs.ts:3200-3201, :360-362).
- With the sheet closed, the user can read the diff, write replies, accept drafts, switch PR, and start runs on other PRs (pool default 3, src/shared/task.ts:97).
- Blocked on this PR until the chain ends: Review, Draft replies, Ask, finding talks, Explain, and Propose fixes (src/shared/dto.ts:794; jobs.ts:3288-3290). A non-modal UI does not change this.
- Progress in the page today: the run record row has a spinner, tool calls, time, Cancel, and Log (src/web/review/RunLine.tsx:374-389). It names a judge step "Drafting replies…" (src/web/review/model.ts:354, :968). The bottom bar covers fix runs only (FixBar.tsx:536-557). A chain fix step gets no pending card (src/shared/outcome.ts:120-122). No notification fires (jobs.ts:379-380).
- Time: the docs record no duration. Limits: 60 min per run by default, 10 to 240 (task.ts:93; jobs.ts:694). Turn cap: max(profile, 100) (jobs.ts:1711-1712). A chain has up to three runs and one salvage.

| Step | Run | Log stored | Log reach today |
|---|---|---|---|
| Judge, salvage, second pass | reply | Yes, live (jobs.ts:1736-1739, :2123-2127) | Run record row only, behind the backdrop |
| Propose fixes | fix | Yes, live | Bar "Log" (FixBar.tsx:553), fix card (src/web/fix/FixCard.tsx:67-72), run record. None in the sheet |
| "Verify" | none | - | No run has this name. The fix run "checks the points" (FixBar.tsx:551). Only a review run has the phase "checking" (dto.ts:852) |
| Judge with your session | session | Yes, live (jobs.ts:2573-2576) | Run record. Its dialog shows a counter, time, and Cancel (Consult.tsx:633-672) |
| Second opinion | task advice | Yes | Task view, `onRunLog` (Questions.tsx:58). Not in the PR flow |
| Apply | no Claude run | - | The app commits with git (src/server/review/fix-routes.ts:509). The dialog shows the result |
| Reference: review | review | Yes, same table (src/server/review/run-rows.ts:209) | Run record with phases and the log sheet (src/web/review/RunLog.tsx:178-183) |

## 3. Designs

Shared by all three: one chain per PR, the pool limit with its 409 texts (src/web/ask/model.ts:43, :67), and restore from the server after WP2.

- Design 1, background run (baseline). Screen 1 stays a short modal form and closes at the start. The bottom bar gets a Judge part: step, counter, time, Log, Cancel, "Show verdicts". Verdicts open on demand in the same dialog. No layout change. Cost: three e2e flows expect the open sheet (tests/e2e/judge.e2e.ts:138-165; tests/e2e/fix.e2e.ts:216, :615; scripts/screenshots.ts:253-262). Verdicts stay modal, so the log cannot show beside them.
- Design 2, docked panel (recommended). F opens a panel at the right edge, 520 px, with no backdrop. Screen 1, then Verdicts with the progress strip on top. The user scrolls, reads the diff, replies, and accepts drafts while the run works. Close keeps the run; the bar part shows the strip while the panel is closed. With the focus in the panel, shell keys are off (App.tsx:607) and the row keys work as today (Verdicts.tsx:188-201); with the focus in the page, shell keys work. Esc order: menu, modal dialog, run log, Judge panel, panel slot. In the narrow layout the panel closes before Back. The log opens beside the panel when the window holds two 520 px sheets (index.css:749), else over the panel. Focus goes in on open and back to the opener on close (src/web/review/useRunLog.ts:24-31). The state line speaks on a step change only; counters stay out of the live region (RunLine.tsx:382).
- Design 3, inline on threads. Each thread shows verdict, reason, proof, and choice on its reply draft card, and the edits in its fix card. Batch buttons move to the bottom bar. Best context, but the largest cost: rows scatter over three thread groups and Drafts, the overview of 25 comments goes, and screen 1 needs a new tick mode. A later direction.
- Rejected: the panel slot. It holds one panel with the brief and Ask (docs/plans/pr-view-v4.md:72), has no key guard, and 25 rows push the page down.

## 4. Recommendation and state machine

Design 2. It removes the block, lets the log show beside the verdicts, keeps the row keys apart from the shell keys, and reuses each component and e2e locator.

The flow machine is a pure view, `flowOf(chain, rows, batch)`. `chainStep` (src/server/review/judge.ts:2141-2161) and `rowNext` (outcome.ts:509) stay as they are. Nothing new is stored except the WP2 column.

| State | Derived after a remount from | The user sees |
|---|---|---|
| Idle | No chain, or `chain.state` done and no batch action | "Judge comments · N" |
| Starting | The POST in flight only. A remount gives Judging or Idle | Start button off |
| Judging | `chain.state` judging or salvage | Strip step 1. Chain rows read "Judging…" |
| Second pass | `chain.state` second | Strip step 2. The verdicts of step 1 show |
| Fixing | `chain.state` fixing, or a running fix run in GET fixes | Strip step 3. All verdicts show. Valid rows wait for edits |
| Ready | `chain.state` done, and `judgeBatch` gives an action or a row has no choice | Choices and batch buttons. Bar part "Verdicts: …" |
| Applying | Local only. A remount gives Ready or Done from the commit rows | The existing Apply dialog, a modal confirm |
| Done | `chain.state` done, each row is fixed, wont, ready, waiting, or resolved | Outcomes only. No bar part |
| Failed | `chain.state` done, root run failed, no verdict stored | The error line, Log, "Judge again" |
| Stopped | `chain.state` done with `chain.stopped`, or a cancelled step run | The reason line. Stored verdicts stay |
| Stale (marker) | Row markers stale and code, `RunDto.stale.source` (dto.ts:829) | "Out of date" or "Code changed". "New commits since these verdicts." |

| From | Event (`chainStep` event or user act) | To | Effect |
|---|---|---|---|
| Idle, Ready, Done, Failed, Stopped | Judge K taken (start, again) | Judging | The chain record is stored at launch. Focus goes to the state line |
| Idle | Start refused (refused) | Idle | The 400 or 409 text under the button |
| Judging | result, option on and a valid row | Fixing | Rows fill. The fix run starts in the same tick |
| Judging | result, else | Ready or Done | Chain end |
| Judging | partial | Second pass | The stored verdicts show |
| Judging | cut | Judging | The state line names the salvage |
| Judging | failure | Failed | No draft |
| Second pass | result, partial, cut, failure | Fixing, Ready, or Done | Open rows read "Not judged: reason" |
| Fixing | result | Ready or Done | Edits and no-fix notes show |
| Fixing | cut, failure | Ready | Valid rows offer "Propose fixes" |
| Second pass, Fixing | refused (the step did not start) | Stopped | The server stores the reason in `chain.stopped`. Stored verdicts stay |
| Judging, Second pass, Fixing | cancel, restart | Stopped | Stored steps stay. No next step |
| Ready | Choice, Accept K replies, Don't fix | Ready or Done | Item actions. No run |
| Ready | Propose fixes for K taken | Fixing | A plain fix run, no chain |
| Ready | Apply K fixes… | Applying | - |
| Applying | Commit made | Ready or Done | "Fixed in X", Waiting for push |
| Applying | Commit refused, Cancel | Ready | The error text in the dialog |
| Done | Undo of a commit | Ready | - |
| Any state with verdicts | New message in a thread | Same, marker Out of date | The row leaves the batch. N grows |
| Any state | New commits | Same, marker Code changed or run stale | A running chain ends on its snapshot |
| Any state | Close panel, switch PR, reload | Same | Derived again from runs, run detail, drafts, and fixes |
| Ready, Done | Tell Claude taken (row, card, box) | Fixing | A fix run with the text, no chain. Target rows read "Reworking…". Focus goes to the state line |
| Ready, Done | Tell Claude refused | Same | The 400 or 409 text under the field. The field keeps the text |
| Fixing (follow-up) | result | Ready | Per row: new proposal, "Follow-up proposed", kept with the answer, or a no-fix note |
| Fixing (follow-up) | cut, failure, cancel, restart | The state before | Proposals and commits stay. The turn reads "No answer: reason". "Send again" keeps the text |
| Ready | Apply with follow-up edits | Applying | The commit goes on top of the fix commit |
| Applying | Commit made on top | Ready or Done | "Fixed in X and Y". The "Fixed in" draft is renewed |
| Ready, Done | Undo of Y | Ready | "Fixed in X", marker Follow-up proposed |
| Ready | Undo of X under a free follow-up | Ready | The follow-up edits leave. "Fix proposed" with the edits of X |
| Ready, Done | Change it anyway | Fixing | The same text with `anyway` |

The Tell Claude rows come from docs/plans/judge-feedback.md section 4.7.

## 5. Live progress view

- One component, `ChainProgress`. It shows on top of Verdicts and, with the panel closed, as the Judge part of the bottom bar. It replaces "Fix: checking…" for a chain fix step. The bar shows no Apply while the panel is open.
- Row 1: `StepStrip` (src/web/tasks/StepStrip.tsx:10), "Judge › Second pass › Propose fixes". Second pass shows only when it runs or ran.
- Row 2, `role="status"`: `chainText` (judge.ts:64-72). It changes one time per step.
- Row 3, outside the live region: "N tool calls · N agents · m:ss" from `runLine` (model.ts:295-298) and `Elapsed` (RunLine.tsx:56). "Now: tool target" comes from the newest running event (src/shared/run-log.ts:27-34).
- Buttons: Log (`openLog`, useRunLog.ts:19) and Cancel (`useCancelRun`, as Consult.tsx:654-666).
- "Which item" does not show per call: `RunEvent` has no thread field, and a guess from a path is a heuristic. The chain rows read "Judging…" as a set.
- The run record names chain steps "Judging comments…", "Second pass…", and "Proposing fixes…".
- Server: nothing new for the log. Events go in per stream batch, and the SSE "changed" event refetches the run at most each 500 ms (jobs.ts:348, :795-799; src/web/live.ts). After a reload, all rows come from GET runs and the run detail.

## 6. Per-item results

- Not today. A result exists only at the run end (jobs.ts:990-1048; judge-comments.md:41).
- The chain already gives results in stages: the judge step stores all verdicts before the fix step runs (jobs.ts:2636). After WP1 the user can act on them in the fix step.
- Safe early actions: Accept, edit, and choice changes. A later run never replaces a draft that the user edited, accepted, or declined (src/server/review/drafts.ts:83-85). Not before the chain end: Propose fixes, Fix anyway, Judge more, Apply, and "Don't fix".
- Option A: split the judge step into sequential reply runs (a loop in `chainStep`, one setup per run). It needs a batch-size measurement.
- Option B: a verdict tool that the run calls per comment. It writes app state (the project rule says read-only tools), bumps the prompt version (jobs.ts:3357) with a new eval baseline, and needs a merge rule with the final output. Only this option gives the current item.
- Option C: parallel runs. It changes `sharesPr` and takes pool slots. Rejected.

## 7. Work packages

- WP0, docs: this file.
- WP1, non-modal panel (implementer). Files: FixPicker.tsx (`JudgeSheet`: `Dialog` becomes `<aside role="dialog" aria-modal="false">` with class `rl-sheet`), FixBar.tsx (open and close for the Esc layer), src/web/pr/PrDetail.tsx (`layer`, `close` at :653-668), src/web/review/useReview.tsx, src/web/keys.ts, index.css. No backdrop; the page stays live; the sheet stays open at the start; "Show in the thread" still closes it. Failing-first tests: tests/web/judge.test.tsx "the panel has aria-modal false and no overlay"; tests/e2e/judge.e2e.ts:161-162, the page keeps its accessible name while the panel is open. The locator `getByRole("dialog", { name: "Judge comments" })` stays valid (judge.e2e.ts:86; scripts/screenshots.ts:253). New flow: a shell key works in the page while the judge run works. Risk: Esc order and focus return; three suites open the sheet (fix, judge, consult).
- WP2, chain record from the start (implementer-xhigh), file-disjoint from WP1. Files: new src/server/storage/migrations/072_run_judge.sql (nullable column `judge_json` on `review_run`), src/server/storage/db.ts, jobs.ts (`chainOf` :3391, `advance` :2637, `withPhase` :3199, recovery :725), src/server/review/run-rows.ts, src/shared/dto.ts:862. `RunDto.judge` holds root, step, and the chain record for running and ended steps. Old rows keep `summary.judge`. `chainStep` does not change. Failing-first tests in tests/review/judge-comments.test.ts: "the run list during the judge step gives judge.chain.threads", "a failed judge step keeps its chain record", "a restart in the judge step marks the chain stopped". Risk: the recovery path, and two places that hold the record. Built on 2026-12-21. `judge_json` holds `{root, step}` from the launch of each step, and `chain` on the judge run. `storeChain` writes the record at the launch, at the salvage move, and in each `advance`. The copy on `summary.judge` stays until WP3 moves `chainView` to `r.judge.chain`.
- WP3, progress strip and restore (implementer), after WP1 and WP2. Files: src/web/fix/judge.ts (`chainView` reads `r.judge.chain`; new pure `flowOf`), Verdicts.tsx (`ChainProgress`), FixBar.tsx (bar part, Log, Cancel), src/web/review/model.ts (`runningText` :966). Failing-first tests: judge.test.tsx "chainView(runs, null) gives the threads of a running judge step" (today null, judge.ts:56) and "a chain step reads Judging comments…"; tests/shared/judge-tables.test.ts "the flow table names every state and every event" (pattern at :96-103). New e2e flow: a reload in the chain restores the strip; Log opens the run log; Cancel stops the chain. Risk: the Judge bar part and the Fix bar part must not both show for one run.
- WP4, docs and screenshots (implementer). docs/guide/fix-and-consult.md:7-40, docs/guide/keyboard.md:29, BRIEF.md:75 and :478 (both still say "not built"), docs/plans/judge-comments.md sections 3 and 5, CHANGELOG.md. `bun run screenshots` renews judge-comments.webp and judge-verdicts.webp.
- WP5, optional, chain-end notification (implementer), after WP2. One event at the chain end. Files: jobs.ts (`advance`, `runNoted` :379), dto.ts:616 (`ClaimedRun.kind`), src/web/notify.ts:34-43. Test in tests/inbox/inbox.test.ts. Built on 2026-12-22 without a migration: the event is `run_finished` or `run_failed` with the judge run as `ref`, and the claim counts what waits. A chain that the user cancelled or that an app restart ended gives none. Tests in tests/review/judge-comments.test.ts and tests/web/notify.test.ts.
- WP6, gated, per-item verdicts: a Plan design first, after a duration measurement (section 6).

## 8. Invariants

- The run does not need the page: jobs.ts:3297-3307, :2626-2633.
- One run per PR, except Ask with finding talks: dto.ts:794; jobs.ts:3282-3294.
- The fix step takes only valid and partly valid threads: jobs.ts:2691-2697.
- A non-modal sheet with `role="dialog"` exists and keeps shell keys out: RunLog.tsx:178-183; index.css:743-751; App.tsx:607.
- The sheet state lives in `useFix`, which remounts per PR: FixBar.tsx:186-205; App.tsx:924-925.

## 9. Open questions

1. Is the PR sheet the right surface, and not "Fix all (N)" in the Task view? Recommended: yes. Only the PR sheet is a dialog, and only it lacks a log link. User answer (2026-12-20): yes, the Judge comments sheet.
2. Side panel or baseline first? Recommended: the side panel (WP1), because it keeps the e2e flows. The baseline is the fallback if WP1 fails review. User answer (2026-12-20): the side panel, plus WP5 (one notification when the chain ends).
3. Build per-item verdicts now? Recommended: no. Ship WP1 to WP4, measure real chain times, then decide between options A and B. User answer (2026-12-20): not now, measure first.

Unverified: real chain durations (only the limits are known); how an e2e test holds a run open; the `event` table constraint for a chain-end event; Base UI `modal={false}` (the plan uses the run log pattern instead). The session path keeps its modal dialog; it already runs on after Close, and it is out of scope. Skipped: pending fix cards for a chain fix step, a "Show in the thread" that keeps the panel open, and Ask beside a running chain (user decision of 2026-12-10).

## 10. The page gets narrower beside a sheet (WP-R1, design 2026-12-21)

User decision (2026-12-21): while a sheet is open (the Judge panel or the run log), the page gets narrower beside it, so nothing is hidden. User answers (2026-12-21): minimum page width 320 px; below an 840 px pane the sheet takes the whole pane.

- One wrapper and about 15 lines of CSS. `section.rl-detail` (src/web/App.tsx:869-875) becomes the container `pane`. A new `<div class="rl-page">` inside it becomes the container `detail`. While a sheet is open, `.rl-page` gets `padding-right: 520px`. Size container queries read the content box, so every `@container detail` rule and `/detail` class reads the visible page width with no change.
- The fixed sheets stay at `right: 0`; with layout containment their containing block is the padding box of `.rl-page` (src/web/index.css:742).
- Minimum page width P = 320 px (WCAG 2.1 SC 1.4.10). A sheet docks when the pane is 840 px or wider. Two sheets sit side by side when the pane is 1360 px or wider; between 840 and 1359 px the log covers the panel. Below 840 px the sheet takes the whole pane and the page gets `visibility: hidden` (the full-width pattern, index.css:297-300).
- CSS (replaces index.css:389-391 and :743-757):
```css
.rl-detail { container: pane / inline-size; }
.rl-page { container: detail / inline-size; display: flex; flex: 1 1 0; flex-direction: column; min-height: 0; }
.rl-sheet { position: fixed; top: 0; right: 0; bottom: 0; z-index: 20; width: 100%; visibility: visible; box-shadow: -12px 0 32px var(--shade); }
.rl-page:has(.rl-sheet) { visibility: hidden; }
@container pane (min-width: 840px) { .rl-sheet { width: 520px; } .rl-page:has(.rl-sheet) { visibility: visible; padding-right: 520px; } }
@container pane (min-width: 1360px) { .rl-page:has(#judge-panel):has(#run-log) { padding-right: 1040px; } #judge-panel ~ #run-log { right: 520px; } }
```

| Window | Pane | Page beside one sheet |
|---|---|---|
| 1180 | 800 | page hidden |
| 1280 (e2e default) | 900 | 380 |
| 1366 | 986 | 466 |
| 1440 (screenshots; the list pane is wider here) | 844 | 324 |
| 1920 | 1324 | 804 (a second sheet covers the panel) |
| 2600 | 2004 | 964 with both sheets beside |

- Scroll position: CSS scroll anchoring keeps the top element in place (the padding changes on an ancestor of the scroller). Test T5 proves it; if it fails, the implementer stops and reports.
- Focus, Esc, ids, and roles do not change. The width does not animate (a transition would flip container queries mid-way). The Explain page and the Task view follow the same rules; Settings has no sheet.
- Risks: a narrow page shows compact text (`.rl-wide-pane` hides the thread excerpt, "Draft replies" reads "Replies", the stuck header hides the title); window-width rules (`useNarrow`, lib/media.ts:10) stay; saved scroll offsets can shift a little after a reload with a sheet open.
- WP-R1 (implementer): App.tsx (wrapper), index.css, tests/e2e/judge.e2e.ts:275-354, tests/e2e/task-shell.e2e.ts, CHANGELOG.md. Failing first: T1 (at 1280 with the panel open, the scroll box ends at or left of the panel and is 380 px wide; 760 px in full width), T2 (the excerpt hides, and shows after Esc), T3 (two sheets at 1280 and 2600), T4 (at 400 px the panel fills the pane and the PR title hides; Esc restores it and the focus), T7 (the task run log). Guards: T5 (scroll anchor moves 2 px or less), T6 (no action-bar button past the scroll box edge). Rerun the e2e suites that open the panel or the run log, then `bun run check` and `bun run test:e2e`. `bun run screenshots` renews run-log.webp, judge-comments.webp, and judge-verdicts.webp.
