# Open the finished PRs by one tick (TB-9)

Status: designed on 2026-12-24, not built. The three choices at the end wait for the user. Package G1 is also a fix for manual clicks and needs no answer.

**Answer:** TB-9 can be built now, without TB-6 to TB-8W. You approved the exception on 2026-11-19, but BRIEF and CLAUDE.md still forbid it. One conflict was never put to you: the PR text would go out unread. Size: two small and two medium packages.

File names without a folder are in `src/server/tasks/`. The lines are those of commit 841e980d.

## 1. Dependencies

Nothing in TB-6 to TB-8W is needed. "After TB-8W" (`docs/plans/task-builder-v2.md:481`) is only an order.

| Package | What TB-9 needs from it |
|---|---|
| TB-6 | Nothing. `self_reviewed` and `PR_OPENED` exist (`machine.ts:119`). If TB-6 later replaces `blocked_json`, one guard changes. |
| TB-7W | Nothing. The plan form exists. |
| TB-8, TB-8W | Replaced by SP-1 to SP-3, which are built (`docs/plans/review-v2/tasks.md:574`). |

Two points of the old row are out of date:
- **"loop.ts, after REVIEWED, call the pr open path" cannot work.** The driver still runs there (`loop.ts:3931-3937`), and the opener refuses while it works (`pr.ts:448`, `routes.ts:187`).
- **`self_reviewed` alone is no proof.** A follow-up that you stop after its commit gives "The own review did not run" (`loop.ts:4317`), and the part keeps its state.

## 2. Hard rules

**Lines that need a change:**
- `CLAUDE.md:104`: "A push and a PR create or update go to Bitbucket only on the user's click."
- `BRIEF.md:183`: "`git push` and PR create or update go to Bitbucket only on a click."
- `BRIEF.md:53`: "Review v2 part 6 pushes only task branches, on a click (section 3.6)."
- `BRIEF.md:247`: "Approval binds the exact text and destination."
- The same promise is in `SECURITY.md:28`, `README.md:27` and `:40`, `docs/guide/tasks.md:3` and `:519`, `docs/guide/safety-and-privacy.md:44`, and `spec.md:3832`, `:1940`, `:4053`.

`CLAUDE.md:103` ("explicit user action") can stay, because the tick is one. I found no conflicting click rule in BRIEF 3.5.

**Is the approval recorded?**
- **Yes, for the exception.** See `task-builder-v2.md:409` (wording), `:438` (D1), and `:454` (your answer).
- **No, in BRIEF**, which wins over other files.
- **No, for the unread text.** The approved wording does not mention `BRIEF.md:247`, and open question 7 (`:533`) asks about the text and has no answer.

**Proposed wording:** "The plan approval can grant 'Open the PRs when they are ready'. The app then pushes and creates the first PRs of each part once, after the checks and the own review pass at that commit. It uses Claude's text, or the plan text. Every push keeps the lease rules. The grant covers no later push, PR update, move, reply, or merge. The user can end it at any time. Off by default."

## 3. Design

**Storage**
- Use `autoOpen` in the task settings. It exists and nothing reads it (`src/shared/task.ts:872`), so no migration is needed.
- The approval always writes true or false.
- The preselected tick is the value of the newest other task of the repository that has one. This is D1's "last pick".

**Trigger**
- A new `grant.ts` checks a task at each "changed" broadcast and at the first database open. It stores no state.
- Driver ends and text-run ends already broadcast (`loop.ts:4098`, `review/jobs.ts:3241`).

**Guards, all required**

| # | Guard | Source |
|---|---|---|
| G1 | Grant on, task `implementing`, no reason waits (this covers open questions) | `blocked_json` |
| G2 | The part wait is `open-pr`: no running step, no hold, no merged lower part, no failed row, no changed base pick | `src/shared/task-status.ts:138-148` |
| G3 | No driver works and no PR opens now | `routes.ts:187`, `pr.ts:397` |
| G4 | The part has no `push` or `pr` step yet: one automatic try per part | `task_step` |
| G5 | GO has no work left: setup current, checks green at this head, own review clean | `loop.ts:3490-3521` |
| G6 | No decision that Claude made during the build of this part is still `assumed` (choice 2) | `loop.ts:1994` |
| G7 | Claude did not ask for a newer base | `tasks.ts:2149` |
| G8 | Every branch is new on the server (`pushed` is null), and every row has its own commits | `repos.ts:466` |
| G9 | No PR text run is still running | `pr-text.ts:155` |

- **G8** keeps the grant away from "Continue on <branch>", where a push could update an open PR.
- **A base that only moved does not stop the grant.** This follows `task-builder-v2.md:319`. Conflicts then show on the PR.

**Opening**
- Use `openRows` for every part. It has the pre-flight, submodule-first order, leases, and PR links (`pr.ts:580-709`).
- After the pre-flight, compare the task version again, so a Stop or a revoke in that time pushes nothing.

**Transitions** (derived states; the part machine does not change)

| From | Event | Guard | To | Action |
|---|---|---|---|---|
| off | Approval with the tick | approval accepted | armed | Store `autoOpen` |
| armed | Any task change | G1 to G8 | text | Start the missing text runs |
| armed | Any task change | one of G1 to G8 fails | armed | Nothing. The normal button and notice show |
| text | Runs done, failed, or refused | G1 to G9 | opening | `openRows` with Claude's text, else the plan text |
| text | New commit, Stop, or reason | - | armed | Nothing is pushed |
| opening | Version changed after the pre-flight | - | armed | Nothing is pushed; check again |
| opening | Pre-flight refuses | - | yours | Write a failed push step with the sentence |
| opening | Push or create refused | - | yours | The existing failed step |
| opening | Main PR created | - | open | Existing `PR_OPENED`, plus a notice |
| opening | App restart | - | yours | The existing "Continue" reason |
| yours | Your click | existing checks | open | Existing path |
| any | Revoke | - | off | A running opening finishes its rows |

**Refusals.** The app never tries twice. The Task view shows "The app could not open this PR: <sentence>" with the normal button. The sentence is already in the PR row (`repos.ts:484`, `:502`).

**Restart**

| The app stops | Today |
|---|---|
| Before the push | Nothing was sent. With no step row yet, the grant checks again |
| After the push is recorded | Your click pushes nothing new and creates the PR |
| After the create | The app finds the open PR and uses it (`src/server/bitbucket/provider.ts:447-454`) |
| After Bitbucket took the push, before the app recorded it | **Dead end:** "already exists on the server" (`preflight.ts:128`) |

The dead end also affects manual clicks. The fix: accept a remote branch that is exactly at our commit. Git reports that ref as up to date before it checks the lease (upstream `remote.c`, `set_ref_status_for_push`).

**Revoke.** A Task view button "Stop opening PRs by itself" sets `autoOpen` to false. Turning it on again later is left out, because D1 covers only the approval.

**Several repositories and stacks**
- One try opens all rows of the part. If some fail, "Try again" stays yours.
- Upper parts still wait for the review of the lower PR (`schedule.ts:40`).
- The spec PR is included. Your two-click answer of 2026-12-11 was to a question that left this open (`spec-pr-path.md:499`, `:543`).

## 4. Never covered

- Later pushes, late repositories (`late-pr`), and "Try again".
- PR text or target changes, and "Push and move". One exception: the links between PRs that the same opening just created (`pr.ts:764`).
- "Point at the merged commit", replies, Jira moves, approvals, declines, and merges.
- Force pushes. `push.ts:99` refuses them in every path.

## 5. Work packages

They run in this order, because G1 and G2 share `pr.ts`.

| WP | Size, tier | Files and functions | Main risk |
|---|---|---|---|
| G0 Wording | S, implementer | BRIEF, CLAUDE.md, SECURITY, README, guide, `spec.md` (new criteria replace AC-TB23) | Starts only after your answers |
| G1 Same commit | S, implementer | `preflight.ts` `preflight`; its callers in `pr.ts` | A weaker branch check |
| G2 Server | M, implementer-high | new `grant.ts`; `tasks.ts` `approve`; `loop.ts` (export the GO check); `pr.ts` `openRows`; `notify.ts` `noteTaskWaits`; `src/server/live.ts` (listener); `routes.ts` (wiring, revoke); `src/shared/dto.ts` | A push while a guard should hold |
| G3 Web | M, implementer | `PlanTab.tsx`, `plan-form.ts`, `TaskView.tsx`, `model.ts`, `data.ts`, e2e, screenshots, changelog | A tick that is easy to miss |

**Notices (G2).** Today "Part 1 is ready for its PR" would fire while the app still prepares the PR (`notify.ts:138`). The grant sends it only when it hands the part back. The "PR opened" notice reuses the kind `part_ready` with its own ref prefix, so the table needs no rebuild.

| Test | Control mutation that must turn it red |
|---|---|
| Without the tick, nothing is pushed | Ignore `autoOpen` |
| Each guard alone stops the opening | Remove that guard |
| Follow-up stopped after its commit: no PR | Replace G5 with the state check |
| Refused create: one POST, then the button | Remove G4 |
| Revoke or Stop during the pre-flight: no push | Remove the version check |
| Remote at our commit opens; at another commit refuses | Accept any commit |
| Two repositories: submodule first, one PR each | Reverse the order |
| Push arguments have the lease and no `+` | Add `+` |
| One repository through `openRows` equals the dialog result | Drop the text |

**Other risks**
- If the app opens the PR while you edit its text in the dialog, your edit is lost (`pr.ts:600`).
- During the text run, the task list still says "Needs you: push and open the PR".
- Small review points leave the "Fix these too" list when the PR opens (`tasks.ts:1114`).

## Your choices

1. **May a PR go out with a text that you did not read?** Recommended: yes, and change `BRIEF.md:247` to say so. Without this, the feature saves no click.
2. **Should a PR wait when Claude made its own decision during the build?** Recommended: yes. You never saw that decision. Decisions from the plan do not count, because you approved them.
3. **May the app invite reviewers by itself?** Recommended: yes, the reviewers of your newest PR in that repository, as the dialog fills in today (`tasks.ts:1143`). The names show beside the tick, but the list is read again at the opening.

**Unverified:** how often Claude makes such decisions, so how often choice 2 holds a PR; the same-commit push on the installed git and a real Bitbucket; `openRows` with one repository, for which I found no test.
