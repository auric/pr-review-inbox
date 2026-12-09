// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure helpers of Gate B39 (docs/plans/review-v2/claude-connectors.md section 4, U118 to U123). They build argv and stdin lines, read
// the mcp_status reply, redact connector data, and judge the facts. They start no process.
// Wire format source: the Agent SDK control protocol (`Query.mcpServerStatus()`, `McpServerStatus`). It is not verified live; U118 and
// U119 check it. So the parser reports unknown shapes by their key names and never throws.
import type { Fact } from "./session";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const objs = (events: unknown[]) => events.filter(isObj);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const list = (v: readonly string[]) => v.join(",") || "none";

export const STUB_NAME = "rl-stub";
// stub-mcp-server.ts in the mode "three-tools".
export const STUB_MODE = "three-tools";
export const STUB_TOOLS = { readOnly: "read_fact", destructive: "drop_fact", unmarked: "plain_fact" } as const;
// The mcp.json key of the U122 connector. It passes the app NAME rule (claude-connectors.md D1).
export const B39_KEY = "claude_ai_C1";
// Run 1 (2026-12-08): this allowlist also stops every connector (U121 FAIL). Only the allow-stub INFO run uses it.
export const ALLOWLIST = { allowedMcpServers: [{ serverUrl: "https://*" }] };
// The U121 fallback: one serverName entry per server of the stub config and of the user config.
export const deniedFor = (names: readonly string[]) => ({ deniedMcpServers: [...new Set(names)].map((serverName) => ({ serverName })) });
// D2: ask again every 500 ms while a row is pending, for at most 30 s.
export const POLL_MS = 500;
export const LIST_MAX_MS = 30_000;
// The dry run has no reply. These made-up values let it print the U122 and U123 command lines.
export const PLACEHOLDER = {
  label: "claude.ai Example Docs",
  config: { url: "https://example.invalid/mcp", id: "example-id" },
  tool: "search",
  others: ["create_page"],
};

// ---------- argv and stdin ----------
// D2 listing command. settings, strict, and mcpConfig serve U120 and U121.
export function listingArgs(o: { settings?: Obj; strict?: boolean; mcpConfig?: string } = {}) {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--restricted",
    "--tools",
    "",
    ...(o.settings ? ["--settings", JSON.stringify(o.settings)] : []),
    ...(o.strict ? ["--strict-mcp-config"] : []),
    ...(o.mcpConfig ? ["--mcp-config", o.mcpConfig] : []),
    "--no-session-persistence",
  ];
}

export const controlLine = (id: string, request: Obj) => `${JSON.stringify({ type: "control_request", request_id: id, request })}\n`;
export const initializeLine = (id: string) => controlLine(id, { subtype: "initialize" });
export const statusLine = (id: string) => controlLine(id, { subtype: "mcp_status" });
export const isUserLine = (line: string) => {
  try {
    return (JSON.parse(line) as Obj)?.type === "user";
  } catch {
    return false;
  }
};

export const fullTool = (tool: string, key = B39_KEY) => `mcp__${key}__${tool}`;
export const proxyMcp = (config: { url: string; id: string }) => ({
  mcpServers: { [B39_KEY]: { type: "claudeai-proxy", url: config.url, id: config.id } },
});
export const u122Agents = (tool: string) => ({
  "rl-main": {
    description: "Gate B39 main thread.",
    prompt: "You do the user task exactly. You change no files.",
    // Gate B9: agent tool lists need full MCP tool names.
    tools: ["Read", fullTool(tool)],
    model: "haiku",
  },
});
// The runner flag set of claude.ts prepare, without --json-schema. runClaude adds -p, --model, --max-turns, and the output flags.
export function u122Args(mcpFile: string, agentsFile: string, tool: string, others: readonly string[], live = false) {
  return [
    ...(live ? ["--input-format", "stream-json"] : []),
    "--restricted",
    "--strict-mcp-config",
    "--mcp-config",
    mcpFile,
    "--tools",
    "Read",
    "--allowedTools",
    `Read,${fullTool(tool)}`,
    ...(others.length ? ["--disallowedTools", others.map((t) => fullTool(t)).join(",")] : []),
    "--agents",
    agentsFile,
    "--agent",
    "rl-main",
    "--no-session-persistence",
  ];
}
export const u122Prompt = (tool: string) =>
  `Call the tool ${fullTool(tool)} exactly once with an empty input {}. Make no other tool call. Then reply with the word DONE.`;

// ---------- reply parse ----------
export type Tool = { name: string; marks: Obj | null };
export type Row = {
  name: string;
  status: string | null;
  scope: string | null;
  keys: string[];
  configType: string | null;
  configKeys: string[] | null;
  // Only a claudeai-proxy config with an https URL and a string ID (D2).
  proxy: { url: string; id: string } | null;
  tools: Tool[] | null;
};
// connectorsPending: null when the key is absent. Run 1 sent it only in the first reply.
export type Reply = { subtype: string | null; keys: string[]; rows: Row[] | null; error: boolean; connectorsPending: boolean | null };

function rowOf(v: Obj): Row {
  const c = isObj(v.config) ? v.config : null;
  const type = c ? str(c.type) : null;
  const url = c ? str(c.url) : null;
  const id = c ? str(c.id) : null;
  let https = false;
  try {
    https = !!url && new URL(url).protocol === "https:";
  } catch {}
  return {
    name: str(v.name) ?? "",
    status: str(v.status),
    scope: str(v.scope),
    keys: Object.keys(v).sort(),
    configType: type,
    configKeys: c ? Object.keys(c).sort() : null,
    proxy: type === "claudeai-proxy" && https && url && id ? { url, id } : null,
    tools: Array.isArray(v.tools)
      ? v.tools.filter(isObj).map((t) => ({ name: str(t.name) ?? "", marks: isObj(t.annotations) ? t.annotations : null }))
      : null,
  };
}

// The control_response with this request_id: `{type, response: {subtype, request_id, response | error}}`.
export function controlReply(events: unknown[], id: string): Reply | undefined {
  const e = objs(events).find((x) => x.type === "control_response" && isObj(x.response) && x.response.request_id === id);
  if (!e || !isObj(e.response)) return undefined;
  const r = e.response;
  const body = isObj(r.response) ? r.response : null;
  const servers = body ? (body.mcpServers ?? body.servers) : undefined;
  return {
    subtype: str(r.subtype),
    keys: body ? Object.keys(body).sort() : [],
    rows: Array.isArray(servers) ? servers.filter(isObj).map(rowOf) : null,
    error: r.subtype === "error" || r.error !== undefined,
    connectorsPending: typeof body?.connectorsPending === "boolean" ? body.connectorsPending : null,
  };
}

export const isConnector = (r: Row) => r.scope === "claudeai" || r.configType === "claudeai-proxy" || r.name.startsWith("claude.ai ");
export const pending = (rows: Row[] | null | undefined) => !!rows?.some((r) => r.status === "pending");
export const stillPending = (r: Reply) => r.connectorsPending === true || pending(r.rows);

// D2 poll: ask again every pollMs while stillPending, for at most maxMs. It stops at the first request with no reply.
export async function pollStatus(
  ask: (id: string) => Promise<Reply | undefined>,
  o: { pollMs?: number; maxMs?: number; sleep?: (ms: number) => Promise<unknown>; now?: () => number } = {},
) {
  const { pollMs = POLL_MS, maxMs = LIST_MAX_MS, sleep = Bun.sleep, now = Date.now } = o;
  const start = now();
  let reply: Reply | undefined;
  for (let polls = 1; ; polls++) {
    const r = await ask(`status-${polls}`);
    if (r) reply = r;
    if (!r || !stillPending(r) || now() - start >= maxMs) return { reply, polls };
    await sleep(pollMs);
  }
}
const toolOf = (r: Row | undefined, name: string) => r?.tools?.find((t) => t.name === name || t.name.endsWith(`__${name}`));
const countBy = (rows: Row[]) => {
  const n: Record<string, number> = {};
  for (const r of rows) n[r.status ?? "none"] = (n[r.status ?? "none"] ?? 0) + 1;
  return Object.entries(n)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
};
const union = (rows: Row[], f: (r: Row) => string[] | null) => list([...new Set(rows.flatMap((r) => f(r) ?? []))].sort());
// A mark as the evidence shows it: absent, or its JSON value.
const mark = (m: Obj | null, k: string) => (!m ? "no annotations" : k in m ? JSON.stringify(m[k]) : "absent");

// ---------- facts ----------
// One listing process. types: the event types on stdout. killed: the process did not exit within the wait after stdin EOF.
export type Listing = {
  variant: string;
  types: string[];
  reply: Reply | undefined;
  exit: number | null;
  killed: boolean;
  userLines: number;
  polls: number;
};

const listingOk = (l: Listing) =>
  !!l.reply &&
  !l.reply.error &&
  l.reply.rows !== null &&
  l.userLines === 0 &&
  !l.killed &&
  !l.types.includes("assistant") &&
  !l.types.includes("result");

// U118 (decision): a listing answers mcp_status with no user message, no assistant or result event, and exits on stdin EOF.
export function u118(runs: Listing[]): Fact {
  const line = (l: Listing) =>
    `${l.variant}: reply=${l.reply ? `${l.reply.subtype} keys=${list(l.reply.keys)} rows=${l.reply.rows?.length ?? "none"}` : "none"} events=${list([...new Set(l.types)])} exit=${l.exit} ${l.killed ? "killed after EOF" : "exited on EOF"} userLines=${l.userLines} polls=${l.polls}`;
  const ok = runs.filter(listingOk).map((l) => l.variant);
  return {
    id: "U118",
    status: ok.length ? "PASS" : "FAIL",
    evidence: `${ok.length ? `works: ${ok.join(", ")}` : "no variant works"}; ${runs.map(line).join("; ")}`,
  };
}

// U119: connector rows have scope claudeai, the name "claude.ai <Name>", a status, tools when connected, and a claudeai-proxy config.
export function u119(rows: Row[] | null | undefined): Fact {
  if (!rows) return { id: "U119", status: "FAIL", evidence: "no mcp_status rows" };
  const scoped = rows.filter((r) => r.scope === "claudeai");
  const proxies = rows.filter((r) => r.configType === "claudeai-proxy");
  if (!scoped.length && !proxies.length)
    return {
      id: "U119",
      status: "INFO",
      evidence: `no connector rows; rows=${rows.length} scopes=${union(rows, (r) => [r.scope ?? "none"])}`,
    };
  const auth = scoped.find((r) => r.status === "needs-auth");
  const authTools = auth?.tools?.map((t) => t.name.replace(/^.*__/, "")).sort();
  const authLine = !auth
    ? "no needs-auth row"
    : `needs-auth tools=${authTools?.length ?? "none"}${authTools?.every((t) => t === "authenticate" || t === "complete_authentication") ? ` (${list(authTools)})` : " (other names)"}`;
  const problems = [
    ...(!scoped.length ? ["no scope field: claudeai-proxy rows have no scope claudeai"] : []),
    ...(scoped.some((r) => !r.name.startsWith("claude.ai ")) ? ["a name without the claude.ai prefix"] : []),
    ...(scoped.some((r) => r.status === null) ? ["a row without status"] : []),
    ...(scoped.some((r) => r.status === "connected" && r.tools === null) ? ["a connected row without tools"] : []),
    ...(scoped.some((r) => r.configType === null) ? ["no config"] : []),
    ...(scoped.some((r) => r.configType !== null && !r.proxy)
      ? ["a config that is not claudeai-proxy with an https url and a string id"]
      : []),
  ];
  return {
    id: "U119",
    status: problems.length ? "FAIL" : "PASS",
    evidence: `${problems.length ? `${problems.join("; ")}; ` : ""}connectors=${scoped.length} (${countBy(scoped)}); claudeai-proxy rows=${proxies.length}; row keys=${union(scoped.length ? scoped : proxies, (r) => r.keys)}; config types=${union(scoped, (r) => [r.configType ?? "none"])}; config keys=${union(scoped, (r) => r.configKeys)}; connected tools=${scoped.filter((r) => r.status === "connected").reduce((a, r) => a + (r.tools?.length ?? 0), 0)}; ${authLine}`,
  };
}

// U120: the stub row in a strict run. A missing mark must come as absent, not as false.
export function u120(rows: Row[] | null | undefined): Fact {
  const stub = rows?.find((r) => r.name === STUB_NAME);
  if (stub?.status !== "connected")
    return {
      id: "U120",
      status: "FAIL",
      evidence: `stub row ${stub ? `status=${stub.status}` : "absent"}; rows=${rows?.length ?? "none"}`,
    };
  const ro = toolOf(stub, STUB_TOOLS.readOnly);
  const de = toolOf(stub, STUB_TOOLS.destructive);
  const un = toolOf(stub, STUB_TOOLS.unmarked);
  const shown = [ro, de, un]
    .map((t, i) => {
      const n = Object.values(STUB_TOOLS)[i];
      return t
        ? `${n}: readOnly=${mark(t.marks, "readOnly")} destructive=${mark(t.marks, "destructive")} openWorld=${mark(t.marks, "openWorld")}`
        : `${n}: missing`;
    })
    .join("; ");
  const marksPass = ro?.marks?.readOnly === true && de?.marks?.destructive === true;
  const unmarked = !!un && (!un.marks || !("readOnly" in un.marks));
  const problems = [
    ...(!marksPass ? ["the set marks do not come as readOnly true and destructive true"] : []),
    ...(un && !unmarked ? [`the unmarked tool has readOnly=${JSON.stringify(un.marks?.readOnly)}`] : []),
    ...(!un ? ["the unmarked tool is missing"] : []),
  ];
  return {
    id: "U120",
    status: problems.length ? "FAIL" : "PASS",
    evidence: `${problems.length ? `${problems.join("; ")}; ` : ""}${shown}`,
  };
}

// Stub status and connected connector count of one stub listing.
const stubOf = (rows: Row[]) => rows.find((r) => r.name === STUB_NAME)?.status ?? "absent";
const liveOf = (rows: Row[]) => rows.filter((r) => isConnector(r) && r.status === "connected").length;
const othersOf = (rows: Row[]) => rows.filter((r) => r.name !== STUB_NAME && !isConnector(r)).length;
const compare = (tag: string, a: Row[], b: Row[]) =>
  `stub: ${tag}=${stubOf(a)} no setting=${stubOf(b)}; connected connectors: ${tag}=${liveOf(a)} no setting=${liveOf(b)}; other rows: ${tag}=${othersOf(a)} no setting=${othersOf(b)}`;

// U121: deniedMcpServers with each config server name stops the stdio stub and keeps the connectors.
export function u121(denied: Row[] | null | undefined, without: Row[] | null | undefined): Fact {
  if (!denied || !without)
    return {
      id: "U121",
      status: "FAIL",
      evidence: `rows: deny list=${denied?.length ?? "none"} no setting=${without?.length ?? "none"}`,
    };
  const ok = stubOf(denied) === "absent" && stubOf(without) === "connected" && liveOf(denied) === liveOf(without);
  return { id: "U121", status: ok ? "PASS" : "FAIL", evidence: compare("deny list", denied, without) };
}

// INFO: the run-1 form, allowedMcpServers with serverUrl https://*.
export function u121Allowlist(allow: Row[] | null | undefined, without: Row[] | null | undefined): Fact {
  if (!allow || !without)
    return {
      id: "U121.allowlist",
      status: "INFO",
      evidence: `rows: allowlist=${allow?.length ?? "none"} no setting=${without?.length ?? "none"}`,
    };
  const verb = liveOf(allow) < liveOf(without) ? "removes" : "keeps";
  return {
    id: "U121.allowlist",
    status: "INFO",
    evidence: `the serverUrl allowlist ${verb} connectors; ${compare("allowlist", allow, without)}`,
  };
}

// U122 picks the first connected connector row with a read-only tool.
export type Candidate = { row: Row; tool: string; others: string[] };
export function pickCandidate(rows: Row[] | null | undefined): Candidate | undefined {
  for (const row of rows ?? []) {
    if (!isConnector(row) || row.status !== "connected") continue;
    const ro = row.tools?.find((t) => t.marks?.readOnly === true);
    if (!ro) continue;
    return { row, tool: bareTool(row, ro.name), others: (row.tools ?? []).filter((t) => t !== ro).map((t) => bareTool(row, t.name)) };
  }
  return undefined;
}
// D1: a full name is mcp__<idOf(label)>__<tool>. A lazy match breaks on a label ID with "__" in it.
export function bareTool(row: Row, name: string) {
  const prefix = `mcp__${idOf(row.name)}__`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

type Run = { events: unknown[]; exit: number | null };
const initOf = (events: unknown[]) => objs(events).find((e) => e.type === "system" && e.subtype === "init");
const initServers = (init: Obj | undefined) =>
  Array.isArray(init?.mcp_servers) ? init.mcp_servers.filter(isObj).map((s) => ({ name: str(s.name) ?? "", status: str(s.status) })) : [];

// U122 (decision): a strict run with a claudeai-proxy entry loads exactly that connector, and its tool answers.
export function u122(c: Candidate | undefined, run: Run | undefined, rows?: Row[] | null): Fact {
  if (!c) {
    const live = (rows ?? []).filter((r) => isConnector(r) && r.status === "connected");
    const ro = live.reduce((n, r) => n + (r.tools?.filter((t) => t.marks?.readOnly === true).length ?? 0), 0);
    return {
      id: "U122",
      status: "INFO",
      evidence: `no candidate: no connected connector with a read-only tool; connected connector rows=${live.length}; read-only tools in them=${ro}`,
    };
  }
  if (!c.row.proxy)
    return { id: "U122", status: "FAIL", evidence: "no claudeai-proxy config with an https url and a string id in the candidate row" };
  if (!run) return { id: "U122", status: "FAIL", evidence: "the run did not start" };
  const init = initOf(run.events);
  const servers = initServers(init);
  const own = servers.find((s) => s.name === B39_KEY);
  const tools = Array.isArray(init?.tools) ? init.tools.filter((t): t is string => typeof t === "string") : [];
  const mcp = tools.filter((t) => t.startsWith("mcp__"));
  const want = fullTool(c.tool);
  const all = new Set([c.tool, ...c.others].map((t) => fullTool(t)));
  const calls = objs(run.events)
    .filter((e) => e.type === "assistant" && isObj(e.message) && Array.isArray(e.message.content))
    .flatMap((e) => ((e.message as Obj).content as unknown[]).filter(isObj))
    .filter((b) => b.type === "tool_use" && b.name === want);
  const results = objs(run.events)
    .filter((e) => e.type === "user" && isObj(e.message) && Array.isArray(e.message.content))
    .flatMap((e) => ((e.message as Obj).content as unknown[]).filter(isObj))
    .filter((b) => b.type === "tool_result" && calls.some((u) => u.id === b.tool_use_id));
  const denials = objs(run.events)
    .filter((e) => e.type === "result")
    .flatMap((e) => (Array.isArray(e.permission_denials) ? e.permission_denials.filter(isObj) : []))
    .filter((d) => d.tool_name === want).length;
  const problems = [
    ...(!init ? ["no init event"] : []),
    ...(own?.status !== "connected" ? [`${B39_KEY} ${own ? `status=${own.status}` : "absent"} in init.mcp_servers`] : []),
    ...(servers.some((s) => s.name !== B39_KEY) ? [`other servers in init: ${servers.filter((s) => s.name !== B39_KEY).length}`] : []),
    ...(!mcp.includes(want) ? ["the read-only tool is not in init.tools"] : []),
    ...(mcp.some((t) => !all.has(t)) ? ["init.tools has MCP tools of another server"] : []),
    ...(calls.length !== 1 ? [`tool calls=${calls.length}`] : []),
    ...(results.length < 1 ? ["no tool_result"] : []),
    ...(denials ? [`permission denials=${denials}`] : []),
  ];
  return {
    id: "U122",
    status: problems.length ? "FAIL" : "PASS",
    evidence: `${problems.length ? `${problems.join("; ")}; ` : ""}exit=${run.exit}; init servers=${servers.length}; init MCP tools=${mcp.length} of ${all.size}; tool_result is_error=${results.map((r) => r.is_error === true).join(",") || "none"}`,
  };
}

// U123 (INFO): the same run with the prompt as a stdin user line.
export function u123(c: Candidate | undefined, run: Run | undefined): Fact {
  if (!c?.row.proxy) return { id: "U123", status: "INFO", evidence: "not run: no U122 candidate with a config" };
  if (!run) return { id: "U123", status: "INFO", evidence: "not run" };
  const own = initServers(initOf(run.events)).find((s) => s.name === B39_KEY);
  return {
    id: "U123",
    status: "INFO",
    evidence: `${B39_KEY} in init: ${own ? `status=${own.status}` : "absent"}; exit=${run.exit}; result events=${objs(run.events).filter((e) => e.type === "result").length}`,
  };
}

// ---------- redaction ----------
// The saved form is rebuilt from an allowlist: key names, types, statuses, counts, booleans, and generic labels. Connector labels
// become "claude.ai C1", other servers "server S1", and tool names of those servers "t1". Only STUB_NAME and its tools keep their names.
const URL_RE = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// The CLI name rule of D1: each character outside [A-Za-z0-9_-] becomes "_".
export const idOf = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Free text and values that can hold account data. The saved form keeps only their length.
// Objects that can hold account data. The saved form keeps only their type, without their key names.
const DROP_KEYS = new Set(["headers", "env", "input", "tool_use_result", "structured_output", "tool_input"]);
// A string survives only under these keys, and it still passes text(). Each other string keeps only its length.
const KEEP_KEYS = new Set([
  "type",
  "subtype",
  "name",
  "status",
  "scope",
  "model",
  "id",
  "tool_use_id",
  "request_id",
  "session_id",
  "tool_name",
  "permissionMode",
  "claude_code_version",
  "stop_reason",
  "terminal_reason",
  "role",
  "tools",
  "argv",
  "stdin",
  "cwd",
  "envSet",
]);
// The init fields that the facts read. Each other field keeps only its key name, because it can name user skills, agents, or paths.
const INIT_KEYS = ["type", "subtype", "model", "tools", "mcp_servers", "permissionMode", "claude_code_version"];

export class Redactor {
  private names = new Map<string, string>();
  private tools = new Map<string, string>();
  private secrets = new Set<string>();
  private c = 0;
  private s = 0;
  constructor(private keep: readonly string[] = [STUB_NAME, B39_KEY]) {}

  server(name: string, connector: boolean) {
    if (this.keep.includes(name)) return name;
    const known = this.names.get(name);
    if (known) return known;
    const alias = connector ? `claude.ai C${++this.c}` : `server S${++this.s}`;
    this.names.set(name, alias);
    if (idOf(name) !== name) this.names.set(idOf(name), idOf(alias));
    return alias;
  }
  tool(name: string) {
    const known = this.tools.get(name);
    if (known) return known;
    const alias = `t${this.tools.size + 1}`;
    this.tools.set(name, alias);
    return alias;
  }
  // Values that must never show, such as a connector URL and ID.
  secret(v: string) {
    if (v) this.secrets.add(v);
  }
  // Registers the names and secrets of each row, so text() can replace them later.
  learn(rows: Row[] | null | undefined) {
    for (const r of rows ?? []) {
      this.server(r.name, isConnector(r));
      if (r.proxy) {
        this.secret(r.proxy.url);
        this.secret(r.proxy.id);
      }
      if (!this.keep.includes(r.name)) for (const t of r.tools ?? []) this.tool(bareTool(r, t.name));
    }
  }
  text(s: string) {
    let out = s;
    for (const v of [...this.secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(v, "<secret>");
    // A name can stand inside a tool name: mcp__<server>__<tool>.
    for (const [n, a] of [...this.names].sort((x, y) => y[0].length - x[0].length))
      out = out.replace(new RegExp(`(?<=^|__|[^A-Za-z0-9_-])${esc(n)}(?=$|__|[^A-Za-z0-9_-])`, "g"), a);
    for (const [n, a] of [...this.tools].sort((x, y) => y[0].length - x[0].length))
      out = out.replace(new RegExp(`(?<=^|__|[^A-Za-z0-9_])${esc(n)}(?![A-Za-z0-9_])`, "g"), a);
    // Labels that no row named, as the CLI writes them in names and tool names.
    out = out.replace(/claude_ai_((?:[A-Za-z0-9-]|_(?!_))+)/g, (m, n: string) => {
      if (/^C\d+$/.test(n)) return m;
      const alias = idOf(this.server(m, true));
      this.names.set(m, alias);
      return alias;
    });
    if (/^claude\.ai /.test(out) && !/^claude\.ai C\d+$/.test(out)) out = this.server(out, true);
    return out.replace(URL_RE, "<url>").replace(UUID_RE, "<id>");
  }
  row(r: Row) {
    const kept = this.keep.includes(r.name);
    return {
      name: this.server(r.name, isConnector(r)),
      status: r.status,
      scope: r.scope,
      keys: r.keys,
      configType: r.configType,
      configKeys: r.configKeys,
      proxy: !!r.proxy,
      tools:
        r.tools?.map((t) => ({
          name: kept ? t.name : this.tool(bareTool(r, t.name)),
          marks: t.marks ? Object.fromEntries(Object.entries(t.marks).map(([k, v]) => [k, typeof v === "boolean" ? v : typeof v])) : null,
        })) ?? null,
    };
  }
  reply(r: Reply | undefined) {
    return r
      ? {
          subtype: r.subtype,
          keys: r.keys,
          error: r.error,
          connectorsPending: r.connectorsPending,
          rows: r.rows?.map((x) => this.row(x)) ?? null,
        }
      : null;
  }
  // Any other stream event: a string under KEEP_KEYS passes text(), each other string keeps its length, DROP_KEYS keep only their
  // type, and a config keeps only its type and key names. Array items take the key of their array.
  value(v: unknown, key = ""): unknown {
    if (DROP_KEYS.has(key) && v !== null && v !== undefined) return Array.isArray(v) ? `<${v.length} items>` : `<${typeof v}>`;
    if (typeof v === "string") return KEEP_KEYS.has(key) ? this.text(v) : `<${v.length} chars>`;
    if (Array.isArray(v)) return v.map((x) => this.value(x, key));
    if (!isObj(v)) return v;
    if (key === "config") return { type: typeof v.type === "string" ? this.text(v.type) : null, keys: Object.keys(v).sort() };
    const o: Obj = {};
    for (const [k, x] of Object.entries(v)) o[k] = this.value(x, k);
    if (typeof v.name === "string" && typeof v.status === "string")
      o.name = this.server(v.name, v.scope === "claudeai" || v.name.startsWith("claude.ai "));
    return o;
  }
  event(e: unknown) {
    if (isObj(e) && e.type === "control_response" && isObj(e.response)) {
      const id = str(e.response.request_id) ?? "";
      return { type: e.type, request_id: id, reply: this.reply(controlReply([e], id)) };
    }
    if (isObj(e) && e.type === "system" && e.subtype === "init")
      return {
        ...(this.value(Object.fromEntries(INIT_KEYS.filter((k) => k in e).map((k) => [k, e[k]]))) as Obj),
        keys: Object.keys(e).sort(),
      };
    return this.value(e);
  }
  // One JSONL text: each JSON line is redacted, and each other line keeps only its length.
  lines(text: string) {
    return text
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.stringify(this.event(JSON.parse(l)));
        } catch {
          return JSON.stringify(`<non-JSON line, ${l.length} chars>`);
        }
      })
      .join("\n");
  }
}
