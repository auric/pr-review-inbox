// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// claude.ai connector listing (docs/plans/review-v2/claude-connectors.md D1, D2, section 6). The fake CLI answers mcp_status.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOWLIST,
  type Connector,
  connectorDto,
  connectorRows,
  listConnectors,
  listingArgs,
  McpListError,
} from "../../src/server/review/connectors";
import { type FakeScenario, readRecords, statusRecordOf } from "../support/fake-claude";

console.log(`connectors.test.ts imported from ${Bun.resolveSync("../../src/server/review/connectors", import.meta.dir)}`);

const FAKE = join(import.meta.dir, "../support/fake-claude.ts");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "rl-connectors-test-"));
  dirs.push(d);
  return d;
};

const URL1 = "https://connector.example.invalid/CONNECTOR-URL-SECRET";
const ID1 = "CONNECTOR-ID-SECRET";
const SECRETS = ["CONNECTOR-URL-SECRET", "CONNECTOR-ID-SECRET", "USER-URL-SECRET", "USER-ID-SECRET", "HEADER-SECRET", "ROW-ERROR-SECRET"];
const proxy = (url = URL1, id = ID1) => ({ type: "claudeai-proxy", url, id });
// The row keys of Gate B39 U119. Tool names come bare or with the full prefix.
const DOCS = {
  name: "claude.ai Example Docs",
  scope: "claudeai",
  status: "connected",
  config: proxy(),
  source: "claudeai",
  transport: "claudeai-proxy",
  sessionProxied: true,
  serverInfo: { name: "docs", version: "1" },
  tools: [
    { name: "search", description: "Searches the docs.", annotations: { readOnly: true } },
    { name: "mcp__claude_ai_Example_Docs__create_page", description: "Creates a page.", annotations: { destructive: true } },
    { name: "lookup" },
    { name: "bad name", annotations: { readOnly: true } },
  ],
};
// A connector that needs a sign-in. Gate rows have no tools here; these sign-in tools make the status rule testable.
const TRACKER = {
  name: "claude.ai Example Tracker",
  scope: "claudeai",
  status: "needs-auth",
  config: proxy(URL1, "tracker-id"),
  error: "ROW-ERROR-SECRET",
  tools: [{ name: "authenticate" }, { name: "complete_authentication" }],
};
// A user row with a secret header and a proxy-shaped config. Only the scope filter keeps it out.
const USER = {
  name: "remote-docs",
  scope: "user",
  status: "connected",
  config: {
    ...proxy("https://user.example.invalid/USER-URL-SECRET", "USER-ID-SECRET"),
    headers: { Authorization: "Bearer HEADER-SECRET" },
  },
  tools: [{ name: "peek", annotations: { readOnly: true } }],
};
const DOCS_OUT: Connector = {
  id: "claude_ai_Example_Docs",
  label: "claude.ai Example Docs",
  status: "connected",
  config: { url: URL1, id: ID1 },
  tools: [
    { name: "search", description: "Searches the docs.", readOnlyHint: true, destructiveHint: null },
    { name: "create_page", description: "Creates a page.", readOnlyHint: null, destructiveHint: true },
    { name: "lookup", description: "", readOnlyHint: null, destructiveHint: null },
  ],
};
const TRACKER_OUT: Connector = {
  id: "claude_ai_Example_Tracker",
  label: "claude.ai Example Tracker",
  status: "needs-auth",
  config: { url: URL1, id: "tracker-id" },
  tools: [],
};

type ListingRec = { argv?: string[]; cwd?: string; entries?: string[]; env?: Record<string, string>; pid?: number; line?: unknown };

function setup(scenario: Partial<FakeScenario> = {}) {
  const base = temp();
  const record = join(base, "record.jsonl");
  const scenarioFile = join(base, "scenario.json");
  writeFileSync(scenarioFile, JSON.stringify({ record, auth: { loggedIn: true, authMethod: "claude.ai" }, ...scenario }));
  const configDir = join(base, "config");
  const command = [process.execPath, FAKE, scenarioFile];
  const records = () => readRecords<ListingRec>(statusRecordOf(record));
  return { base, configDir, command, records, opts: { taken: new Set<string>(), configDir, pollMs: 20 } };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("claude.ai connector listing", () => {
  test("only connector rows come out, with tools only when connected and the U120 marks; no secret reaches the DTO or the log", async () => {
    const s = setup({ mcpStatus: [{ mcpServers: [DOCS, USER, TRACKER] }] });
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((k) =>
      spyOn(console, k).mockImplementation((...l: unknown[]) => {
        lines.push(l.map(String).join(" "));
      }),
    );
    let out: Connector[];
    try {
      out = await listConnectors(s.command, s.opts);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(out).toEqual([DOCS_OUT, TRACKER_OUT]);
    const dtos = out.map(connectorDto);
    expect(dtos[0]).toEqual({
      name: "claude_ai_Example_Docs",
      transport: "http",
      source: "claudeai",
      label: "claude.ai Example Docs",
      status: "connected",
      tools: DOCS_OUT.tools,
    });
    const text = JSON.stringify(dtos) + lines.join("\n");
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(JSON.stringify(out)).not.toMatch(/HEADER-SECRET|USER-|ROW-ERROR/);
  });

  test("the command has no prompt, the https allowlist, no strict mode, the app child env, and an empty cwd that is gone after", async () => {
    const s = setup({ mcpStatus: [{ mcpServers: [DOCS] }] });
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "API-KEY-SECRET";
    try {
      await listConnectors(s.command, { ...s.opts, projectsDir: join(s.base, "projects") });
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
    const [start, ...rest] = s.records();
    expect(start?.argv).toEqual(listingArgs(ALLOWLIST));
    expect(start?.argv).not.toContain("--strict-mcp-config");
    expect(start?.argv).not.toContain("--json-schema");
    expect(start?.argv?.[(start?.argv?.indexOf("--tools") ?? 0) + 1]).toBe("");
    expect(JSON.parse(start?.argv?.[(start?.argv?.indexOf("--settings") ?? 0) + 1] ?? "{}")).toEqual({
      allowedMcpServers: [{ serverUrl: "https://*" }],
    });
    expect(start?.entries).toEqual([]);
    expect(start?.cwd && existsSync(start.cwd)).toBe(false);
    expect(start?.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(start?.env?.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
    // Every stdin line is an mcp_status control request. No user message goes out.
    expect(rest.length).toBeGreaterThan(0);
    for (const r of rest) expect(r.line).toMatchObject({ type: "control_request", request: { subtype: "mcp_status" } });
    expect(alive(start?.pid as number)).toBe(false);
  });

  test("it asks again while connectorsPending is true or a connector row is pending; a pending user row does not hold it", async () => {
    const pendingDocs = { ...DOCS, status: "pending", tools: undefined };
    const s = setup({
      mcpStatus: [
        { connectorsPending: true, mcpServers: [] },
        { mcpServers: [pendingDocs, { ...USER, status: "pending" }] },
        { mcpServers: [DOCS, { ...USER, status: "pending" }] },
      ],
    });
    expect(await listConnectors(s.command, s.opts)).toEqual([DOCS_OUT]);
    expect(s.records().filter((r) => r.line)).toHaveLength(3);
  });

  test("rows still pending at the time cap come back pending; no reply or a list still loading raises McpListError with no URL", async () => {
    const pendingDocs = { ...DOCS, status: "pending", tools: undefined };
    const late = setup({ mcpStatus: [{ mcpServers: [pendingDocs] }] });
    expect(await listConnectors(late.command, { ...late.opts, maxMs: 300 })).toEqual([{ ...DOCS_OUT, status: "pending", tools: [] }]);

    const silent = setup({ mcpStatus: [null] });
    const e = await listConnectors(silent.command, { ...silent.opts, maxMs: 800 }).catch((x: Error) => x);
    expect(e).toBeInstanceOf(McpListError);
    expect((e as Error).message).toBe("no answer in 1 s");
    const [start] = silent.records();
    expect(existsSync(start?.cwd ?? "")).toBe(false);

    const loading = setup({ mcpStatus: [{ connectorsPending: true, mcpServers: [DOCS] }] });
    const e2 = await listConnectors(loading.command, { ...loading.opts, maxMs: 300 }).catch((x: Error) => x);
    expect(e2).toBeInstanceOf(McpListError);
    expect((e2 as Error).message).toBe("no connector list in 1 s");

    const odd = setup({ mcpStatus: [{ servers: [DOCS] }] });
    const e3 = await listConnectors(odd.command, odd.opts).catch((x: Error) => x);
    expect((e3 as Error).message).toBe("Claude Code sent an unknown status reply");

    const e4 = await listConnectors(["rl-no-such-command-URL-SECRET"], odd.opts).catch((x: Error) => x);
    expect(e4).toBeInstanceOf(McpListError);
    for (const x of [e, e2, e3, e4]) expect((x as Error).message).not.toMatch(/https?:|SECRET|example/);
  });

  test("a CLI that exits and leaves a child on its stdout ends the listing after the drain cap", async () => {
    const s = setup({ mcpStatusMode: "orphan" });
    const started = Date.now();
    try {
      const e = await listConnectors(s.command, { ...s.opts, maxMs: 20_000 }).catch((x: Error) => x);
      expect(e).toBeInstanceOf(McpListError);
      expect((e as Error).message).toBe("Claude Code ended before it answered");
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      const orphan = s.records().find((r) => typeof (r as { orphanPid?: number }).orphanPid === "number") as
        | { orphanPid: number }
        | undefined;
      if (orphan)
        try {
          process.kill(orphan.orphanPid);
        } catch {}
      // Windows does not delete the cwd of a live process, so the listing left it while the orphan ran. Bun ignores the maxRetries
      // option of rmSync.
      const cwd = s.records()[0]?.cwd;
      for (let i = 0; cwd && existsSync(cwd) && i < 50; i++)
        try {
          rmSync(cwd, { recursive: true, force: true });
        } catch {
          await Bun.sleep(100);
        }
    }
  }, 30_000);

  test("a CLI that ignores stdin EOF is killed after the exit wait, and its temp cwd goes", async () => {
    const s = setup({ mcpStatus: [null], mcpStatusMode: "hold" });
    const e = await listConnectors(s.command, { ...s.opts, maxMs: 500 }).catch((x: Error) => x);
    const [start] = s.records();
    try {
      expect(e).toBeInstanceOf(McpListError);
      expect((e as Error).message).toBe("no answer in 1 s");
      expect(alive(start?.pid as number)).toBe(false);
      expect(existsSync(start?.cwd ?? "")).toBe(false);
    } finally {
      if (start?.pid && alive(start.pid)) process.kill(start.pid);
    }
  }, 30_000);

  test("disableClaudeAiConnectors in the user settings file gives an empty list and starts no process", async () => {
    const s = setup({ mcpStatus: [{ mcpServers: [DOCS] }] });
    mkdirSync(s.configDir, { recursive: true });
    writeFileSync(join(s.configDir, "settings.json"), JSON.stringify({ disableClaudeAiConnectors: true }));
    expect(await listConnectors(s.command, s.opts)).toEqual([]);
    expect(s.records()).toEqual([]);
    writeFileSync(join(s.configDir, "settings.json"), JSON.stringify({ disableClaudeAiConnectors: false }));
    expect(await listConnectors(s.command, s.opts)).toEqual([DOCS_OUT]);
  });
});

describe("connector rows", () => {
  const row = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    scope: "claudeai",
    status: "connected",
    config: proxy(),
    ...extra,
  });

  test("the ID rule; a user, plugin, or app name wins a clash; the first connector wins a duplicate ID; a long ID drops", () => {
    const taken = new Set(["claude_ai_Taken", "rl-git", "plugin_p_s"]);
    const out = connectorRows(
      [
        row("claude.ai Ex.ample/Docs"),
        row("claude.ai Taken"),
        row("claude.ai A B", { config: proxy(URL1, "first") }),
        row("claude.ai A_B", { config: proxy(URL1, "second") }),
        row(`claude.ai ${"x".repeat(118)}`),
        row(`claude.ai ${"y".repeat(119)}`),
      ],
      taken,
    );
    expect(out.map((c) => [c.id, c.label, c.config?.id])).toEqual([
      ["claude_ai_Ex_ample_Docs", "claude.ai Ex.ample/Docs", ID1],
      ["claude_ai_A_B", "claude.ai A B", "first"],
      [`claude_ai_${"x".repeat(118)}`, `claude.ai ${"x".repeat(118)}`, ID1],
    ]);
  });

  test("a config other than claudeai-proxy with an https URL and a string ID gives no config; an unknown status reads as failed", () => {
    const out = connectorRows(
      [
        row("claude.ai Plain", { config: { type: "http", url: URL1 } }),
        row("claude.ai Insecure", { config: proxy("http://connector.example.invalid/mcp") }),
        row("claude.ai NoId", { config: proxy(URL1, "") }),
        row("claude.ai None", { config: undefined }),
        row("claude.ai Odd", { status: "weird", tools: [{ name: "search" }] }),
        { name: "claude.ai NoScope", status: "connected", config: proxy() },
      ],
      new Set(),
    );
    // A run cannot load a connected row without a usable config, so it reads as failed and offers no tools.
    expect(out.map((c) => [c.label, c.config, c.status, c.tools.length])).toEqual([
      ["claude.ai Plain", null, "failed", 0],
      ["claude.ai Insecure", null, "failed", 0],
      ["claude.ai NoId", null, "failed", 0],
      ["claude.ai None", null, "failed", 0],
      ["claude.ai Odd", { url: URL1, id: ID1 }, "failed", 0],
    ]);
  });

  test("the label loses control, format, and line separator characters; the ID keeps the CLI rule", () => {
    const [c] = connectorRows([row("claude.ai Bad\nName\u0007‮ ")], new Set());
    expect(c?.label).toBe("claude.ai BadName");
    expect(c?.id).toBe("claude_ai_Bad_Name___");
  });

  test("a row that needs a sign-in stays listed with no tools key or a bad tools value", () => {
    // The row keys of Gate B39 run 2 for a connector that needs a sign-in: no tools key.
    const signIn = { name: "claude.ai Gate Shape", scope: "claudeai", status: "needs-auth", config: proxy(), neverConnected: true };
    const out = connectorRows(
      [signIn, { ...signIn, name: "claude.ai Null Tools", tools: null }, row("claude.ai Odd Tools", { tools: 5 })],
      new Set(),
    );
    expect(out.map((c) => [c.label, c.status, c.tools])).toEqual([
      ["claude.ai Gate Shape", "needs-auth", []],
      ["claude.ai Null Tools", "needs-auth", []],
      ["claude.ai Odd Tools", "connected", []],
    ]);
  });

  test("a tool mark that is not a boolean drops the tool; a readOnly false stays false; a bad description reads as empty", () => {
    const [c] = connectorRows(
      [
        row("claude.ai Marks", {
          tools: [
            { name: "a", annotations: { readOnly: false } },
            { name: "b", annotations: { readOnly: "yes" } },
            { name: "c", annotations: { openWorld: true } },
            { name: "d", description: "x".repeat(600) },
            { name: "e", description: 5, annotations: { readOnly: true } },
          ],
        }),
      ],
      new Set(),
    );
    expect(c?.tools.map((t) => [t.name, t.readOnlyHint, t.destructiveHint, t.description.length])).toEqual([
      ["a", false, null, 0],
      ["c", null, null, 0],
      ["d", null, null, 500],
      ["e", true, null, 0],
    ]);
  });
});
