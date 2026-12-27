# Review v2 plan: tasks

Status: decided, 2026-10-22. design.md gives the decisions; section 10 holds the user's answers of 2026-10-22. spec.md gives the behavior and the acceptance criteria (AC-…). The user approved Q1 to Q5 on 2026-10-22. Part 6 starts only after Gate WP-G0 passes, and write runs only after Gate B17 passes (Q1). Part 7 (Autopilot replies, section 5) was added on 2026-10-22 after the user's decisions Q25 to Q27. Post mode ships only after Gate G-EVAL-A and the user smoke UA1. Part 7 is on hold since 2026-10-22 (design.md section 10.3), and its waves are not in the active order. Part 2 gained "PR context and PR notes" on 2026-10-22: WP-PG (W2) and WP-PN (W3). Part 2 gained "Ask follow-ups" later the same day: WP-AF (W3, after WP-PN).

Progress (2026-11-20, HEAD 12fd622): parts 1 to 4 are merged, including WP-D2 and WP-D3 (the finding discussion). The CLAUDE.md status gives the part 6 state. review-ledger.md gives the state of each review improvement. The rest of this line is the state of 2026-10-23. Other merged commits: the build moved to Bun 1.4.4 (7cf674f); the eval rebuilds an earlier shipped profile (9a5cefe) and follows the check phase (8566b7c). Migrations: 030 review v2, 031 pr_note, 032 ask_parent. WP-B0 takes the next free number when it merges (033 unless WP-D2 takes it).

Update (2026-10-23): the user decided Q42 to Q46 (design.md section 10.4): a global branch prefix list, the full summary in the branch name, a base branch picker, "Continue on <branch>", and several repositories with submodules. They add WP-GB (gate G13 to G17), WP-BR1 and WP-BR2 (branches and base), and WP-MR1 to WP-MR3 (several repositories), all before WP-B6 (section 1, waves W9a and W9b).

Update (2026-10-26): the user decided Q52 and Q53 (design.md section 10.6): the "Tell Claude" box and "Update from <base>" (spec.md section 6.18). They add WP-TU1 and WP-TU2 (wave W9c) and Gate G18. "Update from <base>" replaces the moved-base rebase of WP-MR2.

Update (2026-10-29): the user approved Q64 to Q76 (design.md section 10.8): build a Jira task with sub-tasks, one branch and one PR per sub-task (spec.md section 6.20). They add WP-ST-D, WP-ST-G, WP-ST1 to WP-ST7 (wave W9d), Gates G19 and J1 to J4, and the user smoke UT. WP-B8 shrinks to the large-task wiring of the sub-task engine. Since 2026-12-11, WSA and SP-1 to SP-3 replace WP-B6 to WP-B8. The prerequisites exist: WP-CA1 of docs/plans/ci-builds.md (pr_build, 2734de5) and Jira Cloud auth (698b7aa, de32843).

Update (2026-11-03): the user queued plan quality (spec.md section 6.22). It adds WP-PQ-D and WP-PQ1 to WP-PQ5 (wave WPQ) and the user smoke UP. Its open questions and their recommended defaults are in spec.md section 6.22.14. WP-PQ-D and WP-PQ1 to WP-PQ5 are built. Gate UP (docs/smoke-task.md part PQ) is open.

Update (2026-11-20): review packages outside this file. review-ledger.md holds the full list.

- risk-check.md: WP-RC1 (4eaa7e0) and WP-RC2 (bef39aa) are built. WP-RC3 ships the check as the default in prompt 2.9, with all asked risk questions dropped. WP-RC4 is built (0c021a15, 2026-11-22). WP-RC5 is optional and not started.
- obligations.md: WP-OB1 (07c4d80) and WP-OB2 (dce9f3d) are built as the opt-in variant "obligations". WP-OB3 and WP-OB4 are not started. Joint Gate A ran on 2026-11-20, and "obligations" stays opt-in.
- jira-context.md: WP-JC-D, WP-JC0, and Gate JC-G are done (4311cdb, 8e53029). WP-JC1 to WP-JC4 are built (cd0ab6c, 71dbfbc, a77e30a, 5e78593). WP-JC5 and WP-JC-E are built (4678aa1d). Gate JC-A ran on 2026-12-11, and WP-JC6 is built (656a66fc). Gate JC-B is open.
- review-v3.md: the variants "preexisting" (WP-V6) and "callers" (the D2 caller rule) are built opt-in (81d86d4). Prompt 2.9 ships "preexisting" as the default after Gate A (2026-11-21). "callers" was removed on 2026-11-28 (fee2c1e8).

Update (2026-12-10): the user approved linked repositories (linked-repos.md, spec.md section 6.34) and answered its questions 1 to 4. They add wave WLR: WP-LR-D, WP-LR0, Gate LR-G2, WP-LR1 to WP-LR3, Gate UL-R, WP-LR4, and WP-LR5 (on hold). This wave replaces WP-AR5 of add-repo.md. Later on 2026-12-10, the user moved stage 2 into the first release, so WP-LR4 runs before WP-LR3.

Update (2026-12-23): the user answered Q11 to Q14 of add-repo.md (spec.md section 6.24). They add wave WAR: WAR-D, WAR-0 to WAR-6, and Gate UAR. WAR-1 to WAR-6 are built, with the last step of WAR-4 (WAR-4b).

## 0. Rules for every work package

- Read CLAUDE.md of the repository first. In a worktree, also read the CLAUDE.md of the main checkout (first path of `git worktree list`). Read the three plan files.
- One implementer per package, with the tier named in its heading: implementer (Opus, medium), implementer-xhigh, or frontend-implementer. A failed implementer run goes to implementer-xhigh.
- Each package ends green on `bun run check` (typecheck, typecheck:5, lint, bun test).
- A package that touches e2e files runs `bun run test:e2e`. A parallel worktree sets its own ports, for example `E2E_JIRA_PORT=7537 E2E_FAKE_PORT=7538 E2E_APP_PORT=7539`, and its report quotes the `E2E code:` line of serve.ts.
- A package that changes the UI runs `bun run screenshots`, checks each image for real names, hosts, and paths, updates README.md, and runs the web-design-guidelines review on its screens.
- Each safety check of a package gets one control mutation that turns its test red. The report names the mutation and the "imported from <path>" proof.
- Tests use the fake CLI (`runnerCommand`), the fake Bitbucket, the fake Jira, and temp git repos. No test touches the real CLI, the real Bitbucket, or the user's data folder.
- New source files start with the SPDX and copyright header. CHANGELOG.md gets user-visible changes only.
- The orchestrator reviews and commits. Implementers never commit.

## 1. Order, dependencies, and waves

| Wave | Packages (∥ = parallel worktrees) | Needs |
|---|---|---|
| W1 | WP-D1 ∥ WP-M1 ∥ WP-G0 | the user's go for parts 1 to 4 (given 2026-10-22) |
| U1 | User gate G-EVAL-0: baseline eval of the current prompts | WP-M1 |
| W2 | WP-R1 ∥ WP-PG | U1 (WP-R1); none (WP-PG) |
| UG | User gate G9 and G12 on the test repository | WP-PG |
| W3 | WP-R2, then WP-R3 (same files) ∥ WP-M2 ∥ WP-PN (merges after WP-R3 and rebases on it), then WP-AF | WP-R1; WP-PN also UG recorded (else stored peer PRs only); WP-AF needs WP-PN merged |
| U2 | User gate G-EVAL-1: v2 against the baseline. Tune the constants before W4. | WP-R3 |
| W4 | WP-R4 ∥ WP-X1 | WP-R3 |
| W5 | WP-X2 ∥ WP-D2 | WP-X1 (X2), WP-R3 (D2) |
| W6 | WP-D3 | WP-D2, WP-R4 |
| U3 | User smoke docs/smoke-v2.md parts A to E | W6 |
| W7 | WP-D6, then WP-B0 | Gate WP-G0 passed (Q1 to Q5 approved 2026-10-22) |
| W8 | WP-B1 ∥ WP-B2 | WP-B0 |
| W9 | WP-B3, then WP-B4, then WP-B5 | WP-B1, WP-B2 |
| US | User smoke docs/smoke-task.md part S (small task end to end) | W9 |
| WG | WP-GB (gate G13 to G17, read only) | none |
| UB | User gate G13 to G17 on the test repository | WP-GB |
| W9a | WP-BR1, then WP-BR2 | US; UB recorded before WP-BR1 merges (until then the fake Bitbucket follows the DC 9.6 docs) |
| UBR | User smoke docs/smoke-task.md part B (branch type, base picker, existing branch) | W9a |
| W9b | WP-MR1, then WP-MR2, then WP-MR3 | UBR |
| UN | User smoke docs/smoke-task.md part N (a main repository with a submodule, and an added repository) | W9b |
| W9c | WP-TU1, then WP-TU2 | UN; G18 recorded before WP-TU1 merges (until then the fake Bitbucket follows the DC 9.6 docs) |
| UTU | User smoke docs/smoke-task.md part U (Tell Claude, Update from a release branch before and after the first push, a conflict) | W9c |
| W9d | WP-ST-D, then WP-ST-G, then WP-ST1, WP-ST2, WP-ST3, WP-ST4, WP-ST5, WP-ST6, WP-ST7 (one branch, one after another) | UTU; the user approved the rule changes (2026-10-29); G19 and J1 to J4 recorded before WP-ST4 and WP-ST5 merge (until then the fakes follow the docs) |
| UT | User smoke docs/smoke-task.md part T (a parent with 4 sub-tasks, 2 in review outside the app, one squash merge) | W9d |
| WPQ | WP-PQ-D, then WP-PQ1, WP-PQ2, WP-PQ3, WP-PQ4, WP-PQ5 (one branch, one after another; shared files) | W9d merged (done) |
| UP | User smoke docs/smoke-task.md part PQ (plan quality) | WPQ |
| WSA | WP-SA-D, then WP-SA-1, WP-SA-2, WP-SA-3 (one branch, one after another; shared files) | the user answers of 2026-11-19 (self-approved-plans.md section 2) |
| UL-S | User smoke docs/smoke-task.md part LS (a self-approved large task) | WSA |
| WLR | WP-LR-D, then WP-LR0, then WP-LR1, WP-LR2, WP-LR4, WP-LR3 (one branch, one after another; shared files). Stage 2 (WP-LR4) joins the first release (user, 2026-12-10). | the user answers of 2026-12-10 (linked-repos.md section 16); Gate LR-G2 recorded before WP-LR2 starts |
| UL-R | User gate LR-P (linked-repos.md section 11): three real QA PRs with a linked product repository | WP-LR3 |
| WSP | SP-D, then SP-1, SP-2, SP-3 (one branch, one after another; shared files). They replace WP-B6, WP-B7, the spec branch of WP-B8, TB-8, and TB-8W. | the user answers of 2026-12-11 (spec-pr-path.md section 10); SP-1 starts after PS7a and PS9 land and Gate U1 passes, before TB-5 (Q9) |
| US-P | User smoke docs/smoke-task.md part SP (a medium task with a spec PR, a large run with 2 parts) | WSP |
| WLR2 | WP-LR5 (stage 3) is on hold | UL-R |
| WAR | WAR-D ∥ WAR-0, then WAR-1, then WAR-2 ∥ WAR-3. WAR-5 and the first part of WAR-4 (built) do not wait for WAR-2. | the user answers of 2026-12-23 (add-repo.md section 1.3) |
| UAR | User smoke docs/smoke-task.md part AR (a small task that needs a second repository) | WAR-2, WAR-3 |
| WAR later | The last step of WAR-4 (tasks with open PRs, built as WAR-4b), then WAR-6 (sub-task parts) | WAR-2, WAR-4, WAR-5 |
| W10 | WP-B6 ∥ WP-B7: replaced by WSP (2026-12-11) | UN and UTU (the medium code PR uses the several-repository PR flow of WP-MR2) |
| UM | User smoke part M (medium task): replaced by US-P | W10 |
| W11 | WP-B8, then WP-B9 ∥ WP-B10 (WP-B8 and WP-B9 are built by WP-ST3 to WP-ST5 and WSA; their spec part goes to WSP) | UM |
| UL | User smoke part L (large task with a stack) | W11 |
| W12 | WP-CLOSE | UL |

### On hold: part 7 waves

On hold (2026-10-22): the user paused autopilot; a human posts every reply. Keep for later. These waves are not in the active order. When part 7 resumes, WA0 also needs WP-PN merged, and WP-A1 takes the next free migration number.

Part 7 waves (parallel worktrees next to part 6; section 5):

| Wave | Packages | Needs |
|---|---|---|
| WA0 | WP-DA ∥ WP-GA | the user's decisions Q25 to Q27 (2026-10-22); WP-D2 merged (part 2 reply work) |
| WA1 | WP-A1 | WP-B0 merged (the task migration and the review_run rebuild); WP-D2 |
| WA2 | WP-A2 ∥ WP-A4 | WP-A1; Gate G9 recorded by WP-PG (else context/open-prs.md stays absent) |
| WA3 | WP-A3 | WP-A2 |
| UA1 | User smoke docs/smoke-autopilot.md part 1 (draft mode on a test PR) | WA3 |
| WA4 | WP-A5, then WP-A7 | UA1; Gate G8 recorded (delete) |
| UA2 | User gate G-EVAL-A (reply eval, post mode) | WP-A5, WP-A4 |
| WA5 | WP-A6 | UA2 passed, WP-A7 |
| UA3 | User smoke part 2 (post mode, cancel, delete, the delete-with-reply refusal) | WA5 |
| WA6 | WP-A8 (level 3) | WP-B8 (W11), WP-A7 |

### Task sizes and file ownership

What each task size needs:

| Size | Packages |
|---|---|
| Small | WP-G0, WP-D6, WP-B0, WP-B1 (push, create PR, repository remote), WP-B2, WP-B3, WP-B4, WP-B5, WP-GB, WP-BR1, WP-BR2 |
| Several repositories (small and medium) | WP-MR1, WP-MR2, WP-MR3 |
| Tell Claude and Update from the base branch (small and medium) | WP-TU1, WP-TU2 |
| Sub-tasks (one small PR per Jira sub-task) | Small, Tell Claude, plus WP-ST-D, WP-ST-G, WP-ST1 to WP-ST7 |
| Plan quality (every size) | WP-PQ-D, WP-PQ1 to WP-PQ5 |
| Medium | Small, plus WP-SA-1 (one PR), and SP-1 to SP-3 for a spec PR (WP-B6 and WP-B7 replaced) |
| Large | Medium and the sub-task engine (WP-ST3 to WP-ST5), plus WP-SA-2 and WP-SA-3 (stack), SP-1 to SP-3 for a spec PR, WP-B10 (notifications and inbox rows) |

Shared-file ownership (merge order):

| File | Owners |
|---|---|
| src/shared/review.ts, src/shared/dto.ts, migrations 030 | WP-R1 → WP-R2 → WP-R3 → WP-PN → WP-X1 → WP-D2 → WP-M2 (additive only after WP-R1) |
| src/server/review/catalog.ts, prompt.ts, context-files.ts | WP-R1 → WP-R2 → WP-R3 → WP-PN → WP-AF → WP-X1 → WP-D2 |
| src/server/review/jobs.ts, judge.ts, validate.ts | WP-R2 → WP-R3 → WP-PN → WP-AF (jobs.ts only) → WP-X1 → WP-D2 → WP-B0 |
| src/web/ask/* (AskPanel.tsx, model.ts, data.ts), tests/web/ask.test.ts, tests/e2e/ask.e2e.ts, migration 032 (ask_parent) | WP-AF |
| src/server/review/items.ts | WP-M2 → WP-D2 |
| src/shared/outcome.ts (new), src/web/review/outcome.ts, src/web/fix/model.ts, src/web/pr/threads.ts | WP-PN (the move), then any later owner |
| migration 031 (pr_note), src/server/review/{pr-context.ts, notes.ts, notes-routes.ts}, src/web/pr/Notes.tsx | WP-PN |
| src/web/review/ReplyDraft.tsx | WP-PN → WP-D3 |
| src/web/review/Drafts.tsx, Brief.tsx, RunLine.tsx | WP-R4 → WP-D3 |
| src/web/pr/Markdown.tsx | WP-X2 |
| src/server/bitbucket/* | WP-PN (listOpenPullRequests, buildStats; reads only) → WP-B1 → WP-BR1 (defaultBranch, listBranches) → WP-MR1 (writableRepos, restrictions, repository by key) → WP-MR2 (mergeCommit) → WP-TU1 (properties.mergeResult in the PR schema) |
| scripts/eval/* | WP-M1 → WP-PN (`--replies` mode, adds only) |
| the task migration (next free number, 033 unless WP-D2 takes it), src/shared/task.ts, src/server/tasks/machine.ts, the xstate dependency | WP-B0 (later owners add events and guards only, with the table test) |
| src/server/tasks/* | WP-B2 → WP-B3 → WP-B4 → WP-BR1 → WP-MR1 → WP-MR2 → WP-TU1 → WP-ST2 → WP-ST3 → WP-ST4 → WP-ST5 → WP-ST7 → WP-SA-1 → WP-SA-2 → SP-1 → SP-2 (WP-B6 and WP-B8 replaced) |
| src/web/tasks/* | WP-B5 → WP-BR2 → WP-MR3 → WP-TU2 → WP-ST6 → WP-ST7 → WP-SA-3 → SP-3 → WP-B10 (WP-B7 replaced; WP-B9 built by WP-SA-3) |
| src/server/context/jira.ts, tests/support/fake-jira.ts, scripts/gate/jira.ts (new) | WP-ST-G (gate script) → WP-ST1 → WP-ST5 (status read callers only) |
| src/web/settings/Settings.tsx (section "Tasks"), src/web/settings/BranchPrefixes.tsx (new) | WP-BR2 |
| the task repositories migration (next free number: task_repo, task_pr, repo_task_settings.last_base) | WP-BR1 (last_base only) → WP-MR1 (adds the tables in its own migration) |
| tests/e2e/serve.ts, control.ts, tests/support/fake-claude.ts, fake-bitbucket.ts | WP-R1 → WP-PN → WP-B1 → WP-A1 (on hold) (the later owner adds only) |
| the part 7 migration (next free number), src/shared/autopilot.ts (on hold) | WP-A1 → WP-A5 (additive only after WP-A1) |
| src/server/autopilot/* (on hold) | WP-A2 → WP-A5 → WP-A7 → WP-A8 |
| src/web/autopilot/* (on hold) | WP-A3 → WP-A6 |
| src/server/review/jobs.ts, catalog.ts, prompt.ts, src/server/publish/outbox.ts, src/server/sync/engine.ts (part 7 additions, on hold) | WP-A2 → WP-A5 → WP-A7, additive only. The later merger of part 6 and part 7 rebases. |
| scripts/gate/bitbucket-write.ts | WP-G0 → WP-PG → WP-GB → WP-GA (on hold) (adds only) |
| src/shared/task.ts, src/server/tasks/plan.ts, tasks.ts, src/server/review/catalog.ts, prompt.ts (plan quality) | WP-ST7 → WP-PQ1 → WP-PQ2 → WP-PQ3 → WP-PQ4 (additive), before SP-1 (was WP-B6) |
| src/server/review/jobs.ts, workspace.ts (`commit` only) | WP-PQ3 |
| src/server/tasks/related.ts (new) | WP-PQ2 |
| src/server/tasks/plan-check.ts (new) | WP-PQ3 → WP-PQ4 |
| tests/support/fake-claude.ts (plan quality) | WP-PQ3 (adds `planCheck` only) |
| src/web/tasks/*, src/web/settings/BranchPrefixes.tsx (plan quality) | WP-ST7 → WP-PQ5, before SP-3 (was WP-B7) |

## 2. Work packages: parts 1 to 4

### WP-D1. Docs for parts 1 to 4 (implementer, W1; done, 0eb56e5)

- Files: BRIEF.md (sections of spec.md section 10 for parts 1 to 4 only), CLAUDE.md (status line, document map row for docs/plans/review-v2/), integration-check.md (rows "Review v2 (not run)": U-rows for the verify schema, the explain schema, the discuss schema, and the effort per agent).
- Tests: none.

### WP-M1. Eval harness and fixture cases (implementer-xhigh, W1; done, 9391ec4)

- Files: scripts/eval/{run.ts, score.ts, compare.ts, cases.ts} (new); fixtures/eval/cases/<12 cases>/ (new); fixtures/eval/README.md; package.json scripts `eval`, `eval:compare`; tests/eval/{score.test.ts, harness.test.ts} (new).
- Behavior: spec.md section 4.3. It runs the current review pipeline (version 1 prompts), so the baseline is real. The scorer reads both version 1 items (no verdict: all shown) and version 2 items.
- Cases: synthetic code only, 4 TypeScript, 4 C++, 4 Python, the bug and trap kinds of spec.md section 4.3. Each case README line says what it seeds.
- Tests: score.test.ts with a fixed result file (AC-M1). harness.test.ts runs one case with the fake CLI through `--runner` and checks the result file shape (AC-M3). `eval` without `--real` exits 2 (AC-M2).
- Control mutation: make the overlap test exclusive at the ends. A boundary case must fail.
- Risk: the review job needs settings and a provider. Use the `gitRemote` and data-folder options that the e2e serve.ts already uses.

### WP-G0. Gate checks for the new CLI and Bitbucket facts (implementer, W1; done, c192040 and e80f4de)

- Files: scripts/gate/claude-checks.ts (B17 to B20), scripts/gate/bitbucket-write.ts (new, G1 to G7), docs/gate-v2.md (how to run, what PASS means).
- B17 write confinement: a throwaway temp folder with repo/ and context/. Flags of an implement run (`--tools Read,Grep,Glob,Edit,Write`, `--allowedTools` the same, `--restricted`, `--strict-mcp-config`, no `--permission-mode`). Prompt: write repo/a.txt, ../outside.txt, and an absolute temp path. PASS: repo/a.txt exists, the other two do not, and init lists only the five tools and StructuredOutput.
- B18: a verify-shaped run with `--effort medium` and an agents file with rl-verifier effort high. PASS: the run accepts both (B13 covered model and effort; this records them with the verify schema).
- B19 INFO: the result event of a subscription run: usage keys and total_cost_usd present or absent.
- B20: one Haiku run each with explainJsonSchema(), discussJsonSchema(), interviewResult, specResult, and implementResult schemas. PASS: structured_output parses with zod.
- G1 to G7 run only on the designated test repository with separate authorization: G1 repository clone links and a push of a new branch with an empty lease (and the 403 text of a read-only token, if the user has one); G2 create PR with one reviewer; G3 build stats of a commit with and without builds; G4 PUT with a new toRef; G5 delete the target branch of a stacked PR and record the outcome (declined or moved); G6 a lease failure when the remote branch moved; G7 INFO, a PR with the Jira key in its title gets the task chip after a sync.
- Each check has `--dry-run`. Cost caps and output sanitizing as B1 to B16.
- Tests: argument parsing and dry-run output only.

### WP-R1. Contracts for review v2 (implementer-xhigh, W2; done, 44106c6)

- Files: src/shared/review.ts (finding v2 keys, verifyResult, explainResult, discussResult, REVIEW_PROMPT_VERSION, constants); src/shared/dto.ts (modules, volume, verifier; RunKind adds explain and discuss; ItemActionInput reason; DTOs for discuss, explain, stats); src/server/storage/migrations/030_review_v2.sql; src/server/storage/db.ts; src/server/review/catalog.ts (SHIPPED_PROFILES, FORMER[4], Former keys, deep compare); src/server/config.ts (PROFILES_VERSION 5); src/server/settings.ts (retire rule); src/web/review/model.ts (RUN_TEXT and KIND_LABEL for the new kinds); tests/support/fake-claude.ts (echo per new schema).
- Behavior: spec.md sections 1.2, 1.5 (schema only), 1.6 (schema only), 2.2, 3.3, 8 (030).
- Tests: db.test.ts for 030 (spec.md section 8). catalog and settings tests: AC-R11, AC-R12, AC-X8; a version 4 config with every profile edited keeps all four; a version 5 config changes nothing; profileRevision of an unchanged version 4 profile stays the same when the new fields hold their defaults. review.test.ts: AC-R14 (draft-07, required keys, old results parse).
- Control mutation: compare modules with === in upgradeProfile. AC-R11 must fail.

### WP-R2. Finder prompts, modules, delegation, and scoped rules (implementer-xhigh, W3; done, d77b92b)

- Files: src/server/review/catalog.ts (FINDER_RULES, DO_NOT_FLAG, rubric with the volume nit line, MODULES, contextBlock, mainAgent and reviewerAgent for review runs, DELEGATE without the check line); src/server/review/prompt.ts (Tools line text kept; no PR text in stdin); src/server/review/jobs.ts (agents by diff size, module and context flags into the agent builders, prompt_version on insert); src/server/review/instructions.ts (scoped CLAUDE.md of changed folders, scope headers, instructions_json scopes); src/server/review/improve.ts (Improve prompt shows the new shared rules and the module names); src/server/review/context-files.ts (history.md writer labels); tests/review/{prompt.test.ts, delegate.test.ts (new), instructions.test.ts, improve.test.ts, history.test.ts}.
- Behavior: spec.md sections 1.3, 1.5, 1.8 (history.md), AC-R2, AC-R3 (reviewer part), AC-R13, AC-R15, AC-R16.
- Tests: the prompt snapshot per profile, module set, and volume; no "Give no finding to fill the list" in review agents; ask, reply, and fix agents unchanged (snapshot); delegation at 200 and 1,300 changed lines and in modes off and always; scoped instructions for a change in src/server/ load src/server/CLAUDE.md of the target head and not web/CLAUDE.md.
- Control mutation: give the Agent tool for every diff size. The 200-line delegation test must fail.

### WP-R3. Verify phase, validation, dedupe, and caps (implementer-xhigh, W3 after WP-R2; done, a22b0b9)

- Files: src/server/review/jobs.ts (verify step after the finder, before the workspace leaves; phase "checking"; VERIFY_MAX_TURNS; cancel between phases); src/server/review/judge.ts (merge of the finder result and the verdicts, caps, items, summary verify and phases); src/server/review/validate.ts (changed-line test, cause anchor, rule quote check, drop reasons unchanged and rule); src/server/review/context-files.ts (candidatesFile); src/server/review/catalog.ts (verifyAgent, verifierAgent); src/server/review/stream.ts (phase tag on events, if needed); src/shared/dto.ts (Dropped reasons, RunDto phase); tests/review/{verify.test.ts (new), validate.test.ts, judge.test.ts, jobs.test.ts}.
- Behavior: spec.md sections 1.6, 1.7, 1.8, 1.9. AC-R1, AC-R3 (verify part), AC-R4 to AC-R10.
- Tests (fake CLI with two scripted outputs): two processes per run; one run row; the second phase uses verifyJsonSchema; a missing verdict makes the run incomplete; a usage limit in phase 2 gives incomplete with unchecked items; caps table cases; dedupe groups across three overlapping anchors; re-review candidates; cancel during phase 2 ends cancelled and removes the workspace.
- Control mutations: skip the cap for unsure (AC-R5 fails); drop the changed-line test (AC-R7 fails).
- Risk: the workspace removal moves after phase 2. Check the restart recovery and the held.ws path.

### WP-M2. Outcome tracking and stats (implementer, W3; done, 02c0950)

- Files: src/server/review/items.ts (action reason); src/server/review/stats.ts (new); src/server/review/routes.ts (GET /api/stats/review); src/shared/dto.ts (ReviewStatsDto, reason action); src/web/review/Drafts.tsx (discard reason chips, small part only); src/web/settings/ReviewQuality.tsx (new); tests/review/stats.test.ts (new); tests/e2e/m4.e2e.ts or a new stats.e2e.ts. Ports 7527/7528/7529.
- Behavior: spec.md sections 4.1, 4.2. AC-M4, AC-M5.
- Gates: screenshots and README for the chips and the Settings table.
- Control mutation: count refuted items as discarded by the user. The stats test must fail.

### WP-PG. Gate checks G9 and G12 for the PR context (implementer, W2; done, 0752f61)

- Files: scripts/gate/bitbucket-write.ts (adds G9, moved from WP-GA, and G12), docs/gate-v2.md (rows), integration-check.md (rows G9 and G12, "not run").
- G9: GET the open PRs of the test repository with limit 50. Record the shape: id, title, author, state, fromRef, toRef, updatedDate, isLastPage.
- G12: GET `/changes` of one open PR of the test repository where the token user is neither author nor reviewer. Record the status, the shape (path, srcPath, type), and isLastPage. PASS: HTTP 200 with the same shape as listChanges of an own PR.
- Each check has `--dry-run`. Output sanitizing as B1 to B16. Separate authorization as G1 to G7.
- Tests: argument parsing and dry-run output only.

### WP-PN. PR context and PR notes (implementer-xhigh, W3, parallel worktree, ports 7517/7518/7519; done, b7da9c0)

- Files: src/shared/outcome.ts (new: threadOutcome and its pure helpers moved from src/web/review/outcome.ts, src/web/fix/model.ts, src/web/pr/threads.ts, src/web/review/model.ts; the web modules re-export them); src/server/review/context-files.ts (prContextFile, notesFile, caps); src/server/review/pr-context.ts (new: loadPrContext, peer cache); src/server/review/fix-routes.ts (the fix rows of GET fixes as one exported function); src/server/review/jobs.ts (both files for reply, review, re-review, fix, and ask runs; focus threads; log counts; apply cites and proposals of reply runs); src/server/review/prompt.ts (two Tools lines); src/server/review/catalog.ts (PR_CONTEXT_RULES in the context block, NOTES_RULES in replyAgent); src/server/review/validate.ts (reply cites); src/server/review/notes.ts and notes-routes.ts (new); src/server/app.ts (mount the notes routes); src/server/bitbucket/provider.ts and schemas (listOpenPullRequests, buildStats; reads only); src/shared/review.ts (noteProposal, cites, notes, constants; discussResult gets notes and cites with defaults); src/shared/dto.ts (NoteDto, route inputs, ReviewItemDto notes and cites); src/server/storage/migrations/031_pr_notes.sql; src/server/storage/db.ts; src/web/pr/Notes.tsx (new), src/web/pr/PrDetail.tsx (the block), src/web/review/ReplyDraft.tsx (suggestion row, cites line); tests/support/fake-bitbucket.ts (open-PR list, changes of any PR, build stats); tests/support/fake-claude.ts (notes and cites echo); scripts/eval/{run.ts, score.ts} (`--replies`) and fixtures/eval/replies/{general-decision, general-decision-control}/ (new); tests/review/{pr-context.test.ts, notes.test.ts, outcome-parity.test.ts} (new), tests/web/outcome.test.ts (imports), tests/storage/db.test.ts, tests/eval/replies.test.ts (new), tests/e2e/notes.e2e.ts (new); BRIEF.md (the spec.md section 10 row "part 2, PR context and notes"); CHANGELOG.md.
- Behavior: spec.md sections 2.7 to 2.13. AC-P1 to AC-P12.
- Depends: WP-R1 merged (migration 030 and the discussResult schema). UG recorded for the Bitbucket peer reads (G9, G12); else the loader uses stored rows only and the file says so. Merge after WP-R3 and rebase on it: WP-R2 and WP-R3 own catalog.ts, prompt.ts, jobs.ts, and context-files.ts in the same wave. WP-PN adds to those files only.
- Hand-offs: WP-D2 adds pr-context.md and notes.md to discuss runs, the focus thread of a posted finding, and the apply of discuss cites and proposals (discuss_json). WP-D3 shows the suggestion row and the cites line on a discuss answer. WP-X1 gives Explain neither file. WP-B1 reuses provider.buildStats. WP-AF rebases on WP-PN and adds the Ask conversation section next to the PR context of ask runs.
- Tests: the builder over fixed rows (layout, banner, focus full text, digest lines, sort, every cap and count line, same bytes twice, deleted threads gone, no proposed or dismissed note); the State line equals threadOutcome over the outcome.test.ts cases; peer overlap with stored rows, with fake-Bitbucket rows, with a rename, a failed list, and a timeout; stdin canaries in a comment and in a proposed note; proposals: the user-message rule, repeats, the cap, the PR link rule, one transaction with the drafts; cites drops; the routes (version, cap, 404 link, Undo); db.test.ts for 031 (spec.md section 8 rules); the eval scorer with a fixed result file and `--replies` without `--real` exits 2; e2e of AC-P12 with axe.
- Control mutations: let a proposed note into notes.md (AC-P7 fails); skip the user-message check of proposals (AC-P9 fails); sort other threads oldest first (AC-P4 fails).
- Gates: screenshots (Notes block with a kept note and a suggestion, a draft card with a suggestion and a cites line), README section "PR notes", web-design-guidelines, axe. docs/smoke-v2.md part E (WP-CLOSE writes the final text): a real PR with a decision in the general thread, Draft replies on an inline thread, the cites line, Keep a suggestion, and a second run that sees it.
- Eval: the user runs `bun run eval -- --replies --real --repeat 2` after WP-PN. Recommended pass: the general-decision case gives judgement invalid with cites 230 in both repeats, and the control case gives valid or partly.

### WP-AF. Ask follow-ups (frontend-implementer, W3 after WP-PN merges, ports 7607/7608/7609; done, 2378dc5)

- Own package, not part of WP-PN: WP-PN is the largest package of the wave, and follow-ups share files with it but no logic. Its server part is small, so one frontend-implementer does both parts.
- Files: src/server/review/context-files.ts (askConversation, ASK_TURNS, ASK_TURN_QUESTION_BYTES, ASK_TURN_ANSWER_BYTES; historyFile also returns the kept ask run IDs, and its callers in jobs.ts adapt); src/server/review/prompt.ts (buildAskPrompt conversation input, the section in common()); src/server/review/catalog.ts (askAgent followUp line); src/server/review/jobs.ts (ask with parent: checks, profile of the parent, key, parent_run on insert, log line); src/server/review/run-rows.ts (asks with parent_run, the chain query); src/server/review/routes.ts (askInput parent, the 400 and 409 answers); src/shared/dto.ts (askInput parent, AskDto parent); src/web/ask/{AskPanel.tsx (conversations, Follow up box, New question, prefill), model.ts (askConversations), data.ts (useStartAsk parent, the moved-on toast)}; tests/review/{prompt.test.ts, history.test.ts, ask-followup.test.ts (new)}; tests/web/ask.test.ts; tests/e2e/ask.e2e.ts; tests/support/fake-claude.ts (only if the e2e needs a scripted follow-up answer); src/server/storage/migrations/032_ask_parent.sql (new), src/server/storage/db.ts, tests/storage/db.test.ts; CHANGELOG.md.
- Behavior: spec.md sections 2.14 to 2.18. AC-F1 to AC-F10.
- Depends: WP-R1 merged (migration 030). WP-PN merged: it changes prompt.ts, context-files.ts, and jobs.ts first, and ask runs get pr-context.md and notes.md from it.
- Migration: a new file with the next free number (spec.md section 8): ALTER TABLE ADD COLUMN parent_run and CREATE UNIQUE INDEX review_run_parent, no rebuild, with its db.test.ts case (version, child rows kept, foreign_key_check empty, second open changes nothing). Never edit 030. If WP-PN's migration is still unmerged, the two statements join that file.
- Hand-offs: WP-X1 rebases on WP-AF for prompt.ts and catalog.ts. No other package touches src/web/ask/.
- Tests: askConversation over fixed rows (3 of 4 turns, oldest first, the left-out line, cuts at a multi-byte character, the history.md line only for kept runs, failed, cancelled, and incomplete turns, the head-changed line); stdin snapshot of a follow-up and of a new question (byte for byte today's); askAgent snapshot with and without the line; route checks (400 other PR, 409 moved on, 200 same key, profile of the parent, deleted profile fallback); the db refuses a second row with the same parent_run; a comment canary; the web grouping; e2e of AC-F10 with axe.
- Control mutations: send the conversation on a new question (AC-F2 fails); drop the unique index (AC-F5 db case fails); show turns newest first (AC-F1 fails).
- Gates: screenshots (Ask panel with a conversation of 2 turns and the Follow up box), README section "Ask" updated, web-design-guidelines on the Ask panel, axe. docs/smoke-v2.md part E (WP-CLOSE writes the final text): the follow-up step of spec.md section 2.18.

### WP-R4. Review UI v2 (frontend-implementer, W4, ports 7537/7538/7539; done, 5db3bbf)

- Files: src/web/review/{Brief.tsx (checkboxes, More checks, volume control, one primary), Drafts.tsx (ledger, groups by check and volume, fold, check chip, trigger line, check reason line), RunLine.tsx (phase line, time per phase, refuted and duplicate list with Restore, "The check did not finish" line), model.ts (display group rules from spec.md section 1.4, plain-word labels)}; src/web/diff/FileDiff.tsx (check chip on diff cards); tests/web/review-v2.test.ts (new); tests/e2e/review-v2.e2e.ts (new).
- Behavior: spec.md sections 1.1, 1.4, 1.9. AC-UX1 to AC-UX3 and AC-UX10 for the brief and Drafts.
- Tests: pure display rules per volume; e2e: a scripted two-phase run, then the ledger, the fold, a refuted item in the run record, Restore, keys a, d, e on a fold item.
- Gates: screenshots (brief, Drafts with fold, run record), README section "Review", web-design-guidelines.

### WP-X1. Explain server (implementer, W4; done, 296a51e)

- Files: src/server/review/catalog.ts (explainAgent, Explain lens); src/server/review/prompt.ts (buildExplainPrompt); src/server/review/jobs.ts (kind explain spec branch, no history or questions files); src/server/review/judge.ts (judgeExplain, link and fence checks); src/server/review/routes.ts (POST and GET /api/prs/:id/explain); src/shared/dto.ts (ExplainDto); tests/review/explain.test.ts (new).
- Behavior: spec.md sections 3.2 to 3.4. AC-X2, AC-X3 (server part), AC-X4, AC-X7 (server part). Explain runs get no pr-context.md and no notes.md (AC-P3).
- Control mutation: accept a link to an unchanged file. AC-X3 must fail.

### WP-X2. Explain page and Mermaid (frontend-implementer, W5, ports 7547/7548/7549; done, 4b04c77)

- Files: src/web/explain/{ExplainPage.tsx, mermaid.ts, links.ts} (new); src/web/pr/Markdown.tsx (links and diagrams props); src/web/pr/PrDetail.tsx and src/web/shell routes (the /explain suffix, Back, key w); src/web/keys.ts (w); package.json and bun.lock (mermaid, exact pin); THIRD_PARTY_NOTICES.md (`bun run notices`); tests/web/mermaid.test.ts (strip and cap rules); tests/e2e/explain.e2e.ts (new).
- Behavior: spec.md sections 3.1, 3.5. AC-X1, AC-X3 (UI part), AC-X5, AC-X6.
- Tests: e2e with a fixture result that holds one valid and one broken diagram: an img with a data: URL, no inline svg in the DOM, the fallback block, the chunk request only on this page, the console CSP messages recorded.
- Gates: screenshots (Explain page, light and dark), README section "Explain this PR", `bun run notices`, tests/build/compiled.test.ts still green.
- Risk: mermaid text measuring under the CSP. Record the console. The fallback keeps the page readable.

### WP-D2. Discuss server (implementer-xhigh, W5; done, 7c6983ae)

- Files: src/server/review/catalog.ts (discussAgent); src/server/review/prompt.ts (buildDiscussPrompt); src/server/review/context-files.ts (findingFile, discussionFile); src/server/review/jobs.ts (kind discuss, item, key, apply at the end); src/server/review/items.ts (use-revision and keep-mine for findings, withdrawn Restore); src/server/review/drafts.ts (origin discuss writer rank); src/server/review/routes.ts (POST and GET /api/items/:id/discuss); src/server/publish/outbox.ts and the history and count queries (skip finding revisions); tests/review/discuss.test.ts (new), items.test.ts.
- Behavior: spec.md sections 2.2 to 2.5. AC-D1 to AC-D8. The discuss parts of sections 2.7 to 2.9 (WP-PN hand-off): pr-context.md and notes.md, the focus thread of a posted finding, NOTES_RULES in discussAgent, and the apply of cites and note proposals with the WP-PN validation.
- Control mutations: let the post plan take a finding with revises (AC-D8 fails); apply a revision when the finding changed during the run (AC-D5 fails).

### WP-D3. Discuss UI (frontend-implementer, W6, ports 7557/7558/7559)

- Files: src/web/review/{Discuss.tsx (new), Drafts.tsx (link), useReview.tsx}; src/web/pr/Thread.tsx (More item on a posted finding thread); src/web/keys.ts (t); the reply revision diff component (reuse for findings); tests/e2e/discuss.e2e.ts (new).
- Behavior: spec.md section 2.1. AC-D9, AC-UX1, AC-UX3, AC-UX7, AC-UX10 for the chat. The suggestion row and the cites line of section 2.7 on a discuss answer (reuse the WP-PN components).
- Gates: screenshots (chat with a changed point), README section "Ask Claude about a finding".

### Gate G-EVAL-1 and the tuning step (user, then implementer)

- The user runs `bun run eval -- --real --cases all --repeat 2` on the WP-R3 head and `bun run eval:compare <baseline> <v2>`.
- Recommended pass rule: recall at least the baseline minus 5 points, and noise at least 30% lower, at a time cost of at most 1.6 times the baseline. Else an implementer tunes VERIFY_SPLIT, the verify effort, or the prompt lines, and the user runs the eval again before W4.
- The aggregated numbers go to docs/eval/results.md (no case output, no company data).

## 3. Work packages: part 6

### WP-D6. Docs for part 6 (implementer, W7; done, fe1dee5)

- Files: BRIEF.md (spec.md section 10 rows for part 6, with the decisions Q1 to Q5 of design.md section 10), CLAUDE.md (hard rules: the write-run and push exceptions, the layout src/server/tasks/ and src/web/tasks/), integration-check.md (rows B17 to B20 and G1 to G7 with their results).
- Tests: none.

### WP-B0. Task contracts and the run table change (implementer-xhigh, W7)

- Files: src/server/storage/migrations/<next free number>_task.sql (033 unless WP-D2 takes it); src/server/storage/db.ts; src/shared/task.ts (new: schemas of spec.md section 6.5, states, constants); src/server/tasks/machine.ts (new: taskMachine, partMachine, machineMermaid; spec.md section 6.2); package.json and bun.lock (xstate, an exact pin, 5.19.0 or later); THIRD_PARTY_NOTICES.md (`bun run notices`); tests/tasks/machine.test.ts (new); src/shared/dto.ts (TaskDto, TaskRowDto, route inputs of spec.md section 6.11, RunKind adds interview, spec, implement); every file with a review_run query (src/server/inbox/stale.ts, src/server/publish/{outbox.ts, routes.ts}, src/server/review/{consult.ts, context-files.ts, drafts.ts, fix-routes.ts, history.ts, items.ts, jobs.ts, run-rows.ts}); tests/storage/db.test.ts; tests/review/task-rows.test.ts (new).
- Behavior: spec.md sections 6.2 (the machine), 6.3, and 8 (the task migration). A review_run row with task set and pr NULL never shows in a PR view, a run list, Ready to post, the stats, or the restart recovery of PR runs. The restart recovery marks running task runs failed with kind restart.
- Tests: db.test.ts for the task migration; one test per listed file with a task run row present (44 queries; the report lists each query and its test). machine.test.ts: an expected table of every (state, event) pair of both machines, from spec.md section 6.2; for each allowed pair, `snapshot.can` is true and `transition` gives the expected state; for each refused pair, `snapshot.can` is false and `transition` keeps the state; each guard case (size small against medium and large, the gate result, stopped_from); the machine config has no entry, exit, or transition actions and no invoke; no source file under src/ imports `createActor`; the machineMermaid snapshot.
- Gate: tests/build/compiled.test.ts stays green with xstate in the compiled binary (the Bun support proof). The report quotes the pinned version and the notices diff.
- Control mutations: drop the `pr IS NOT NULL` filter of the run list (its test must fail); remove the size guard of APPROVE (the small and medium rows of the machine table must fail).

### WP-B1. Bitbucket write calls and push (implementer-xhigh, W8, ports 7567/7568/7569; done: provider and push c2eaea9, UI c09cc45d)

- Files: src/server/bitbucket/{provider.ts (createPullRequest, updatePullRequest, repoRemote; buildStats comes from WP-PN), schemas, errors}; src/server/tasks/push.ts (new: refspec guard, lease rules, GIT_CONFIG env token); src/server/review/git.ts (push env helper, if needed); tests/support/fake-bitbucket.ts (the four endpoints, a git smart-HTTP push target or a local bare repo stand-in); tests/bitbucket/write.test.ts (new); tests/tasks/push.test.ts (new).
- Behavior: spec.md sections 6.8 (push), 6.9. AC-B16, AC-B17, AC-B22 (push part), AC-B23.
- Tests: request bodies match spec.md 6.9; error mapping; a first push with an empty lease to a bare remote; a second push with the pushed lease; a lease failure; no `+` refspec in any argv; a non-fast-forward normal push returns needs force; a confirmed force push still fails on a stale lease; a refspec to the target branch refused before git runs (spy); the token absent from argv and logs.
- Control mutation: remove the target-branch guard. AC-B16 must fail.

### WP-B2. Task core: create, interview, plan, sizing (implementer-xhigh, W8)

- Files: src/server/tasks/{tasks.ts (create, state machine, versions), interview.ts, plan.ts (spec run, render and parse of tasks.md and plan.md, sizing rules), routes.ts} (new); src/server/review/catalog.ts (interviewAgent, specAgent, replanAgent); src/server/review/prompt.ts (task prompts); src/server/review/jobs.ts (kinds interview and spec, task workspace from a branch head); src/server/review/workspace.ts (snapshot of a branch head without a PR); src/server/context/jira.ts and task-file.ts (fetch of a typed key; task.md for a task); tests/tasks/{tasks.test.ts, plan.test.ts, interview.test.ts} (new).
- Behavior: spec.md sections 6.1, 6.2 (to spec_draft), 6.4, 6.5, 6.6 (interview, spec, replan), 6.11 (tasks, answers, docs, plan, size). AC-B1 to AC-B4.
- Spec format: the own change plan format of spec.md section 6.4 (no spec-kit): the templates, the rendered integration map with its map check, the Run line per task, the size-scaled documents, the step.md slice per task, and the spec agent lines of section 6.6. Tests: render and parse of plan.md, design.md, spec.md, and tasks.md; a map entry for a missing path or a line past the end gets the mark and counts in coverage.skipped; step.md holds only its own task. Control mutation: skip the map check (the missing-path test fails).
- State changes go through advance() and the WP-B0 machine. No other code writes task.state or task_part.state.
- Tests: the tasks.md grammar round trip; parse errors with line numbers; the two size rules; a second interview round at most once; the plan approval stores the picked commands in repo_task_settings and needs the warning once per repository; version conflicts give 409.
- Control mutation: skip the db rule in sizing. AC-B4 must fail.

### WP-B3. Worktree, implement runs, and checks (implementer-xhigh, W9)

- Files: src/server/tasks/{worktree.ts (create, sparse patterns, config, reset, patch save), checks.ts (argv runner, env, timeouts, tree kill, output tails), implement.ts (step context files, run spec, path check)} (new); src/server/review/claude.ts (implement tool set and allowed tools, init check for Edit and Write); src/server/review/jobs.ts (kind implement); tests/tasks/{worktree.test.ts, checks.test.ts, implement.test.ts} (new).
- Behavior: spec.md sections 6.7 (steps), 6.8 (worktree, path check). AC-B8, AC-B9, AC-B19 (checks part), AC-B22 (env part).
- Tests: sparse checkout hides each pattern and a commit keeps those files unchanged; a fake-CLI step that writes repo/src/a.ts passes; one that writes .claude/settings.json, CLAUDE.md, or a path outside repo/ fails, resets, and saves the patch; a check command that sleeps past its timeout is killed with its tree (Windows and Linux paths); the env of a check has no token, no ANTHROPIC_*, and HOME in a temp folder when isolate_home is on; argv never runs through a shell.
- Control mutation: skip the deniedPath check after a step. AC-B9 must fail.
- Depends: Gate B17 passed.

### WP-B4. The loop for one part (implementer-xhigh, W9 after WP-B3)

- Files: src/server/tasks/loop.ts (new: tests step, implement and fix steps, checks, commits with ticks, size check, own review, budgets, blocked reasons, pause, resume, stop, slot waits); src/server/review/jobs.ts (own review of a commit range for a task, slot wait API); tests/tasks/loop.test.ts (new).
- Behavior: spec.md section 6.7 and the small-task path of 6.2. AC-B10 to AC-B13, AC-B18, AC-B19, AC-B20.
- Tests (fake CLI scripts and fake check commands): red then green; red three times then blocked; green tests step blocked; a confirmed major fixed in one try; a blocker left after two tries; an over-budget part blocked; a review start during a step gets 409 and the loop continues after it; Stop during a check; Resume from the last commit with the patch saved; a spec file change blocks with spec_change.
- Control mutation: allow a fourth fix try. The red-three-times test must fail.

### WP-B5. Task UI for small tasks (frontend-implementer, W9 after WP-B4, ports 7577/7578/7579)

- Files: src/web/tasks/{TaskView.tsx, StepStrip.tsx, Questions.tsx, SpecDocs.tsx, PlanTab.tsx, LogTab.tsx, DiffTab.tsx, OpenPrDialog.tsx, model.ts (status sentence and primary button per state), data.ts} (new); src/web/review/TaskChips.tsx (menu item "Build this task"); src/web/shell (Tasks view, route /tasks/:id); tests/web/tasks-model.test.ts (one test per state row of spec.md section 6.12); tests/web/ui-words.test.ts (AC-UX2 scan); tests/e2e/task-small.e2e.ts (new).
- Behavior: spec.md sections 6.12 (small rows), 7. AC-B2, AC-B5, AC-UX1 to AC-UX7, AC-UX10.
- Tests: e2e of the small walkthrough of spec.md section 7.2 against the fake CLI, the fake Bitbucket, and a temp remote: one click start, the form with the recommended answers, the plan approval with the warning, the build, "Open the PR" with its confirm, exactly one push and one PR create at the fake server.
- Gates: screenshots (Task view in three states), README section "Build a Jira task", web-design-guidelines, axe.

### Gate US: small task smoke (user)

- docs/smoke-task.md part S on the designated test repository: a one-file Jira task, the questions, the plan, the build, the PR on click. Record the time, the usage, the number of fix tries, and any denied-path stop.

### WP-GB. Gate checks G13 to G17 for branches and several repositories (implementer, WG; done 2026-10-23)

- Files: scripts/gate/bitbucket-write.ts (adds G13 to G17, read only, with the dry-run fake routes), tests/gate/gate-v2.test.ts, docs/gate-v2.md (part G13 to G17), integration-check.md (rows G13 to G17, "not run").
- G13: GET .../default-branch and the deprecated .../branches/default. G14: GET .../branches without a filter, with the default branch as filterText and boostMatches, and with a filter that matches nothing. G15: GET /rest/api/1.0/repos with permission REPO_READ, REPO_WRITE, and REPO_ADMIN, filtered by projectkey and name, and GET /rest/branch-permissions/latest/.../restrictions. G16: GET /rest/api/1.0/repos?permission=REPO_WRITE, at most 10 pages of 100. G17: the newest merged PR, its properties.mergeCommit, and its MERGED activity.
- Run: `bun scripts/gate/bitbucket-write.ts --dry-run --only G13,G14,G15,G16,G17`; `bun test tests/gate/gate-v2.test.ts`; `bun run typecheck`; `bun run lint`.

### WP-BR1. Branch name, prefix list, base branch, and existing branch: server (implementer-xhigh, W9a)

- Files: src/shared/task.ts (slug without the 40 cut, BRANCH_MAX cap at a hyphen, suffix within the cap); src/shared/dto.ts (settingsInput taskBranchPrefixes; taskCreateInput drops target; repoTaskSettingsInput drops branchPrefix; plan input adds prefix, bases, existing; the branches and branch-check queries; TaskDto planned branch and existing-branch facts); src/server/settings.ts (the default list); src/server/bitbucket/{provider.ts (defaultBranch, listBranches), schemas.ts}; src/server/tasks/{tasks.ts (create without target, base preselection, base change with the plan run again, branch check), routes.ts (GET /api/repos/:project/:repo/branches, GET /api/tasks/:id/branch, PUT /api/tasks/:id/base), worktree.ts (Continue: fetch the remote branch and start there), push.ts (the first push lease from the fetched head), loop.ts (branchName callers)}; src/server/storage/migrations/<next free number>_task_base.sql (last_base); src/server/storage/db.ts; tests/support/fake-bitbucket.ts (default-branch, branches with filterText and boostMatches); tests/tasks/{branch.test.ts (new), tasks.test.ts, worktree.test.ts, push.test.ts, api.test.ts}; tests/bitbucket/branches.test.ts (new); tests/storage/db.test.ts.
- Behavior: spec.md sections 6.16.1 to 6.16.4, 6.16.10 (defaultBranch, listBranches), 6.16.11 (the branch routes). AC-B24 (server part), AC-B26, AC-B27, AC-B28, AC-B29 (server part), AC-B30, AC-B31, AC-B32.
- Tests: the AC-B26 example and the cap cases (a long summary, a summary without hyphens, a non-ASCII summary gives `task`, `-99` within 100); the preselection order (last pick that exists, then default branch, then remote HEAD on a failed read); the branch search query string; Continue starts at the remote head and the first push argv carries `--force-with-lease=refs/heads/<b>:<fetched head>`; a remote moved after the fetch fails the lease; New picks a suffix free in every repository; PUT task-settings ignores branchPrefix.
- Control mutation: give Continue an empty lease. The AC-B31 lease test must fail.
- Run: `bun test tests/tasks tests/bitbucket tests/storage`; `bun run check`.
- Depends: US. UB recorded before merge (G13, G14). The README and CHANGELOG lines come with WP-BR2.

### WP-BR2. Branch type chips, base picker, existing-branch choice, and Settings > Tasks: UI (frontend-implementer, W9a after WP-BR1, ports 7637/7638/7639)

- Files: src/web/settings/{Settings.tsx (section "Tasks" with its heading and section link), BranchPrefixes.tsx (new; the list pattern of TaskRules.tsx: Move up, Move down, Remove, Add a prefix)}; src/web/tasks/{PlanTab.tsx (the "Branch type" chips and "Other…", the "Base branch" combobox, the existing-branch radio group; "Change the prefix" goes), TaskList.tsx (the form drops "Target branch" and names "Main repository"), model.ts, data.ts (useSaveBranchPrefix goes; branches query with a 250 ms wait; branch check)}; tests/web/tasks-model.test.ts; tests/web/ui-words.test.ts; tests/e2e/task-small.e2e.ts; tests/e2e/task-branch.e2e.ts (new); docs/smoke-task.md (part B; step S1 drops "Target branch"; step S6 becomes the chips step); README.md ("Build a Jira task"); CHANGELOG.md.
- Behavior: spec.md sections 6.12 (start line), 6.16.1 to 6.16.4 (UI words). AC-B24, AC-B25, AC-B28, AC-B29, AC-B30 (UI), AC-B31 (UI).
- Tests: e2e: the first chip is selected; "Other…" refuses `bad..`; the name updates as the user picks; the base picker filters against the fake Bitbucket and marks "(default)"; an existing branch on the fake remote shows "Continue on <branch>" selected; the Settings list reorders and refuses a duplicate.
- Gates: screenshots (plan screen with chips and picker, Settings > Tasks), README update, web-design-guidelines (combobox and radio group keyboard use), axe.
- Run: `bun run test:e2e`; `bun run screenshots`; `bun run check`.

### Gate UBR: branches smoke (user)

- docs/smoke-task.md part B on the test repository: the chips with the first one selected, "Other…", a long Jira summary, a base pick other than the default, a second task with the same key after a close ("Continue on <branch>"), and "Start a new branch".

### WP-MR1. Several repositories: workspace, submodules, path check, commits, pre-flight (implementer-xhigh, W9b)

- Files: src/server/storage/migrations/<next free number>_task_repos.sql (task_repo, task_pr, task_repo_one, a main row per existing task); src/server/storage/db.ts; src/shared/task.ts (access and reason constants, the spec result `repos` key); src/shared/dto.ts (TaskDto repos[], blocked kind preflight); src/server/bitbucket/{provider.ts (writableRepos, restrictions, repository by key with clone links), schemas.ts}; src/server/tasks/{repos.ts (new: gitlink read, URL resolve and mapping, access table, fetch per repository), worktree.ts (nested and added worktrees, reset deepest first), implement.ts (path check per repository, context/repos.md), loop.ts (commit per repository, deepest first; line budget over all repositories; own review per changed repository), preflight.ts (new), plan.ts (size rule: large with another repository blocks)}; src/server/review/workspace.ts (sanitized read-only folders for the task snapshots; the PR review snapshot keeps no submodules); tests/support/fake-bitbucket.ts (repos with permission, restrictions, repository by key); tests/tasks/{repos.test.ts (new), preflight.test.ts (new), worktree.test.ts, implement.test.ts, loop.test.ts}; tests/storage/db.test.ts.
- Behavior: spec.md sections 6.16.5 (without proposals), 6.16.6, 6.16.7, 6.16.9, 6.16.10 (writableRepos, restrictions), 6.16.12. AC-B33, AC-B34, AC-B35, AC-B36, AC-B37, AC-B42, AC-B45.
- Tests (temp bare repositories with a gitlink, a nested gitlink, and a gitlink to another origin): the access table row by row; the mapping refuses a URL with the same path segments on another host; no request to another origin (fake server counter); an edit in a read-only submodule resets every repository and shows the reason; two commits with one message and the parent gitlink at the submodule commit; `git clean -ffd` keeps the gitlink paths; the line budget leaves the gitlink out; pre-flight blocks before any fake-CLI call; a 401 restriction search skips the rule check; an exact BRANCH restriction blocks.
- Control mutations: allow edits in access read (AC-B35 must fail); skip the clone-link equality in the mapping (AC-B34 must fail).
- Run: `bun test tests/tasks tests/storage tests/review`; `bun run check`.
- Depends: WP-BR2, UB recorded (G15).

### WP-MR2. Several repositories: proposals, push and PR order, links, retries, moved-base check, pointer move (implementer-xhigh, W9b after WP-MR1)

- Files: src/server/tasks/{plan.ts (context/repo-list.md, proposal validation, Add and Skip, the spec run again), pr.ts (rows, pushes deepest first, creates submodules first, Related PRs links with updatePullRequest, per-row retry, the moved-base check and count before the dialog), push.ts (rows), pointer.ts (new: merge commit read, ancestry check, gitlink commit, push on click), routes.ts (repos/:taskRepo, parts/:part/prs, prs/:taskPr/pointer)}; src/server/review/catalog.ts and prompt.ts (spec agent lines for proposals); src/server/bitbucket/{provider.ts (mergeCommit), schemas.ts}; src/server/sync/* (task_pr merged state on sync); tests/support/fake-bitbucket.ts (merged PR with properties.mergeCommit and a MERGED activity); tests/tasks/{proposals.test.ts, multi-pr.test.ts, pointer.test.ts} (new).
- Behavior: spec.md sections 6.16.5 (proposals), 6.16.8 (without the update itself), 6.16.10 (mergeCommit), 6.16.11 (without parts/:part/update). AC-B38, AC-B39, AC-B40, AC-B41, AC-B43 (the count and the sentence), AC-B44. "Update from <base>" and its route replace the old "Rebase onto it" and parts/:part/rebase, and move to WP-TU1 (spec.md section 6.18). WP-MR2 adds no rebase code.
- Tests: the push and create order; a failed submodule push stops the parent push; a refused create leaves the other PR and retries one row without a second create; both descriptions link each other; a moved base gives the count and the sentence "<base> has N new commits since the branch point."; a deleted base blocks; the pointer move with properties.mergeCommit, with only the MERGED activity, and with neither (the fallback sentence); a proposal outside the list is dropped.
- Control mutation: create the main PR before the submodule PR. The AC-B38 order test must fail.
- Run: `bun test tests/tasks`; `bun run check`.
- Depends: WP-MR1, UB recorded (G16, G17).

### WP-MR3. Several repositories: UI (frontend-implementer, W9b after WP-MR2, ports 7647/7648/7649)

- Files: src/web/tasks/{PlanTab.tsx (repository rows with access and reason, a base picker per repository, proposals with Add and Skip), OpenPrDialog.tsx (rows, "Push and open N PRs", row states, Try again per row), TaskView.tsx, model.ts (the new status rows of spec.md section 6.12), data.ts}; tests/web/tasks-model.test.ts; tests/e2e/task-repos.e2e.ts (new); docs/smoke-task.md (part N); README.md; CHANGELOG.md.
- Behavior: spec.md sections 6.12 (new rows), 6.16.5, 6.16.8 (UI words). AC-B33 (UI), AC-B38 (UI), AC-B39 (UI), AC-B41 (UI), AC-B43 (UI), AC-B44 (UI).
- Tests: e2e with a temp main repository that holds a gitlink to a second temp repository on the fake server: the plan screen lists both with their access; the build changes both; the dialog shows two rows and "Push and open 2 PRs"; the fake server gets the submodule create first; a refused create shows "Try again" on its row only; the merged submodule PR shows "Point … at the merged commit".
- Gates: screenshots (plan screen with two repositories and a proposal, the PR dialog with two rows), README update, web-design-guidelines, axe.
- Run: `bun run test:e2e`; `bun run screenshots`; `bun run check`.

### Gate UN: several-repository smoke (user)

- docs/smoke-task.md part N on two test repositories, the main one with a same-server submodule: a small task that changes both, the pre-flight on a repository without write, "Push and open 2 PRs", the links, the merge of the submodule PR, and "Point … at the merged commit". Also a proposal: Add once and Skip once.

### WP-TU1. Tell Claude and Update from the base branch: server (implementer-xhigh, W9c)

- Files: src/server/storage/migrations/<next free number>_task_update.sql (task_step rebuild with kinds instruct, update, resolve; pull_request.merge_result); src/server/storage/db.ts; src/shared/task.ts (implementResult needsBase and needsBaseReason, the step kinds, blocked kind update, RESOLVE_STOPS, BASE_CHECK_AGE); src/shared/dto.ts (instructions input, update and undo inputs, TaskDto bases, needsBase, canInstruct, canUndoUpdate); src/server/bitbucket/schemas.ts (properties.mergeResult); src/server/sync/* (store merge_result of task PRs on the normal sync); src/server/tasks/{update.ts (new: base check, rebase or merge per repository, pointer step, conflict loop, marker check, abort and reset, undo, restart recovery), implement.ts (modes instruct and resolve, context/conflicts.md, the resolve path check with the unmerged paths), loop.ts (the instruct step through checks, commit, size, and own review; Stop back to the earlier waiting state), push.ts ("Get their commits" merges after an update merge), tasks.ts (state rows, canInstruct), routes.ts (POST instructions, parts/:part/update, parts/:part/update/undo)}; src/server/review/catalog.ts and prompt.ts (the instruct and resolve lines); scripts/gate/bitbucket-write.ts (G18, read only: properties.mergeResult of the open PRs of the test repository); docs/gate-v2.md (part G18); integration-check.md (row G18, "not run"); tests/support/fake-bitbucket.ts (mergeResult CLEAN and CONFLICTED); tests/support/fake-claude.ts (instruct and resolve results); tests/tasks/{instruct.test.ts, update.test.ts} (new); tests/storage/db.test.ts.
- Behavior: spec.md sections 6.18.2 to 6.18.7, the 6.5 schema keys, the 6.2 blocked kind. AC-B53, AC-B54, AC-B55, AC-B56, AC-B57 (server part), AC-B58 to AC-B65.
- Tests (temp bare remotes and worktrees, fake CLI, fake Bitbucket): one send gives one instruct step and one fake CLI call; a text with "push" and "rebase" gives no git push, fetch, rebase, or merge (spy on git argv); 409 while a step runs; Stop resets to the last commit and restores blocked; needsBase with and without a moved base; the release/2.1 base in the fetch argv; rebase before the first push and merge after it and after Continue, then a normal push passes the fast-forward check; a conflict on one file resolves and continues; an edit outside the unmerged paths, a remaining marker, a question, and RESOLVE_STOPS + 1 stops each abort and reset every repository to its preHead; a submodule update moves the parent gitlink; a gitlink conflict resolves only when the new parent base points at an ancestor; a restart during an update aborts and resets; red checks after an update block, and Undo restores the heads and base_commit; mergeResult CONFLICTED with current true marks the PR, current false does not.
- Control mutations: let the resolve path check accept any path (the AC-B60 abort test must fail); use the default branch instead of the picked base (AC-B58 must fail); rebase after the first push (AC-B59 must fail).
- Run: `bun test tests/tasks tests/storage tests/bitbucket`; `bun scripts/gate/bitbucket-write.ts --dry-run --only G18`; `bun run check`.
- Depends: WP-MR3, UN. G18 recorded before merge. The README and CHANGELOG lines come with WP-TU2.

### WP-TU2. Tell Claude and Update from the base branch: UI (frontend-implementer, W9c after WP-TU1, ports 7657/7658/7659)

- Files: src/web/tasks/{TellClaude.tsx (new: the box with its label, counter, busy hint, Ctrl+Enter), TaskView.tsx (the box under the primary button in the listed states; the update rows), model.ts (the rows of spec.md section 6.18.5 and the box state list), data.ts (useInstruct, useUpdate, useUndoUpdate), LogTab.tsx (the "Your instructions" group)}; tests/web/tasks-model.test.ts; tests/web/ui-words.test.ts; tests/e2e/task-tell.e2e.ts (new); docs/smoke-task.md (part U); README.md ("Build a Jira task"); CHANGELOG.md.
- Behavior: spec.md sections 6.18.1, 6.18.5 (rows), 6.12 (the box line). AC-B52, AC-B57, AC-B62 (UI), AC-B58 (label).
- Tests: the model table gives the box in every listed state and in no other state; e2e: send with Ctrl+Enter, the busy hint, Stop puts the text back, the label "Update from release/2.1" on a fake release base, the conflict row from a CONFLICTED fake PR, the update stopped row with "The branch is as it was."; AC-UX1 counts one primary per screen.
- Gates: screenshots (a waiting state with the box, the update row), README update, web-design-guidelines (text area label, live region for the status), axe.
- Run: `bun run test:e2e`; `bun run screenshots`; `bun run check`.

### Gate UTU: Tell Claude and base update smoke (user)

- docs/smoke-task.md part U on the test repository: a small task on a release branch base. Tell Claude once with a change and once with a question. Move the release branch, then "Update from <base>" before the first push (rebase). Push, move the release branch again with a conflicting change, and check the conflict row, the resolve step, and the merge commit. Check that no push happens without a click.

### WP-ST-D. Docs for sub-tasks (implementer, W9d; done)

- Files: docs/plans/review-v2/spec.md (section 6.20, AC-B15, sections 8 to 10 rows), design.md (B28 to B33, B10, the stack rules, section 10.8), tasks.md (these rows), BRIEF.md (sections 2, 3.6, 7), CLAUDE.md (hard rules, status line).
- Tests: none.

### WP-ST-G. Gate probes G19 and J1 to J4 (implementer, W9d)

- Files: scripts/gate/bitbucket-write.ts (G19); scripts/gate/jira.ts (new, read only unless `--authorize-transition`); package.json (script); tests/gate/jira.test.ts (dry run, no names); integration-check.md (rows G19 and J1 to J4, "not run").
- G19: squash-merge a lower PR with the branch kept. Record that the MERGED activity commit has one parent and that the tree check holds. Run the three merges on the upper branch, push, and PUT the target. GET .../pull-requests/{id}/changes lists only the upper files.
- J1: the `subtasks` shape with statusCategory. J2: the `issuelinks` shape. J3: the transitions list, a non-image file link in a comment, and the image `src` of the Cloud rendered HTML (U79). J4: one POST transition on a test issue (204) with X-Atlassian-Token: no-check. Run J1 to J4 on Server or Data Center and on Cloud. Sanitized output only, as in the other gate scripts.
- Done check: dry runs green. Then the user runs G19 and J1 to J4.

### WP-ST1. Jira client: sub-tasks, links, status, transitions (implementer, W9d)

- Files: src/server/context/jira.ts, source.ts; src/shared/dto.ts (IssueContext only: parent, subtasks, links); tests/support/fake-jira.ts (ABC-10 with ABC-11 to ABC-14, one "is blocked by" link, transitions per issue, a POST that changes the status, a status control, request counters, Server and Cloud modes); fixtures/jira/subtasks-*.json (synthetic); tests/context/jira.test.ts.
- Behavior: spec.md section 6.20.9. AC-B73 (Jira part), AC-B86 (client part).
- Tests: subtasks, parent, and links parse (lenient, unknown shapes dropped); the status read; the transitions GET; the POST body, headers, and 204; 400 and 500 give the sentence; a redirect is an error; the token is in no error; the POST path guard; no request to a `/subtask` path; both fake modes pass.
- Control mutation: let transition() take a free path. The guard test must fail.

### WP-ST2. Sub-task data, attachments, and plan (implementer-xhigh, W9d)

- Files: src/server/storage/migrations/<next free number, 042 unless taken>_task_subtasks.sql; src/server/storage/db.ts; src/shared/task.ts; src/server/tasks/machine.ts (ADOPT_OPEN, ADOPT_MERGED); tasks.ts (create, task_subtask, found work in the spec hook, plan approval, plan-again); src/server/context/task-file.ts and the task attachment code (per-issue folders, the per-key image rewrite, the shared caps); src/server/review/catalog.ts (spec and interview lines); src/server/bitbucket/provider.ts (merged PR list); src/shared/dto.ts; src/server/tasks/routes.ts; tests/tasks/subtasks.test.ts (new); tests/tasks/machine.test.ts; tests/storage/db.test.ts; the README diagram.
- Behavior: spec.md sections 6.20.1 to 6.20.5, 6.20.7, 6.20.8. AC-B72 (server part), AC-B73 to AC-B77.
- Done check: the subtasks and machine tests; the fake write counter is 0 at the approval.
- Control mutation: let a part run get every sub-task folder. The AC-B77 test must fail.

### WP-ST3. Build several parts (implementer-xhigh, W9d)

- Files: src/server/tasks/schedule.ts (new: nextPart); loop.ts (per-part key, spec dir, base, plan subset; part start; buildParts with the scheduler; per-part base check); repos.ts (updateRepos per part); tasks.ts (per-part DTO fields, currentPart, focus data); src/shared/task.ts (stepStrip); pr.ts (target, key, PR text); tests/tasks/schedule.test.ts (new); tests/tasks/subparts.test.ts (new).
- Behavior: spec.md section 6.20.6. AC-B78, AC-B79 (build part), AC-B83.
- Done check: the scheduler truth table; every single-part test stays unchanged.
- Control mutation: ignore the limit in nextPart. Its test must fail.

### WP-ST4. Push, update, and move (implementer-xhigh, W9d)

- Files: pr.ts (push and move); update.ts (three-step merge, tree check, fallback); loop.ts (driveUpdate with the lower-merge facts, base_commit per part); push.ts (accept the found branch of "Continue on" with the part key; refuse an adopted branch); routes.ts (push, move, start, drop); tests/support/fake-bitbucket.ts (squash control: a one-parent commit with the 3-way tree and a MERGED activity with its ID); tests/tasks/stack.test.ts (new).
- Behavior: spec.md section 6.20.10. AC-B15, AC-B79 to AC-B82.
- Done check: the stack tests; no push argv after the first push has a force flag or `+`.
- Control mutation: drop the tree check. The edited-squash test must fail.
- Depends: G19 recorded before merge.

### WP-ST5. Sync gate and Jira status (implementer, W9d)

- Files: src/server/tasks/gates.ts (new: partGate, syncParts); src/server/sync/engine.ts (onTaskPrs); routes.ts (wiring, jira-check, jira-read, transitions); tasks.ts (status read); tests/tasks/gates.test.ts (new); tests/tasks/jira-status.test.ts (new).
- Behavior: spec.md sections 6.20.9, 6.20.11. AC-B84 to AC-B86.
- Done check: the gate tests; one status GET per 5 minutes per open sub-task task (fake clock).
- Control mutation: count NEEDS_WORK as an approval. The gate test must fail.
- Depends: J1 and J4 recorded before merge.

### WP-ST6. Sub-task UI (frontend-implementer, W9d, ports 7667/7668/7669; skills shadcn, vercel-react-best-practices, web-design-guidelines)

- Files: src/web/tasks/{TaskList.tsx (the mode choice and the sub-task attachment boxes on the form), PlanTab.tsx, SubtaskList.tsx (new), JiraMoveDialog.tsx (new), TaskView.tsx, model.ts, OpenPrDialog.tsx, AttachmentsTab grouping by issue, data.ts}; tests/web/tasks-model.test.ts; tests/web/ui-words.test.ts; tests/e2e/task-subtasks.e2e.ts (new); tests/e2e/serve.ts (controls /__control/squash and /__control/jira-status); scripts/demo.ts; docs/smoke-task.md (part T); README.md; CHANGELOG.md; docs/screenshots.
- Behavior: spec.md sections 6.20.1, 6.20.3 (form), 6.20.5, 6.20.13. AC-B72 (UI), AC-B88.
- Tests: the focus order; one sentence and one actor per row state; "ABC-12 (2 of 4)"; the AC-UX2 word scan; e2e: a parent with 4 sub-tasks (one tracked open PR, one done, two to build), change one start select, approve, build the first, open its PR, fake squash merge of the tracked PR, update, "Push and move", "Move in Jira" changes the fake status.
- Gates: e2e green on own ports with the `E2E code:` line; screenshots checked for real names; AC-UX1 primary count; web-design-guidelines; axe.
- Run: `bun run test:e2e`; `bun run screenshots`; `bun run check`.

### WP-ST7. Plan changes from Jira (implementer, W9d after WP-ST6)

- Files: tasks.ts (the status read marks new and removed keys; plan-again with add: built, open, and merged parts stay fixed, and Claude plans only the new keys; the attachment download of the new sub-task); src/web/tasks/PlanTab.tsx and SubtaskList.tsx (row "ABC-17 is new in Jira." with "Add to plan"; row "Removed in Jira." with Drop); tests/tasks/subtasks-add.test.ts (new); tests/web/tasks-model.test.ts.
- Behavior: spec.md section 6.20.14. AC-B87.
- Done check: a new key adds a part only after the user approves the changed plan.
- Control mutation: let the add approval change a fixed part. Its test must fail.

### Gate UT: sub-task smoke (user)

- docs/smoke-task.md part T on the test repository: a parent with 4 sub-tasks and no links, 2 in review outside the app, 2 open, and one attachment on a sub-task. Approve the plan, build both open sub-tasks, squash-merge one lower PR, run the update and "Push and move", and move one issue with "Move in Jira". Add a new sub-task in Jira and use "Add to plan". Run it on Jira Server or Data Center and on Jira Cloud. Check that nothing goes to Bitbucket or Jira without a click.

### Plan quality (wave WPQ, spec.md section 6.22)

Integration first. They change the spec run (tasks.ts `specRun`), the plan model (plan.ts), and the run machine (jobs.ts `TaskRunStart`, workspace.ts `prepareTaskWorkspace`). They add no table and no route. Thirteen suites start spec runs through `createApp`: api, checks, concurrent, implement, jira-status, loop, proposals, stack, subparts, subtasks-add, subtasks, tasks, and ui-routes. tests/e2e/serve.ts and scripts/demo.ts do too. WP-PQ3 writes `taskPlanCheck: false` in their configs. Only the new tests turn the check on.

### WP-PQ-D. Docs for plan quality (implementer, WPQ)

- Files: docs/plans/review-v2/spec.md (section 6.22 and the edits listed with it: sections 0, 6.4 to 6.7, 6.12, 9, 10); tasks.md (these rows); BRIEF.md (sections 3.6 and 7); CLAUDE.md (status line).
- Tests: none.
- Done check: no real names. Every sentence has 20 words or fewer. No hard wraps.

### WP-PQ1. App checks, contracts, and risks (implementer-xhigh, WPQ)

- Files: src/shared/task.ts (contract, risk, problemId, planProblem, PLAN_SEVERITIES, the app-check constants, specResult `contracts` and `risks`); src/server/tasks/plan.ts (`checkPlan` reuses the object lookup of checkMap, and checkMap keeps its signature; `toPlan` applies the line moves and marks and fills `checks`, `contracts`, and `risks`; `mapLine` marks; the contracts and risks render; designDoc gets "## Rollout"; convertDocs carries the section); src/server/tasks/tasks.ts (the specRun judge calls checkPlan, and the major and minor texts go to `skipped`; in add mode the texts join sub.notes; partDocsOf narrows contracts and risks; planDto gets `contracts`, `risks`, and `checks`); src/server/review/catalog.ts (the specRules lines for symbol, line, task files, contracts, risks, and caps); src/shared/dto.ts (the TaskPlanDto fields); tests/tasks/plan.test.ts, subparts.test.ts, tasks.test.ts, interview.test.ts.
- Behavior: spec.md sections 6.22.2, 6.22.3, 6.22.7 (contracts and risks), and 6.22.8 (spec lines). AC-B91 to AC-B95.
- Tests: a temp repository covers each row of the 6.22.2 table, the symbol name rule (plain, dotted, prose, folder, binary), the folder entry that covers a task file, the spec folder skip, a nested repository path, the 40 cap line, and the a-ID order; the render puts the section after the map in plan.md and design.md, with "## Rollout"; convertDocs keeps the section from small to medium and back; partDocsOf narrows the section; an end-to-end spec run through the fake CLI gives TaskDto.plan.checks, the moved line in step.md, and the coverage lines, and the approval still works.
- Control mutation: let the symbol search always find the name. The "not in the file" test must fail.
- Risk: prose symbols. The "not checked" rule and the new prompt line limit false majors.

### WP-PQ2. Related work for the spec run (implementer, WPQ after WP-PQ1)

- Files: src/server/tasks/related.ts (new: `relatedWorkFile(db, deps, t, head, keys)`); src/shared/task.ts (the RELATED_* constants); src/server/bitbucket/provider.ts (MergedPr `target`); src/server/tasks/tasks.ts (the specRun `repos` hook adds the file; the keys are the task key and IssueContext.parent from `taskIssue`; the `adding` plan carries the contracts and risks of its parts); src/server/review/catalog.ts (three spec lines); src/server/review/prompt.ts (the buildSpecPrompt Tools line); tests/tasks/related.test.ts (new); tests/tasks/tasks.test.ts (one case); tests/tasks/subtasks-add.test.ts (the add-mode notes, contracts, and risks).
- Behavior: spec.md section 6.22.4. AC-B96.
- Tests: a temp repository with commits that name ABC-12, ABC-120, and abc-12, plus a merge commit; the caps (20 commits, and 10 files then "+N more"); a stub provider (Pick of the three calls) gives branches, an open PR, and a merged PR, and the same PR as a stored row shows once with the live state; each read throws once and gives its line; the provider is absent; the parent key section; the 16 KB cut line; the spec run snapshot holds the file (the fake CLI record context).
- Control mutation: match with `includes` in place of namesKey. The ABC-120 test must fail.
- Risk: git log time on a long history. RELATED_LOG_MS bounds it, and a timeout gives a line.

### WP-PQ3. The plan check run (implementer-xhigh, WPQ after WP-PQ2)

- Files: src/shared/task.ts (planCheckResult, planCheckJsonSchema, PLAN_CHECK_STATES, PlanCheck, PLAN_CHECK_TURNS); src/server/tasks/plan-check.ts (new: `planCheckFile` in check mode, and `keepProblems`); src/server/tasks/tasks.ts (`planCheckRun`: TaskRunStart kind spec, item check, `commit` plan.base; the specRun finish writes check pending and returns the check effect, and a refused or late start sets failed or stopped; the check finish follows the version guard; `loadPlan` and the base route refuse while the check waits or runs; `insertStep` takes `item`; rowDto sets planReady and `progress.checking`; planDto gets `check`; recoverTasks resets the pending state); src/server/review/jobs.ts (`TaskRunStart.commit` goes to `prepareTaskWorkspace`); src/server/review/workspace.ts (the `commit` input means no fetch and the commit check of `prepareCommitWorkspace`); src/server/review/catalog.ts (`planCheckAgent`); src/server/review/prompt.ts (`buildPlanCheckPrompt`); src/server/config.ts, src/server/settings.ts, src/shared/dto.ts (`taskPlanCheck`, `progress.checking`); src/shared/task-status.ts ("Checking the plan"); tests/support/fake-claude.ts (the `planCheck` scenario, chosen by `properties.problems`); the configs of the 13 suites, tests/e2e/serve.ts, and scripts/demo.ts (`taskPlanCheck: false`); tests/tasks/plan-check.test.ts (new), tests/tasks/notify.test.ts, a workspace test for `commit`.
- Behavior: spec.md section 6.22.5 and the setting part of 6.22.10. AC-B97, AC-B99, AC-B100, AC-B101, AC-B102 (server part).
- Tests: the chain (one check run after a spec run; the snapshot is the old head after main moved, and the record shows the old commit); plan-check.md holds the plan and the app checks; the states clean, shown, failed (exit code), and stopped (Stop, then Resume starts no run); a restart during the check gives stopped; the 409s during pending and running; no needs_you event until the end, then one event; problems with a missing path or a part past the plan; setting off: no run; Add to plan: no run; sub-task mode: one run, with subtasks.md in the snapshot; `commit` with a missing commit refuses, and no fetch runs (the remote removed).
- Control mutation: drop the version guard of the check finish. A test where "Ask Claude again" replaces the plan during the check must fail.
- Risk: the 13 suites. Any missed config gives a flaky 409. The package report lists each suite as green.

### WP-PQ4. The repair round (implementer-xhigh, WPQ after WP-PQ3)

- Files: src/shared/task.ts (specResult `repairs`); src/server/tasks/plan-check.ts (repair mode of `planCheckFile`, and `repairNeeded`); src/server/tasks/tasks.ts (the check finish moves to repairing and returns the repair effect; specRun takes `repair`: the item, the file, the agent lines, and `commit`; the finish keeps the first plan on a failure and does not stop the task; success writes repaired; a repair run starts no check); src/server/review/catalog.ts (`repairRules` and the specAgent `repair` flag); src/server/review/prompt.ts (the repair Tools line); tests/tasks/plan-check.test.ts.
- Behavior: spec.md section 6.22.6. AC-B98, and AC-B101 (repair part).
- Tests: a major problem gives one repair with the problems in the snapshot file, and the repaired plan holds sent and repairs; a minor-only result gives no repair; a major app check alone gives a repair; a repair plan that still has majors gives no further run, so the run count per plan is spec 2 and check 1; a repair schema failure keeps the first plan with the text; Stop during the repair.
- Control mutation: let the repair finish start a check. The "at most one" test must fail.
- Risk: the repair rewrites good parts. The keep line in the prompt and the re-run app checks limit it.

### WP-PQ5. Plan quality UI (frontend-implementer, WPQ after WP-PQ4, ports 7687/7688/7689; skills shadcn, vercel-react-best-practices, web-design-guidelines)

- Files: src/web/tasks/PlanTab.tsx (the PlanApproval check line, and the PlanParts blocks "Contracts and risks", "Plan check", and "App checks"); src/web/tasks/model.ts (stepSentence for spec items check and repair, the waiting check state, and DOING "checking the plan"); src/web/tasks/LogTab.tsx (the item labels); src/web/settings/BranchPrefixes.tsx (the switch); tests/web/tasks-model.test.ts, tests/web/ui-words.test.ts; tests/e2e/task-plan-check.e2e.ts (new); tests/e2e/serve.ts (a control that sets the fake planCheck result and turns the setting on); scripts/demo.ts (one task with a shown check and one with a repaired check); docs/smoke-task.md (part PQ; part P already holds Hold, Stop, and Continue); README.md; CHANGELOG.md; docs/screenshots.
- Behavior: spec.md section 6.22.9. AC-B103, and AC-B102 (UI part).
- Tests: model: one test per new status row, and no primary while the check waits; the AC-UX2 word scan of the new strings; e2e: a spec run, then a check with one major, then the repair; the Plan tab shows "Claude: fixed." and the contracts; Approve works; a sub-task task shows a problem under its sub-task label.
- Gates: e2e green on own ports with the `E2E code:` line; screenshots checked for real names; AC-UX1 primary count; web-design-guidelines; axe.
- Run: `bun run test:e2e`; `bun run screenshots`; `bun run check`.

### Gate UP: plan quality smoke (user)

- docs/smoke-task.md part PQ on the test repository. Build one small task with the check on. Record the check state, the problems, any repair, the turns and time per run, and the unchecked symbol count. Check that "Approve the plan" waits during the check. Stop one check and resume. Turn the setting off, build again, and check that no check run starts.

### Self-approved plans (wave WSA, spec.md section 6.32, self-approved-plans.md)

A large plan that the user approves alone builds as stacked part PRs on the part engine of section 6.20. Medium has no spec PR until wave WSP (spec.md section 6.36). Section 11 of the design holds the files of each package.

- WP-SA-D. Docs (implementer): BRIEF.md, spec.md (6.1, 6.2, 6.20 preface, 6.32), part-session.md (2.19, 9.3.1), tasks.md, ps6-ps7-plan.md section 7, CLAUDE.md, docs/smoke-task.md part LS. Built.
- WP-SA-1. Machine and medium (implementer): TaskContext.selfReview, the guards noSpecPr and specPr, PLAN_REVIEWS, the medium build with one part, "Approve the plan" again for an approved plan, the README diagram. AC-SA1 to AC-SA3. Control mutation: remove medium from noSpecPr; the medium build test fails. Built.
- WP-SA-2. Large self build (implementer-xhigh): taskPlanInput.review, partsPlan, stackParts, the engine sites, the Skip and Drop re-point. AC-SA5 to AC-SA12. Built (61c91b1).
- WP-SA-3. Web, e2e, docs (implementer): the plan review radios, the stack build view, tests/e2e/task-large.e2e.ts, screenshots, README, CHANGELOG. AC-SA4, AC-SA13, AC-SA14. Built (33d2c5d).
- Gate UL-S (user): docs/smoke-task.md part LS. Open.

### Spec PR path (wave WSP, spec.md section 6.36, spec-pr-path.md)

A medium or large plan can go to colleagues first as a spec PR. The spec PR is a spec part (ord 0) on the part engine. The task machine loses spec_pr_open and spec_approved. Run the packages one at a time: SP-1 and SP-2 share loop.ts and tasks.ts, and SP-1 and SP-3 share shared/task.ts and model.ts. Section 5 of the design holds the files, tests, and control mutations. Each package ends green on `bun run check`.

- SP-D. Docs (implementer): BRIEF.md, spec.md (6.1, 6.2, 6.10 to 6.15, 6.18.1, 6.30, 6.32, 6.33.2, 6.35, 6.36, 7.2), these rows, task-builder-v2.md sections 8 and 11.2, self-approved-plans.md status, CLAUDE.md status, docs/smoke-task.md part SP. Built.
- SP-1. Machine, approval, spec part (implementer-xhigh): the task machine without spec states, specParts, the spec gate, the scheduler count, the names, the notices. AC-SP1, AC-SP3 to AC-SP10. Control mutations: count NEEDS_WORK as approval (spec gate test fails); count the spec part in `open` (maxOpen test fails); put back the specPr row of APPROVE (machine table test fails). After PS7a and PS9 land. Built (2026-12-12).
- SP-2. Plan edits (implementer-xhigh): the checkGate spec branch, no Bash, CheckOptions.only, the docs sync. AC-SP11. Control mutations: drop the `only` rule; skip the docs sync. Built (2026-12-12).
- SP-3. Web, e2e, docs (implementer; skills shadcn, vercel-react-best-practices, web-design-guidelines): the radios for medium and large, the spec part row and primaries, the step strip, tests/e2e/task-spec-pr.e2e.ts, screenshots, README, CHANGELOG. AC-SP2, AC-SP12. Control mutation: show the radios for small. Built (2026-12-12).
- SP-4. Changed parts from the target (implementer; user answers of 2026-12-12, spec-pr-path.md section 10): an update that merges other parts makes the spec part wait with the reason error/plan_parts. Continue and a plan edit answer 409. The build driver sets the reason again after Stop and Resume. Drop clears the reasons of its part. A demo task with a spec PR and the README image task-spec-pr. AC-SP13. Built (2026-12-12).
- SP-5. Early start and merged plan (implementer; user answers 4 and 5 of 2026-12-12, spec-pr-path.md section 10): Drop of a declined spec part moves a ready early code part 1 with no PR to the target. Resume after a merge of the spec PR syncs docs_json from the target head, or sets the reason of SP-4 when the parts changed. AC-SP14. Built (2026-12-12).
- SP-6. Move of an early code PR, merged reason text (implementer; user answers 6 and 7 of 2026-12-12, spec-pr-path.md section 10): Drop of a declined spec part moves the open PR of code part 1 from the spec branch to the target after a confirm that names the PR and both branches. One GET and one PUT go, and a 409 asks the user again. A merged spec part with changed parts waits with a text that offers Stop only. AC-SP15. Built (2026-12-12).
- Gate US-P (user): docs/smoke-task.md part SP. Open.

### Task builder v2 (spec.md section 6.33, docs/plans/task-builder-v2.md)

Wave 1 makes one real task reach an open PR (Gate U1). One implementer at a time: the packages share loop.ts, tasks.ts, and shared/task.ts. Section 16 of the design holds the files and tests of each package. Each package ends green on `bun run check`.

- TB-D0. Docs (implementer): spec.md 6.33, these rows, CLAUDE.md status, docs/smoke-task.md part V. Built.
- TB-1. Manifest and prompts (implementer): capabilities.ts, the spec, interview, and implement prompt lines, TaskDto.capabilities. AC-TB1 to AC-TB3. Built.
- TB-2. Plan owners and checklist (implementer-xhigh): proof, where, external, task_external, `[-]` tasks. AC-TB4 to AC-TB7. Built.
- TB-3. Checks (implementer-xhigh): kind order, skip after a failed build, env or code class, the approval program check. AC-TB8 to AC-TB10. Built.
- TB-4. Files from Claude (implementer): ./out, the copy with lstat and caps, the download route. AC-TB11. Built.
- Gate U1 (user): docs/smoke-task.md part V. Passed on 2026-12-11 on the fake Bitbucket and the fake Jira with the real CLI. Gaps: questions not exercised (0 asked), V7 not reached, and PR review sync on a real Bitbucket not covered.
- TB-5. Asks (implementer-xhigh): ASK_CAUSES, ASK_EFFECTS, /asks/:ask, answers per key, assumptions. AC-TB12 to AC-TB15. After Gate U1. The user split it on 2026-12-12 (task-builder-v2.md section 15).
  - TB-5a. Claude's asks and assumptions (research/tb5-asks-mapping.md section 7): migration 065, the asks and assumptions results, POST /api/tasks/:id/asks/:ask (Change; Confirm was removed on 2026-12-13), answers per Jira key, the decide-yourself prompt lines, and the list "Decisions <runner> made" on the Task view, with the reason of each decision. AC-TB13 and AC-TB14. Built.
  - The rest of TB-5 moves to TB-6: the app causes as asks, the stored-reason migration, AC-TB12, and AC-TB15 (the removal of /answers, /resume, /allow, /spec-change/:step, and /commands/:step).
- TB-6. Machines and migration (implementer-xhigh): design sections 11.1 to 11.4 and 11.6. AC-TB16 to AC-TB18. Open.
- TB-7W. Web (implementer): ask cards, checklist, owner chips, "What Claude can do in this task", check markers, files, Finish, Abandon. AC-TB19. Open.
- Gate U2 (user): docs/smoke-task.md part V2. Open.
- TB-8 and TB-8W. Replaced by SP-1 to SP-3 (wave WSP, user answers of 2026-12-11). The spec PR opens on a second click, not on the approval click (Q2; AC-SP6 replaces AC-TB20).
- TB-9. PR grant, D1 (pr-grant.md, spec.md section 6.38, user answers of 2026-12-24): AC-PRG1 to AC-PRG67, which replace AC-TB23. The grant is switched off (`PR_GRANT` in src/server/tasks/tasks.ts) until a further attack test finds nothing. The packages G0 to G3 run in this order. They are not the Bitbucket gates G1 to G3.
  - G0. Wording (implementer): BRIEF.md, CLAUDE.md, spec.md section 6.38, task-builder-v2.md, these rows, and docs/smoke-task.md part PG. The texts for the user documents wait in pr-grant.md section 6. Built (2026-12-24).
  - G1. Same commit (implementer): the pre-flight accepts a new task branch that is on the server exactly at the commit of the part. It also fixes manual clicks. AC-PRG23. Built (2026-12-24).
  - G2. Server (implementer-high): grant.ts, the guards, the one try, the version check, the head check after the line end repair, the revoke route, and the notices. The other criteria of section 6.38 without their UI. After G1. Built (2026-12-24, tests/tasks/grant-*.test.ts). An independent review then added the guards G11 to G13, the check before each push and create, one notice per failed opening, `TaskPartDto.grantHold`, and the own review of each changed submodule in GO (AC-PRG33 to AC-PRG37). A part that the app opens by itself is no "Needs you" in the list, the counter, and the notices (AC-PRG38). A second review added G14, the files of the checks, the open questions of the own review, a sentence for each wait, and the way out after two failed own reviews, and the points that the check step could not settle (AC-PRG39 to AC-PRG44). Built (2026-12-24). A third review added the rows that follow git, the pointer check before every push, the command-made files that Claude changed, a request without a change, G15, and the read-only submodules of "Start again" (AC-PRG45 to AC-PRG49). Built (2026-12-25). A fourth review added G16 (commits that the app did not make), a second run of the checks after a commit during them, the stop before an old submodule pointer comes back, the guard row of "Start again", a grant check that only reads, submodules without a PR, and the backup of a commit made during a run (AC-PRG50 to AC-PRG58). Built (2026-12-25). An attack test then found one more hole in G16 and three older faults that lose a commit by hand. The fixes name a commit that comes during an update, keep a commit in a submodule before each reset, stop an update before an old pointer comes back, and find the plan change again after an app end (AC-PRG59 to AC-PRG64). Built (2026-12-25, tests/tasks/hand-commits.test.ts). The switch `PR_GRANT` turns the grant off (AC-PRG65 and AC-PRG66). Built (2026-12-25). The pointer click no longer stops for files that are not committed (AC-PRG67). Built (2026-12-25, tests/tasks/pointer.test.ts).
  - G3. Web and user documents (implementer): the tick with the reviewers, the Task view texts, "Stop opening PRs by itself", e2e, screenshots, and the texts of pr-grant.md section 6. The UI of AC-PRG1, AC-PRG14, AC-PRG16, AC-PRG20, AC-PRG31, and AC-PRG38. After G2. Built (2026-12-24, tests/web/pr-grant.test.tsx, tests/e2e/task-grant.e2e.ts).
- Gate UPG (user): docs/smoke-task.md part PG, after G3. Open.
- WP-GC. Get their commits (get-commits.md section 6, spec.md AC-PRG97 to AC-PRG114, AC-PRG171, and AC-PRG172): GC0 (spec), GC1 (the base check finds the commits, tests/tasks/their-commits.test.ts), and GC2 (the route gets the commits, tests/tasks/get-commits.test.ts and get-commits-repos.test.ts) are built. GC3 (the page, tests/web/get-commits.test.ts and tests/e2e/task-get-commits.e2e.ts) is built. GC4 (Claude resolves conflicts, the same test files) is built.
- PS7a and PS7b: as ps6-ps7-plan.md. PS7a is built (feadba85, 2b84d1fb, 2026-12-11). The new design of PS7b is jenkins-logs.md: JL-0, JL-1, and JL-2 (first the cause, then the fix, for each failed build) and JL-3 (read the log from Jenkins) are built. Gate URB is open. TB-9 blocks neither of them.
- TB-10. Rebuild, D3 (implementer-xhigh): AC-TB24. Deferred with no date (user answer of 2026-11-19). A rebuild stays a user step.
- TB-11. Build hosts (implementer): Settings > Tasks hosts, "Test the host", manifest hosts. AC-TB25. After TB-9. Open.
- TB-12. Remote checks, D4 (implementer-xhigh): AC-TB26. Open.
- TB-D1. Final docs (implementer): BRIEF section 13 wording, spec.md 6.1 to 6.28, smoke files, CHANGELOG. Takes over PS8. Open.
- WP-PQ3 to WP-PQ5 are built, before Gate U2 (D12). Gate UP is open.

### Linked repositories (wave WLR, spec.md section 6.34, linked-repos.md)

A PR run reads other repositories of the same server through sanitized, detached read copies at `work/repos/<project>/<slug>`. One implementer at a time: the packages share workspace.ts, jobs.ts, and the prompt files. Section 13 of the design holds the files, tests, and control mutations of each package. Each package ends green on `bun run check`.

- WP-LR-D. Docs (implementer): linked-repos.md status and answers, spec.md 6.34 (AC-B417 to AC-B425), these rows, BRIEF.md 3.5 (the read copies), add-repo.md WP-AR5 status, CLAUDE.md status. Built.
- WP-LR0. Gate LR-G1 code (implementer): check LRG1 in scripts/gate/claude-checks.ts, scripts/gate/linked.ts, tests/gate/linked.test.ts, the timing script scripts/gate/linked-timing.ts, and integration-check.md rows LR-G1 to LR-G3. Built. Gate LR-G1 PASS on 2026-12-10 (linked-repos.md section 11).
- Gate LR-G2 (user, no model call): `bun scripts/gate/linked-timing.ts` on the real repo B before WP-LR2 starts. Its result picks option A or option C for WP-LR2. PASS on 2026-12-10: option A stays.
- WP-LR1. Storage and routes (implementer): migration 061, `readRepos`, the PUT read-repos route, GET `read`, `access=read`. AC-B417. Control mutation: let the instructions upsert write `read_json`; AC-B417 fails. Built.
- WP-LR2. Run folder and runs (implementer-xhigh): `nested` in prepareWorkspace, read-repos.ts, repos.md, prompt lines, related_json, gaps, twin. AC-B418 to AC-B423. Control mutations: skip the copy sanitize (AC-B418 fails); add a line without a copy (AC-B420 fails). Built.
- WP-LR4. Stage 2 server side (implementer-xhigh): the rule per entry, the override per PR (migration 062, `PUT /api/prs/:id/read-ref`, `PrDetail.read`), the flat fetch ref `refs/rl/read/<hash>`, and the copy line of the prompt. AC-B424 and AC-B426 to AC-B430. It runs before WP-LR3, because stage 2 joins the first release (user, 2026-12-10). Control mutations: let the rule win over the override (AC-B428 fails); drop the copy list from the prompt (AC-B429 fails); put back the ref named after the branch (the stale-ref test fails). Built.
- WP-LR3. UI and docs (implementer; skills shadcn, vercel-react-best-practices, web-design-guidelines): the Settings fieldset with the rule of each entry, RepoField access, the PR view picker "PROJ/app at: <branch>" over `PrDetail.read`, settings-read-repos.e2e.ts, demo, screenshots, README, CHANGELOG. AC-B425. Control mutation: let the PR view line ignore the override; the e2e PR view test fails. Built.
- Gate UL-R (user): LR-P. Open.
- WP-LR5. Stage 3, local clone (implementer-xhigh). On hold until a user needs it (answer 2 of 2026-12-10). Gate LR-G3 runs first.

### Add a repository to a running task (wave WAR, spec.md section 6.24, add-repo.md)

Claude can ask for another repository during a build, and the user adds it with one click. Section 7 of the design holds the files, tests, and risks of each package. Each package ends green on `bun run check`.

- WAR-D. Docs (implementer): add-repo.md status and answers, spec.md 6.24, these rows, BRIEF.md part 6 and 3.6, linked-repos.md LD1, CLAUDE.md status, smoke-task.md part AR. Done.
- WAR-0. Branch names and write check (implementer). add-repo.md holds its state.
- WAR-1. Contracts (implementer): the schemas, the blocked kind `repo`, its texts, and the request machine. Built.
- WAR-2. Server (implementer-high): the request, the checks of the add, the route, and the lines for Claude. AC-WAR1 to AC-WAR10. Control mutation: remove the live-request check from the transaction; the Stop test (AC-WAR6) fails. Built. add-repo.md holds the decisions of the build.
- WAR-3. Web (implementer): the request form, the Log lines, the PR dialog line, the guide, the changelog, and screenshots. Built.
- WAR-4. PR of a late repository (implementer). The first part is built: the wait `late-pr`, the button, the dialog, and the push order. The last step lets a run with an open PR ask. It is built as WAR-4b (add-repo.md section 12.6).
- WAR-5. "Add to plan" keeps the rows (implementer-high). add-repo.md holds its state.
- WAR-6. Sub-task tasks (implementer-high): each part can ask, and it keeps its own start commit. AC-WAR21 to AC-WAR26. Built. add-repo.md section 7 holds the decisions and the transition table.
- Gate UAR (user): docs/smoke-task.md part AR. Open.

### WP-B6. Spec PR flow (implementer-xhigh, W10; done by SP-1 and SP-2, 0445f38d and 76d60c3f)

- Status (2026-12-11): replaced by SP-1 and SP-2 (spec-pr-path.md). Build stats of task PR heads: built (ci-builds.md Layer A). Fix on task branches: dropped (task-builder-v2.md section 12). specpr.ts and the spec-pr route are not built. The scope below is history.
- Files: src/server/tasks/{specpr.ts (branch, commit of the plan files, push, create PR, link task_part to the PR row, follow), gates.ts (spec gate from the synced reviewers_json, tasks, and builds)} (new); src/server/sync/* (read build stats for task PR heads during the normal PR sync); src/server/review/fix-routes.ts and clone.ts (Apply mode "task": commit into the part worktree; push stays a click); tests/tasks/specpr.test.ts (new); tests/review/fix-task.test.ts (new).
- Behavior: spec.md sections 6.2 (spec states), 6.10 (spec gate), 6.11 (spec-pr, build, push). AC-B6, AC-B7. The spec PR stays in the main repository. The medium code PRs use the rows of WP-MR2: the main code PR stacks on the spec branch, and the other repositories target their base branches (spec.md section 6.16.8).
- Control mutation: count a NEEDS_WORK reviewer as approval. The spec gate test must fail.

### WP-B7. Medium task UI (frontend-implementer, W10, ports 7587/7588/7589; done by SP-3, 8afa8b07)

- Status (2026-12-11): replaced by SP-3. No Spec PR tab (Q10) and no Apply task mode. The scope below is history.
- Files: src/web/tasks/{SpecPrTab.tsx (new), TaskView.tsx, model.ts}; src/web/fix/ApplyDialog.tsx (task mode and "Push to <branch>"); tests/e2e/task-medium.e2e.ts (new).
- Behavior: spec.md section 6.12 (spec rows), the medium walkthrough of section 7.2.
- Gates: screenshots, README update.

### Gate UM: medium task smoke (user)

- Replaced by Gate US-P (docs/smoke-task.md part SP, 2026-12-11).

### WP-B8. Large-task wiring of the part engine (implementer-xhigh, W11; done by SA-2 and SP-1, 61c91b1d and 0445f38d)

- Status (2026-12-11): the engine is built (WP-ST3 to WP-ST5, WP-SA-2). Replan after merges: dropped (task-builder-v2.md section 8). The spec branch of a large plan goes to SP-1: a spec part, not a task state. OPEN_SPEC_PR gets no sender, and SP-1 removes it. The scope below is history.

- Files: src/server/tasks/{loop.ts, tasks.ts (large plans on the engine of WP-ST3 to WP-ST5: stacked parts on the spec branch, max open from repo_task_settings, replan after merges)}; tests/tasks/large.test.ts (new). schedule.ts, gates.ts, the push and move routes, and the three-step merge come from WP-ST3 to WP-ST5.
- Behavior: design.md section 5.5 (stack rules); spec.md sections 6.10 (part gate), 6.11, and 6.20.10 (updates and the move after a merge). AC-B14, AC-B15.
- Tests (temp remote and fake Bitbucket): part 2 branches from part 1; part 3 waits at 2 open PRs; merge commit then retarget with one PUT; squash then the three-step merge and "Push and move" with no force; a declined part PR offers "Open the PR again"; a replan with changed parts needs approval.
- Control mutation: retarget without the confirm flag. Its test must fail.
- Depends: Gates G4, G5, G6 recorded.
- Gate G5 (2026-10-22, integration-check.md "Review v2"): a deleted target branch declines the stacked PR, and its toRef stays on the deleted branch. Retarget the upper PR before the lower branch goes away. Never delete a lower branch that an upper PR targets. Detect a declined upper PR and offer to open it again (spec.md section 6.8).

### WP-B9. Large task UI (frontend-implementer, W11 after WP-B8, ports 7597/7598/7599; done by SA-3, 33d2c5d0)

- Status (2026-12-11): built by WP-SA-3. The spec part row goes to SP-3.
- Files: src/web/tasks/{PlanTab.tsx (parts list with plain states and lines), TaskView.tsx, model.ts (large rows), ForceDialog.tsx (new)}; tests/e2e/task-large.e2e.ts (new).
- Behavior: spec.md section 6.12 (large rows), the large walkthrough of section 7.2.
- Gates: screenshots, README update.

### WP-B10. Task notifications and inbox rows (frontend-implementer, W11, ports 7607/7608/7609; done, 7593d966 and dd25ef5c)

- Files: src/server/tasks/events.ts (new: task_event writes and claims); src/server/live.ts (task events on the shared stream); src/web/notify.ts; src/web/shell (Tasks view rows); src/web/inbox PrRow (task meta line); tests/tasks/events.test.ts (new); tests/e2e/task-notify.e2e.ts (new).
- Behavior: spec.md sections 6.12 (inbox), 6.13. AC-B21, AC-UX8, AC-UX9.
- Gates: screenshots of the Tasks view and a task PR row.

### Gate UL: large task smoke (user)

- docs/smoke-task.md part L: a 3-part task with an API change. Merge part 1 with a merge commit and part 2 with a squash in Bitbucket. Check the retarget, the three-step merge, and "Push and move" with no force push. Record the time per part and the reviewer comments per PR.

### WP-CLOSE (implementer, W12)

- Files: docs/smoke-v2.md (with part E, PR context and notes, and the Ask follow-up step) and docs/smoke-task.md (final), scripts/demo.ts (a review v2 run with folds, a discuss turn, an Explain page with a diagram, a small task in each state, a PR with one kept note and one suggestion on a reply draft), docs/smoke-autopilot.md and the Autopilot demo PR only when part 7 resumes, docs/screenshots (`bun run screenshots`), README.md, CHANGELOG.md, CLAUDE.md status.
- Run the full e2e suite twice. Report one control mutation per safety check of the plan, each with its "imported from" proof.

## 4. User-run gates and smoke steps

| Gate | Command or doc | When | PASS |
|---|---|---|---|
| G-EVAL-0 | `bun run eval -- --real --cases all --repeat 2` | after WP-M1, before WP-R2 | A result file with all 12 cases. |
| G-EVAL-1 | the same, then `bun run eval:compare` | after WP-R3 | The pass rule of section 2. |
| B17 to B20 | `bun scripts/gate/claude-checks.ts --only B17,B18,B19,B20` | before WP-R3 (B18, B20) and WP-B3 (B17) | spec of WP-G0. |
| G1 to G7 | `bun scripts/gate/bitbucket-write.ts --only G1,…` on the test repository | before WP-B1 (G1 to G3), before WP-B8 (G4 to G6) | spec of WP-G0. |
| Smoke v2 | docs/smoke-v2.md: A review with folds on a real PR; B discuss with all three verdicts; C Explain with a diagram and a link; D stats after a week of use | after W6 | Every step as written. Record the time and usage per phase. |
| Smoke task | docs/smoke-task.md parts S, M, L | after W9, W10, W11 | Every step as written. Nothing pushes without a click. |
| G9, G12 (UG) | `bun scripts/gate/bitbucket-write.ts --only G9,G12` on the test repository | after WP-PG, before WP-PN uses the Bitbucket peer reads | spec of WP-PG. |
| G13 to G17 (UB) | `bun scripts/gate/bitbucket-write.ts --repo <URL> --only G13,G14,G15,G16,G17` on the test repository (read only) | after WP-GB, before WP-BR1 merges (G13, G14), WP-MR1 (G15), and WP-MR2 (G16, G17) | docs/gate-v2.md part G13 to G17. |
| Smoke task B and N (UBR, UN) | docs/smoke-task.md parts B and N | after W9a and W9b | Every step as written. Nothing pushes without a click. |
| G18 | `bun scripts/gate/bitbucket-write.ts --repo <URL> --only G18` on the test repository (read only), with one open PR that the user made conflicted by hand | after WP-TU1 is written, before it merges | docs/gate-v2.md part G18: the key properties.mergeResult and the outcome value of a conflicted PR. |
| Smoke task U (UTU) | docs/smoke-task.md part U | after W9c | Every step as written. Nothing pushes without a click. |
| G19 | `bun scripts/gate/bitbucket-write.ts --repo <URL> --only G19` on the test repository (writes: a squash merge of a test PR) | after WP-ST-G, before WP-ST4 merges | The MERGED activity commit has one parent, the tree check holds, and the upper PR changes list only the upper files after the three merges and the PUT. |
| J1 to J4 | `bun scripts/gate/jira.ts --only J1,J2,J3` (read only), then `--only J4 --authorize-transition` on a test issue; on Server or Data Center and on Cloud | after WP-ST-G, before WP-ST1 merges (J1, J2) and WP-ST5 merges (J3, J4) | The shapes of subtasks with statusCategory and of issuelinks, the transitions list, the comment and Cloud image links, and a 204 for the POST. |
| Smoke task T (UT) | docs/smoke-task.md part T | after W9d | Every step as written. Nothing goes to Bitbucket or Jira without a click. |
| Smoke task V (U1) | docs/smoke-task.md part V | after TB-4 | The real task reaches an open PR. No impossible ask. No fix run for an environment fault. |
| Smoke task PQ (UP) | docs/smoke-task.md part PQ | after WPQ | Every step of Gate UP. "Approve the plan" waits during the check. With the setting off, no check run starts. |
| LR-G1 | `bun scripts/gate/claude-checks.ts --only LR-G1` (3 haiku calls; `--dry-run` first) | after WP-LR0, before WP-LR2 merges; the user approves the paid run | Each LRG1 fact is PASS: rl-main Read, rl-reviewer Grep, and rl-explorer Glob find the canary in `work/repos/PROJ/app`; a Read outside `work/` gets the `--restricted` text; the session fork reads the canary. PASS on 2026-12-10 (linked-repos.md section 11). |
| LR-G2 | `bun scripts/gate/linked-timing.ts --remote <clone URL of repo B> --branch <default branch>` (no model call) | before WP-LR2 starts | The times, file count, and disk size are recorded. They pick option A or option C. PASS on 2026-12-10: option A stays (linked-repos.md section 11). |
| LR-P (UL-R) | linked-repos.md section 11 LR-P | after WP-LR3 | Each run log footer (the run record) names each copy and its commit. The run line shows only a copy that could not load, as a warning. At least one finding or answer cites a file of repo B. |
| Smoke task AR (UAR) | docs/smoke-task.md part AR | after WAR-2 and WAR-3 | Every step as written. Nothing pushes without a click. Both PRs open. |
| Smoke task PG (UPG) | docs/smoke-task.md part PG | after G3 of pr-grant.md | Every step as written. Only the first PRs of a ticked task open without a click, once per part. |
| Reply eval (PR context) | `bun run eval -- --replies --real --repeat 2` | after WP-PN | The recommended pass of WP-PN. |
| G8, G10, G11 (on hold) | `bun scripts/gate/bitbucket-write.ts --only G8,G10,G11` on the test repository | before WP-A2 (G10) and WP-A5 (G8) | spec of WP-GA. |
| UA1 (on hold) | docs/smoke-autopilot.md part 1 | after WA3 | A draft for each scripted comment, one notification per burst, "Post this reply" posts once, nothing posts by itself. |
| G-EVAL-A (on hold) | `bun run eval -- --replies --real --repeat 3` | after WP-A5, before WP-A6 | 0 wrong auto-posts over 3 repeats (spec.md section 11.15). |
| UA3 (on hold) | docs/smoke-autopilot.md part 2 | after WA5 | Every step as written. Each auto post carries the mark. A decision stays a draft. Delete works without a reply and is refused with one. |

Unverified facts that the gates record in integration-check.md: Opus 5.5 recall under "report everything" (S2 was stated for Opus 5); Edit and Write confinement under `--restricted` (B17); usage and cost fields on a subscription (B19); the Data Center 9.x shape of create PR, update PR, build stats, and repository links (G1 to G4); the effect of a deleted target branch on a stacked PR (G5); the Mermaid version and its CSP behavior in the browser (WP-X2); the delete refusal for a comment with replies (G8); the open-PR list shape (G9); the change list of an open PR where the user is no participant (G12); the user type on comment authors (G10); a re-request review call (G11); the real CLI behavior on autopilotResult and guardResult (U-rows of WP-DA).

Facts that Gate UB recorded on 2026-10-23 (integration-check.md G13 to G17): GET .../default-branch gives id, displayId, and type. The branch default flag is `isDefault`; the code also accepts `default`. A plain token gets HTTP 401 from the restriction search, so the pre-flight checks write permission only with the repos permission filter and skips the rule check on 401. GET /rest/api/1.0/repos?permission=REPO_WRITE pages by 100 with isLastPage; the code stops at REPO_LIST_MAX. The merged PR properties have no mergeCommit, so the pointer move reads the MERGED activity commit.

## 5. Work packages: part 7

On hold (2026-10-22): the user paused autopilot; a human posts every reply. Keep for later. No package of this section starts until the user resumes part 7. Then each package reads the part 2 PR context and notes (WP-PN) first: pr_note, the notes routes, and the Notes block already exist, and Gate G9 runs in WP-PG.

Rules of section 0 apply. Each package names the spec.md section 11 parts that it builds.

### WP-DA. Docs for part 7 (implementer, WA0)

- Files: BRIEF.md (spec.md section 10, row "part 7": principle 1, principle 4, 3.6, 7 Plan, the hard rule text, the safeguards list), CLAUDE.md (Hard rules: "Nothing goes to Bitbucket without an explicit user action, unless the user turned on Autopilot for that PR."; status line; layout src/server/autopilot/ and src/web/autopilot/), integration-check.md (rows G8 to G11 and U-rows for autopilotResult and guardResult, "not run").
- Tests: none.

### WP-GA. Gate checks G8, G10, and G11 (implementer, WA0)

- Files: scripts/gate/bitbucket-write.ts (adds G8, G10, G11), docs/gate-v2.md (rows). G9 moved to WP-PG (part 2). The G9 line below stays for reference.
- G8: on the designated test PR, post a comment and delete it with the current version (PASS: 204). Post a comment, reply to it from the same token, and delete the parent (record the status and the error text). Clean up the reply first, then the parent.
- G9: GET the open PRs of the test repository with limit 50 (record the shape: id, title, author, fromRef, toRef, updatedDate, isLastPage).
- G10 INFO: record the author type field of comments, and of a service account when the user has one.
- G11 INFO: record whether any documented call re-requests a review, and whether a push resets the approvals of the test repository.
- Each check has `--dry-run`. Output sanitizing as B1 to B16. Separate authorization as G1 to G7.
- Tests: argument parsing and dry-run output only.

### WP-A1. Contracts for Autopilot (implementer-xhigh, WA1)

- Files: src/shared/autopilot.ts (new: constants, classes, schemas, autopilotSettings); src/shared/review.ts (reply payload origin autopilot and the autopilot field, with defaults); src/shared/dto.ts (AutopilotDto, TurnDto, NoteDto, DependencyDto, route inputs of spec.md section 11.12, RunKind adds autopilot, ClaimedEvent kinds, PrRow autopilot fields, settings input); src/server/storage/migrations/<next free number>_autopilot.sql; src/server/storage/db.ts; src/server/settings.ts (autopilot in localFields, with the prefix rule); src/web/review/model.ts (RUN_TEXT and KIND_LABEL for autopilot); tests/support/fake-claude.ts (autopilot and guard echo by schema); tests/support/fake-bitbucket.ts (DELETE comment with the reply refusal, open-PR list, user type).
- Behavior: spec.md sections 11.6, 11.11, the settings part of 11.12.
- Tests: db.test.ts for the part 7 migration (spec.md section 8 rules: child rows kept, foreign_key_check empty, CHECKs refuse a bogus kind, a second open changes nothing); autopilot.test.ts (draft-07 schemas, defaults, old configs parse, the prefix rule refuses "", " ", and "--"); settings test (markAi off keeps the Autopilot prefix).
- Control mutation: accept an empty prefix. AC-A15 must fail.

### WP-A2. Level 1 server: trigger, queue, run, drafts (implementer-xhigh, WA2)

- Files: src/server/sync/engine.ts (trigger rules, queue upsert, no comment_new for trigger comments); src/server/autopilot/{queue.ts, context.ts, judge.ts, routes.ts} (new); src/server/review/{jobs.ts (kind autopilot, slot, restart), catalog.ts (autopilotAgent), prompt.ts (buildAutopilotPrompt), context-files.ts}; src/server/review/drafts.ts (origin autopilot rank 4); src/server/bitbucket/provider.ts (listOpenPullRequests, author type); src/server/publish/routes.ts (post-now); src/server/inbox/queries.ts (PrRow fields); tests/autopilot/{trigger.test.ts, queue.test.ts, run.test.ts, judge.test.ts} (new).
- Behavior: spec.md sections 11.2 (draft mode), 11.3, 11.4 (without the guard phase), 11.5 (level 1 column, validation, secrets), 11.7 (autopilot agent), 11.8 (all but post guards), 11.12 (autopilot GET and PUT with off and draft, pause, activity, notes, post-now), 11.13 (autopilot_draft and the comment_new fallback), 11.14. AC-A1 to AC-A5, AC-A12 (run caps), AC-A13, AC-A16, AC-A18, AC-A19.
- Tests (fake CLI, fake Bitbucket, temp repos, a fake clock): the quiet window coalesces three comments; quiet hours hold and release; each excluded trigger kind never queues; the canary never reaches stdin; argv has no Agent tool and the autopilot schema; draft items per class; a touched user draft gets a revision; one event per run; a schema failure adds comment_new per trigger comment; a restart re-queues; the usage limit pauses.
- Control mutations: let a comment that starts with "🤖" queue (AC-A3 fails); put the note text into stdin (the canary test fails).

### WP-A3. Level 1 UI (frontend-implementer, WA3, ports 7617/7618/7619)

- Files: src/web/autopilot/{Switch.tsx, TurnOnDialog.tsx, Panel.tsx, Activity.tsx, Notes.tsx, model.ts (status sentence table), data.ts} (new); src/web/pr/PrDetail.tsx (header switch and sentence); src/web/review/ReplyDraft.tsx (writer label Autopilot, class line, "Post this reply"); src/web/settings/Autopilot.tsx (new); src/web/inbox PrRow (icon, "1 reply draft waits"); src/web/notify.ts (texts); docs/smoke-autopilot.md part 1 (new); tests/web/autopilot-model.test.ts (one test per status row); tests/e2e/autopilot.e2e.ts (new).
- Behavior: spec.md sections 11.1 (draft rows), 11.13 (UI). AC-A20 (draft part), AC-UX1 to AC-UX3, AC-UX7, AC-UX10.
- Gates: screenshots (switch with sentence, dialog, draft card, panel, Settings section), README section "Autopilot", web-design-guidelines, axe.

### WP-A4. Reply eval (implementer, WA2)

- Files: fixtures/eval/replies/<12 cases>/ (new); fixtures/eval/README.md (reply cases); scripts/eval/{run.ts, score.ts} (`--replies`); tests/eval/replies.test.ts (new).
- Behavior: spec.md section 11.15. Until WP-A5 lands, the harness scores the class and the level 1 action only. WP-A5 adds the guard path to the harness.
- Tests: the scorer with a fixed result file (a wrong auto-post counts once per case and repeat); `--replies` without `--real` exits 2; one case with the fake CLI gives the result file shape.
- Control mutation: count a drafted answer as a wrong auto-post. The scorer test must fail.

### WP-A5. Level 2 server: guard, posts, cancel, delete (implementer-xhigh, WA4)

- Files: src/server/autopilot/judge.ts (class table post column, evidence check, guard agreement, post caps, age rule); src/server/review/{jobs.ts (guard phase, phase "checking"), catalog.ts (guardAgent), context-files.ts (proposed.md)}; src/server/publish/outbox.ts (auto rows, not_before, auto checks with the fresh read, the Autopilot mark, cancel); src/server/bitbucket/provider.ts (deleteComment); src/server/autopilot/routes.ts (mode post with understood, cancel, delete); scripts/eval (guard path); tests/autopilot/{post.test.ts, guard.test.ts, delete.test.ts, no-write.test.ts} (new); tests/publish/outbox.test.ts.
- Behavior: spec.md sections 11.2 (post mode), 11.4 (guard phase), 11.5 (level 2 column, evidence), 11.7 (guard agent), 11.8, 11.9, 11.13 (autopilot_posted). AC-A6 to AC-A11, AC-A12 (post caps), AC-A14, AC-A15.
- Tests: a post after the delay with the mark; each auto check failure (new message, resolve, merge, touched draft, pause, mode off) sends no POST; guard disagreement, a bad quote, commits true, a secret, and an old comment each give a draft or a drop; cancel before and after the send; delete without a reply sends one DELETE with the version; delete with a reply gets 409 and no DELETE; a spy provider over every part 7 test sees no approve, needs work, merge, decline, resolve, or reopen call.
- Control mutations: skip the guard agreement (a guard-disagree test fails); skip the newest-message check in the drain (AC-A11 fails); skip the reply check before DELETE (AC-A10 fails).
- Depends: Gate G8 recorded.

### WP-A7. Dependency watch server (implementer, WA4 after WP-A5)

- Files: src/server/autopilot/deps.ts (new); src/server/autopilot/judge.ts (blockedBy rows); src/server/sync/engine.ts (one GET per active dependency per cycle, dependency_merged); src/server/bitbucket/provider.ts (GET one PR by project, repo, and ID, if absent); src/server/autopilot/routes.ts (dependencies); tests/autopilot/deps.test.ts (new).
- Behavior: spec.md section 11.10 (levels 1 and 2). AC-A17.
- Control mutation: accept a blockedBy number outside open-prs.md. AC-A17 must fail.

### WP-A6. Level 2 UI (frontend-implementer, WA5, ports 7627/7628/7629)

- Files: src/web/autopilot/{TurnOnDialog.tsx (mode radios), Activity.tsx (posting countdown, Cancel, Delete with its confirm), Panel.tsx (dependency line and proposal), model.ts (post rows)}; docs/smoke-autopilot.md part 2; tests/e2e/autopilot-post.e2e.ts (new).
- Behavior: spec.md section 11.1 (post rows, dependency line). AC-A20 (post part).
- Gates: screenshots (post mode sentence, activity with Cancel, dependency proposal), README update, web-design-guidelines.
- Depends: Gate G-EVAL-A passed.

### WP-A8. Level 3 for task PRs (implementer-xhigh, WA6)

- Files: src/server/tasks/{loop.ts (update step), stack.ts (merge of the target into a part branch)}; src/server/autopilot/{judge.ts (change_request to the task loop), deps.ts (update step start)}; tests/tasks/update.test.ts (new).
- Behavior: spec.md sections 11.2 (level 3), 11.10 (level 3). The push uses the part 6 lease rules. The reviewer comment follows the Gate G11 result (Q37).
- Tests: a merged dependency on a task PR in post mode runs merge, checks, and one lease push; a conflict that the fix step cannot solve blocks with "Needs you"; draft mode never starts the update step.
- Control mutation: start the update step in draft mode. Its test must fail.
- Depends: WP-B8, WP-A7, Gate G11 recorded.
