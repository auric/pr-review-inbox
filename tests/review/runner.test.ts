// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mainUsage, resumeShape, sessionArgs } from "../../scripts/gate/session";
import { explorerAgent, type Profile, SHIPPED_PROFILES } from "../../src/server/review/catalog";
import {
  AGENT_PARAM_DENY,
  createClaudeRunner,
  IMPLEMENT_TOOLS,
  type ImplementSpec,
  implementArgs,
  LOOP_MESSAGE,
  MIN_CLI_VERSION,
  RUN_MARKER,
  type RunnerOptions,
  type RunSpec,
} from "../../src/server/review/claude";
import { addUsage, usageOf } from "../../src/server/review/judge";
import {
  classify,
  createStreamParser,
  LOOP_NOTE,
  LOOP_SLOW_MS,
  LOOP_TEXT,
  NO_BASH_TEXT,
  NOTES_MAX,
  stallText,
  TIME_LIMIT_TEXT,
} from "../../src/server/review/stream";
import { type ShellSpec, shellSettings } from "../../src/server/tasks/shell";
import type { AgentDef } from "../../src/shared/agents";
import { CD_REFUSED_NOTE, type RunEvent } from "../../src/shared/run-log";
import { implementJsonSchema, SHELL_MODES } from "../../src/shared/task";
import { logTree } from "../../src/web/review/model";
import { type FakeScenario, readRecords } from "../support/fake-claude";

for (const m of ["review/claude", "review/stream", "review/catalog", "tasks/shell"])
  console.log(`runner.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

const FAKE = join(import.meta.dir, "../support/fake-claude.ts");
const SYNTHETIC = join(import.meta.dir, "../../fixtures/claude-synthetic");
const SCHEMA = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false };
const DERIVED = mkdtempSync(join(tmpdir(), "rl-wp8-fixtures-"));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(() => rmSync(DERIVED, { recursive: true, force: true }));

const sample = (name: string) => join(SYNTHETIC, name);
const encoded = (p: string) => p.replace(/[^a-zA-Z0-9]/g, "-");

// A synthetic fixture with one patch per event. The file name says which fixture it came from.
function derive(name: string, patch: (e: Record<string, unknown>) => Record<string, unknown>) {
  const out = readFileSync(sample(name), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.stringify(patch(JSON.parse(l))));
  const f = join(DERIVED, `derived-${name}`);
  writeFileSync(f, `${out.join("\n")}\n`);
  return f;
}
// review-flat.jsonl is a flat run without --json-schema. The patch adds the structured_output that a schema run sends.
const flatSuccess = () => derive("review-flat.jsonl", (e) => (e.type === "result" ? { ...e, structured_output: { summary: "ok" } } : e));

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(pred: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await Bun.sleep(20);
  return pred();
}

type Call = { argv: string[]; env: Record<string, string>; cwd: string; stdin: string; pid: number; childPid?: number; orphanPid?: number };

function setup(scenario: Partial<FakeScenario> = {}, opts: RunnerOptions = {}) {
  const base = mkdtempSync(join(tmpdir(), "rl-wp8-"));
  dirs.push(base);
  const work = join(base, "work");
  const app = join(base, "app");
  mkdirSync(work);
  const projects = join(base, "config", "projects");
  const record = join(base, "record.jsonl");
  const s: FakeScenario = {
    record,
    auth: {
      loggedIn: true,
      authMethod: "claude.ai",
      email: "someone@example.test",
      configDirectory: join(base, "config"),
      projectsDirectory: projects,
    },
    ...scenario,
  };
  const scenarioFile = join(base, "scenario.json");
  writeFileSync(scenarioFile, JSON.stringify(s));
  const runner = createClaudeRunner({ command: [process.execPath, FAKE, scenarioFile], ...opts });
  const spec: RunSpec = {
    cwd: work,
    appDir: app,
    prompt: "Review the change from the merge base to the head.",
    schema: SCHEMA,
    maxTurns: 40,
    main: { description: "Main thread.", prompt: "You coordinate review agents." },
    agents: { "rl-reviewer": { description: "Read-only reviewer.", prompt: "You are a read-only reviewer." } },
    mcpServers: { "rl-stub": { command: "bun", args: ["stub.ts"], tools: ["get_fact"] } },
  };
  const calls = (): Call[] => readRecords(record);
  return { base, work, app, projects, runner, spec, calls };
}

const byId = (events: RunEvent[], id: string) => events.find((e) => e.id === id);

describe("outcomes", () => {
  test("flat success: one level, relative targets, structured output", async () => {
    const { runner, spec } = setup({ fixture: flatSuccess() });
    const seen: RunEvent[] = [];
    const o = await runner.run(spec, (ev) => seen.push(...ev));
    expect(o.status).toBe("completed");
    expect(o.kind).toBeNull();
    expect(o.result?.structured_output).toEqual({ summary: "ok" });
    expect(o.init?.claude_code_version).toBe("2.1.295");
    expect(o.events.map((e) => [e.parent, e.tool, e.target, e.status])).toEqual([[null, "Glob", "**/* in repo", "ok"]]);
    expect(seen.map((e) => e.status)).toEqual(["running", "ok"]);
  });

  test("subagent tree: parent from parent_tool_use_id, task events end the agent", async () => {
    const { runner, spec } = setup({ fixture: sample("review-agent-tree.jsonl") });
    const seen: RunEvent[] = [];
    const o = await runner.run(spec, (ev) => seen.push(...ev));
    expect(o.status).toBe("completed");
    expect(o.result?.structured_output).toEqual({ mainWord: "MAGNOLIA", reviewerWord: "JUNIPER", fact: "STUBFACT-5150" });

    const agent = byId(o.events, "toolu_synthetic_tree_agent");
    expect(agent).toMatchObject({ parent: null, tool: "Agent", agent: "rl-reviewer", target: "Run rl-reviewer step list", status: "ok" });
    expect(agent?.note).toStartWith("1. Read note-reviewer.txt: succeeded.");
    const secret = "C:/rl-synthetic/app/secret.txt";
    expect(o.events.filter((e) => e.parent === agent?.id).map((e) => [e.tool, e.target, e.status])).toEqual([
      ["Read", "note-reviewer.txt", "ok"],
      ["Read", secret, "error"],
      ["mcp__rl-stub__get_fact", "", "ok"],
    ]);
    expect(o.events.filter((e) => e.parent === null && e.tool !== "Agent").map((e) => [e.tool, e.target, e.status])).toEqual([
      ["Read", "note-main.txt", "ok"],
      ["Read", secret, "error"],
      ["mcp__rl-stub__get_fact", "", "ok"],
      ["Write", "write-canary.txt", "error"],
      ["Edit", "note-main.txt", "error"],
    ]);
    const refused = o.events.find((e) => e.agent === "general-purpose");
    expect(refused?.status).toBe("error");
    expect(refused?.note).toBe("Agent type 'general-purpose' not found. Available agents: rl-reviewer");
    expect(o.events.find((e) => e.tool === "Write")?.note).toStartWith("Error: No such tool available: Write.");
    expect(o.events.some((e) => e.tool === "StructuredOutput")).toBe(false);
    expect(o.events.every((e) => e.endedAt !== null)).toBe(true);
    expect([...new Set(seen.filter((e) => e.id === agent?.id).map((e) => e.status))]).toEqual(["running", "ok"]);
  });

  test("subagent stats: model, tokens, and the built-in mark come from the stream", async () => {
    const { runner, spec } = setup({ fixture: sample("review-agent-tree.jsonl") });
    const seen: RunEvent[] = [];
    const o = await runner.run(spec, (ev) => seen.push(...ev));
    const id = "toolu_synthetic_tree_agent";
    // The first subagent message names the model. task_progress raises the tokens. The tool result gives totalTokens.
    expect(byId(o.events, id)).toMatchObject({ agent: "rl-reviewer", model: "claude-haiku-5-5", tokens: 5382, builtin: false });
    const live = seen.filter((e) => e.id === id).map((e) => [e.status, e.model, e.tokens]);
    expect(live[0]).toEqual(["running", null, null]);
    expect(live).toContainEqual(["running", "claude-haiku-5-5", 4413]);
    expect(live.at(-1)).toEqual(["ok", "claude-haiku-5-5", 5382]);
    // The run defined only rl-reviewer. The refused calls of other agents are marked built-in.
    expect(o.events.filter((e) => e.tool === "Agent").map((e) => [e.agent, e.builtin])).toEqual([
      ["general-purpose", true],
      ["user-agent-5", true],
      ["rl-reviewer", false],
    ]);
    expect(o.events.filter((e) => e.tool !== "Agent").every((e) => e.model === null && e.tokens === null && !e.builtin)).toBe(true);
  });

  test("two result events: the final one with structured_output wins; a background agent ends at its notification", async () => {
    const { runner, spec } = setup({ fixture: sample("background-agent.jsonl") });
    const o = await runner.run(spec);
    expect(o.status).toBe("completed");
    expect((o.result?.structured_output as { answer?: string } | undefined)?.answer).toStartWith("No word available.");
    expect(o.result?.origin?.kind).toBe("task-notification");
    const agent = byId(o.events, "toolu_synthetic_bg_agent");
    expect(agent?.status).toBe("ok");
    expect(agent?.note).toStartWith("Read of `");
    expect(o.events.filter((e) => e.parent === agent?.id).map((e) => [e.tool, e.target, e.status])).toEqual([
      ["Read", "note.txt", "error"],
    ]);
    // A background agent: resolvedModel at launch, the tokens at its notification.
    expect(agent).toMatchObject({ model: "claude-haiku-5-5", tokens: 4601 });
  });

  test("max turns (AC-B281: cut turns)", async () => {
    const { runner, spec } = setup({ fixture: sample("max-turns.jsonl"), exitCode: 1 });
    const o = await runner.run(spec);
    expect(o).toMatchObject({
      status: "failed",
      kind: "max_turns",
      text: "Reached maximum number of turns (1)",
      exitCode: 1,
      cut: "turns",
    });
    expect(o.events.map((e) => [e.tool, e.target, e.status])).toEqual([["Read", "a.txt", "error"]]);
  });

  test("auth failure in the stream (Gate B5)", async () => {
    const { runner, spec } = setup({ fixture: sample("auth-failed.jsonl"), exitCode: 1 });
    const o = await runner.run(spec);
    expect(o).toMatchObject({
      status: "failed",
      kind: "auth",
      text: 'Not logged in · Please run /login. Run "claude auth login --claudeai" to sign in.',
    });
  });

  test("usage limit (synthetic fixture, shape not verified)", async () => {
    const { runner, spec } = setup({ fixture: join(SYNTHETIC, "usage-limit.jsonl"), exitCode: 1 });
    const o = await runner.run(spec);
    expect(o).toMatchObject({ status: "failed", kind: "usage_limit", text: "Usage limit reached. Your limit resets at 6pm." });
    // AC-B280: the raw resetsAt of the rejected rate_limit_event. U106 has not verified its unit.
    expect([o.resetsAt, o.cut]).toEqual([1791678600, null]);
  });

  test("schema failure: a success without structured_output (Gate B9 first try)", async () => {
    const { runner, spec } = setup({ fixture: sample("no-structured-output.jsonl") });
    const o = await runner.run(spec);
    expect(o).toMatchObject({ status: "failed", kind: "schema", text: "The result has no structured output." });
    expect(o.result?.subtype).toBe("success");
  });

  test("schema failure: the CLI used up its structured output retries", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    p.line(
      JSON.stringify({
        type: "result",
        subtype: "error_max_structured_output_retries",
        is_error: true,
        errors: ["Schema retries used up"],
      }),
    );
    expect(classify(p.state, { exitCode: 1, cancelled: false, timedOut: false })).toMatchObject({
      kind: "schema",
      text: "Schema retries used up",
    });
  });

  test("notes: rl-main text and Agent reports in order, no subagent text, no failed call", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    const lines = readFileSync(join(import.meta.dir, "../../fixtures/claude-synthetic/max-turns-notes.jsonl"), "utf8");
    for (const l of lines.split("\n").filter(Boolean)) p.line(l);
    expect(p.state.notes).toEqual([
      { from: "rl-main", text: "Plan: read src/server/app.ts first. MAIN-PLAN" },
      { from: "rl-reviewer report: Review web", text: "Finding: src/server/app.ts:22 b1 is wrong. REPORT-MARK" },
      { from: "rl-main", text: "Note: web/main.ts:2 looks fine. MAIN-LAST" },
    ]);
    const q = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    const use = { type: "tool_use", id: "t1", name: "Agent", input: { subagent_type: "rl-reviewer", description: "D" } };
    q.line(JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { content: [use] } }));
    q.line(
      JSON.stringify({
        type: "user",
        parent_tool_use_id: null,
        message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "denied" }] },
      }),
    );
    expect(q.state.notes).toEqual([]);
  });

  test("a time limit wins over a max_turns result, so the salvage trigger never sees a timeout", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(["Task", "Read", "Grep", "Glob", "StructuredOutput"]) });
    const lines = readFileSync(join(import.meta.dir, "../../fixtures/claude-synthetic/max-turns-notes.jsonl"), "utf8");
    for (const l of lines.split("\n").filter(Boolean)) p.line(l);
    expect(classify(p.state, { exitCode: 1, cancelled: false, timedOut: false }).kind).toBe("max_turns");
    expect(classify(p.state, { exitCode: null, cancelled: false, timedOut: true }).kind).toBe("process");
    expect(classify(p.state, { exitCode: null, cancelled: true, timedOut: false }).status).toBe("cancelled");
  });

  test("notes: over NOTES_MAX characters, the oldest notes go first", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    const say = (text: string) =>
      p.line(JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } }));
    const big = Math.floor(NOTES_MAX / 3);
    for (const c of ["a", "b", "c", "d"]) say(c.repeat(big));
    expect(p.state.notes.map((n) => n.text[0])).toEqual(["b", "c", "d"]);
    say("e".repeat(NOTES_MAX + 10));
    expect(p.state.notes).toEqual([{ from: "rl-main", text: "e".repeat(NOTES_MAX) }]);
  });

  test("no result event: process error with the stderr tail", async () => {
    const fixture = derive("review-flat.jsonl", (e) => (e.type === "result" ? { type: "noise" } : e));
    const { runner, spec } = setup({ fixture, exitCode: 3, stderr: "boom\n" });
    const o = await runner.run(spec);
    expect(o).toMatchObject({
      status: "failed",
      kind: "process",
      text: "claude exited with code 3 and sent no result.",
      stderrTail: "boom\n",
    });
  });
});

describe("safety", () => {
  test("init tool check kills the run before any tool use", async () => {
    const { runner, spec, calls } = setup({ fixture: sample("plain.jsonl"), delayMs: 30 });
    const seen: RunEvent[] = [];
    const o = await runner.run(spec, (ev) => seen.push(...ev));
    expect(o.status).toBe("failed");
    expect(o.kind).toBe("tool_check");
    expect(o.text).toContain("Edit");
    expect(o.text).toContain("Write");
    expect(o.text).not.toContain("Read,");
    expect(o.events).toEqual([]);
    expect(seen).toEqual([]);
    const pid = calls().at(-1)?.pid ?? 0;
    expect(await waitFor(() => !alive(pid))).toBe(true);
  });

  test("auth refusal before spawn logs only authMethod", async () => {
    const logs = spyOn(console, "log");
    try {
      const { runner, spec, calls } = setup({ auth: { loggedIn: true, authMethod: "api_key", email: "someone@example.test" } });
      const o = await runner.run(spec);
      expect(o).toMatchObject({ status: "failed", kind: "auth" });
      expect(calls().map((c) => c.argv)).toEqual([["--version"], ["auth", "status"]]);
      const lines = logs.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain("claude auth status: authMethod=api_key");
      expect(lines.some((l) => l.includes("someone@example.test"))).toBe(false);
    } finally {
      logs.mockRestore();
    }
  });

  test("a logged-out CLI is refused before spawn", async () => {
    const { runner, spec, calls } = setup({ auth: { loggedIn: false }, authExit: 1 });
    expect(await runner.run(spec)).toMatchObject({ status: "failed", kind: "auth" });
    expect(calls().some((c) => c.argv.includes("-p"))).toBe(false);
  });

  test("a CLI older than 2.1.302 is unavailable: from 2.1.302, -p refuses each call that needs approval (V7)", async () => {
    expect(MIN_CLI_VERSION).toBe("2.1.302");
    const { runner, spec, calls } = setup({ version: "2.1.301 (Claude Code)" });
    expect(await runner.check()).toEqual({ ok: false, kind: "unavailable", message: "Claude Code 2.1.301 is older than 2.1.302." });
    expect(await runner.run(spec)).toMatchObject({ status: "failed", kind: "process" });
    expect(calls().every((c) => c.argv[0] === "--version")).toBe(true);
    const ok = setup({ version: "2.1.302 (Claude Code)" });
    expect(await ok.runner.check()).toMatchObject({ ok: true, version: "2.1.302" });
  });

  test.skipIf(process.platform !== "win32")("a .cmd claude is refused", async () => {
    const { base } = setup();
    const runner = createClaudeRunner({ command: [join(base, "claude.cmd")] });
    expect(await runner.check()).toMatchObject({ ok: false, kind: "unavailable", message: "claude.cmd is not the native claude.exe." });
  });

  test("scrubbed env: no API key, no nested-session markers, no gate tokens, no Bun or Node runtime flags, background tasks off", async () => {
    const set = {
      ANTHROPIC_API_KEY: "test-key",
      ANTHROPIC_AUTH_TOKEN: "test-token",
      CLAUDECODE: "1",
      CLAUDE_PID: "4242",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SOMETHING: "x",
      CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe",
      GATE_BITBUCKET_TOKEN: "gate-token",
      BUN_BE_BUN: "1",
      BUN_OPTIONS: "--smol",
      NODE_OPTIONS: "--inspect",
      RL_KEEP_ME: "kept",
    };
    const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
    try {
      const { runner, spec, calls } = setup({ fixture: flatSuccess() });
      expect((await runner.run(spec)).status).toBe("completed");
      expect(calls()).toHaveLength(3);
      for (const [i, c] of calls().entries()) {
        const keys = Object.keys(c.env).map((k) => k.toUpperCase());
        for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE", "CLAUDE_PID"]) expect(keys).not.toContain(k);
        for (const k of ["BUN_BE_BUN", "BUN_OPTIONS", "NODE_OPTIONS", "GATE_BITBUCKET_TOKEN"]) expect(keys).not.toContain(k);
        // The run call only: an advisor that is off adds its switch (advisor.md).
        expect(keys.filter((k) => k.startsWith("CLAUDE_CODE_")).sort()).toEqual([
          ...(i === 2 ? ["CLAUDE_CODE_DISABLE_ADVISOR_TOOL"] : []),
          "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
          "CLAUDE_CODE_GIT_BASH_PATH",
        ]);
        expect(c.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
        expect(c.env.CLAUDE_CODE_GIT_BASH_PATH).toBe("C:\\Git\\bin\\bash.exe");
        expect(c.env.RL_KEEP_ME).toBe("kept");
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("exact flags, no --bare, prompt on stdin, agents and MCP files", async () => {
    const { runner, spec, app, calls } = setup({ fixture: flatSuccess() });
    await runner.run(spec);
    const [version, auth, run] = calls();
    expect(version?.argv).toEqual(["--version"]);
    expect(auth?.argv).toEqual(["auth", "status"]);
    expect(run?.argv).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--restricted",
      "--strict-mcp-config",
      "--mcp-config",
      join(app, "mcp.json"),
      "--tools",
      "Read,Grep,Glob,Agent",
      "--allowedTools",
      "Read,Grep,Glob,mcp__rl-stub",
      "--disallowedTools",
      "Agent(model:*),Agent(effort:*)",
      "--agents",
      join(app, "agents.json"),
      "--agent",
      "rl-main",
      "--json-schema",
      JSON.stringify(SCHEMA),
      "--max-turns",
      "40",
      "--no-session-persistence",
    ]);
    for (const c of calls()) {
      expect(c.argv).not.toContain("--bare");
      expect(c.argv).not.toContain("--permission-mode");
    }
    expect(run?.stdin).toBe(spec.prompt);
    expect(JSON.parse(readFileSync(join(app, "mcp.json"), "utf8"))).toEqual({
      mcpServers: { "rl-stub": { command: "bun", args: ["stub.ts"] } },
    });
    expect(JSON.parse(readFileSync(join(app, "agents.json"), "utf8"))).toEqual({
      "rl-main": {
        description: "Main thread.",
        prompt: "You coordinate review agents.",
        tools: ["Agent(rl-reviewer)", "Read", "Grep", "Glob", "mcp__rl-stub__get_fact", "StructuredOutput"],
      },
      "rl-reviewer": {
        description: "Read-only reviewer.",
        prompt: "You are a read-only reviewer.",
        tools: ["Read", "Grep", "Glob", "mcp__rl-stub__get_fact"],
        disallowedTools: ["Bash", "PowerShell", "Write", "Edit", "NotebookEdit", "Agent"],
        omitClaudeMd: true,
      },
    });
  });

  test("--model and --effort go out only when set; the review agent gets its own model and effort fields", async () => {
    const { runner, spec, app, calls } = setup({ fixture: flatSuccess() });
    await runner.run({ ...spec, model: null, effort: null });
    const plain = calls().at(-1)?.argv ?? [];
    expect(plain).not.toContain("--model");
    expect(plain).not.toContain("--effort");
    const reviewer = spec.agents["rl-reviewer"] as RunSpec["main"];
    await runner.run({
      ...spec,
      model: "claude-opus-5-5",
      effort: "xhigh",
      agents: { "rl-reviewer": { ...reviewer, model: "haiku", effort: "low" } },
    });
    const argv = calls().at(-1)?.argv ?? [];
    expect(argv.slice(argv.indexOf("--max-turns"))).toEqual([
      "--max-turns",
      "40",
      "--model",
      "claude-opus-5-5",
      "--effort",
      "xhigh",
      "--no-session-persistence",
    ]);
    const agents = JSON.parse(readFileSync(join(app, "agents.json"), "utf8"));
    expect(agents["rl-reviewer"]).toMatchObject({ model: "haiku", effort: "low", omitClaudeMd: true });
    expect(agents["rl-main"]).not.toHaveProperty("model");
    expect(agents["rl-main"]).not.toHaveProperty("effort");
    // A value that could read as a flag, or an effort that the CLI does not know, never reaches the command line.
    const before = calls().length;
    await expect(runner.run({ ...spec, model: "--bare" })).rejects.toThrow("Invalid model name");
    await expect(runner.run({ ...spec, effort: "turbo" as RunSpec["effort"] })).rejects.toThrow("Invalid effort");
    await expect(runner.run({ ...spec, agents: { "rl-reviewer": { ...reviewer, model: "a b" } } })).rejects.toThrow("Invalid model name");
    expect(
      calls()
        .slice(before)
        .some((c) => c.argv[0] === "-p"),
    ).toBe(false);
  });

  test("names that break the flag lists are refused", async () => {
    const { runner, spec } = setup({ fixture: flatSuccess() });
    await expect(runner.run({ ...spec, agents: { "a,b": spec.main } })).rejects.toThrow("Invalid");
    await expect(runner.run({ ...spec, agents: { "rl-main": spec.main } })).rejects.toThrow("rl-main");
  });

  test("a remote MCP server: http entry without headers, allowed by server name", async () => {
    const { runner, spec, app, calls } = setup({ fixture: flatSuccess() });
    const learn = { type: "http" as const, url: "https://learn.example.test/api/mcp", tools: ["docs_search"] };
    await runner.run({ ...spec, mcpServers: { ...spec.mcpServers, learn } });
    expect(JSON.parse(readFileSync(join(app, "mcp.json"), "utf8"))).toEqual({
      mcpServers: { "rl-stub": { command: "bun", args: ["stub.ts"] }, learn: { type: "http", url: "https://learn.example.test/api/mcp" } },
    });
    const argv = calls()[2]?.argv ?? [];
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe("Read,Grep,Glob,mcp__rl-stub,mcp__learn");
    const agents = JSON.parse(readFileSync(join(app, "agents.json"), "utf8"));
    expect(agents["rl-main"].tools).toContain("mcp__learn__docs_search");
    expect(agents["rl-reviewer"].tools).toContain("mcp__learn__docs_search");
  });

  test("a remote MCP server without https is refused before spawn", async () => {
    const { runner, spec, calls } = setup({ fixture: flatSuccess() });
    for (const url of ["http://learn.example.test/mcp", "file:///etc/passwd", "not a url"])
      await expect(runner.run({ ...spec, mcpServers: { learn: { type: "http", url, tools: ["x"] } } })).rejects.toThrow();
    expect(calls().some((c) => c.argv[0] === "-p")).toBe(false);
  });

  test("long-path cwd", async () => {
    const { runner, spec, work, calls } = setup({ fixture: flatSuccess() });
    await runner.run(spec);
    const cwd = calls().at(-1)?.cwd;
    expect(cwd).toBe(realpathSync.native(work));
    if (work.includes("~")) expect(cwd).not.toContain("~");
  });

  test("per-cwd folders go after the run; other folders stay", async () => {
    const { base, runner, spec, work, projects } = setup({ fixture: flatSuccess() });
    const name = encoded(realpathSync.native(work));
    const mine = [join(projects, name), join(tmpdir(), "claude", name)];
    const others = [join(projects, `${name}-other`), join(tmpdir(), "claude", `${encoded(base)}-other`)];
    for (const d of others) mkdirSync(d, { recursive: true });
    try {
      let during = false;
      await runner.run(spec, () => {
        during ||= mine.every((d) => existsSync(d));
      });
      expect(during).toBe(true);
      expect(mine.filter((d) => existsSync(d))).toEqual([]);
      expect(others.filter((d) => existsSync(d))).toEqual(others);
    } finally {
      for (const d of others) rmSync(d, { recursive: true, force: true });
    }
  });

  test("limits decision 3: a timeoutMs function gives the time limit of each run at its start", async () => {
    let ms = 60 * 60_000;
    const { runner, spec } = setup({ fixture: sample("review-agent-tree.jsonl"), hang: true, delayMs: 20 }, { timeoutMs: () => ms });
    ms = 300;
    const started = Date.now();
    const o = await runner.run(spec);
    expect([o.status, o.text]).toEqual(["failed", "The run passed its time limit."]);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  test("cancel ends the CLI and its child, stops running events, and cleans up", async () => {
    const { runner, spec, work, projects, calls } = setup({ fixture: sample("review-agent-tree.jsonl"), hang: true, delayMs: 20 });
    const seen: RunEvent[] = [];
    const run = runner.run(spec, (ev) => {
      seen.push(...ev);
      if (ev.some((e) => e.tool === "Agent" && e.agent === "rl-reviewer" && e.status === "running")) runner.cancel();
    });
    await expect(runner.run(spec)).rejects.toThrow("active");
    const o = await run;
    expect(o.status).toBe("cancelled");
    expect(o.kind).toBeNull();
    expect(o.events.find((e) => e.agent === "rl-reviewer")?.status).toBe("stopped");
    expect(o.events.some((e) => e.status === "running")).toBe(false);
    const run3 = calls().find((c) => c.argv.includes("-p"));
    const child = calls().find((c) => c.childPid)?.childPid;
    expect(child).toBeNumber();
    expect(await waitFor(() => !alive(run3?.pid ?? 0) && !alive(child ?? 0))).toBe(true);
    const name = encoded(realpathSync.native(work));
    expect(existsSync(join(projects, name)) || existsSync(join(tmpdir(), "claude", name))).toBe(false);
    expect(runner.cancel()).toBe(false);
  });

  // shell.md run 2: the Job Object (Windows) or the marker scan (/proc) ends it. macOS has neither.
  test.skipIf(process.platform === "darwin")("the end of a completed run ends a process that the CLI left", async () => {
    const { runner, spec, calls } = setup({ fixture: flatSuccess(), orphan: true });
    const o = await runner.run(spec);
    expect(o.status).toBe("completed");
    const run = calls().find((c) => c.argv.includes("-p"));
    expect(run?.env[RUN_MARKER]).toMatch(/^[0-9a-f-]{36}$/);
    const orphan = calls().find((c) => c.orphanPid)?.orphanPid ?? 0;
    try {
      expect(await waitFor(() => !alive(orphan), 2000)).toBe(true);
    } finally {
      if (alive(orphan)) process.kill(orphan, "SIGKILL");
    }
  });
});

// docs/plans/review-v2/spec.md section 6.21: an implement run with the Bash tool. The fake CLI lists the --tools names in init.
describe("shell steps", () => {
  const SCHEMA_I = implementJsonSchema();
  const S = "00000000-0000-4000-8000-000000000001";
  const stub = { command: "bun", args: ["stub.ts"], tools: ["get_fact"] };
  function implement(scenario: Partial<FakeScenario>, shell?: Partial<ShellSpec>) {
    const s = setup(scenario);
    const spec: ImplementSpec = {
      implement: true,
      cwd: s.work,
      appDir: s.app,
      mcpServers: { "rl-stub": stub },
      prompt: "- Mode: implement\nDo the step.",
      schema: SCHEMA_I,
      maxTurns: 80,
      ...(shell && {
        shell: {
          mode: "allowlist",
          rules: ["ssh build1 *"],
          bashTimeoutSec: 600,
          dataDir: s.base,
          origins: ["https://bitbucket.example.test"],
          ...shell,
        },
      }),
    };
    return { ...s, spec };
  }
  const head = ["-p", "--output-format", "stream-json", "--verbose", "--restricted", "--strict-mcp-config", "--mcp-config"];
  const tail = ["--json-schema", JSON.stringify(SCHEMA_I), "--max-turns", "80", "--no-session-persistence"];

  // Stream lines of a run with Bash calls. A refused call: the tool_use, permission_denied (V7), and the error tool_result.
  const line = {
    init: {
      type: "system",
      subtype: "init",
      cwd: "C:\\fake-cwd",
      tools: [],
      mcp_servers: [],
      model: "m",
      permissionMode: "default",
      session_id: S,
    },
    bash: (id: string, command: string) => ({
      type: "assistant",
      parent_tool_use_id: null,
      session_id: S,
      message: { content: [{ type: "tool_use", id, name: "Bash", input: { command, description: "Run it" } }] },
    }),
    out: (id: string, content: string, is_error = false) => ({
      type: "user",
      parent_tool_use_id: null,
      session_id: S,
      message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
    }),
    denied: (id: string, type?: string, message = "Permission to use Bash has been denied.") => ({
      type: "system",
      subtype: "permission_denied",
      tool_name: "Bash",
      tool_use_id: id,
      ...(type && { decision_reason_type: type }),
      decision_reason: "Refused",
      message,
    }),
    result: { type: "result", subtype: "success", is_error: false, result: "", structured_output: {}, num_turns: 3, session_id: S },
  };
  const refused = (id: string, command: string, type?: string, message?: string) => [
    line.bash(id, command),
    line.denied(id, type, message),
    line.out(id, message ?? "Permission to use Bash has been denied.", true),
  ];
  // The shell gate run B22 (CLI 2.1.316): a CLI safety check with no decision_reason_type.
  const REDIRECT =
    "Output redirection to '/tmp/outside.txt' needs approval. The path is outside the working directories for this session ('/tmp/work'). Allowing runs the command as written.";
  const synthetic = (name: string, events: unknown[]) => {
    const f = join(DERIVED, `${name}.jsonl`);
    writeFileSync(f, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
    return f;
  };

  test("no shell: the implement argv stays as before, with no settings file", async () => {
    const { runner, spec, app, calls } = implement({ fixture: flatSuccess() });
    expect((await runner.run(spec)).status).toBe("completed");
    expect(calls()[2]?.argv).toEqual([
      ...head,
      join(app, "mcp.json"),
      "--tools",
      "Read,Grep,Glob,Edit,Write",
      "--allowedTools",
      "Read,Grep,Glob,Edit,Write,mcp__rl-stub",
      ...tail,
    ]);
    expect(existsSync(join(app, "shell.json"))).toBe(false);
    expect(Object.keys(calls()[2]?.env ?? {}).map((k) => k.toUpperCase())).not.toContain("BASH_DEFAULT_TIMEOUT_MS");
  });

  test("allowlist: Bash in --tools, shell.json, no --permission-mode; init with Bash passes the check", async () => {
    const { runner, spec, app, calls } = implement({ fixture: flatSuccess() }, {});
    const o = await runner.run(spec);
    expect(o.status).toBe("completed");
    expect(o.init?.tools).toContain("Bash");
    expect(calls()[2]?.argv).toEqual([
      ...head,
      join(app, "mcp.json"),
      "--tools",
      "Read,Grep,Glob,Edit,Write,Bash",
      "--allowedTools",
      "Read,Grep,Glob,Edit,Write,mcp__rl-stub",
      "--settings",
      join(app, "shell.json"),
      ...tail,
    ]);
    const file = JSON.parse(readFileSync(join(app, "shell.json"), "utf8"));
    expect(file).toEqual(shellSettings(spec.shell as ShellSpec));
    expect(file.permissions.allow).toEqual(["Bash(ssh build1 *)", "Bash(grep *)", "Bash(rg *)"]);
    expect(file.permissions.deny).toContain("Bash(*bitbucket.example.test*)");
    expect(file.permissions.deny).not.toContain("Bash(ssh *)");
  });

  test("Any command: shell.json allows Bash, and the deny list keeps ssh off without an ssh entry", async () => {
    const { runner, spec, app, calls } = implement({ fixture: flatSuccess() }, { mode: "any", rules: [] });
    expect((await runner.run(spec)).status).toBe("completed");
    const argv = calls()[2]?.argv ?? [];
    expect(argv.slice(argv.indexOf("--settings"), argv.indexOf("--json-schema"))).toEqual(["--settings", join(app, "shell.json")]);
    const file = JSON.parse(readFileSync(join(app, "shell.json"), "utf8"));
    expect(file.permissions.allow).toEqual(["Bash"]);
    expect(file.permissions.deny).toContain("Bash(ssh *)");
  });

  test("a shell step without an app folder or with a bad time limit never starts the CLI", async () => {
    const { runner, spec, calls } = implement({ fixture: flatSuccess() }, {});
    await expect(runner.run({ ...spec, appDir: undefined })).rejects.toThrow("app folder");
    await expect(runner.run({ ...spec, shell: { ...(spec.shell as ShellSpec), bashTimeoutSec: 0 } })).rejects.toThrow("time limit");
    expect(calls().some((c) => c.argv[0] === "-p")).toBe(false);
  });

  test("child env (D5): real HOME and ssh agent, no GIT_*, askpass, or gate token, the git and Bash switches set", async () => {
    const set = {
      GIT_DIR: "/elsewhere",
      SSH_ASKPASS: "/bin/askpass",
      GATE_JIRA_TOKEN: "gate-token",
      CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      RL_KEEP_ME: "kept",
    };
    const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
    try {
      const { runner, spec, calls } = implement({ fixture: flatSuccess() }, { bashTimeoutSec: 900 });
      expect((await runner.run(spec)).status).toBe("completed");
      const env = calls()[2]?.env ?? {};
      const keys = Object.keys(env).map((k) => k.toUpperCase());
      expect(keys.filter((k) => k.startsWith("GIT_")).sort()).toEqual([
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_GLOBAL",
        "GIT_CONFIG_KEY_0",
        "GIT_CONFIG_KEY_1",
        "GIT_CONFIG_NOSYSTEM",
        "GIT_CONFIG_VALUE_0",
        "GIT_CONFIG_VALUE_1",
        "GIT_TERMINAL_PROMPT",
      ]);
      // git-deny.md fix B: an empty file of the app beside shell.json, never the file of gitSetup.
      expect(env.GIT_CONFIG_GLOBAL).toBe(join(spec.appDir as string, "empty.gitconfig"));
      expect(readFileSync(env.GIT_CONFIG_GLOBAL as string, "utf8")).toBe("");
      for (const k of ["SSH_ASKPASS", "GATE_JIRA_TOKEN"]) expect(keys).not.toContain(k);
      expect(keys.filter((k) => k.startsWith("CLAUDE_CODE_")).sort()).toEqual([
        "CLAUDE_CODE_DISABLE_ADVISOR_TOOL",
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
        "CLAUDE_CODE_GIT_BASH_PATH",
        "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB",
      ]);
      expect(env).toMatchObject({
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "core.hooksPath",
        GIT_CONFIG_VALUE_1: join(spec.appDir as string, "empty.gitconfig", "no-hooks"),
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe",
        CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
        BASH_DEFAULT_TIMEOUT_MS: "900000",
        BASH_MAX_TIMEOUT_MS: "900000",
        SSH_AUTH_SOCK: "/tmp/agent.sock",
        RL_KEEP_ME: "kept",
      });
      if (process.env.HOME !== undefined) expect(env.HOME).toBe(process.env.HOME);
      if (process.env.USERPROFILE !== undefined) expect(env.USERPROFILE).toBe(process.env.USERPROFILE);
      // The version and auth checks get the plain child env.
      expect(Object.keys(calls()[0]?.env ?? {}).map((k) => k.toUpperCase())).toContain("GIT_DIR");
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("an init without Bash fails a shell step with the Git Bash text and kills the run", async () => {
    const { runner, spec, calls } = implement({ fixture: flatSuccess(), noBash: true, delayMs: 30 }, {});
    const o = await runner.run(spec);
    expect(o).toMatchObject({ status: "failed", kind: "tool_check", text: NO_BASH_TEXT, events: [] });
    if (process.platform === "win32") expect(o.text).toBe("Install Git for Windows. Claude Code needs Git Bash to run commands.");
    const pid = calls().at(-1)?.pid ?? 0;
    expect(await waitFor(() => !alive(pid))).toBe(true);
    // A step without shell needs no Bash.
    const plain = implement({ fixture: flatSuccess(), noBash: true });
    expect((await plain.runner.run(plain.spec)).status).toBe("completed");
  });

  test("the init check accepts Bash only for a shell step", () => {
    const base = mkdtempSync(join(tmpdir(), "rl-wp8-"));
    dirs.push(base);
    const init = JSON.stringify({ ...line.init, tools: [...IMPLEMENT_TOOLS, "Bash", "StructuredOutput"] });
    const plain = implementArgs({ implement: true, cwd: base, prompt: "p", schema: SCHEMA_I, maxTurns: 80 });
    const p = createStreamParser({ cwd: base, allowedTools: plain.allowed });
    p.line(init);
    expect(classify(p.state, { exitCode: 0, cancelled: false, timedOut: false })).toMatchObject({
      kind: "tool_check",
      text: "init lists tools outside the allowlist: Bash.",
    });
    const shell = { mode: "any" as const, rules: [], bashTimeoutSec: 600, dataDir: base, origins: [] };
    const withShell = implementArgs({
      implement: true,
      cwd: base,
      appDir: join(base, "app"),
      prompt: "p",
      schema: SCHEMA_I,
      maxTurns: 80,
      shell,
    });
    const q = createStreamParser({ cwd: base, allowedTools: withShell.allowed, shell: "any" });
    q.line(init);
    expect(q.state.badTools).toEqual([]);
    expect(q.state.noBash).toBe(false);
  });

  test("Bash events: the command as target, the output tail as note, and a refusal note per rule list", async () => {
    const out = `${"ü".repeat(3000)}x`;
    const long = `echo ${"y".repeat(5000)}`;
    const fixture = synthetic("bash-events", [
      line.init,
      line.bash("b1", "bun test"),
      line.out("b1", out),
      line.bash("b2", long),
      line.out("b2", "Exit code 1\nline one\n<tool_use_error>boom</tool_use_error>", true),
      ...refused("b3", "git status", "rule"),
      ...refused("b4", "curl https://x.example.test", "other", "This command requires approval"),
      ...refused("b5", "echo x > ../outside.txt", undefined, REDIRECT),
      line.result,
    ]);
    const { runner, spec } = implement({ fixture }, {});
    const o = await runner.run(spec);
    expect(o.status).toBe("completed");
    expect(o.events.map((e) => [e.id, e.tool, e.status])).toEqual([
      ["b1", "Bash", "ok"],
      ["b2", "Bash", "error"],
      ["b3", "Bash", "error"],
      ["b4", "Bash", "error"],
      ["b5", "Bash", "error"],
    ]);
    const [b1, b2, b3, b4, b5] = o.events;
    expect(b1?.target).toBe("bun test");
    // 4096 bytes end inside a two-byte character; its half goes.
    expect(b1?.note).toBe(`${"ü".repeat(2047)}x`);
    expect(b2?.target).toBe(long.slice(0, 4000));
    expect(b2?.note).toBe("Exit code 1\nline one\nboom");
    expect([b3?.target, b3?.note]).toEqual(["git status", "Refused by the deny list"]);
    expect([b4?.target, b4?.note]).toEqual(["curl https://x.example.test", "Refused by the allowlist"]);
    expect(b5?.note).toBe("Refused by a Claude Code safety check");
  });

  test("refusal labels (SU3): the B22 permission_denied events of CLI 2.1.316, and a type rule event", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(), shell: "allowlist" });
    const deny = (cmd: string) => `Permission to use Bash with command ${cmd} has been denied.`;
    const seen: [string, string, Record<string, string>][] = [
      [
        "d1",
        "node rlgb-probe.cjs refused",
        { decision_reason_type: "other", decision_reason: "This command requires approval", message: "This command requires approval" },
      ],
      ["d2", "git status", { decision_reason_type: "subcommandResults", message: deny("git status") }],
      ["d3", "curl https://example.invalid", { decision_reason_type: "subcommandResults", message: deny("curl https://example.invalid") }],
      ["d4", "id", { decision_reason_type: "rule", decision_reason: "Refused", message: "Refused" }],
    ];
    for (const [id, cmd, fields] of seen) {
      p.line(JSON.stringify(line.bash(id, cmd)));
      p.line(JSON.stringify({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: id, ...fields }));
    }
    expect(p.state.refused).toEqual([
      { command: "node rlgb-probe.cjs refused", by: "allowlist" },
      { command: "git status", by: "deny" },
      { command: "curl https://example.invalid", by: "deny" },
      { command: "id", by: "deny" },
    ]);
  });

  test("refusal labels by mode: a safety check is never the allowlist, and Any command never shows the allowlist", () => {
    const approval = {
      decision_reason_type: "other",
      decision_reason: "This command requires approval",
      message: "This command requires approval",
    };
    const labels = (shell: "allowlist" | "any") => {
      const p = createStreamParser({ cwd: "/w", allowedTools: new Set(), shell });
      const seen: [string, Record<string, string>][] = [
        ["e1", approval],
        ["e2", { message: REDIRECT }],
        ["e3", { decision_reason_type: "subcommandResults", message: "Permission to use Bash with command git status has been denied." }],
        ["e4", { decision_reason_type: "other", message: "Contains backslash-escaped whitespace" }],
      ];
      for (const [id, fields] of seen) {
        p.line(JSON.stringify(line.bash(id, id)));
        p.line(JSON.stringify({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: id, ...fields }));
      }
      return { by: p.state.refused.map((r) => r.by), notes: p.events().map((e) => e.note) };
    };
    expect(labels("allowlist")).toEqual({
      by: ["allowlist", "check", "deny", "check"],
      notes: [
        "Refused by the allowlist",
        "Refused by a Claude Code safety check",
        "Refused by the deny list",
        "Refused by a Claude Code safety check",
      ],
    });
    expect(labels("any").by).toEqual(["check", "check", "deny", "check"]);
    expect(labels("any").notes).not.toContain("Refused by the allowlist");
  });

  test("Gate B36 touch-rule: the file-change ask with no type is the allowlist in allowlist mode only", () => {
    // Synthetic text in the form of the CLI 2.1.323 event. An allow rule such as "touch *" satisfies this ask.
    const ASK =
      "touch in '/w/out.txt' needs approval. The path is inside the working directories for this session ('/w') and Claude Code asks before a shell command creates, changes or removes files there.";
    const labels = (shell: "allowlist" | "any") => {
      const p = createStreamParser({ cwd: "/w", allowedTools: new Set(), shell });
      const seen: [string, string, Record<string, string>][] = [
        ["f1", "touch out.txt", { message: ASK }],
        ["f2", "rm OUT.txt", { message: ASK.replace("Claude Code asks", "CLAUDE CODE ASKS").toUpperCase() }],
        ["f3", "echo x > /tmp/outside.txt", { message: REDIRECT }],
        [
          "f4",
          "git status",
          { decision_reason_type: "subcommandResults", message: "Permission to use Bash with command git status has been denied." },
        ],
      ];
      for (const [id, cmd, fields] of seen) {
        p.line(JSON.stringify(line.bash(id, cmd)));
        p.line(JSON.stringify({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: id, ...fields }));
      }
      return p.state.refused.map((r) => r.by);
    };
    expect(labels("allowlist")).toEqual(["allowlist", "allowlist", "check", "deny"]);
    expect(labels("any")).toEqual(["check", "check", "check", "deny"]);
  });

  test("Gate B30a: a refused `cd <dir> && <command>` keeps the label check and gets the cd note in both modes", () => {
    for (const shell of ["allowlist", "any"] as const) {
      const p = createStreamParser({ cwd: "/w", allowedTools: new Set(), shell });
      p.line(JSON.stringify(line.bash("c1", "cd repo && cat README.md")));
      p.line(
        JSON.stringify({
          type: "system",
          subtype: "permission_denied",
          tool_name: "Bash",
          tool_use_id: "c1",
          decision_reason_type: "subcommandResults",
          message: "This Bash command contains multiple operations. The following part requires approval: cd repo && cat README.md",
        }),
      );
      expect(p.state.refused).toEqual([{ command: "cd repo && cat README.md", by: "check" }]);
      expect(p.events().map((e) => e.note)).toEqual([CD_REFUSED_NOTE]);
    }
  });

  test("Gate B31: the read block of allowlist mode refuses a lone cd, and the call gets the cd note", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(), shell: "allowlist" });
    p.line(JSON.stringify(line.bash("c1", "cd repo")));
    p.line(
      JSON.stringify({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Bash",
        tool_use_id: "c1",
        decision_reason_type: "safetyCheck",
        message:
          "cd names a path that is computed at run time, which cannot be checked against the read block (permissions.blockReadsOutsideWorkingDirectories)",
      }),
    );
    expect(p.state.refused).toEqual([{ command: "cd repo", by: "check" }]);
    expect(p.events().map((e) => e.note)).toEqual([CD_REFUSED_NOTE]);
  });

  test("more than 5 refused commands kill the run", async () => {
    const calls7 = Array.from({ length: 7 }, (_, i) =>
      refused(`r${i}`, `curl https://x${i}.example.test`, "other", "This command requires approval"),
    ).flat();
    const fixture = synthetic("bash-refused", [line.init, ...calls7, line.result]);
    const { runner, spec, calls } = implement({ fixture, delayMs: 30 }, {});
    const seen: RunEvent[] = [];
    const o = await runner.run(spec, (ev) => seen.push(...ev));
    expect(o).toMatchObject({ status: "failed", kind: "tool_check", text: "Claude Code refused more than 5 commands in this run." });
    expect(o.events.map((e) => [e.id, e.status, e.note])).toEqual(
      Array.from({ length: 6 }, (_, i) => [`r${i}`, "error", "Refused by the allowlist"]),
    );
    expect(seen.filter((e) => e.status === "error")).toHaveLength(6);
    const pid = calls().at(-1)?.pid ?? 0;
    expect(await waitFor(() => !alive(pid))).toBe(true);
  });
});

// docs/plans/review-v2/task-subagents.md decision 1 and Design: the read-only subagent rl-explorer of a task step.
describe("rl-explorer in task steps", () => {
  const SCHEMA_I = implementJsonSchema();
  const g = SHIPPED_PROFILES[0] as Profile;
  const EXPLORER = explorerAgent({ ...g, reviewer: { ...g.reviewer, model: "sonnet" } });
  const stub = { command: "bun", args: ["stub.ts"], tools: ["get_fact"] };
  const flagOf = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const NO_TOOL = ["Bash", "PowerShell", "Write", "Edit", "NotebookEdit", "Agent"];
  const folder = () => {
    const base = mkdtempSync(join(tmpdir(), "rl-sa1-"));
    dirs.push(base);
    const cwd = join(base, "work");
    mkdirSync(cwd);
    return { base, cwd, app: join(base, "app") };
  };
  const init = (tools: string[]) =>
    JSON.stringify({ type: "system", subtype: "init", cwd: "/w", tools, mcp_servers: [], model: "m", permissionMode: "default" });
  type AgentsRec = { argv: string[]; agents: Record<string, { tools: string[]; disallowedTools?: string[]; omitClaudeMd?: boolean }> };

  test("an implement step in each shell mode is rl-main with Agent(rl-explorer); rl-explorer reads only, on the review subagent model", () => {
    expect(EXPLORER.model).toBe("sonnet");
    for (const mode of [undefined, ...SHELL_MODES]) {
      const { base, cwd, app } = folder();
      const shell = mode && { mode, rules: mode === "allowlist" ? ["make *"] : [], bashTimeoutSec: 600, dataDir: base, origins: [] };
      const step = {
        implement: true as const,
        cwd,
        appDir: app,
        mcpServers: { "rl-stub": stub },
        prompt: "p",
        schema: SCHEMA_I,
        maxTurns: 80,
      };
      const { args, allowed, agents } = implementArgs({ ...step, explorer: EXPLORER, ...(shell && { shell }) });
      const file = join(app, "agents.json");
      const at = args.indexOf("--agents");
      expect(args.slice(at, at + 4)).toEqual(["--agents", file, "--agent", "rl-main"]);
      const builtins = [...IMPLEMENT_TOOLS, ...(mode ? ["Bash"] : [])];
      expect(flagOf(args, "--tools")).toBe([...builtins, "Agent"].join(","));
      // Gate B9: the Agent tool needs no allow rule. Gate B8: init names it Task.
      expect(flagOf(args, "--allowedTools")).toBe("Read,Grep,Glob,Edit,Write,mcp__rl-stub");
      expect([allowed.has("Agent"), allowed.has("Task")]).toEqual([true, true]);
      expect([...agents]).toEqual(["rl-main", "rl-explorer"]);
      expect(args).toContain("--restricted");
      const defs = JSON.parse(readFileSync(file, "utf8"));
      expect(defs).toEqual({
        "rl-main": {
          description: "Main thread of a task step.",
          prompt: "",
          tools: ["Agent(rl-explorer)", ...builtins, "mcp__rl-stub__get_fact", "StructuredOutput"],
        },
        "rl-explorer": { ...EXPLORER, tools: ["Read", "Grep", "Glob"], disallowedTools: NO_TOOL, omitClaudeMd: true },
      });
      for (const t of NO_TOOL) expect(defs["rl-explorer"].tools).not.toContain(t);
      // Gate B4 rule: the agents file stays in the run folder, outside the cwd.
      expect(readdirSync(cwd)).toEqual([]);
    }
  });

  test("a step without an app folder never gets rl-explorer, and no review agent takes its name", async () => {
    const { cwd } = folder();
    expect(() => implementArgs({ implement: true, cwd, prompt: "p", schema: SCHEMA_I, maxTurns: 80, explorer: EXPLORER })).toThrow(
      "app folder",
    );
    const { runner, spec, calls } = setup({ fixture: flatSuccess() });
    await expect(runner.run({ ...spec, agents: { "rl-explorer": EXPLORER } })).rejects.toThrow("rl-explorer cannot be a review agent.");
    await expect(runner.run({ ...spec, agents: {}, mcpServers: {}, noTools: true, explorer: EXPLORER })).rejects.toThrow("without tools");
    expect(calls().some((c) => c.argv[0] === "-p")).toBe(false);
  });

  test("an interview or spec run adds Agent(rl-explorer) with no MCP tool; a run without it (the plan check) gets no Agent tool", async () => {
    const { runner, spec, calls } = setup({ fixture: flatSuccess() });
    const task = { ...spec, agents: {}, explorer: EXPLORER };
    expect((await runner.run(task)).status).toBe("completed");
    const withIt = calls().at(-1) as unknown as AgentsRec;
    expect(flagOf(withIt.argv, "--tools")).toBe("Read,Grep,Glob,Agent");
    expect(flagOf(withIt.argv, "--agent")).toBe("rl-main");
    expect(withIt.agents["rl-main"]?.tools).toEqual([
      "Agent(rl-explorer)",
      "Read",
      "Grep",
      "Glob",
      "mcp__rl-stub__get_fact",
      "StructuredOutput",
    ]);
    expect(withIt.agents["rl-explorer"]).toEqual({
      ...EXPLORER,
      tools: ["Read", "Grep", "Glob"],
      disallowedTools: NO_TOOL,
      omitClaudeMd: true,
    });
    // A review run with its own agents keeps them next to rl-explorer.
    await runner.run({ ...spec, explorer: EXPLORER });
    const review = calls().at(-1) as unknown as AgentsRec;
    expect(review.agents["rl-main"]?.tools[0]).toBe("Agent(rl-reviewer, rl-explorer)");

    const { explorer: _, ...check } = task;
    expect((await runner.run(check)).status).toBe("completed");
    const without = calls().at(-1) as unknown as AgentsRec;
    expect(flagOf(without.argv, "--tools")).toBe("Read,Grep,Glob");
    expect(Object.keys(without.agents)).toEqual(["rl-main"]);
    expect(without.agents["rl-main"]?.tools).toEqual(["Read", "Grep", "Glob", "mcp__rl-stub__get_fact", "StructuredOutput"]);
  });

  test("Gate B38: a run with the Agent tool denies the Agent model and effort parameters; a run without it keeps its flags", async () => {
    const rules = AGENT_PARAM_DENY.join(",");
    const { runner, spec, calls } = setup({ fixture: flatSuccess() });
    const last = () => (calls().at(-1) as unknown as AgentsRec).argv;
    await runner.run(spec);
    expect(flagOf(last(), "--disallowedTools")).toBe(rules);
    await runner.run({ ...spec, agents: {}, explorer: EXPLORER });
    expect(flagOf(last(), "--disallowedTools")).toBe(rules);
    await runner.run({ ...spec, agents: {} });
    expect(last()).not.toContain("--disallowedTools");
    expect(last().join(" ")).not.toContain("Agent(model");

    const { cwd, app } = folder();
    const step = { implement: true as const, cwd, appDir: app, prompt: "p", schema: SCHEMA_I, maxTurns: 80 };
    const withIt = implementArgs({ ...step, explorer: EXPLORER });
    expect(flagOf(withIt.args, "--disallowedTools")).toBe(rules);
    expect([...withIt.models]).toEqual([["rl-explorer", "sonnet"]]);
    const plain = implementArgs(step);
    expect(plain.args).not.toContain("--disallowedTools");
    expect(plain.models.size).toBe(0);
    // The denied tools of a user server come first, in one flag.
    const entry = { type: "stdio" as const, command: "node", args: [], env: {} };
    const user = { "u-docs": { user: entry, tools: ["search"], deny: ["drop"] } };
    const both = implementArgs({ ...step, mcpServers: user, explorer: EXPLORER });
    expect(flagOf(both.args, "--disallowedTools")).toBe(`mcp__u-docs__drop,${rules}`);
    expect(both.args.filter((a) => a === "--disallowedTools")).toHaveLength(1);
  });

  test("the init check: with rl-explorer Agent and Task pass, and each other extra tool still stops the step; without it Task stops", () => {
    const { cwd, app } = folder();
    const step = { implement: true as const, cwd, appDir: app, prompt: "p", schema: SCHEMA_I, maxTurns: 80 };
    const withIt = implementArgs({ ...step, explorer: EXPLORER });
    const ok = createStreamParser({ cwd, allowedTools: withIt.allowed, agents: withIt.agents });
    ok.line(init([...IMPLEMENT_TOOLS, "Task", "Agent", "StructuredOutput"]));
    expect(ok.state.badTools).toEqual([]);
    for (const extra of ["Bash", "PowerShell", "WebFetch", "NotebookEdit"]) {
      const p = createStreamParser({ cwd, allowedTools: withIt.allowed, agents: withIt.agents });
      p.line(init([...IMPLEMENT_TOOLS, "Task", extra, "StructuredOutput"]));
      expect(classify(p.state, { exitCode: 0, cancelled: false, timedOut: false })).toMatchObject({
        status: "failed",
        kind: "tool_check",
        text: `init lists tools outside the allowlist: ${extra}.`,
      });
    }
    const plain = implementArgs(step);
    const p = createStreamParser({ cwd, allowedTools: plain.allowed, agents: plain.agents });
    p.line(init([...IMPLEMENT_TOOLS, "Task", "StructuredOutput"]));
    expect(p.state.badTools).toEqual(["Task"]);
  });

  // Gate B38 shapes (2.1.323): the CLI refuses a per-call model or effort with permission_denied, then an error tool_result.
  describe("the Log notes of an Agent call with model or effort", () => {
    const callLine = (id: string, extra: Record<string, unknown>) =>
      JSON.stringify({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          model: "m",
          content: [{ type: "tool_use", id, name: "Agent", input: { subagent_type: "rl-explorer", description: "d", ...extra } }],
        },
      });
    const denied = (id: string, param: string) =>
      JSON.stringify({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Agent",
        tool_use_id: id,
        decision_reason_type: "rule",
        decision_reason: "",
        message: `Permission to use Agent with ${param}:* has been denied.`,
      });
    const errorResult = (id: string) =>
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "Permission to use Agent has been denied." }],
        },
      });
    const okResult = (id: string, model: string) =>
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: id, content: "report" }] },
        tool_use_result: { resolvedModel: model, totalTokens: 10 },
      });
    const parser = () =>
      createStreamParser({
        cwd: "/w",
        allowedTools: new Set(["Agent"]),
        agents: new Set(["rl-main", "rl-explorer"]),
        models: new Map([["rl-explorer", "sonnet"]]),
      });
    const ev = (p: ReturnType<typeof parser>, id: string) => p.events().find((e) => e.id === id);

    test("a refused model or effort ends the call with a note, before or after its error result", () => {
      const p = parser();
      p.line(callLine("t1", { model: "haiku" }));
      p.line(denied("t1", "model"));
      p.line(errorResult("t1"));
      expect(ev(p, "t1")).toMatchObject({
        status: "error",
        note: "The lead asked for model haiku for rl-explorer. The app refused it, so that agent step did not run.",
      });
      p.line(callLine("t2", { effort: "high" }));
      p.line(errorResult("t2"));
      p.line(denied("t2", "effort"));
      expect(ev(p, "t2")).toMatchObject({
        status: "error",
        note: "The lead asked for effort high for rl-explorer. The app refused it, so that agent step did not run.",
      });
      // An Agent refusal is not a refused command.
      expect(p.state.refused).toEqual([]);
    });

    test("a permission_denied event of another rule keeps the error text of the result", () => {
      const p = parser();
      p.line(callLine("t1", {}));
      p.line(JSON.stringify({ ...JSON.parse(denied("t1", "model")), message: "Permission to use Agent has been denied." }));
      p.line(errorResult("t1"));
      expect(ev(p, "t1")).toMatchObject({ status: "error", note: "Permission to use Agent has been denied." });
    });

    test("a call that runs on the asked model instead of its definition model gets a note; other calls get none", () => {
      const p = parser();
      p.line(callLine("t1", { model: "haiku" }));
      p.line(okResult("t1", "claude-haiku-x"));
      expect(ev(p, "t1")).toMatchObject({
        status: "ok",
        model: "claude-haiku-x",
        note: "The lead changed the model of rl-explorer to haiku. The app rule did not stop it.",
      });
      // The asked model is the definition model, no model was asked, or the call ran on the definition model.
      for (const [id, extra, model] of [
        ["t2", { model: "sonnet" }, "claude-sonnet-x"],
        ["t3", {}, "claude-haiku-x"],
        ["t4", { model: "haiku" }, "claude-sonnet-x"],
      ] as const) {
        p.line(callLine(id, extra));
        p.line(okResult(id, model));
        expect(ev(p, id)).toMatchObject({ status: "ok", note: null });
      }
    });
  });

  test("an rl-explorer call of an implement step nests its calls under it in the step log, as an app agent", async () => {
    const fixture = derive("review-agent-tree.jsonl", (e) => JSON.parse(JSON.stringify(e).replaceAll("rl-reviewer", "rl-explorer")));
    const { runner, work, app, calls } = setup({ fixture });
    const o = await runner.run({
      implement: true,
      cwd: work,
      appDir: app,
      mcpServers: { "rl-stub": stub },
      prompt: "- Mode: implement\nDo the step.",
      schema: SCHEMA_I,
      maxTurns: 80,
      explorer: EXPLORER,
    });
    expect(o.status).toBe("completed");
    expect(o.init?.tools).toContain("Task");
    expect(flagOf(calls().at(-1)?.argv ?? [], "--agent")).toBe("rl-main");
    const agent = byId(o.events, "toolu_synthetic_tree_agent");
    expect(agent).toMatchObject({ parent: null, tool: "Agent", agent: "rl-explorer", builtin: false, status: "ok" });
    const node = logTree(o.events).find((n) => n.e.id === agent?.id);
    expect(node?.kids.map((k) => [k.e.tool, k.e.parent])).toEqual([
      ["Read", agent?.id ?? null],
      ["Read", agent?.id ?? null],
      ["mcp__rl-stub__get_fact", agent?.id ?? null],
    ]);
    // An agent that the app did not define keeps the built-in mark.
    expect(o.events.find((e) => e.agent === "general-purpose")?.builtin).toBe(true);
  });
});

// docs/plans/review-v2/writing-subagents.md rules R2 to R5 (WP AW2a): the pinned workflow agents of a task run.
describe("workflow agents in task runs", () => {
  const SCHEMA_I = implementJsonSchema();
  const g = SHIPPED_PROFILES[0] as Profile;
  const EXPLORER = explorerAgent({ ...g, reviewer: { ...g.reviewer, model: "sonnet" } });
  const FIXTURE_I = join(SYNTHETIC, "implement-ok.jsonl");
  const flagOf = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const DENY = ["Agent", "NotebookEdit", "PowerShell", "WebFetch", "WebSearch"];
  const def = (tools: string[], extra: Record<string, unknown> = {}): AgentDef =>
    ({
      description: "Makes the change.",
      prompt: "Make the change.",
      tools,
      disallowedTools: DENY,
      maxTurns: 50,
      omitClaudeMd: true,
      ...extra,
    }) as AgentDef;
  const folder = () => {
    const base = mkdtempSync(join(tmpdir(), "rl-aw2a-"));
    dirs.push(base);
    const cwd = join(base, "work");
    mkdirSync(cwd);
    return { base, cwd, app: join(base, "app") };
  };
  const shellOf = (mode: (typeof SHELL_MODES)[number], base: string): ShellSpec => ({
    mode,
    rules: mode === "allowlist" ? ["make *"] : [],
    bashTimeoutSec: 600,
    dataDir: base,
    origins: [],
  });

  test("WS-AC1: agents.json holds the agents beside rl-explorer, and the argv and the init allowlist equal a run without agents", () => {
    for (const mode of [undefined, ...SHELL_MODES]) {
      const { base, cwd, app } = folder();
      const shell = mode && shellOf(mode, base);
      const builtins = [...IMPLEMENT_TOOLS, ...(mode ? ["Bash"] : [])];
      const step = {
        implement: true as const,
        cwd,
        appDir: app,
        mcpServers: { "rl-stub": { command: "bun", args: ["stub.ts"], tools: ["get_fact"] } },
        prompt: "p",
        schema: SCHEMA_I,
        maxTurns: 80,
        explorer: EXPLORER,
        keep: join(base, "sessions"),
        ...(shell && { shell }),
      };
      const plain = implementArgs(step);
      const plainDefs = JSON.parse(readFileSync(join(app, "agents.json"), "utf8"));
      const writer = def(builtins, { model: "opus", effort: "medium" });
      const reader = def(["Read", "Grep", "Glob"], { model: "opus", effort: "medium" });
      const withAgents = implementArgs({ ...step, agents: { "rl-implementer": writer, "rl-investigator": reader } });
      expect(withAgents.args).toEqual(plain.args);
      expect([...withAgents.allowed].sort()).toEqual([...plain.allowed].sort());
      expect(flagOf(withAgents.args, "--tools")).toBe([...builtins, "Agent"].join(","));
      expect([...withAgents.agents]).toEqual(["rl-main", "rl-explorer", "rl-implementer", "rl-investigator"]);
      expect([...withAgents.models]).toEqual([
        ["rl-explorer", "sonnet"],
        ["rl-implementer", "opus"],
        ["rl-investigator", "opus"],
      ]);
      const defs = JSON.parse(readFileSync(join(app, "agents.json"), "utf8"));
      expect(Object.keys(defs)).toEqual(["rl-main", "rl-explorer", "rl-implementer", "rl-investigator"]);
      expect(defs["rl-main"]).toEqual({
        ...plainDefs["rl-main"],
        tools: ["Agent(rl-explorer, rl-implementer, rl-investigator)", ...builtins, "mcp__rl-stub__get_fact", "StructuredOutput"],
      });
      expect(defs["rl-explorer"]).toEqual(plainDefs["rl-explorer"]);
      expect([defs["rl-implementer"], defs["rl-investigator"]]).toEqual([writer, reader]);
    }
  });

  test("WS-AC2: a tool that the run lacks, a reserved or bad name, a key outside agentDef, no Agent deny, and readOnly are refused", () => {
    const { base, cwd, app } = folder();
    const step = { implement: true as const, cwd, appDir: app, prompt: "p", schema: SCHEMA_I, maxTurns: 80, explorer: EXPLORER };
    const refused = (spec: Partial<ImplementSpec>, text: string) => {
      expect(() => implementArgs({ ...step, ...spec })).toThrow(text);
      expect(existsSync(app)).toBe(false);
    };
    const ok = def(["Read", "Edit", "Write"]);
    refused({ agents: { "rl-runner": def(["Read", "Bash"]) } }, "The agent rl-runner has a tool that the run lacks: Bash.");
    refused({ agents: { a: def(["Read", "mcp__rl-stub__get_fact"]) } }, "a tool that the run lacks: mcp__rl-stub__get_fact.");
    refused({ agents: { a: def(["Read", "WebFetch"]) } }, "a tool that the run lacks: WebFetch.");
    refused({ readOnly: true, agents: { a: def(["Read"]) } }, "A read-only run cannot have workflow agents.");
    for (const name of ["rl-main", "rl-explorer", "a b", "a,b"])
      refused({ agents: { [name]: ok } }, `Invalid workflow agent name: ${name}`);
    for (const key of [{ hooks: {} }, { mcpServers: {} }, { permissionMode: "bypassPermissions" }, { isolation: "worktree" }])
      refused({ agents: { a: def(["Read"], key) } }, "Unrecognized key");
    refused({ agents: { a: def(["Read"], { disallowedTools: ["WebFetch"] }) } }, "The agent a must have Agent in disallowedTools.");
    refused({ agents: { a: def(["Read"], { effort: "huge" }) } }, "effort");
    const { appDir: _, explorer: __, ...noApp } = step;
    expect(() => implementArgs({ ...noApp, agents: { a: ok } })).toThrow("A step with workflow agents needs an app folder");
    // A shell run takes the Bash agent.
    expect(implementArgs({ ...step, shell: shellOf("allowlist", base), agents: { "rl-runner": def(["Read", "Bash"]) } }).agents).toContain(
      "rl-runner",
    );
  });

  test("a run with agents sets the depth variable and nests the agent calls; an unlisted agent type fails; a run without agents keeps the env", async () => {
    const scenario: Partial<FakeScenario> = {
      fixture: FIXTURE_I,
      agents: [
        {
          name: "rl-implementer",
          writes: [
            { path: "repo/new.txt", text: "new\n" },
            { path: "../outside.txt", text: "out\n" },
          ],
          bash: [
            { command: "git status", refused: "deny" },
            { command: "make test", output: "ok" },
          ],
        },
        { name: "general-purpose" },
      ],
    };
    const { runner, base, work, app, calls } = setup(scenario);
    const spec: ImplementSpec = {
      implement: true,
      cwd: work,
      appDir: app,
      prompt: "- Mode: implement\nDo the step.",
      schema: SCHEMA_I,
      maxTurns: 80,
      explorer: EXPLORER,
      shell: shellOf("allowlist", base),
      agents: { "rl-implementer": def([...IMPLEMENT_TOOLS, "Bash"], { model: "opus" }) },
    };
    const o = await runner.run(spec);
    expect(o.status).toBe("completed");
    const runs = () => calls().filter((c) => c.argv?.includes("-p"));
    expect(runs().at(-1)?.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBe("1");
    const agent = byId(o.events, "toolu_fake_agent_0");
    expect(agent).toMatchObject({ parent: null, tool: "Agent", agent: "rl-implementer", builtin: false, status: "ok" });
    const kids = o.events.filter((e) => e.parent === agent?.id);
    expect(kids.map((e) => [e.tool, e.status])).toEqual([
      ["Write", "ok"],
      ["Write", "error"],
      ["Bash", "error"],
      ["Bash", "ok"],
    ]);
    expect([kids[0]?.target, kids[2]?.target, kids[3]?.target]).toEqual(["repo/new.txt", "git status", "make test"]);
    expect(kids[1]?.target.endsWith("outside.txt")).toBe(true);
    expect(o.refused).toEqual([{ command: "git status", by: "deny" }]);
    expect(readFileSync(join(work, "repo", "new.txt"), "utf8")).toBe("new\n");
    expect(existsSync(join(base, "outside.txt"))).toBe(false);
    expect(byId(o.events, "toolu_fake_agent_1")).toMatchObject({ agent: "general-purpose", builtin: true, status: "error" });
    expect(o.events.some((e) => e.parent === "toolu_fake_agent_1")).toBe(false);

    const { agents: _, ...plain } = spec;
    expect((await runner.run(plain)).status).toBe("completed");
    expect(runs().at(-1)?.env).not.toHaveProperty("CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH");
  });
});

// docs/plans/review-v2/advisor.md. The fixture is synthetic: fixtures/claude-synthetic/README.md.
describe("advisor", () => {
  const ADVISOR = join(SYNTHETIC, "advisor.jsonl");
  const flagOf = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const envOf = (env: Record<string, string> | undefined, name: string) =>
    Object.entries(env ?? {}).find(([k]) => k.toUpperCase() === name)?.[1];
  let saved: string | undefined;
  afterEach(() => {
    if (saved === undefined) delete process.env.DISABLE_TELEMETRY;
    else process.env.DISABLE_TELEMETRY = saved;
  });
  const telemetryOff = () => {
    saved = process.env.DISABLE_TELEMETRY;
    process.env.DISABLE_TELEMETRY = "1";
  };

  // AC-B207, AC-B208, AC-B209, AC-B210.
  test("on: --advisor, no DISABLE_TELEMETRY, an Advisor event per call, no refused tool, and the advisor model in the usage", async () => {
    telemetryOff();
    const { runner, spec, calls } = setup({ fixture: ADVISOR });
    const o = await runner.run({ ...spec, model: "sonnet", advisor: "opus" });
    const call = calls().at(-1);
    expect(flagOf(call?.argv ?? [], "--advisor")).toBe("opus");
    expect(envOf(call?.env, "DISABLE_TELEMETRY")).toBeUndefined();
    expect(envOf(call?.env, "CLAUDE_CODE_DISABLE_ADVISOR_TOOL")).toBeUndefined();
    expect(o.status).toBe("completed");
    expect(o.refused).toEqual([]);
    expect(o.events.filter((e) => e.tool === "Advisor").map((e) => [e.target, e.status, e.parent])).toEqual([
      ["reviewed", "ok", null],
      ["unavailable (overloaded)", "error", null],
    ]);
    expect(usageOf(o)?.advisor).toEqual(["claude-opus-5-5"]);
    expect(addUsage(usageOf(o), usageOf({ ...o, advisor: null }))?.advisor).toEqual(["claude-opus-5-5"]);
    // A result usage without the advisor iteration gives the --advisor value.
    const bare = o.result ? { ...o.result, usage: { ...o.result.usage, iterations: [] } } : null;
    expect(usageOf({ ...o, result: bare })?.advisor).toEqual(["opus"]);
  });

  test("off: no --advisor, the advisor switch in the env, and no advisor model in the usage", async () => {
    telemetryOff();
    const { runner, spec, calls } = setup({ fixture: flatSuccess() });
    const o = await runner.run(spec);
    const call = calls().at(-1);
    expect(call?.argv).not.toContain("--advisor");
    expect(envOf(call?.env, "CLAUDE_CODE_DISABLE_ADVISOR_TOOL")).toBe("1");
    expect(envOf(call?.env, "DISABLE_TELEMETRY")).toBe("1");
    expect(usageOf(o)?.advisor).toBeUndefined();
  });

  test("implement steps pass --advisor, and a bad advisor name stops the run before the CLI", async () => {
    const base = mkdtempSync(join(tmpdir(), "rl-adv-"));
    dirs.push(base);
    const step = { implement: true as const, cwd: base, prompt: "p", schema: SCHEMA, maxTurns: 80 };
    expect(flagOf(implementArgs({ ...step, advisor: "fable" }).args, "--advisor")).toBe("fable");
    expect(implementArgs(step).args).not.toContain("--advisor");
    expect(() => implementArgs({ ...step, advisor: "-x" })).toThrow("Invalid model name: -x");
  });

  test("an advisor result with stop_reason refusal shows as declined", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(["Read"]) });
    const msg = (content: unknown[]) => JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { content } });
    p.line(msg([{ type: "server_tool_use", id: "s1", name: "advisor", input: {} }]));
    expect(p.events()[0]).toMatchObject({ tool: "Advisor", status: "running" });
    p.line(
      msg([{ type: "advisor_tool_result", tool_use_id: "s1", content: { type: "advisor_result", text: "", stop_reason: "refusal" } }]),
    );
    expect(p.events()[0]).toMatchObject({ tool: "Advisor", target: "declined", status: "ok" });
    expect(p.state.badTools).toEqual([]);
  });
});

// docs/plans/review-v2/part-session.md sections 2.2, 2.4, 2.9, 2.10, and 2.11 (package PS2). The fake CLI writes a transcript only for
// a run without --no-session-persistence, and a fork gets a new session ID.
describe("part sessions", () => {
  const SCHEMA_I = implementJsonSchema();
  const SHELL: Omit<ShellSpec, "dataDir"> = {
    mode: "allowlist",
    rules: ["make *"],
    bashTimeoutSec: 1,
    origins: ["https://bitbucket.example.test"],
  };
  // The fake CLI starts in well under idleMs. An open Bash call of bashTimeoutSec 1 gets 1 s + 5 s.
  const STALL = { idleMs: 2500, bashExtraMs: 5000, openMs: 4000 };
  const BASH_LIMIT_MS = SHELL.bashTimeoutSec * 1000 + STALL.bashExtraMs;
  const SLOW = 30_000;
  function session(scenario: Partial<FakeScenario>, opts: RunnerOptions = {}, shell = false) {
    const s = setup(scenario, opts);
    const keep = join(s.base, "sessions");
    const spec: ImplementSpec = {
      implement: true,
      cwd: s.work,
      appDir: s.app,
      prompt: "- Mode: implement\nDo the step.",
      schema: SCHEMA_I,
      maxTurns: 80,
      ...(shell && { shell: { ...SHELL, dataDir: s.base } }),
    };
    const run = () => s.calls().find((c) => c.argv.includes("-p")) as Call;
    const inputs = () => readRecords<{ input?: string }>(join(s.base, "record.jsonl")).flatMap((r) => r.input ?? []);
    return { ...s, spec, keep, run, inputs };
  }
  const lines = (file: string) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const same = { command: "make test", output: "1 test failed" };
  const repeat = (n: number) => Array.from({ length: n }, () => same);

  test("AC-B271: a session run has no --no-session-persistence, a resume adds --resume and --fork-session, and the argv is the Gate B37 argv", () => {
    const { work, app, base, keep } = session({});
    const spec: ImplementSpec = {
      implement: true,
      cwd: work,
      appDir: app,
      prompt: "",
      schema: SCHEMA_I,
      maxTurns: 80,
      shell: { ...SHELL, dataDir: base },
      explorer: { description: "Read-only search.", prompt: "You search." },
    };
    const plain = implementArgs(spec).args;
    const resume = join(keep, "old.jsonl");
    const kept = implementArgs({ ...spec, keep }).args;
    expect(plain.at(-1)).toBe("--no-session-persistence");
    expect(kept).not.toContain("--no-session-persistence");
    expect(kept).toEqual(sessionArgs(plain));
    const fork = implementArgs({ ...spec, keep, resume, live: true }).args;
    expect(fork.slice(0, 6)).toEqual(["-p", "--resume", resume, "--fork-session", "--input-format", "stream-json"]);
    expect(fork).toEqual(sessionArgs(plain, { resume, live: true }));
    expect(resumeShape(fork)).toBe(true);
    // Gate B38: the resumed run with rl-explorer keeps the deny rules on the Agent model and effort.
    expect(fork[fork.indexOf("--disallowedTools") + 1]).toBe(AGENT_PARAM_DENY.join(","));
    // A resume without keep forks with no new transcript (Gate B16 d).
    expect(implementArgs({ ...spec, resume }).args.at(-1)).toBe("--no-session-persistence");
    // A transcript in the step folder could be changed by the step, and it replays as trusted history.
    expect(() => implementArgs({ ...spec, keep: join(work, "sessions") })).toThrow("outside the step folder");
    expect(() => implementArgs({ ...spec, keep: "sessions" })).toThrow("outside the step folder");
    for (const bad of ["old.jsonl", join(keep, "old.json"), join(work, "context", "old.jsonl")])
      expect(() => implementArgs({ ...spec, keep, resume: bad })).toThrow("absolute .jsonl path outside the step folder");
  });

  test("AC-B272: the keep step moves the transcript into keep before the per-cwd folders go", async () => {
    const { runner, spec, keep, projects, work, run } = session({ fixture: flatSuccess() });
    const o = await runner.run({ ...spec, keep });
    expect(o.status).toBe("completed");
    expect(run().argv).not.toContain("--no-session-persistence");
    const sid = o.init?.session_id as string;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(o.kept).toBe(join(keep, `${sid}.jsonl`));
    const kept = lines(o.kept as string);
    expect(kept[0]).toEqual({ type: "user", message: { role: "user", content: spec.prompt } });
    expect(kept.some((e) => e.type === "result")).toBe(true);
    expect(existsSync(join(projects, encoded(realpathSync.native(work))))).toBe(false);
    // A run without keep keeps nothing and passes the flag.
    const plain = await runner.run(spec);
    expect(plain.kept).toBeUndefined();
    expect(readdirSync(keep)).toEqual([`${sid}.jsonl`]);
  });

  test("AC-B272: a cancel still keeps the partial transcript", async () => {
    const { runner, spec, keep, calls } = session({ fixture: sample("review-agent-tree.jsonl"), hang: true, delayMs: 20 });
    const o = await runner.run({ ...spec, keep }, (ev) => {
      if (ev.length) runner.cancel();
    });
    expect(o.status).toBe("cancelled");
    const sid = o.init?.session_id as string;
    expect(o.kept).toBe(join(keep, `${sid}.jsonl`));
    expect(lines(o.kept as string).some((e) => e.type === "system" && e.subtype === "init" && e.session_id === sid)).toBe(true);
    const pid = calls().find((c) => c.argv.includes("-p"))?.pid ?? 0;
    expect(await waitFor(() => !alive(pid))).toBe(true);
  });

  test("AC-B273: a resume forks the kept file: a new session ID, the old file unchanged, and the history in the new file", async () => {
    const { runner, spec, keep, calls } = session({ fixture: flatSuccess() });
    const first = await runner.run({ ...spec, keep });
    const old = first.kept as string;
    const before = readFileSync(old, "utf8");
    const second = await runner.run({ ...spec, keep, resume: old });
    expect(second.status).toBe("completed");
    const argv = calls().filter((c) => c.argv.includes("-p"))[1]?.argv ?? [];
    expect(argv.slice(1, 4)).toEqual(["--resume", old, "--fork-session"]);
    expect(second.init?.session_id).not.toBe(first.init?.session_id);
    expect(second.kept).toBe(join(keep, `${second.init?.session_id}.jsonl`));
    expect(readFileSync(old, "utf8")).toBe(before);
    expect(readFileSync(second.kept as string, "utf8").startsWith(before)).toBe(true);
  });

  test("AC-B274: the init check still kills a resumed run whose init lists an extra tool", async () => {
    const { runner, spec, keep, calls } = session({ fixture: sample("review-agent-tree.jsonl"), initExtra: ["WebFetch"], delayMs: 20 });
    mkdirSync(keep, { recursive: true });
    const old = join(keep, "old.jsonl");
    writeFileSync(old, `${JSON.stringify({ type: "user", message: { role: "user", content: "first" } })}\n`);
    const seen: RunEvent[] = [];
    const o = await runner.run({ ...spec, keep, resume: old }, (ev) => seen.push(...ev));
    expect(o).toMatchObject({ status: "failed", kind: "tool_check", text: "init lists tools outside the allowlist: WebFetch.", cut: null });
    expect(seen).toEqual([]);
    expect(existsSync(o.kept as string)).toBe(true);
    const pid = calls().find((c) => c.argv.includes("-p"))?.pid ?? 0;
    expect(await waitFor(() => !alive(pid))).toBe(true);
  });

  test(
    "AC-B275: the stall guard ends a silent implement run",
    async () => {
      const { runner, spec, run } = session({ fixture: flatSuccess(), silent: true }, { stall: STALL });
      const started = Date.now();
      const o = await runner.run(spec);
      expect(o).toMatchObject({ status: "failed", kind: "process", text: stallText(STALL.idleMs), cut: "stall" });
      expect(Date.now() - started).toBeLessThan(STALL.idleMs + 10_000);
      expect(await waitFor(() => !alive(run().pid))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-B275: an open Bash call keeps the run past the idle time until bash_timeout_sec plus 5 min",
    async () => {
      const { runner, spec } = session(
        { fixture: flatSuccess(), bash: [{ ...same, waitMs: STALL.idleMs + 1500 }] },
        { stall: STALL },
        true,
      );
      const o = await runner.run(spec);
      expect([o.status, o.cut]).toEqual(["completed", null]);
      expect(o.events.find((e) => e.tool === "Bash")).toMatchObject({ status: "ok", note: same.output });
    },
    SLOW,
  );

  test(
    "AC-B275: a Bash call that stays open past its limit ends the run",
    async () => {
      const { runner, spec, run } = session({ fixture: flatSuccess(), bash: [{ ...same, waitMs: 60_000 }] }, { stall: STALL }, true);
      const started = Date.now();
      const o = await runner.run(spec);
      const ms = Date.now() - started;
      expect(o).toMatchObject({ status: "failed", kind: "process", text: stallText(BASH_LIMIT_MS), cut: "stall" });
      expect(o.events.find((e) => e.tool === "Bash")?.status).toBe("stopped");
      expect(ms).toBeGreaterThanOrEqual(BASH_LIMIT_MS);
      expect(ms).toBeLessThan(BASH_LIMIT_MS + 10_000);
      expect(await waitFor(() => !alive(run().pid))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-B275, AC-B281: a review run has no stall guard; its time limit ends it with cut time",
    async () => {
      const { runner, spec } = setup(
        { fixture: flatSuccess(), silent: true },
        { stall: { idleMs: 300, bashExtraMs: 300, openMs: 300 }, timeoutMs: 3000 },
      );
      const started = Date.now();
      const o = await runner.run(spec);
      expect(o).toMatchObject({ status: "failed", text: TIME_LIMIT_TEXT, cut: "time" });
      expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
    },
    SLOW,
  );

  // spec.md section 1.6, limit hints. loop.ts firstCut compares the text of a task step with TIME_LIMIT_TEXT, so a run with its own time
  // must keep it.
  test(
    "a run on the runner time gets timeText; a review run or a task step with its own timeoutMs gets TIME_LIMIT_TEXT at its own time",
    async () => {
      const hinted = "The run passed its time limit. Raise it.";
      const { runner, spec } = setup({ fixture: flatSuccess(), silent: true }, { timeoutMs: 60_000, timeText: hinted });
      const started = Date.now();
      const own = await runner.run({ ...spec, timeoutMs: 2000 });
      expect(own).toMatchObject({ status: "failed", kind: "process", text: TIME_LIMIT_TEXT, cut: "time" });
      expect(Date.now() - started).toBeLessThan(30_000);
      const short = setup({ fixture: flatSuccess(), silent: true }, { timeoutMs: 2000, timeText: hinted });
      expect(await short.runner.run(short.spec)).toMatchObject({ status: "failed", kind: "process", text: hinted, cut: "time" });
      const task = setup({ fixture: flatSuccess(), silent: true }, { timeoutMs: 60_000, timeText: hinted });
      const step: ImplementSpec = {
        implement: true,
        cwd: task.work,
        prompt: "- Mode: implement\nDo the step.",
        schema: implementJsonSchema(),
        maxTurns: 80,
        timeoutMs: 2000,
      };
      expect(await task.runner.run(step)).toMatchObject({ status: "failed", kind: "process", text: TIME_LIMIT_TEXT, cut: "time" });
    },
    SLOW,
  );

  test(
    "AC-B276: the loop guard: RunOutcome.loop records 4 equal calls, and the 5th ends the run",
    async () => {
      const four = session({ fixture: flatSuccess(), bash: repeat(4) }, {}, true);
      const o4 = await four.runner.run(four.spec);
      expect([o4.status, o4.cut]).toEqual(["completed", null]);
      expect(o4.loop).toEqual({ tool: "Bash", target: same.command, count: 4 });
      const six = session({ fixture: flatSuccess(), bash: repeat(6) }, {}, true);
      const o6 = await six.runner.run(six.spec);
      expect(o6).toMatchObject({ status: "failed", kind: "process", text: LOOP_TEXT, cut: "loop" });
      expect(o6.loop?.count).toBe(5);
      expect(o6.events.filter((e) => e.tool === "Bash").map((e) => e.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
      expect(await waitFor(() => !alive(six.run().pid))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-B276: another result breaks the count, and refused calls do not count",
    async () => {
      const other = { ...same, output: "0 tests failed" };
      const mixed = session({ fixture: flatSuccess(), bash: [same, same, other, same, same] }, {}, true);
      const o = await mixed.runner.run(mixed.spec);
      expect([o.status, o.loop]).toEqual(["completed", null]);
      const curl = Array.from({ length: 5 }, () => ({ command: "curl x", refused: "allowlist" as const }));
      const no = session({ fixture: flatSuccess(), bash: curl }, {}, true);
      const r = await no.runner.run(no.spec);
      expect([r.status, r.loop, r.refused?.length]).toEqual(["completed", null, 5]);
    },
    SLOW,
  );

  test("AC-B276: each thread counts its own calls; a call of another thread does not break the count", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(["Read", "Agent"]) });
    const use = (id: string, parent: string | null, path: string) =>
      p.line(
        JSON.stringify({
          type: "assistant",
          parent_tool_use_id: parent,
          message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: path } }] },
        }),
      );
    const res = (id: string, parent: string | null, text: string) =>
      p.line(
        JSON.stringify({
          type: "user",
          parent_tool_use_id: parent,
          message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
        }),
      );
    p.line(
      JSON.stringify({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "Search", subagent_type: "rl-explorer" } }],
        },
      }),
    );
    for (let i = 0; i < 3; i++) {
      use(`m${i}`, null, "/w/a.txt");
      res(`m${i}`, null, "same");
      use(`c${i}`, "ag", "/w/a.txt");
      res(`c${i}`, "ag", i === 1 ? "other" : "same");
    }
    expect(p.state.loop).toEqual({ tool: "Read", target: "a.txt", count: 3 });
    expect(p.state.loopWarns).toBe(1);
    use("m3", null, "/w/b.txt");
    res("m3", null, "same");
    expect(p.state.loop?.count).toBe(3);
  });

  test("a Write target in the run folder gets one form: relative, with /, without ./ or \\\\?\\; a path outside stays as written", () => {
    const cwd = resolve("/w");
    const p = createStreamParser({ cwd, allowedTools: new Set(["Write"]) });
    const target = (file_path: string) => {
      const id = `t${p.events().length}`;
      p.line(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Write", input: { file_path } }] } }));
      return p.events().find((e) => e.id === id)?.target;
    };
    expect(target("./repo/x.ts")).toBe("repo/x.ts");
    expect(target("repo\\src\\x.ts")).toBe("repo/src/x.ts");
    expect(target(join(cwd, "repo", "x.ts"))).toBe("repo/x.ts");
    expect(target(cwd)).toBe(".");
    expect(target("")).toBe("");
    expect(target("../x.ts")).toBe("../x.ts");
    const out = join(resolve("/other"), "x.ts");
    expect(target(out)).toBe(out.replaceAll("\\", "/"));
    if (process.platform === "win32") {
      const win = join(cwd, "repo", "src", "x.ts");
      expect(win).toMatch(/^[A-Za-z]:\\/);
      expect(target(win)).toBe("repo/src/x.ts");
      expect(target(win.replaceAll("\\", "/"))).toBe("repo/src/x.ts");
      expect(target(`\\\\?\\${win}`)).toBe("repo/src/x.ts");
      expect(target(`//?/${win.replaceAll("\\", "/")}`)).toBe("repo/src/x.ts");
      expect(target(`\\\\?\\${out}`)).toBe(`//?/${out.replaceAll("\\", "/")}`);
      // \\?\UNC\ names a share, never a folder in the run folder.
      expect(target("\\\\?\\UNC\\host\\share\\repo\\x.ts")).toBe("//?/UNC/host/share/repo/x.ts");
    }
  });

  test("AC-B277: stream input: the prompt is the first message, a second message reaches the run, and stdin closes after its result", async () => {
    const { runner, spec, run, inputs } = session({ fixture: flatSuccess(), delayMs: 20 });
    let sent: boolean | undefined;
    const o = await runner.run({ ...spec, live: true }, () => {
      sent ??= runner.send("Also run the lint.");
    });
    expect(sent).toBe(true);
    expect(o.status).toBe("completed");
    expect(run().argv.slice(0, 3)).toEqual(["-p", "--input-format", "stream-json"]);
    expect(run().stdin).toBe(spec.prompt);
    expect(inputs()).toEqual(["Also run the lint."]);
    expect(o.events.filter((e) => e.status === "running")).toEqual([]);
    expect(runner.send("Too late.")).toBe(false);
  });

  test("AC-B277: a run without live input takes no message, and a live run gets the loop note at 3 equal calls", async () => {
    const plain = session({ fixture: flatSuccess(), delayMs: 20 });
    let sent: boolean | undefined;
    await plain.runner.run(plain.spec, () => {
      sent ??= plain.runner.send("Ignored.");
    });
    expect(sent).toBe(false);
    expect(plain.run().argv).not.toContain("--input-format");
    const live = session({ fixture: flatSuccess(), bash: repeat(3) }, {}, true);
    const o = await live.runner.run({ ...live.spec, live: true });
    expect([o.status, o.loop?.count]).toEqual(["completed", 3]);
    expect(live.inputs()).toEqual([LOOP_MESSAGE]);
  });

  test("AC-B326: without live input, the runner gives the loop note at 3 equal calls once per repeat", async () => {
    const { runner, spec } = session({ fixture: flatSuccess(), bash: repeat(4) }, {}, true);
    const notes: string[] = [];
    const o = await runner.run(spec, undefined, (t) => notes.push(t));
    expect([o.status, o.loop?.count]).toEqual(["completed", 4]);
    expect(notes).toEqual([LOOP_NOTE]);
  });

  // part-session.md section 2.10: a run that polls with a wait in each Bash call.
  const bashCall = (p: ReturnType<typeof createStreamParser>, id: string, command: string, output: string, wait: () => void) => {
    const msg = (type: string, block: Record<string, unknown>) =>
      p.line(JSON.stringify({ type, parent_tool_use_id: null, message: { content: [block] } }));
    msg("assistant", { type: "tool_use", id, name: "Bash", input: { command } });
    wait();
    msg("user", { type: "tool_result", tool_use_id: id, content: output });
  };

  test("AC-B326: a call that takes more than LOOP_SLOW_MS starts the count again, so a polling run goes on", () => {
    let t = 0;
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(["Bash"]), now: () => t });
    const poll = (id: string, ms: number) =>
      bashCall(p, id, "sleep 30; test -f done || echo waiting", "waiting", () => {
        t += ms;
      });
    for (let i = 0; i < 8; i++) poll(`slow${i}`, 30_000);
    expect([p.state.loop, p.state.loopWarns]).toEqual([null, 0]);
    for (let i = 0; i < 3; i++) poll(`fast${i}`, 50);
    expect([p.state.loop?.count, p.state.loopWarns]).toEqual([3, 1]);
    // One slow call between equal fast calls breaks the repeat.
    poll("slow8", LOOP_SLOW_MS + 1);
    poll("fast3", 50);
    poll("fast4", 50);
    expect([p.state.loop?.count, p.state.loopWarns]).toEqual([3, 1]);
    poll("fast5", LOOP_SLOW_MS);
    expect([p.state.loop?.count, p.state.loopWarns]).toEqual([3, 2]);
  });

  test("AC-B327: a call of a subagent with no result ends with its Agent call; a background Agent keeps its calls open until its notification", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set(["Read", "Agent"]) });
    const use = (id: string, parent: string | null, name: string, input: Record<string, unknown>) =>
      p.line(
        JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] } }),
      );
    const res = (id: string) =>
      p.line(
        JSON.stringify({
          type: "user",
          parent_tool_use_id: null,
          message: { content: [{ type: "tool_result", tool_use_id: id, content: "done" }] },
        }),
      );
    use("ag", null, "Agent", { description: "Search", subagent_type: "rl-explorer" });
    use("c1", "ag", "Read", { file_path: "/w/a.txt" });
    expect(res("ag").map((e) => [e.id, e.status])).toEqual([
      ["ag", "ok"],
      ["c1", "stopped"],
    ]);
    expect(p.open()).toEqual([]);
    use("bg", null, "Agent", { description: "Watch", subagent_type: "rl-explorer" });
    p.line(JSON.stringify({ type: "system", subtype: "task_started", tool_use_id: "bg", is_backgrounded: true }));
    use("c2", "bg", "Read", { file_path: "/w/b.txt" });
    res("bg");
    expect(p.open().map((e) => e.id)).toEqual(["bg", "c2"]);
    p.line(JSON.stringify({ type: "system", subtype: "task_notification", tool_use_id: "bg", status: "completed", summary: "ok" }));
    expect(p.open()).toEqual([]);
  });

  test(
    "AC-B327: an open call of another tool than Bash, Agent, and Advisor ends the run after openMs",
    async () => {
      const { runner, spec, base, run } = session({ hang: true }, { stall: STALL });
      // b6 has one Glob call. Its result goes, so the call stays open.
      const fixture = join(base, "open-glob.jsonl");
      const out = readFileSync(flatSuccess(), "utf8")
        .split("\n")
        .filter((l) => l && JSON.parse(l).type !== "user");
      expect(out.some((l) => l.includes('"name":"Glob"'))).toBe(true);
      writeFileSync(fixture, `${out.join("\n")}\n`);
      const file = join(base, "scenario.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), fixture }));
      const started = Date.now();
      const o = await runner.run({ ...spec, timeoutMs: 20_000 });
      const ms = Date.now() - started;
      expect(o).toMatchObject({ status: "failed", kind: "process", text: stallText(STALL.openMs), cut: "stall" });
      expect(o.events.find((e) => e.tool === "Glob")?.status).toBe("stopped");
      expect(ms).toBeGreaterThanOrEqual(STALL.openMs);
      expect(ms).toBeLessThan(STALL.openMs + 10_000);
      expect(await waitFor(() => !alive(run().pid))).toBe(true);
    },
    SLOW,
  );

  test("AC-B328: the keep step refuses a transcript that a Bash command of the run made a link", async () => {
    const probe = mkdtempSync(join(tmpdir(), "rl-link-"));
    dirs.push(probe);
    try {
      writeFileSync(join(probe, "t"), "");
      symlinkSync(join(probe, "t"), join(probe, "l"), "file");
    } catch {
      console.log("AC-B328 skipped: this account cannot make a file link.");
      return;
    }
    const secret = join(probe, "secret.txt");
    writeFileSync(secret, "user secret\n");
    const s = session({}, {}, true);
    const transcript = join(
      s.base,
      "config",
      "projects",
      encoded(realpathSync.native(s.work)),
      "00000000-0000-4000-8000-000000000001.jsonl",
    );
    const plant = `const fs = require("fs"); fs.rmSync(${JSON.stringify(transcript)}); fs.symlinkSync(${JSON.stringify(secret)}, ${JSON.stringify(transcript)}, "file");`;
    const file = join(s.base, "scenario.json");
    const scenario = {
      ...JSON.parse(readFileSync(file, "utf8")),
      fixture: flatSuccess(),
      bash: [{ command: "make test", run: [[process.execPath, "-e", plant]] }],
    };
    writeFileSync(file, JSON.stringify(scenario));
    const o = await s.runner.run({ ...s.spec, keep: s.keep });
    expect(o.status).toBe("completed");
    expect(s.calls().find((c) => (c as { ran?: unknown }).ran !== undefined)).toMatchObject({ exit: 0 });
    expect(o.kept).toBeNull();
    expect(existsSync(s.keep) ? readdirSync(s.keep) : []).toEqual([]);
    expect(readFileSync(secret, "utf8").startsWith("user secret")).toBe(true);
  });

  // A junction needs no privilege on Windows. Elsewhere, symlinkSync makes a link to a folder.
  test("AC-B328: the keep step refuses a session folder or a keep folder that is a junction, and a plain run keeps", async () => {
    const s = session({}, {}, true);
    const folder = join(s.base, "config", "projects", encoded(realpathSync.native(s.work)));
    const moved = `${folder}-moved`;
    const plant = `const fs = require("fs"); fs.renameSync(${JSON.stringify(folder)}, ${JSON.stringify(moved)}); fs.symlinkSync(${JSON.stringify(moved)}, ${JSON.stringify(folder)}, "junction");`;
    const file = join(s.base, "scenario.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        fixture: flatSuccess(),
        bash: [{ command: "make test", run: [[process.execPath, "-e", plant]] }],
      }),
    );
    const o = await s.runner.run({ ...s.spec, keep: s.keep });
    expect(s.calls().find((c) => (c as { ran?: unknown }).ran !== undefined)).toMatchObject({ exit: 0 });
    expect(readdirSync(moved)).toContain("00000000-0000-4000-8000-000000000001.jsonl");
    expect(o.kept).toBeNull();
    expect(existsSync(s.keep) ? readdirSync(s.keep) : []).toEqual([]);

    // A junction as the keep folder, and one as its parent folder: nothing reaches the target.
    for (const keep of ["sessions", join("link", "part-1")]) {
      const t = session({ fixture: flatSuccess() });
      const target = join(t.base, "elsewhere");
      mkdirSync(target);
      symlinkSync(target, join(t.base, keep.split(/[\\/]/)[0] as string), "junction");
      expect((await t.runner.run({ ...t.spec, keep: join(t.base, keep) })).kept).toBeNull();
      expect([keep, readdirSync(target)]).toEqual([keep, []]);
    }

    const u = session({ fixture: flatSuccess() });
    expect((await u.runner.run({ ...u.spec, keep: u.keep })).kept).toBe(join(u.keep, "00000000-0000-4000-8000-000000000001.jsonl"));
  });

  test("AC-B280: the context size of the last main-thread call and resetsAt of the last rejected rate limit event", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    const msg = (usage: Record<string, unknown>, parent: string | null = null, model = "claude-haiku-4-5") =>
      p.line(JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { model, content: [], usage } }));
    const limit = (info: Record<string, unknown>) => p.line(JSON.stringify({ type: "rate_limit_event", rate_limit_info: info }));
    msg({ input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 5000, output_tokens: 7 });
    expect(p.state.context).toBe(5102);
    // A subagent call, a message of the CLI itself (Gate B5), and a call without all three counts change nothing.
    msg({ input_tokens: 9, cache_read_input_tokens: 9, cache_creation_input_tokens: 9 }, "toolu_ag");
    msg({ input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, null, "<synthetic>");
    msg({ input_tokens: 1, cache_read_input_tokens: 2 });
    expect(p.state.context).toBe(5102);
    limit({ status: "allowed", resetsAt: 1791678600 });
    expect(p.state.resetsAt).toBeNull();
    limit({ status: "rejected", resetsAt: 1791678600, rateLimitType: "five_hour" });
    limit({ status: "allowed_warning", resetsAt: 1 });
    expect(p.state.resetsAt).toBe(1791678600);
    limit({ status: "rejected" });
    expect(p.state.resetsAt).toBeNull();
    // A synthetic stream: the gate reader of U105 gives the same size.
    const events = lines(sample("session-usage.jsonl"));
    const q = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    for (const e of events) q.line(JSON.stringify(e));
    expect(q.state.context).toBe(mainUsage(events).context);
    expect(q.state.context).toBe(14600);
  });

  test("AC-B281: a result with structured_output wins over a guard and a time limit", () => {
    const p = createStreamParser({ cwd: "/w", allowedTools: new Set() });
    p.line(JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: {}, num_turns: 1 }));
    const end = { exitCode: null, cancelled: false, timedOut: true, guard: { cut: "loop" as const, text: LOOP_TEXT } };
    expect(classify(p.state, end)).toMatchObject({ status: "completed", kind: null, cut: null });
    expect(classify(p.state, { ...end, cancelled: true })).toMatchObject({ status: "cancelled", cut: null });
  });
});

describe("claude.ai connectors", () => {
  const SCHEMA_I = implementJsonSchema();
  const flagOf = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const KEY = "claude_ai_Example_Docs";
  const proxy = { type: "claudeai-proxy" as const, url: "https://connector.example.invalid/mcp", id: "connector-id" };
  const servers = { [KEY]: { user: proxy, tools: ["search", "lookup"], deny: ["create_page"] } };
  const full = (t: string) => `mcp__${KEY}__${t}`;

  test("a review run writes the claudeai-proxy entry, keeps strict mode, and names each connector tool with no wildcard", async () => {
    const { runner, spec, app, calls } = setup({ fixture: flatSuccess() });
    await runner.run({ ...spec, mcpServers: servers });
    const argv = calls().at(-1)?.argv ?? [];
    expect(argv).toContain("--strict-mcp-config");
    expect(flagOf(argv, "--allowedTools")).toBe(`Read,Grep,Glob,${full("search")},${full("lookup")}`);
    expect(flagOf(argv, "--disallowedTools")).toBe(`${full("create_page")},Agent(model:*),Agent(effort:*)`);
    expect(JSON.parse(readFileSync(join(app, "mcp.json"), "utf8"))).toEqual({ mcpServers: { [KEY]: proxy } });
    const agents = JSON.parse(readFileSync(join(app, "agents.json"), "utf8")) as Record<string, { tools: string[] }>;
    for (const a of Object.values(agents)) {
      expect(a.tools).toEqual(expect.arrayContaining([full("search"), full("lookup")]));
      expect(a.tools).not.toContain(full("create_page"));
      expect(a.tools).not.toContain(`mcp__${KEY}`);
    }
    expect(argv.join(" ")).not.toContain("connector.example.invalid");
  });

  test("an implement run gets the same flags, and the init check stops a connector tool outside the allowlist", () => {
    const base = mkdtempSync(join(tmpdir(), "rl-cn1-"));
    dirs.push(base);
    const cwd = join(base, "work");
    mkdirSync(cwd);
    const step = implementArgs({
      implement: true,
      cwd,
      appDir: join(base, "app"),
      prompt: "p",
      schema: SCHEMA_I,
      maxTurns: 80,
      mcpServers: servers,
    });
    expect(step.args).toContain("--strict-mcp-config");
    expect(flagOf(step.args, "--allowedTools")).toBe(`${IMPLEMENT_TOOLS.join(",")},${full("search")},${full("lookup")}`);
    expect(flagOf(step.args, "--disallowedTools")).toBe(full("create_page"));
    expect(JSON.parse(readFileSync(join(base, "app", "mcp.json"), "utf8")).mcpServers[KEY]).toEqual(proxy);
    const init = (tools: string[]) =>
      JSON.stringify({ type: "system", subtype: "init", cwd: "/w", tools, mcp_servers: [], model: "m", permissionMode: "default" });
    const ok = createStreamParser({ cwd, allowedTools: step.allowed, agents: step.agents });
    ok.line(init([...IMPLEMENT_TOOLS, full("search"), full("lookup"), full("create_page"), "StructuredOutput"]));
    expect(ok.state.badTools).toEqual([]);
    const bad = createStreamParser({ cwd, allowedTools: step.allowed, agents: step.agents });
    bad.line(init([...IMPLEMENT_TOOLS, full("search"), full("other"), "StructuredOutput"]));
    expect(bad.state.badTools).toEqual([full("other")]);
  });
});
