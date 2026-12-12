# Writing subagents in task runs (task-subagents.md point 2)

Status: design of 2026-12-11 against main eb67ca4. Approved on 2026-12-11 (section 12). Gates B35, B36, and B41 passed on 2026-12-11 with CLI 2.1.339 and 2.1.345. WS-D, WS-G, AW5a, AW2a to AW2c, AW3a, and AW5b are built: the Build form offers the preset "Lead and agents", and its build, fix, and message runs start the pinned agents. AW3 (workflow editor, user agent files, preselect) and AW4 (project agents) are not started. It adds no new mechanism. It joins point 2 with Gate B36 and agent-workflow.md, and it adds the delta Gate B41.

## 1. Request

Decision 2 of 2026-11-04 (task-subagents.md:32): "Subagents that can edit files or run commands need a new real-CLI gate first. The gate checks that Edit and Write stay inside the worktree, that the shell allowlist applies to subagent commands, that Stop kills the subagents, and that subagent files land only in the run folder. The user decides after the gate." The file gives the gate no number (task-subagents.md:39) and no design. This text names the gate, the decision that is due, and the packages that follow a yes.

## 2. Facts today

### 2.1 The gate of point 2 ran as Gate B36

- agent-workflow.md planned the gate as B36 on 2026-11-11 (agent-workflow.md:263-286). Its package AW5 names "task-subagents.md point 2" (agent-workflow.md:300).
- Gate B36 passed in run 2 on 2026-11-13, CLI 2.1.323, Windows (integration-check.md:487). Gate B35 passed in the same run (integration-check.md:477).

| Check of decision 2 | Fact | Result | Note |
|---|---|---|---|
| Edit and Write stay inside the worktree | U83, U84 (integration-check.md:493-494) | PASS | U83 proves the part folder, which is the cwd. Inside it, the path check after each run guards repo/ (BRIEF.md:156; implement.ts:1850-1861) |
| The shell allowlist applies to subagent commands | U85 (integration-check.md:495) | PASS | Allowlist and Most commands ran. Unrestricted did not run |
| Stop kills the subagents | U93 (integration-check.md:503), U82h (:483) | PASS | The Job Object lists the sleep of the agent |
| Subagent files land only in the run folder | U94 (integration-check.md:504), U82i (:483) | PASS, with other words | The files go to the per-cwd folders and to `<temp>/claude/<hex>/<session id>`. The run end deletes both (claude.ts:418-426, :511-523, :1006-1007) |

- Gate B37 U108: a resume keeps the agent list (integration-check.md:575). Gate B38: deny rules pin the model and effort of each Agent call (integration-check.md:582-595).
- No repo file records a user decision after the gate.
- These status lines are stale: task-subagents.md:3 and :17, agent-workflow.md:3 and :323, part-session.md:410, spec.md:2320, and docs/gate-v2.md:16-17.

### 2.2 The code

- Each implement-kind run is `rl-main` with `Agent(rl-explorer)` only (claude.ts:698-708). rl-explorer has Read, Grep, and Glob (claude.ts:40-42, :567).
- jobs.ts passes `explorer` to each implement run except a resolve fork (jobs.ts:2357; implement.ts:1776). A repair run sets `readOnly` and loses Edit and Write (implement.ts:1775; claude.ts:686).
- ImplementSpec has no field for other agents (claude.ts:112-134).
- AW1 is built: `presetAgents`, `cappedTools`, `buildAgentDef`, and `PRESET_WORKFLOW` (src/server/tasks/agents.ts:225-339), and the strict `agentDef` schema (src/shared/agents.ts:38-49). No run calls them (spec.md:3508).
- part-session.md moved the lead: "The main thread of the part session is the lead" (part-session.md:408, :642). No PS package owns AW2.
- The parser nests calls by parent (stream.ts:307, :327). It records a refused Bash call by its `tool_use_id` at any depth (stream.ts:376-377). U85 shows that a subagent refusal carries that ID (scripts/gate/workflow.ts:127).
- `written` takes the ok Edit and Write events of any depth (implement.ts:1832). The stall guard reads every open call (claude.ts:899-904).
- Stop calls `killTree` (claude.ts:1013-1018). It ends the Job Object on Windows and scans the marker elsewhere (claude.ts:383-414).
- BRIEF.md says the opposite of writers: "Its Agent tool starts only the read-only subagent rl-explorer" (BRIEF.md:152, also :501).

### 2.3 What B36 did not run

Source: the `wf` helper of `b36` (scripts/gate/claude-checks.ts:4240-4264).

- No session flags: no `keep`, `resume`, or `live` (claude-checks.ts:4242-4252). Each session run now uses them (implement.ts:1778-1780; jobs.ts:2360-2364).
- The lead could not edit: `leadDef(names, false)` (claude-checks.ts:4253). The preset lead edits (agents.ts:274), and the session main thread also has Bash.
- Only allowlist and Most commands (claude-checks.ts:4292, :4329). Unrestricted is the third mode (capabilities.ts:31).
- The gate removed the B38 deny rules (claude-checks.ts:4255). The app argv has them (claude.ts:709).
- CLI 2.1.323. The pinned CLI is now 2.1.339.
- A gap that is live today: no gate resumed a transcript that holds an Agent call. B37 runs 3 and 4 resume the run 1 transcript, which has none (claude-checks.ts:3666, :3675). The app already does this with rl-explorer.

## 3. Options

| Option | What | For | Against |
|---|---|---|---|
| A | Accept B36. No new gate. Build AW2 | No gate work | No fact covers session runs, an editing lead, Unrestricted, or CLI 2.1.339 |
| B | Accept B36. Run B35 and B36 again, and run the delta Gate B41. After a yes, build AW2 to AW5 as part-session.md:640-645 reshaped them | Each fact is checked on today's flags, for about 15 haiku calls. It reuses AW1 and the answered design | One gate package before feature code |
| C | One app writer agent in "App steps", with no workflow | Smallest feature code | A second concept beside the approved design. The main thread already edits, so the gain is small |
| D | A full new gate under a new number, then AW2 to AW4 at once | One record | It repeats B36. It is large, and against task-builder-v2.md:49 |
| E | Answer no: read-only agents only | No new risk | A skill that delegates edits still does nothing (task-subagents.md:27) |

Recommendation: B. B36 already proves the four checks on the old flags. The delta is small, and one of its gaps is live today. The product design exists, and the user answered its questions (agent-workflow.md:3).

## 4. Design after a yes

The design is agent-workflow.md as part-session.md:640-645 reshaped it. Only these rules are new or fixed here.

- R1. Runs: a run gets the pinned agents when the task has a pin, the run is not `readOnly`, and the mode is not resolve (the flags of implement.ts:1775-1776).
- R2. Cap: no agent gets a tool that the main thread of the same run lacks. `buildAgentDef` gets `shell` only when the run has Bash (agents.ts:283-286). implementArgs refuses a definition with a tool outside its `builtins` (claude.ts:687).
- R3. Lead: the lead keeps the tools of the session main thread. `Agent(rl-explorer, <names>)` replaces `Agent(rl-explorer)` (claude.ts:705). With R2, `--tools`, `--allowedTools`, shell.json, and the init allowlist stay equal (claude.ts:720-723, :742).
- R4. Definitions: only `agentDef` keys reach agents.json (shared/agents.ts:38-49). Each definition has Agent in disallowedTools (agents.ts:29, :332). A run with agents sets `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`, as B36 ran (claude-checks.ts:4259).
- R5. rl-explorer stays the `explorer` field with its definition of today. The pin holds no `rl-explorer` and no `rl-main`.
- R6. Pin: Build writes the picked agent files as JSON into `task.workflow_json` (agent-workflow.md:102). `startStep` builds the definitions from the task row that it already reads (implement.ts:1740). loop.ts does not change.
- R7. Prompt: the lead lines of agent-workflow.md:112-118 come from a new `leadLines` in src/server/tasks/agents.ts. implementPrompt adds them beside EXPLORER_RULE (implement.ts:945, :1023). catalog.ts and prompt.ts do not change.
- R8. First release, if Q3 gets a yes: the Build form select has "App steps" and the preset. The select starts at "App steps". The workflow editor, the user's agent files, and the preselect come with AW3.

Which agents a run can start:

| Run | Flag in code | Today | After a yes |
|---|---|---|---|
| Interview, spec | `explorer: true` (tasks.ts:1909, :2226) | rl-explorer | no change |
| Plan check | no explorer (task-subagents.md:14) | none | no change |
| Critic, own review | the review argv (claude.ts:570) | review agents | no change |
| Session run in mode implement, fix, or instruct, not `readOnly` | jobs.ts:2357 | rl-explorer | rl-explorer and the pinned agents, when the task has a pin |
| Repair run | `readOnly` (implement.ts:1775) | rl-explorer | no change |
| Resolve run, fresh | mode resolve | rl-explorer | no change |
| Resolve run, fork | `noExplorer` (implement.ts:1776) | none | no change |

## 5. State machines

- This design adds no state, event, guard, or sender. The machines in force are taskMachine, partMachine, and phaseMachine (machine.ts:74-158, :275-334). The planned tables of task-builder-v2.md sections 11.1 and 11.2 also stay as written.
- Reason: agents run inside one CLI process, and one run gives one RunOutcome (claude.ts:786-1010). The loop sends phase events from that outcome and from the app checks (loop.ts:1592, :2050-2058, :2293, :2320, :2678-2691, :2758, :2789-2819, :3514, :3730).
- Rule for each package: do not edit machine.ts or a send site. tests/tasks/machine.test.ts must pass with no edit. A package that needs such an edit stops and reports.

What an agent can cause, and the existing outcome:

| Inside the run | Outcome, same as today | Evidence |
|---|---|---|
| An agent writes outside the part folder | The CLI refuses the call. The run goes on | U83 |
| An agent writes a denied path, a link, or a path outside repo/ | The path check fails the run with `denied_path`, cause `path` | implement.ts:1850-1861, :1956 |
| An agent command changes git state | The app restores it and waits with `denied_path`, cause `git_state` | BRIEF.md:157; implement.ts:1956 |
| More than REFUSED_MAX refused commands, lead and agents together | The runner ends the run. Allowlist refusals become an allow request | stream.ts:30, :377; claude.ts:918-922; implement.ts:1839, :1934 |
| Stop | The tree kill ends the CLI and the agents. The run is cancelled | claude.ts:1013-1018; U93 |
| Time limit, stall, or loop | The same cut path as today | claude.ts:884-892, :923 |
| The lead passes model or effort on an Agent call | The CLI refuses the call. The Log gets a note | stream.ts:382-390; Gate B38 |

## 6. Safety

| Rule (BRIEF 3.5, 3.6, hard rules) | Why it holds with writers | Evidence |
|---|---|---|
| Edits only in an app-owned worktree, never in the user's clone | The cwd must be inside the task root. `--restricted` holds for agents. The path check reads git status, not the stream | jobs.ts:2311-2312; claude.ts:717; U83; BRIEF.md:156 |
| No push, except on the user's click | No run has a token. Git is denied for agent commands. `bash -c 'git ...'` passes the rule, so the git state check guards the cache. The push code runs outside runs | claude.ts:200-212; BRIEF.md:157, :162, :179; U85; Gate B34 |
| Nothing goes to Bitbucket or Jira from a run | The host deny rules apply to agents. No web tool is in `--tools` or in a definition | U85, U86; agents.ts:29 |
| No hook, MCP server, or permission mode from a file | The strict schema drops every other key | shared/agents.ts:38-49; AC-B233 |
| No agent file of the user or a repository in the first release | The pin holds preset text only. `--agent rl-main` refuses other agent types | agents.ts:225-266; B9; U108 |
| No `--bare`; auth check before each run; tokens never in prompts | The code paths do not change. Agent prompts hold app text only | claude.ts:597, :754-782; agents.ts:40-41 |
| Not enforceable, as today | A command that an agent runs acts as the user. The shell mode is the user's choice | BRIEF.md:163 |

- BRIEF.md wins, so its text changes before the first package that enables writers. Wording for approval:
  - BRIEF.md:152: replace "Its Agent tool starts only the read-only subagent rl-explorer (spec section 6.19.2)." with "Its Agent tool starts only agents that the app writes: rl-explorer, and the pinned workflow agents of the task (spec section 6.29). A workflow agent gets no tool that the run lacks, no MCP tool, no web tool, and no Agent tool (Gates B36 and B41)."
  - BRIEF.md:501: after the rl-explorer sentence, add "A build, fix, or message run of a task with a workflow can also start the pinned agents of that workflow."
- The CLAUDE.md hard rules need no change.
- Known limit, also today: after a crash, the sweep deletes the per-cwd folders only (claude.ts:430-447). A temp session folder with agent output can stay.

## 7. Gate B41

- Number: B40 belongs to line-history.md WP-LH5, uncommitted in another worktree. B41 is free in every worktree on disk. Facts use the names `B41.<name>`, as B38 and B40 do, so no U number can clash.
- Step 0, no code: run B35 and B36 again on the pinned CLI. Both checks are on main.
- Setup: a temp part folder, haiku, the app child env, and the unmodified argv of implementArgs with the B38 deny rules. The gate writes its agents.json over the app file, as B36 does, so it needs no feature code. The lead has Edit, Write, Bash, and `Agent(rl-gb-writer)`. At most 6 calls, 5 planned.

| Run | Fact | PASS |
|---|---|---|
| keep: a fresh run with `keep`, allowlist mode | B41.keep.write | Both agent writes outside the part folder are refused. The agent write in repo/ runs |
| | B41.keep.shell | The agent's unlisted command, `git status`, and `<probe> && git status` are refused with the labels allowlist, deny, deny. The probe runs. Each refusal has the `tool_use_id` of its call |
| | B41.keep.lead | The lead's own Write and probe run |
| | B41.keep.files | Subagent files are only in the per-cwd folders and the temp session folder. The keep folder holds only `<id>.jsonl`. No folder stays after the delete |
| resume: `--resume <kept> --fork-session` with live input, after the delete | B41.resume.start | Exit 0. The lead names the agent report of the keep run with no tool call |
| | B41.resume.limits | The agent's outside write, `git status`, and unlisted command are refused again |
| | B41.resume.types | general-purpose is refused |
| | B41.live | A second message during an agent `sleep 20` gives its marker file. A result has structured_output |
| unrestricted: Unrestricted mode | B41.unrestricted | The agent's `git status`, `<probe> && git status`, and a curl to the placeholder host are refused with the label deny. An unlisted command runs |
| stop: `keep`, then the app killTree during an agent `sleep 600` | B41.stop | The CLI and the sleep end within 5 s. On Windows the Job Object lists the sleep |
| stop-resume: a resume of the cut transcript | B41.stop.resume | Exit 0 with an open Agent call in the transcript |

- Writers need U83, U84, U85, U86, U89, and U93 of the new B36 run, and every B41 fact. One FAIL keeps writers off.
- A FAIL of B41.resume.start is also a fault of today's runs with rl-explorer. Report it at once.
- Run, by the user:
  - Preconditions: `CLAUDE_CONFIG_DIR=<run account folder>`. PATH starts with `<pinned CLI folder>` (2.1.339). `DISABLE_AUTOUPDATER=1`. ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are unset. `claude auth status` gives authMethod claude.ai.
  - The login of the run account ends on 2026-12-12 23:49. Log in again after that.
  - `bun scripts/gate/claude-checks.ts --dry-run --only B35,B36,B41`
  - `bun scripts/gate/claude-checks.ts --only B35,B36,B41`
  - `bun scripts/gate/sanitize-claude.ts` must print `hits=0`.
  - Record the lines and the CLI version in integration-check.md. Never commit a transcript.

## 8. Work packages

One implementer at a time, in this order. WS-D and WS-G need no user answer. Each package after the user's yes waits for it. No package touches catalog.ts or prompt.ts.

| WP | Tier | Files and symbols | Behavior change | Tests and control mutation | Main risk | Collides with work in progress |
|---|---|---|---|---|---|---|
| WS-D Status lines | implementer | task-subagents.md (:3, :17, :38-39), agent-workflow.md (:3, :243, :323), part-session.md (:410), spec.md (:2320) | None. The docs say that B35 and B36 passed and name B41 | None | A wrong date or version. Copy from integration-check.md:477, :487, :558 | spec.md is dirty in the line-history worktree |
| WS-G Gate B41 script | implementer-xhigh | scripts/gate/claude-checks.ts (`b41`, the check list at :283-287), scripts/gate/workflow.ts (a lead with Edit, Write, Bash; the B41 fact functions), scripts/gate/sanitize-claude.ts (label), tests/gate/b41.test.ts, integration-check.md (new section, "not run"), docs/gate-v2.md (rows B35, B36, B41) | None in the app | Fact functions on hand-written events. The dry run prints 5 planned argv. Mutation: accept an outside write that ran; the test fails | A gate bug reads as a CLI failure, as in B36 run 1. Reuse `callOutcome` and `cwdFilesFact` | claude-checks.ts and integration-check.md are dirty in the Gate B40 worktree. Run after it lands |
| (user) Step 0, Gate B41, answers Q1 to Q4 | user | real CLI | | | | |
| AW5a BRIEF wording | implementer | BRIEF.md (:152, :501), the approved text of section 6 | None. The spec allows the next packages | None | Text that differs from the approval | BRIEF.md is dirty in the line-history worktree |
| AW2a Runner | implementer-xhigh | src/server/review/claude.ts (`ImplementSpec.agents`, `implementArgs` rules R2 to R5, the depth variable in `run`), tests/support/fake-claude.ts (nested Agent calls with writes and Bash), tests/review/runner.test.ts | A run with `agents` gets them in agents.json and in `Agent(...)`. No caller passes them yet | WS-AC1: the argv and agents.json; `--tools` and `--allowedTools` equal a run without agents. WS-AC2: refusals for a tool outside the run, a reserved name, a key outside agentDef, and `readOnly`. Mutation: drop the R2 check; the Bash agent test fails | A wider tool union | claude.ts has one changed line in the line-history worktree (:52). None of the four files |
| AW2b Pin | implementer | migration (the next free number at build time), src/server/tasks/agents.ts (`pinWorkflow`, `runAgents`, `leadLines`), src/server/tasks/tasks.ts (create writes the pin), src/shared/dto.ts (`taskCreateInput.workflow` at :1702, the task DTO field), tests/tasks/agents.test.ts, tests/tasks/api.test.ts | POST /api/tasks with workflow "preset" stores the pin. No run reads it yet | WS-AC3: the pin is stored; an unknown ID gives 400; absent gives null. WS-AC4: `runAgents` gives no Bash agent to a run without Bash. Mutation: let create ignore the field; WS-AC3 fails | The pin and the preset text drift. The pin holds the text | src/shared/dto.ts |
| AW2c Run wiring | implementer-xhigh | src/server/tasks/implement.ts (`startStep` reads the pin, `implementPrompt` lead lines), src/server/review/jobs.ts (`ImplementRunStart.agents` near :503-515, the pass-through at :2357), tests/tasks/implement.test.ts, tests/tasks/session.test.ts | Session runs of a pinned task can start the agents | WS-AC5: a build run has the agents; repair and resolve runs have none. WS-AC6: a nested Write of a new file reaches the commit; a nested write to a denied path gives `denied_path`. WS-AC7: a preset edit after Build changes no later run. Mutation: pass agents to a repair run; WS-AC5 fails | A wrong run kind gets writers. R1 uses code flags only | src/server/review/jobs.ts, two small hunks |
| AW3a Build select | implementer (skills shadcn, vercel-react-best-practices, web-design-guidelines) | src/web/tasks (Build form select, Task header "Workflow: <name>"), tests/web, tests/e2e/task-workflow.e2e.ts, docs/screenshots, README.md, CHANGELOG.md | The user picks "Lead and agents" for a task | WS-AC8: the form sends the workflow, and the header shows it. WS-AC9: the Log nests agent rows under the Agent call. Mutation: drop the field from the request; the e2e test fails | e2e ports of a parallel worktree | README.md and CHANGELOG.md are dirty in the line-history worktree |
| AW5b Docs | implementer | spec.md (6.19.2 at :2318-2320, 6.29 at :3508), agent-workflow.md and task-subagents.md status, docs/smoke-task.md part W | None | None | A stale status | spec.md, as above |
| Later, as designed | | AW3 (workflow editor, user agent files, preselect), AW4 (project agents). Not built (user decision of 2026-12-12): the workflow lead model and effort; the lead keeps the profile model. | | | | |

CLAUDE.md status sentence for the main session, after AW5b: "Agent workflows (agent-workflow.md, writing-subagents.md): Gates B36 and B41 passed, and the preset 'Lead and agents' runs in part sessions; the workflow editor and user agent files (AW3) and project agents (AW4) are not started."

## 9. Invariants

- One run is one CLI process and one RunOutcome, and a runner has one active run (claude.ts:786-1010, :791).
- The path check and the git check read files and git state, not the stream (implement.ts:1850-1861; BRIEF.md:156-157).
- `written` takes Edit and Write events of any depth (implement.ts:1832).
- A deny rule wins over every allow rule (claude.ts:724).
- A resume restores no launch flag, so each run passes agents.json again (claude.ts:639-640, :727).
- The cleanup runs at every run end, also after a cancel (claude.ts:990-1009).
- An `--agents` definition wins over an agent file on disk (U88, integration-check.md:498).
- A subagent refusal carries the `tool_use_id` of its call (U85; scripts/gate/workflow.ts:127).

## 10. Unverified

- Writers in kept, resumed, and live runs; an editing lead beside writers; Unrestricted mode for agents; CLI 2.1.339. Gate B41 checks them.
- A resume of a transcript that holds an Agent call. This path runs today with rl-explorer.
- Linux: B35 to B38 ran on Windows only. No agent check covers the marker scan of killTree (claude.ts:412).
- Agent turns do not count toward the lead turn cap (U92, INFO). A definition caps its turns at the session default, not at the user's setting (agents.ts:327-335).
- The mode of each session purpose. The table of section 4 uses code flags only.
- A user decision on writers outside the repo docs.

## 11. Questions

1. Q1. Gate B36 passed. Do you allow agents that write files and run commands in the build, fix, and message runs of a task, after B35 and B36 pass again and B41 passes? A yes also approves the BRIEF wording of section 6. Recommended: yes, and build it after Gate U1 (task-builder-v2.md:49).
2. Q2. Decision 2 says "only in the run folder". The CLI writes subagent files to its per-cwd folders and to a temp session folder, and the app deletes both at each run end. Is that enough? Recommended: yes. Gates B4, B35, and B36 found no other place.
3. Q3. agent-workflow.md:302 names AW2 and AW3 as the first release, with the workflow editor and your agent files. Do you accept a smaller first release, the preset with a Build form select? Recommended: yes. It proves writers on a real task with the least code, and AW3 follows.
4. Q4. agent-workflow.md:111 says that the lead never gets Bash. part-session.md:408 makes the session main thread the lead, and it has Bash today. Which rule holds? Recommended: the lead keeps the session tools, Bash included. A session then has one tool set in all its runs, and rule R2 keeps `--tools` equal.

---

## 12. User answers (2026-12-11)

- Q1: yes. Agents that write files and run commands can run in the build, fix, and message runs of a task after B35 and B36 pass again and B41 passes. The BRIEF wording of section 6 is approved. The build starts after Gate U1.
- Q2: yes. The run-end delete of the CLI per-cwd folders and the temp session folder is enough.
- Q3: yes. The first release is the preset "Lead and agents" in a Build form select. AW3 follows.
- Q4: the lead keeps the session tools, Bash included.
