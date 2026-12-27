# A stacked PR that merged into the branch below

Status: designed on 2026-12-26. ML-0 to ML-3 are built (spec.md AC-PRG151 to AC-PRG170). An attack on 2026-12-27 found six faults, and their fixes are built (AC-PRG193 to AC-PRG199). The user answered the question at the end on 2026-12-26.

Problem: part 2 of a large task has a PR into the branch of part 1. When that PR merges there, the app counts part 2 as merged into the target. Part 3 then starts without the code of part 2, or the task ends as done while the target does not have part 2.

## Decision

1. A merge into the branch of another part does not end a part. The part keeps its state until SQLite proves that the lower PR carried its code.
2. The proof is the commit list of the lower part's merged PR, which the sync stores already. It must hold the head of the upper PR or its merge commit.
3. There is no new state. The PR row (`MERGED` plus its target branch) is the stored fact.
4. If the lower part merged without the code, one new event, `MISSED`, sends the part back to `self_reviewed` without a PR.
5. The existing buttons "Move ABC-12 to main" and "Open PR" then bring it out.
6. One new table, `pr_merge_commit`, stores the merge commit. A column in `pull_request` would check each child table at the upgrade, and an old orphan row there would block the app start. The sync downloads that data today, so it costs no extra request.
7. The same rule repairs open tasks after the update. No data migration.
8. Build it after GC2 and after the fix package.

Line numbers are from 158ea426.

## Rules

**1. Has the code reached the target?** P is the part with a merged PR. L is another part of the same task whose branch is the target of that PR. Match by branch, not by `after_part`, because people can change a target.

| Case | Answer |
|---|---|
| The PR of P went into a branch of no other part | `MERGED`, as today |
| L is not `merged` | Wait |
| L is `merged`, and its commit list is not read for its current heads (`meta_head` differs) | Wait |
| L is `merged`, its list holds the head of P or the merge commit of P | `MERGED` |
| The same, and a commit of the list reverts P, and no later commit reverts that one | `gone` (AC-PRG195) |
| L is `merged`, its list holds neither, and the merge commit of P was read | `gone`, so `MISSED` |
| L is `merged` without a PR (rule 5) | `gone` |

- **Merge kinds:** a merge commit puts the head of P into the list of L. A squash or rebase of P puts only the merge commit there. The way L merged does not matter, because its PR lists its own commits.
- **Deleted branch:** the rule reads no git ref, so a deleted lower branch changes nothing.
- **Chain of three:** each part asks only its own L, in plan order. The rest follows in the next cycle.
- **Cost:** the activities are read for each polled PR today. The two commit and change reads run only after a head change, as today.
- **Silent server:** no event goes out. A closed PR is read again after one hour, or at the first cycle after an app start.
- **Table:** no row in `pr_merge_commit` means not read. An empty `hash` means that the server named none.

One helper in `tasks.ts` answers this for every caller: `awayOf(db, part): { pr, into, lower, state: "waits" | "checks" | "gone" } | null`. After `MISSED`, it finds the merged PR by the branch of the part, until the part moves.

**2. State between.** The part keeps `pr_open`, `changes_requested`, `approved`, or `declined`, and it gets no gate event. `SQL.linked` also selects each away part in every cycle, not only parts of changed PRs. So an app stop loses nothing.

**3. The next part.** `startOf` checks `away` before `lower.done`, because a Jira automation can set Done at the merge.

| Part 3 | What happens |
|---|---|
| Planned | It waits. It starts from `main` when part 2 is `merged`. |
| Building | It goes on. Its PR opens into the branch of part 2, as today. |
| Open PR | It stays. `lowerOf` gives nothing while part 2 is away, so "Push and move" comes only after part 2 reached `main`. |
| The branch of part 2 was deleted | Bitbucket declines the PR (G5). The existing declined path opens it again at the move. An unopened PR gets text T6. |

**4. The lower branch.** GC1 finds the extra commits, and "Get their commits" takes them. Until then:
- If part 1 has nothing to push, merge its PR. Nothing else is needed.
- If it has, run `git merge <commit>` in the folder of part 1, run the checks again, then push. The push takes the server head as its lease (AC-PRG76, AC-PRG83).

**5. The wrong end.** The next cycle sends `MISSED`. The user clicks "Move ABC-12 to main", then "Open PR". After a squash merge of part 1, "Update from main" comes first, as today.
- `move()` sends `MERGED` when `awayOf` says `gone` and the part has no difference to `main`. This covers a merge of the old branch by hand.
- `endedPr` and the lease check of the pre-flight ignore only the merged PR for which `awayOf` says `gone` (built in ML-2, AC-PRG160). Otherwise a deleted branch of part 2 cannot come back. A merged PR into any other branch still stops the click.
- "Skip this part" also ends part 2, but only while no started part is on top of it. So the move ends it as `merged` instead.
- If part 1 is declined while it holds part 2, part 2 waits with T5. `upperOf` gives the same sentence when the user drops part 1 (AC-PRG163).

**6. Texts.** See the table below.

**7. Other features.**

| Feature | Effect |
|---|---|
| PR grant | No change. `pushed` is set, so the grant leaves the part to the click (`grant.ts:195`). |
| Push and move | Same button. `mergedText` no longer tells the user to open a PR by hand. |
| Sub-tasks and the spec part | Same rule, because both use the parts plan. |
| Submodule and added repository rows | No stack. Their `base_branch` comes from the repository row (`loop.ts:1061`). No change. |
| End check in `syncParts` | An away part is not `merged`, so `ALL_MERGED` cannot fire. Only a part from before this rule can be `merged` and away (rule 8). For `checks` and `gone`, the guard of `ALL_MERGED` then refuses (`otherGoesOn` in `tasks.ts`). |
| Tracked PR of a colleague | The app has no branch to push. `gone` sends `DECLINED`, so "Drop" is the exit and no planned part starts without the code. |

**8. Tasks that exist today.**
- Part 1 merged without part 2: `merged` takes `MISSED`, and the part comes back.
- Part 1 is still open: the part stays `merged`, its row shows T1, and part 3 waits.
- A tracked part that is `merged` already stays so and holds nothing.
- A done task stays done. Its row shows where the PR merged.

## Transition table

| Machine | From | Event | Condition | To | Effect |
|---|---|---|---|---|---|
| Part | `pr_open`, `changes_requested`, `approved`, `declined` | `MERGED` | Not away | `merged` | As today |
| Part | Same four | none | `waits` or `checks` | Same | Asked again in each cycle |
| Part | Same four, and `merged` | `MISSED` (new) | `gone`, app-made part, task `implementing` or `ready`, no step of the part waits or runs | `self_reviewed` | `pr` and `remote_pr` become NULL. A `ready` task takes `START_BUILDING`. One transaction. |
| Part | `pr_open`, `changes_requested`, `approved` | `DECLINED` | PR declined, or a tracked part that is `gone` | `declined` | As today |
| Part | `self_reviewed` | `MERGED` (new) | Only from `move()`: `gone` and no difference to the target | `merged` | `LAST_PR_OPEN` if no part waits for its PR. The next cycle sends `ALL_MERGED`. |
| Part | `self_reviewed` | `PR_OPENED` | As today | `pr_open` | As today |
| Part | `self_reviewed` | `RESTART`, `ABANDON` | As today | `implementing`, `abandoned` | As today |
| Part | `pr_open`, `changes_requested`, `approved` | `CHANGES_REQUESTED`, `GATE_PASSED`, `GATE_FAILED` | PR open, as today | As today | As today |
| Part | `declined` | `REOPENED`, `ABANDON` | As today | `pr_open`, `abandoned` | As today |
| Task | `ready` | `START_BUILDING` | In the `MISSED` transaction | `implementing` | "Open PR" works again |
| Task | `implementing` | `LAST_PR_OPEN` | No part waits for its PR | `ready` | As today |
| Task | `ready` | `ALL_MERGED` | Each part `merged` or `abandoned` | `done` | As today |

`merged` is no longer a final node of the part machine.

## Texts

| ID | Where | Text |
|---|---|---|
| T1 | Part 2, `waits` | PR #12 merged into feature/ABC-11-a, the branch of ABC-11. main gets it when ABC-11 merges. |
| T2 | Part 2, `checks` | PR #12 merged into feature/ABC-11-a. The app checks whether main has it. |
| T3 | Part 2, `gone` | PR #12 merged into feature/ABC-11-a, but main does not have ABC-12. Move ABC-12 to main, then open a new PR. |
| T4 | Part 3, planned | Waits for ABC-12. Its PR merged into feature/ABC-11-a, and main does not have it yet. |
| T5 | Part 1 declined with part 2 inside | ABC-12 merged into feature/ABC-11-a, but the PR of ABC-11 is declined. Open that PR again on Bitbucket, or close the task. |
| T6 | Part 3, "Open PR", branch of part 2 deleted | The branch of ABC-12 is gone. Wait until main has ABC-12, then move ABC-13 to main. |
| T7 | Tracked part, `gone` | PR #12 merged into feature/ABC-11-a, but main does not have ABC-12. Open a PR from feature/ABC-11-a to main on Bitbucket. When main has the change, drop ABC-12 here. |
| T8 | `move()` with nothing left | main already has ABC-12. The app marked it as merged. |

- **Tasks list:** an away part no longer counts as merged. For `gone`, the row shows the existing "Needs you: move a part to its new base".
- **Notification:** none for T1 and T2. One "Needs you" for `gone`. After `MISSED`, the part has no linked PR, and in a cycle without a changed PR nothing else links the task. So `routes.ts:291` must also pass the tasks that `syncParts` changed.
- `waitFacts.lower` is true for `gone` before the base check ends. Otherwise the first notice wrongly says "open the PR".

## A click for each state

P is the part with the away PR, and L is the part that took it. "Close the task" works in each row, so the table does not list it. A click counts only when the server takes it in that state.

| Away state | P | L or other fact | What works | Test |
|---|---|---|---|---|
| `waits` | Has its PR | PR of L open | Merge the PR of L. "Tell Claude" on L | AC-PRG153, AC-PRG193 |
| `waits` | Has its PR | PR of L declined | Open that PR again on Bitbucket | AC-PRG163 |
| `waits` | Has its PR | L has no PR: it missed the target itself | "Move" and "Open PR" of L | No test of its own |
| `waits` | Has its PR | L is a tracked PR | Its author merges it | No test of its own |
| `waits` | Has its PR | L is away too, in a chain | The row of L | AC-PRG155 |
| `waits`, `loop` | Has its PR | The PRs merged into each other | Merge the branch into the target on Bitbucket, then "Move" | AC-PRG198 |
| `waits`, `reverted` | Has its PR | PR of L open | Revert the revert in the branch of L, or merge L and take the row `gone` | AC-PRG195 |
| `checks` | Has its PR | The sync reads L | None. The next cycle ends it | AC-PRG152 |
| `gone` | Has its PR, app-made | A step of P runs, or the task is stopped | Wait for the step, or "Continue". Then MISSED | AC-PRG153 |
| `gone` | `declined`, tracked | | "Drop" | AC-PRG156 |
| `gone` | `self_reviewed` | The target holds the base commit of P | "Move", "Tell Claude", "Skip" | AC-PRG161 |
| `gone` | `self_reviewed` | L was squashed or rebased | "Update", then "Move" | AC-PRG161 |
| `gone`, `reverted` | `self_reviewed` | P went into L with a merge commit | Revert the revert, then "Move". Or "Tell Claude", then "Move" | AC-PRG196 |
| `gone`, `reverted` | `self_reviewed` | P went into L as a squash | "Move" | AC-PRG195 |
| None, `canSettle` | `self_reviewed`, after the move | The target does not have the change | "Open PR", "Tell Claude" | AC-PRG161 |
| None, `canSettle` | `self_reviewed`, after the move | The target has the change | "Move". "Skip" only with no started part on top | AC-PRG197, AC-PRG164 |

A started part on top of P takes "Move" as soon as P is `merged`. Before that, "Tell Claude", "Open PR", and "Skip" work on it.

## App stop

| Stop after | State on disk | Next start |
|---|---|---|
| The PR row says merged, commits not read | `meta_head` differs, or `pr_merge_commit` has no row | Waits. The first cycle reads closed PRs again. |
| Commits read, no part event | The away part is selected again | The event goes out |
| Inside the `MISSED` transaction | Nothing changed | The next cycle sends it |
| `MISSED`, no base check yet | `self_reviewed`, no PR | T3 shows. The base check runs when the task opens. |
| "Move" done, no PR | New `base_branch` is stored | "Open PR" |
| During the push or the create | Step rows | Existing rules AC-PRG76, 77, 119, and 122 |
| Part 1 `merged`, part 2 not yet | Part 2 is away | The next cycle |

## Work packages (one after the other)

| Package | Files | Size, tier | Tests | Main risk |
|---|---|---|---|---|
| ML-0 Spec (built) | `spec.md` 6.20.10 and 6.20.11, new AC numbers, AC-PRG115 text | S, `implementer` | none | AC numbers of parallel work |
| ML-1 Core (built) | migration 079, `db.ts`, `provider.ts` (`listComments`), `sync/engine.ts`, `machine.ts`, `tasks.ts`, `schedule.ts`, `gates.ts`, `routes.ts` (one line), `dto.ts` | M, `implementer-high` | `machine`, `gates`, `schedule`, `stack` (S1, S5, S6), one grant test (G1), sync and provider tests | A sync that meets a running push or move of the part |
| ML-2 Way out (built) | `pr.ts`, `upperOf` in `loop.ts`, `machine.ts`, `awayOf` in `tasks.ts`, the main row in `repos.ts`, the move route in `routes.ts` | M, `implementer-high` | `stack.test.ts`: each merge kind, deleted branch, nothing left, line 671 | The exceptions for old PRs must not weaken AC-PRG82 and AC-PRG119 |
| ML-3 Page (built) | `model.ts`, `task-status.ts`, web tests, guide, screenshots, `CHANGELOG.md`, `smoke-task.md` | M, `implementer` | One test per text, one e2e | The case `merged` must not win over `away` |

**Overlaps:**
- ML-1: GC2 in `tasks.ts`, `dto.ts`, and `routes.ts`, and the fix package in `provider.ts`.
- ML-2: the fix package in `pr.ts`, and GC2 in `loop.ts`.
- ML-3: GC3.

**Control mutations, each must turn a test red:**
1. `eventOf` returns `MERGED` for every merged PR: S1, S5, S6, G1.
2. Remove the `meta_head` check: the unread list test.
3. Compare only the head of P: the squash test.
4. Put `lower.done` before `away`: the schedule test.
5. Select only changed PRs: the app stop test.
6. Drop the target check in `endedPr`: the deleted branch test.
7. Pass only the linked tasks to `noteTaskWaits`: the notification test.

## Invariants and evidence

- The end check needs every part `merged` or `abandoned` (`gates.ts:33`).
- `pr_commit` and `meta_head` are written together after complete reads (`engine.ts:99`, `104`, `367`).
- The merge commit is in the `MERGED` activity for merge and squash (G17, G19 in `integration-check.md`).
- "Move" stops while `main` does not hold the base commit of the part (`pr.ts:1638`). So the new PR shows only the work of part 2.

## Unverified

| Assumption | If it is wrong |
|---|---|
| The commit list and head of a merged PR stay fixed | A part shows T3 by mistake. "Move" finds no difference and marks it `merged`. |
| A rebase merge names its last commit in the `MERGED` activity | Same |
| Bitbucket lists PRs of a deleted branch | "Open PR" can refuse with the existing text. Bring the branch back. |
| The Revert button of Bitbucket writes "This reverts commit <hash>" with the head or the merge commit, as git-revert(1) does | The app counts P as merged, as before AC-PRG195. |
| Nobody reverts a part of the commits of P one by one | Same |
| The sync polls each task PR | An archived PR stays at T2 until it is followed again. |
| A started part above a tracked `gone` part can update, then move | Confirmed by a test of ML-1 (`stack.test.ts`, AC-PRG156). |

## Rejected

- A new state "merged below": the PR row holds the fact already.
- Start part 3 on the branch of part 1: it needs commits that the app does not have yet.
- Git ancestry in the sync: the sync hook reads only SQLite, and a squash breaks ancestry.
- A content comparison as the main rule: later edits of the same lines break it.
- Compare the merge times: it is a guess.
- Change the target of the PR of part 2 when part 1 merges: Bitbucket needs a click.
- Block the PR of part 3: its base and its diff are correct.
- A data migration: rule 8 covers open tasks.

## Question for the user

**Answer 2026-12-26: yes.** Done stops counting for a part that the app started: `adopted` is 0 and the state is not `planned`. It still counts for a planned part and for a tracked PR. Built in ML-1 (`startOf` in `schedule.ts`, AC-PRG159).

After `MISSED`, or while the new PR of part 2 is open, Jira can say Done for ABC-12. Today Done frees part 3, also while that PR is open (Q70, `schedule.test.ts:111`), so part 3 would start without the code. **Should Done stop counting for a part that the app has built?** I recommend yes. It is one condition in `schedule.ts` and one changed test.
