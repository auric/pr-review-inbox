// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate B39 helpers (docs/plans/review-v2/claude-connectors.md section 4). The replies are made up. No test starts claude.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOWLIST,
  B39_KEY,
  controlReply,
  fullTool,
  initializeLine,
  isUserLine,
  type Listing,
  listingArgs,
  pickCandidate,
  proxyMcp,
  Redactor,
  type Row,
  STUB_TOOLS,
  statusLine,
  u118,
  u119,
  u120,
  u121,
  u122,
  u122Args,
  u123,
} from "../../scripts/gate/connectors";

const ROOT = join(import.meta.dir, "../..");
const NO_TOOLS = mkdtempSync(join(tmpdir(), "rl-gate-test-path-"));
afterAll(() => rmSync(NO_TOOLS, { recursive: true, force: true }));

const URL1 = "https://mcp.example.invalid/v1/acct-77/docs";
const ID1 = "0f8e6a1c-3b2d-4e5f-9a8b-7c6d5e4f3a21";
const SECRET = "Bearer secret-token-123";
const proxy = (url = URL1, id = ID1) => ({ type: "claudeai-proxy", url, id });
const tool = (name: string, annotations?: Record<string, unknown>) => ({
  name,
  description: `Example tool ${name} text`,
  ...(annotations && { annotations }),
});
const rowsOf = () => [
  {
    name: "claude.ai Example Docs",
    status: "connected",
    scope: "claudeai",
    config: proxy(),
    tools: [tool("create_page", { destructive: true }), tool("search", { readOnly: true }), tool("lookup")],
  },
  {
    name: "claude.ai Example Tracker",
    status: "needs-auth",
    scope: "claudeai",
    config: proxy("https://mcp.example.invalid/v1/acct-77/tracker", "tracker-id-42"),
    tools: [tool("authenticate"), tool("complete_authentication")],
  },
  { name: "claude.ai Example Wiki", status: "pending", scope: "claudeai", config: proxy("https://mcp.example.invalid/wiki", "wiki-id-9") },
  {
    name: "claude.ai Example Notes",
    status: "failed",
    scope: "claudeai",
    config: proxy("https://mcp.example.invalid/notes", "notes-id-3"),
    error: "connect failed at https://mcp.example.invalid/notes",
  },
  {
    name: "example-user-server",
    status: "connected",
    scope: "user",
    config: { type: "http", url: "https://user.example.invalid/mcp", headers: { Authorization: SECRET } },
    tools: [tool("user_query", { readOnly: true })],
  },
];
const reply = (servers: unknown[], id = "status-1") => ({
  type: "control_response",
  response: { subtype: "success", request_id: id, response: { mcpServers: servers } },
});
const parsed = (servers: unknown[] = rowsOf()) => controlReply([reply(servers)], "status-1")?.rows as Row[];
const listing = (o: Partial<Listing> = {}): Listing => ({
  variant: "list-init",
  types: ["control_response", "control_response"],
  reply: controlReply([reply(rowsOf())], "status-1"),
  exit: 0,
  killed: false,
  userLines: 0,
  polls: 1,
  ...o,
});

describe("B39 argv and stdin lines", () => {
  test("the listing command has no prompt, no strict mode, an empty tool list, and the https allowlist", () => {
    const a = listingArgs();
    expect(a.slice(0, 7)).toEqual(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--restricted"]);
    expect(a[a.indexOf("--tools") + 1]).toBe("");
    expect(JSON.parse(a[a.indexOf("--settings") + 1] ?? "")).toEqual(ALLOWLIST);
    expect(a).toContain("--no-session-persistence");
    expect(a).not.toContain("--strict-mcp-config");
    expect(a).not.toContain("--model");
    expect(listingArgs({ allowlist: false, strict: true, mcpConfig: "m.json" })).toEqual(
      expect.arrayContaining(["--strict-mcp-config", "--mcp-config", "m.json"]),
    );
    expect(listingArgs({ allowlist: false })).not.toContain("--settings");
  });

  test("the request lines are control requests, never user messages", () => {
    const i = JSON.parse(initializeLine("init-1"));
    const s = JSON.parse(statusLine("status-1"));
    expect(i).toEqual({ type: "control_request", request_id: "init-1", request: { subtype: "initialize" } });
    expect(s).toEqual({ type: "control_request", request_id: "status-1", request: { subtype: "mcp_status" } });
    expect(isUserLine(initializeLine("x")) || isUserLine(statusLine("x"))).toBe(false);
    expect(isUserLine('{"type":"user","message":{"role":"user","content":"hi"}}')).toBe(true);
  });

  test("the U122 run is strict and names each connector tool", () => {
    const a = u122Args("app/mcp.json", "app/agents.json", "search", ["create_page", "lookup"]);
    expect(a).toContain("--strict-mcp-config");
    expect(a[a.indexOf("--allowedTools") + 1]).toBe(`Read,mcp__${B39_KEY}__search`);
    expect(a[a.indexOf("--disallowedTools") + 1]).toBe(`${fullTool("create_page")},${fullTool("lookup")}`);
    expect(a.join(" ")).not.toContain("*");
    expect(u122Args("m", "a", "search", [], true).slice(0, 2)).toEqual(["--input-format", "stream-json"]);
    expect(proxyMcp({ url: URL1, id: ID1 }).mcpServers[B39_KEY]).toEqual(proxy());
  });
});

describe("B39 reply parse", () => {
  test("rows keep the name, status, scope, marks, and a proxy only for claudeai-proxy https configs", () => {
    const rows = parsed();
    expect(rows.map((r) => r.status)).toEqual(["connected", "needs-auth", "pending", "failed", "connected"]);
    expect(rows[0]?.proxy).toEqual({ url: URL1, id: ID1 });
    expect(rows[4]?.proxy).toBeNull();
    expect(rows[0]?.tools?.find((t) => t.name === "lookup")?.marks).toBeNull();
    expect(controlReply([reply([], "other")], "status-1")).toBeUndefined();
    const odd = controlReply(
      [{ type: "control_response", response: { subtype: "success", request_id: "status-1", response: { list: [] } } }],
      "status-1",
    );
    expect(odd?.rows).toBeNull();
    expect(odd?.keys).toEqual(["list"]);
    const http = parsed([{ name: "claude.ai X", status: "connected", scope: "claudeai", config: proxy("http://x.example.invalid") }]);
    expect(http[0]?.proxy).toBeNull();
  });
});

describe("B39 facts", () => {
  test("U118 passes on a reply with no assistant or result event and a clean exit on EOF", () => {
    const f = u118([listing()]);
    expect(f.status).toBe("PASS");
    expect(f.evidence).toContain("works: list-init");
    expect(u118([listing({ variant: "list-bare", reply: undefined }), listing()]).status).toBe("PASS");
  });

  test("a model call fails U118", () => {
    expect(u118([listing({ types: ["control_response", "result"] })]).status).toBe("FAIL");
    expect(u118([listing({ types: ["control_response", "assistant"] })]).status).toBe("FAIL");
  });

  test("U118 fails without a reply, on a kill after EOF, on a user line, and on an error reply", () => {
    expect(u118([listing({ reply: undefined })]).status).toBe("FAIL");
    expect(u118([listing({ killed: true })]).status).toBe("FAIL");
    expect(u118([listing({ userLines: 1 })]).status).toBe("FAIL");
    const err = controlReply(
      [{ type: "control_response", response: { subtype: "error", request_id: "status-1", error: "no" } }],
      "status-1",
    );
    expect(u118([listing({ reply: err })]).status).toBe("FAIL");
  });

  test("U119 passes on connector rows and records counts and keys, not values", () => {
    const f = u119(parsed());
    expect(f.status).toBe("PASS");
    expect(f.evidence).toContain("connectors=4 (connected=1 needs-auth=1 pending=1 failed=1)");
    expect(f.evidence).toContain("config types=claudeai-proxy");
    expect(f.evidence).toContain("config keys=id,type,url");
    expect(f.evidence).toContain("needs-auth tools=2 (authenticate,complete_authentication)");
    for (const v of ["Example", "example.invalid", ID1, "secret"]) expect(f.evidence).not.toContain(v);
  });

  test("U119 fails with no scope field or no config, and gives INFO with no connectors", () => {
    const noScope = rowsOf().map(({ scope: _s, ...r }) => r);
    const f = u119(parsed(noScope));
    expect(f.status).toBe("FAIL");
    expect(f.evidence).toContain("no scope field");
    const noConfig = rowsOf().map(({ config: _c, ...r }) => r);
    expect(u119(parsed(noConfig)).evidence).toContain("no config");
    expect(u119(parsed(noConfig)).status).toBe("FAIL");
    expect(u119(parsed([rowsOf()[4]])).status).toBe("INFO");
    expect(u119(null).status).toBe("FAIL");
  });

  const stubRow = (unmarked: Record<string, unknown> | undefined) => ({
    name: "rl-stub",
    status: "connected",
    scope: "dynamic",
    tools: [
      tool(STUB_TOOLS.readOnly, { readOnly: true }),
      tool(STUB_TOOLS.destructive, { destructive: true }),
      tool(STUB_TOOLS.unmarked, unmarked),
    ],
  });

  test("U120 passes when a missing mark comes as absent", () => {
    expect(u120(parsed([stubRow(undefined)])).status).toBe("PASS");
    const f = u120(parsed([stubRow({ openWorld: true })]));
    expect(f.status).toBe("PASS");
    expect(f.evidence).toContain("plain_fact: readOnly=absent");
  });

  test("U120 fails when a missing mark comes as false, or the stub is not connected", () => {
    const f = u120(parsed([stubRow({ readOnly: false, destructive: false })]));
    expect(f.status).toBe("FAIL");
    expect(f.evidence).toContain("readOnly=false");
    expect(u120(parsed([{ ...stubRow(undefined), status: "failed" }])).status).toBe("FAIL");
    expect(u120(parsed([])).status).toBe("FAIL");
    const unset = stubRow(undefined);
    unset.tools[0] = tool(STUB_TOOLS.readOnly);
    expect(u120(parsed([unset])).evidence).toContain("do not come as readOnly true");
  });

  test("U121 passes when only the run without the allowlist connects the stub, with the same connectors", () => {
    const stub = (status: string) => ({ name: "rl-stub", status, scope: "dynamic" });
    const conns = rowsOf().slice(0, 2);
    expect(u121(parsed([...conns]), parsed([...conns, stub("connected")])).status).toBe("PASS");
    expect(u121(parsed([...conns, stub("connected")]), parsed([...conns, stub("connected")])).status).toBe("FAIL");
    expect(u121(parsed([conns[1]]), parsed([...conns, stub("connected")])).status).toBe("FAIL");
    expect(u121(undefined, parsed([])).status).toBe("FAIL");
  });

  test("the U122 candidate is the first connected connector with a read-only tool", () => {
    const c = pickCandidate(parsed());
    expect(c?.row.name).toBe("claude.ai Example Docs");
    expect(c?.tool).toBe("search");
    expect(c?.others).toEqual(["create_page", "lookup"]);
    expect(pickCandidate(parsed(rowsOf().slice(1)))).toBeUndefined();
    const f = u122(undefined, undefined);
    expect(f.status).toBe("INFO");
    expect(f.evidence).toContain("no candidate");
  });

  const init = (servers: { name: string; status: string }[], tools: string[]) => ({
    type: "system",
    subtype: "init",
    mcp_servers: servers,
    tools,
  });
  const call = { type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: fullTool("search"), input: {} }] } };
  const result = (isError = false) => ({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "tu1", is_error: isError, content: "data" }] },
  });
  const done = (denials: unknown[] = []) => ({ type: "result", permission_denials: denials });
  const allTools = ["Read", fullTool("search"), fullTool("create_page"), fullTool("lookup")];

  test("U122 passes when only the connector loads and its tool answers, also with an argument error", () => {
    const c = pickCandidate(parsed());
    const ok = [init([{ name: B39_KEY, status: "connected" }], allTools), call, result(), done()];
    expect(u122(c, { events: ok, exit: 0 }).status).toBe("PASS");
    expect(u122(c, { events: [ok[0], call, result(true), done()], exit: 0 }).status).toBe("PASS");
  });

  test("U122 fails on another server, a missing connector, a denial, no config, or no run", () => {
    const c = pickCandidate(parsed());
    const other = init(
      [
        { name: B39_KEY, status: "connected" },
        { name: "claude.ai Example Docs", status: "connected" },
      ],
      allTools,
    );
    expect(u122(c, { events: [other, call, result(), done()], exit: 0 }).status).toBe("FAIL");
    const absent = init([], ["Read"]);
    expect(u122(c, { events: [absent, done()], exit: 0 }).evidence).toContain(`${B39_KEY} absent`);
    const denied = [
      init([{ name: B39_KEY, status: "connected" }], allTools),
      call,
      result(true),
      done([{ tool_name: fullTool("search") }]),
    ];
    expect(u122(c, { events: denied, exit: 0 }).status).toBe("FAIL");
    const foreign = init([{ name: B39_KEY, status: "connected" }], [...allTools, "mcp__claude_ai_Other__x"]);
    expect(u122(c, { events: [foreign, call, result(), done()], exit: 0 }).status).toBe("FAIL");
    const bare = pickCandidate(parsed(rowsOf().map(({ config: _c, ...r }) => r)));
    expect(u122(bare, undefined).evidence).toContain("no claudeai-proxy config");
    expect(u122(c, undefined).status).toBe("FAIL");
  });

  test("U123 is INFO and shows the connector status in init", () => {
    const c = pickCandidate(parsed());
    const f = u123(c, { events: [init([{ name: B39_KEY, status: "connected" }], allTools), done()], exit: 0 });
    expect(f.status).toBe("INFO");
    expect(f.evidence).toContain("status=connected");
    expect(u123(undefined, undefined).evidence).toContain("not run");
  });
});

describe("B39 redaction", () => {
  const banned = [
    "Example",
    "example.invalid",
    "acct-77",
    ID1,
    "tracker-id-42",
    "wiki-id-9",
    "notes-id-3",
    "secret-token",
    "Authorization",
    "connect failed",
    "example-user-server",
    "user_query",
    "Example tool",
  ];

  test("a mcp_status reply keeps no URL, ID, header, description, or real label", () => {
    const red = new Redactor();
    const out = JSON.stringify(red.event(reply(rowsOf())));
    for (const b of banned) expect(out).not.toContain(b);
    expect(out).toContain("claude.ai C1");
    expect(out).toContain("claude.ai C4");
    expect(out).toContain("server S1");
    expect(out).toContain('"status":"needs-auth"');
    expect(out).toContain('"readOnly":true');
  });

  test("model run events lose labels, tool names, URLs, IDs, and tool data", () => {
    const red = new Redactor();
    red.learn(parsed());
    const events = [
      {
        type: "system",
        subtype: "init",
        cwd: "/tmp/x",
        skills: ["example-skill"],
        mcp_servers: [
          { name: B39_KEY, status: "connected" },
          { name: "claude.ai Example Docs", status: "connected" },
          { name: "claude.ai Example Unseen", status: "failed" },
        ],
        tools: ["Read", fullTool("search"), "mcp__claude_ai_Example_Docs__lookup", "mcp__claude_ai_Example_Unseen__x"],
        session_id: ID1,
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: `I will call it at ${URL1}` },
            { type: "tool_use", id: "tu1", name: fullTool("search"), input: { q: "Example" } },
          ],
        },
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: [{ type: "text", text: "Example page body" }] }] },
        tool_use_result: { url: URL1 },
      },
      {
        type: "result",
        result: "Example Docs said hi",
        permission_denials: [{ tool_name: fullTool("search"), tool_input: { q: "Example" } }],
      },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "Example private thought" }] } },
      { type: "y", weird: "Example Docs unlisted", nested: { deeper: ["Example item"] } },
      { type: "x", config: { type: "claudeai-proxy", url: URL1, id: ID1 }, note: `see ${URL1} and ${ID1} and tracker-id-42` },
    ];
    const out = red.lines(`${events.map((e) => JSON.stringify(e)).join("\n")}\nplain text with ${URL1}\n`);
    for (const b of [...banned, "example-skill", "Unseen", "search", "lookup"]) expect(out).not.toContain(b);
    expect(out).toContain(`mcp__${B39_KEY}__t`);
    expect(out).toContain('"type":"claudeai-proxy"');
    expect(out).toContain("<non-JSON line");
    const init = JSON.parse(out.split("\n")[0] ?? "{}");
    expect(init.keys).toContain("skills");
    expect(init.skills).toBeUndefined();
  });
});

describe("stub-mcp-server.ts", () => {
  const ask = async (extra: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "rl-gate-test-stub-"));
    try {
      const p = Bun.spawn([process.execPath, join(ROOT, "scripts/gate/stub-mcp-server.ts"), join(dir, "calls.log"), "F1", ...extra], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => p.kill(), 20_000);
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
      p.stdin.end();
      const out = await new Response(p.stdout).text();
      clearTimeout(timer);
      await p.exited;
      return JSON.parse(out.trim().split("\n")[0] ?? "{}").result.tools as { name: string; annotations?: Record<string, unknown> }[];
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("the default mode keeps one read-only tool", async () => {
    const tools = await ask([]);
    expect(tools.map((t) => [t.name, t.annotations])).toEqual([["get_fact", { readOnlyHint: true }]]);
  });

  test("the three-tool mode has one read-only, one destructive, and one unmarked tool", async () => {
    const tools = await ask(["three-tools"]);
    expect(tools.map((t) => [t.name, t.annotations])).toEqual([
      [STUB_TOOLS.readOnly, { readOnlyHint: true }],
      [STUB_TOOLS.destructive, { destructiveHint: true }],
      [STUB_TOOLS.unmarked, undefined],
    ]);
  });
});

describe("claude-checks.ts B39", () => {
  test("a dry run prints five listing lines with no user message and two haiku runs, and starts no process", () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !["PATH", "MSYSTEM"].includes(k.toUpperCase())) env[k] = v;
    // An empty PATH: the dry run finds no claude, so it cannot start one.
    env.PATH = NO_TOOLS;
    const r = Bun.spawnSync([process.execPath, join(ROOT, "scripts/gate/claude-checks.ts"), "--dry-run", "--only", "B39"], {
      cwd: ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const out = r.stdout.toString();
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    const line = (tag: string) => out.split("\n").find((l) => l.startsWith(`dry-run b39-${tag}:`)) ?? "";
    for (const tag of ["list-init", "list-bare", "strict-stub", "allow-stub", "noallow-stub"]) {
      const l = line(tag);
      expect(l).toContain("stdin=");
      expect(l).toContain("mcp_status");
      expect(l).not.toContain('\\"type\\":\\"user\\"');
      expect(l).not.toContain('"--model"');
    }
    expect(line("list-init")).toContain('"--settings"');
    expect(line("list-bare")).not.toContain("initialize");
    expect(line("strict-stub")).toContain('"--strict-mcp-config"');
    expect(line("strict-stub")).not.toContain('"--settings"');
    expect(line("noallow-stub")).not.toContain('"--settings"');
    expect(line("noallow-stub")).not.toContain('"--strict-mcp-config"');
    for (const tag of ["u122", "u123"]) {
      expect(line(tag)).toContain('"--model","haiku","--max-turns","2"');
      expect(line(tag)).toContain('"--strict-mcp-config"');
    }
    expect(line("u123")).toContain('"--input-format","stream-json"');
    const file = join(ROOT, ".gate0/v3-local/results.b39.dry-run.json");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).ownCalls).toEqual({ b39: 2 });
  });
});
