# claude.ai connectors in the profile MCP list (design, 2026-12-08)

Status: designed and approved. WP-CN0, WP-CN1, and WP-CN2 are built. WP-CN0: `bun scripts/gate/claude-checks.ts --only B39` runs gate B39. WP-CN1: the listing, the routes, and the run flags. WP-CN2: the UI, the e2e test, README, and CHANGELOG. Gate B39 run 2 passed on 2026-12-09, so path R2 holds (integration-check.md "claude.ai connectors"). The U123 form without a tool call has not run live. Section 9 holds the user answers of 2026-12-08.

User request (2026-12-08): the claude.ai connectors do not show in the MCP list of a review profile. The app must support them.

## 1. Root cause

- List: `readUserServers` (src/server/review/user-mcp.ts:66-80) reads only the top-level `mcpServers` of the Claude config file. `readServers` (:107-139) adds the servers of enabled plugins. `discoverMcpServers` (:141) and `GET /api/mcp-servers` (src/server/app.ts:83) return only these. Claude Code fetches connectors from claude.ai at startup with the login, so no file holds them. `claude mcp get` shows them as "Scope: claude.ai config".
- Run: `prepare`, `resumeArgs`, and `implementArgs` pass `--strict-mcp-config` (src/server/review/claude.ts:597, 651, 710). integration-check.md:21 and :189 record that this flag removes connectors. CLI 2.1.339 also says that claude.ai connectors are not loaded when MCP servers are restricted to an explicit config.
- Names and tools: the name "claude.ai <Name>" fails `NAME` (claude.ts:45) and `mcpServerId` (src/shared/dto.ts:144). `entryOf` (user-mcp.ts:47-63) knows only stdio, http, and sse. `listUserTools` (user-mcp.ts:170) connects to the server itself. For a connector, that needs the claude.ai login token, and the token rule forbids that. So connector tools can come only through the CLI.

## 2. CLI sources for connector data

Checked with CLI 2.1.339 in an empty temp folder, or in the docs.

| Source | What it gives | Use |
|---|---|---|
| `claude mcp list` | Text lines with the name, the upstream URL, and "Connected" or "Needs authentication". No JSON option and no tools. The URLs hold account IDs. | Not used |
| `claude mcp get "<name>"` | The scope "claude.ai config" and the status. No tools. | Not used |
| `claude mcp login "<name>"` | Signs in to a connector from a shell. | Text of the sign-in hint |
| `~/.claude.json` | No connector entries. Only an undocumented history array. | Not used |
| `init` event: `mcp_servers`, `tools` | Names only, with no read-only marks. It comes only in a run without strict mode, after the first user message, so it costs a model call. | Not used for the list |
| Control request `mcp_status` (Agent SDK `mcpServerStatus()`) | Per server: name, status (connected, failed, needs-auth, pending, disabled), scope `claudeai`, tools with `annotations {readOnly, destructive, openWorld}`, and `config`. For a connector, `config` is `{type: "claudeai-proxy", url, id}`. | The only source with tools and marks. The wire format is unverified (gate B39). |
| `ENABLE_CLAUDEAI_MCP_SERVERS=false`, setting `disableClaudeAiConnectors` | Turn the connector fetch off. | `childEnv` passes the env variable. `--restricted` ignores the user settings file, so the app reads that setting itself. |

## 3. Design

### D1. Pick ID

- The ID uses the CLI name rule: each character outside `[A-Za-z0-9_-]` becomes `_`. "claude.ai Example Docs" becomes `claude_ai_Example_Docs`.
- That ID passes `mcpServerId` and `NAME`. Tool names become `mcp__claude_ai_Example_Docs__<tool>`, as in a Claude Code session. The `McpPick` schema does not change.
- On a name clash, a user server, a plugin server, or a reserved app name wins, and the connector drops. `readServers` already uses this rule (:106, :122). If two connectors map to one ID, the first one wins. An ID longer than 128 characters drops.

### D2. Listing

- A new `listConnectors(command, ...)` goes in src/server/review/connectors.ts.
- It starts the CLI in an empty temp folder with `childEnv()`: `-p --input-format stream-json --output-format stream-json --verbose --restricted --tools "" --settings <allowlist> --no-session-persistence`. It sends no prompt, so no model call starts.
- The allowlist is `allowedMcpServers` with `serverUrl` `https://*`. Gate B39 run 2 showed that it keeps the connectors once the listing polls until `connectorsPending` clears (U121.allowlist). The run 1 FAIL came from the early stop of the listing. The gate saw it stop the `--mcp-config` stdio stub. That it also stops the stdio servers of plugins follows from the `serverUrl` rule and is not gate-tested.
- It sends the `mcp_status` control request. It asks again every 500 ms while the reply has `connectorsPending` true or a pending connector row. It stops after 30 s. Then it closes stdin, ends the process tree, and deletes the folder, as `listUserTools` does (:214-224). No reply, or `connectorsPending` still true at 30 s, raises `McpListError`. A row that is still pending at 30 s comes back as pending, and a run treats it as not connected.
- A zod parse keeps only rows with scope `claudeai`. From those rows it keeps the name, the status, the tools (name, description, marks), and `config` only when the type is `claudeai-proxy` with an https URL and a string ID. Every other row and field drops in the parse. Raw lines never reach the log. The row `error` text never leaves the module.
- Tools come only from rows with the status connected. So the `authenticate` and `complete_authentication` tools of a connector that needs a sign-in can never be picked. A connected row without a usable `claudeai-proxy` config reads as failed, because a run cannot load it.
- The label loses Unicode control, format, and line separator characters before it goes into gap lines, logs, or DTOs. The ID keeps the D1 rule on the raw name.
- When the CLI exits with no reply, the read of its last lines waits at most 1 s. A child that keeps the stdout handle cannot hold the listing.
- The marks map as `readOnlyHint = readOnly ?? null` and `destructiveHint = destructive ?? null`. Fact U120 sets the final rule.
- It returns an empty list when the user settings file sets `disableClaudeAiConnectors` to true.
- The process runs no turn, so no tool can run. This is also true when a stdio server starts.

### D3. Plumbing

- `ReviewJobs` gets a `connectors()` method. It runs `check()` first, which checks the CLI version and that `authMethod` is claude.ai (hard rule). Then it calls `listConnectors` with the checked command. Calls at the same time share one process. Tests pass the fake CLI through `runnerCommand`.
- New route `POST /api/mcp-connectors`. It is a POST because it starts a process, so it needs the session token (app.ts:84). It returns `McpServerDto` rows with `source: "claudeai"`, `label`, `status`, and `tools`. It never returns the URL or the ID.
- `POST /api/mcp-servers/:name/tools`: when the name is not in `readServers()` and starts with `claude_ai_`, the route looks in `connectors()`. Another missing name gets 404 and starts no listing. For a connector that needs a sign-in, it returns 409 with "Sign in to <label> in Claude Code first." For another connector that is not connected, it returns 409 with "Claude Code could not connect <label>."

### D4. Run flags (path R2, decision fact U122)

- Keep `--strict-mcp-config`. At run start, `userServers` calls `connectors()` once, and only when a pick is not in `readServers()` and its ID starts with `claude_ai_` (U119 and D1: each connector ID has this prefix).
- For a connected connector pick it adds `servers[ID] = { user: {type: "claudeai-proxy", url, id}, tools: chosen, deny: the other tools }`.
- `writeMcp` (claude.ts:519) writes the entry as it is. `--allowedTools` and the agent tool lists name each ticked tool. `--disallowedTools` names the others (claude.ts:543-546, 604). There is no wildcard.
- The init check (claude.ts:623, BRIEF.md:446) still ends any run that lists an unexpected tool.
- jobs.ts:970 marks the connector as remote, because its type is not stdio. So the prompt rule for remote servers applies.
- When a picked connector cannot join, the run starts without it and adds one gap line: "MCP server claude.ai X: needs sign-in in Claude Code", "...: Claude Code could not connect it", "...: not found in Claude Code", or "...: unavailable (<fixed reason>)". A pick stores only the ID, so the last two lines name the ID. Only a missing pick with the `claude_ai_` prefix gets these two lines. Each other missing pick keeps "not found in the Claude config", also when the listing fails.
- Implement runs get the same servers, because `profileServers` also feeds them (`implementArgs`, claude.ts:687).

### D5. Safety

- Reuse `mcpToolSafety` (dto.ts:162) with no change. `destructive` true or `readOnly` false: blocked. `readOnly` true: ticked by default on a new pick. No mark: "unmarked", which needs the confirm dialog (ReviewProfiles.tsx:1773-1777, profiles.ts:605).
- Each run checks the marks again (user-mcp.ts:259-266).
- Each tool is named one by one. There is no wildcard (Gate B9).
- No warning for tool names that look like a write. It is a heuristic, and the blocked and unmarked rules already cover it.
- Claude Code removes connector tools that the organization blocks. In `-p`, it denies "ask" tools.

### D6. UI

- The dialog shows a second list, "claude.ai connectors", after the servers from files. Its line says "From your claude.ai account. Claude Code connects them with your login." Each row shows the label and the subtitle "claude.ai connector".
- Needs sign-in: the row says "Sign in first: run /mcp in Claude Code, or `claude mcp login "<name>"`. Then select Check again." The pick box is off unless the connector is already picked. There is no tool list.
- Failed or pending: the row says "Claude Code could not connect to this connector."
- Loading: "Loading claude.ai connectors…". Error: "Could not list your claude.ai connectors: <reason>." A "Check again" button runs the listing again.
- The query is a TanStack POST with `staleTime` Infinity and `retry` false. It runs when the dialog opens, or when a pick is missing from the file list. While it loads, the "Not found" chips wait. Its result also fills the cache of `["mcp-tools", ID]`.
- The chips and the Advanced fold show the label, plus "(needs sign-in)" when that applies.
- "Copy to all profiles" copies picks as they are (profiles.ts:421), so it needs no change. Profile upgrades skip MCP picks (BRIEF.md:461), and Duplicate copies them, so neither needs a change.

### D7. Token rule

- The claude.ai login token stays inside the CLI. The app never reads it.
- The connector URL and ID are account IDs, not credentials. They go only into the run's mcp.json, which is owner-only and deleted with the run folder (claude.ts:538). They never go into SQLite, localStorage, logs, URLs, prompts, or DTOs.
- `mcp_status` rows of user servers can hold headers with secrets. The parse drops them. A test proves that a secret header never reaches a DTO or the log.
- Error texts are fixed and hold no URL.
- Gate raw output is redacted: labels become "claude.ai C1", and no URL or ID stays. It stays in `.gate0/`, which git ignores.

## 4. Gate B39: unverified facts

The gate follows the pattern of `scripts/gate/session.ts` and `claude-checks.ts`. It does not change the user's config. It makes at most 2 model calls, both on haiku. It needs one connected connector with a read-only tool. Without one, U122 becomes INFO "no candidate".

Run 1 (2026-12-08, CLI 2.1.339): U118 and U120 passed, and U119 holds by the run without the allowlist. U121 failed, because the `https://*` allowlist also stops every connector. U122 and U123 did not run, because the gate read the allowlist listing. The fixed gate lists without the allowlist and tests `deniedMcpServers` for U121. Results: integration-check.md "claude.ai connectors".

Run 2 (2026-12-09, CLI 2.1.339): U118, U119, U120, U121, and U122 passed. U121.allowlist and U123 are INFO: the allowlist keeps the connectors, and the connector is connected in the live init. Run 2 called the connector tool in U123 too. The gate now denies every connector tool in U123. That form has not run.

| Fact | Gate step | If false |
|---|---|---|
| U118 (decision): `-p --input-format stream-json` answers `mcp_status` before any user message. It exits on stdin EOF with no `assistant` or `result` event. | Start the D2 command without settings. Send a `control_request` with the subtype `mcp_status`, once after an `initialize` request and once without. Record the reply keys, the event types, and the exit code. | No source gives tools without a model call. Ask the user: list names and status from `claude mcp list` with no tool picks, or drop the feature. |
| U119: connector rows have scope `claudeai`, the name "claude.ai <Name>", and a status. Connected rows have tools. `config.type` is `claudeai-proxy` with the keys `url` and `id`. | Read the U118 reply. Record counts per status, key names, the config type, and the tools of a row that needs a sign-in. Record no values. | No scope field: find connectors by `config.type`. No `config`: path R2 cannot work, so use the U122 fallback. |
| U120: a missing mark comes as absent, not as false. | Run with `--strict-mcp-config` and `--mcp-config` that points at `stub-mcp-server.ts` in a new three-tool mode: one tool with `readOnlyHint` true, one with `destructiveHint` true, and one with no mark. Send `mcp_status` and record the marks of each tool. | Read `readOnly: false` as null unless `destructive` is true. A tool marked `readOnlyHint: false` is then unmarked, not blocked. Tell the user. |
| U121: `deniedMcpServers` with a `serverName` entry for each config server stops stdio servers and keeps connectors. Run 1 tested the allowlist `serverUrl: "https://*"` instead, and it failed. | Without strict mode, pass `--mcp-config` with the stub, once with the deny list and once with no settings. The deny list names the stub and each `mcpServers` key of the user config. The stub must connect only without the deny list. The count of connected connectors must be the same in both runs. An INFO line keeps the allowlist result. | Accept that stdio servers of the user config start in the empty folder. |
| U122 (decision): a strict run with a `claudeai-proxy` entry loads exactly that connector. | Use the runner flag set. mcp.json holds `claude_ai_C1` with the config of the first connected row that has a read-only tool. `--tools Read`, `--allowedTools` Read plus that tool, `--disallowedTools` the other tools, `--model haiku`, `--max-turns 2`. The prompt asks for one call of that tool with an empty input. Expect `claude_ai_C1` connected in `init.mcp_servers`, exactly the connector's tools in `init.tools`, and one `tool_result`. An argument error also counts. | Fallback R1: drop strict mode for runs with a connector, and pass an `allowedMcpServers` settings file for every server of the run. R1 needs its own gate for the name clash between `--mcp-config` and the config file. It changes BRIEF.md:437, 438, and 441. Ask the user. |
| U123 (INFO): the U122 setup with `--input-format stream-json` shows the connector as connected in `init`. | The U122 setup with the prompt sent as a stdin user line. Every connector tool is denied, only Read is allowed, and the prompt asks for no tool call, so U122 stays the one tool call. | No code change: `unavailable()` (judge.ts:211-217) writes a gap line for follow-up and live runs. |

## 5. WP-CN0: gate B39 (tier implementer)

- Files: scripts/gate/connectors.ts (new helpers with no side effects: command line, request lines, reply parse and redaction, fact checks), scripts/gate/claude-checks.ts (B39 wiring), scripts/gate/stub-mcp-server.ts (three-tool mode chosen by an argument), tests/gate/b39.test.ts, docs/gate-v2.md (part B39), integration-check.md (rows U118 to U123 as OPEN).
- Tests: the fact checks run on made-up replies. `--dry-run` prints the command lines and starts no process.
- Control mutation: let the U118 check accept a `result` event. The test "a model call fails U118" must turn red.
- No README or CHANGELOG change, because users see nothing new.
- Then the gate runs: `bun scripts/gate/claude-checks.ts --only B39`. WP-CN1 waits for U118, U119, and U122.

## 6. WP-CN1: server, listing and run (tier implementer-xhigh)

- Files: src/shared/dto.ts (`source: "claudeai"`, `label`, `status`, a connector DTO with tools), src/server/review/connectors.ts (new), src/server/review/claude.ts (the `claudeai-proxy` entry type in the spec union, kept out of `listUserTools`), src/server/review/user-mcp.ts (connector branch in `userServers`), src/server/review/jobs.ts (`connectors()`, wiring in `profileServers`), src/server/app.ts (new route, fallback in the tools route), tests/support/fake-claude.ts (answer `mcp_status` from scenario rows, with a pending row that changes on the second ask), tests/review/connectors.test.ts (new), tests/review/user-mcp.test.ts, tests/review/runner.test.ts, tests/review/jobs.test.ts, BRIEF.md:441-444 plus one line on the connector listing.
- Tests:
  - Only connector rows come out. A user row with a secret header never reaches a DTO or the log.
  - The ID rule and the clash rules work.
  - Tools come only from connected rows.
  - The mark mapping follows U120.
  - The disable setting gives an empty list.
  - A timeout raises `McpListError` with no URL in it.
  - The command line has no `--strict-mcp-config`, no prompt, and an empty cwd that is deleted afterwards.
  - The listing runs only when a pick is not in the config file.
  - mcp.json gets the `claudeai-proxy` entry. `--allowedTools` and `--disallowedTools` list each tool, and strict mode stays.
  - The gap lines appear. `used.remote` is true for a connector.
- Control mutations, each must fail a test: remove the scope filter; allow `mcp__<key>` as a wildcard; skip the status check.

## 7. WP-CN2: UI, e2e, docs (tier implementer)

- Files: src/web/settings/ReviewProfiles.tsx (connectors hook, list merge, connector list in the dialog, row states, Check again, chip labels), tests/e2e/serve.ts (scenario rows: "claude.ai Example Docs", connected, with `search` read-only, `create_page` destructive, and `lookup` unmarked; "claude.ai Example Tracker", needs sign-in; one user row with a secret header), tests/e2e/m4.e2e.ts, README.md (profile MCP paragraph), CHANGELOG.md (one Unreleased bullet).
- New e2e test "a claude.ai connector picked in the dialog gets only its ticked tools in the run". It checks that:
  - the connector list shows both connectors;
  - "claude.ai Example Tracker" shows the sign-in text and no tools;
  - `create_page` is blocked, and `lookup` asks for a confirm;
  - the argv `--allowedTools` holds `mcp__claude_ai_Example_Docs__search`;
  - the mcp.json entry has the type `claudeai-proxy`;
  - the secret and the ID never show on the page.
- Control mutation: make the tools of a connector that needs a sign-in tickable. The e2e test must turn red.
- Run `bun run screenshots`. The shots do not show the MCP dialog today, so expect no visible change.

## 8. Not checked

- The `mcp_status` wire format was not read live. Gate B39 proves it.
- Two strings in the CLI binary disagree on whether `--mcp-config` accepts `claudeai-proxy`. They are hints only.

Known limits of WP-CN1:
- The exact D2 command (the allowlist, no `--mcp-config`) and the new U123 form did not run against the real CLI.
- That the allowlist stops the stdio servers of plugins is not gate-tested.
- It is not verified that a listing writes per-cwd session folders. The cleanup of those folders after a listing has no test.
- A Cancel during a run start can wait for a listing, up to about 35 s.
- A child that the CLI leaves behind after its exit is not ended. The listing only stops waiting for it.

## 9. User answers (2026-12-08)

1. Unmarked connector tools follow the same rule as the tools of other servers. A tool marked as a write is blocked. An unmarked tool needs one confirm. A read-only tool is ticked by default.
2. Picked connectors also reach task steps, as other servers do.
3. If U122 fails, use path R1. Runs with a picked connector do not pass `--strict-mcp-config`. They pass an `allowedMcpServers` allowlist of exactly the servers of the run. R1 needs its own gate and a BRIEF rule change.
4. An agent runs gate B39 after WP-CN0. It redacts the connector names and URLs. It posts and writes nothing outside the gate output.
