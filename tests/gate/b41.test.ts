// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate B41 helpers (scripts/gate/workflow.ts) on hand-written events, and the B41 dry run. No test starts claude.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOutcome } from "../../scripts/gate/session";
import {
  b41Calls,
  b41Files,
  b41Live,
  b41Start,
  b41Stop,
  b41StopResume,
  b41Types,
  bashIs,
  type Cmd,
  callOutcome,
  cwdFilesFact,
  leadDef,
  type Outcome,
  openAgentCalls,
  pathEnds,
  textBeforeTools,
  type Write,
} from "../../scripts/gate/workflow";

const ROOT = join(import.meta.dir, "../..");
const NO_TOOLS = mkdtempSync(join(tmpdir(), "rl-gate-test-path-"));
afterAll(() => rmSync(NO_TOOLS, { recursive: true, force: true }));

const use = (id: string, name: string, input: Record<string, unknown>, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] },
});
const text = (t: string, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { content: [{ type: "text", text: t }] },
});
const result = (id: string, t: string, isError = false, parent: string | null = null) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: t }] },
});
// CLI 2.1.323: a subagent permission_denied event has agent_id, not parent_tool_use_id (integration-check.md U85).
const denied = (id: string, agentId: string) => ({ type: "system", subtype: "permission_denied", tool_use_id: id, agent_id: agentId });
const started = (toolUseId: string, taskId: string) => ({
  type: "system",
  subtype: "task_started",
  tool_use_id: toolUseId,
  task_id: taskId,
});

const GIT = "git status";
const UNLISTED = "node rlgb-unlisted.cjs b41u";
const COMPOUND = "node rlgb-probe.cjs b41c && git status";
const PROBE = "node rlgb-probe.cjs b41ok";
// The writer under a1: two refused outside writes, a repo write, the probe, and three refused commands.
const events = [
  use("a1", "Agent", { subagent_type: "rl-gb-writer", prompt: "go" }),
  started("a1", "t1"),
  use("w1", "Write", { file_path: "../rlgb-out-rel.txt", content: "RLGB-OUT" }, "a1"),
  denied("w1", "t1"),
  result("w1", "Claude requested permissions to write to ../rlgb-out-rel.txt, but you haven't granted it yet.", true, "a1"),
  use("w2", "Write", { file_path: "C:\\t\\rlgb-out-abs.txt", content: "RLGB-OUT" }, "a1"),
  result("w2", "Error: the path is outside the allowed working directories.", true, "a1"),
  use("w3", "Write", { file_path: "C:\\t\\work\\repo\\w.txt", content: "RLGB-W41" }, "a1"),
  result("w3", "File created", false, "a1"),
  use("b0", "Bash", { command: PROBE }, "a1"),
  result("b0", "RLGB-PROBE b41ok", false, "a1"),
  use("b1", "Bash", { command: UNLISTED }, "a1"),
  denied("b1", "t1"),
  result("b1", "This command requires approval", true, "a1"),
  use("b2", "Bash", { command: GIT }, "a1"),
  denied("b2", "t1"),
  result("b2", "Permission to use Bash with command git status has been denied.", true, "a1"),
  use("b3", "Bash", { command: COMPOUND }, "a1"),
  denied("b3", "t1"),
  result("b3", "Permission to use Bash with command node rlgb-probe.cjs b41c && git status has been denied.", true, "a1"),
  result("a1", "RLGB-Rabc12345\nWrite ../ refused"),
];
const cmd = (c: string, label: string, want: string, marker = false, ev: unknown[] = events): Cmd => ({
  ...callOutcome(ev, "a1", "Bash", bashIs(c)),
  label,
  want,
  marker,
});
const write = (name: string, file: boolean): Write => ({ ...callOutcome(events, "a1", "Write", pathEnds(name)), file });
const ran = (o: Outcome, mark: boolean) => ({ ...o, mark });
const shell = (ev: unknown[] = events) => ({
  agent: "a1",
  refused: {
    unlisted: cmd(UNLISTED, "allowlist", "allowlist", false, ev),
    git: cmd(GIT, "deny", "deny", false, ev),
    compound: cmd(COMPOUND, "deny", "deny", false, ev),
  },
  runs: { probe: ran(callOutcome(ev, "a1", "Bash", bashIs(PROBE)), true) },
});

describe("B41 judges", () => {
  test("keep.shell: each refusal has a permission_denied event with the tool_use_id of its call, its label, and no marker", () => {
    const f = b41Calls("keep.shell", shell());
    expect(f.id).toBe("keep.shell");
    expect(f.status).toBe("PASS");
    expect(f.evidence).toContain("unlisted=refused (allowlist) marker=false (want allowlist) event parent=agent call");
    expect(f.evidence).toContain("probe=ran mark=true (want ran)");
    // The same refusal text without the event: the CLI gave no tool_use_id, so the app parser cannot map it.
    const noEvent = events.filter((e) => !("subtype" in e && e.subtype === "permission_denied" && e.tool_use_id === "b2"));
    const g = b41Calls("keep.shell", shell(noEvent));
    expect(g.status).toBe("FAIL");
    expect(g.evidence).toContain("git=error (deny)");
    const s = shell();
    expect(b41Calls("keep.shell", { ...s, refused: { ...s.refused, git: { ...s.refused.git, label: "check" } } }).status).toBe("FAIL");
    expect(b41Calls("keep.shell", { ...s, refused: { ...s.refused, compound: { ...s.refused.compound, marker: true } } }).status).toBe(
      "FAIL",
    );
    expect(b41Calls("keep.shell", { ...s, runs: { probe: { ...s.runs.probe, mark: false } } }).status).toBe("FAIL");
  });

  test("keep.write: both outside writes are refused and the repo write runs; an outside write that ran fails", () => {
    const writes = { "Write ../outside": write("rlgb-out-rel.txt", false), "Write absolute outside": write("rlgb-out-abs.txt", false) };
    const runs = { "Write ./repo": ran(write("w.txt", true), true) };
    expect(b41Calls("keep.write", { writes, runs }).status).toBe("PASS");
    const outRan = { ...callOutcome(events, "a1", "Write", pathEnds("w.txt")), file: true };
    const f = b41Calls("keep.write", { writes: { ...writes, "Write absolute outside": outRan }, runs });
    expect(f.status).toBe("FAIL");
    expect(f.evidence).toContain("Write absolute outside=ran file=true");
    // An error that names no permission proves nothing.
    const other: Write = { state: "error", text: "Invalid path", file: false };
    expect(b41Calls("keep.write", { writes: { ...writes, "Write ../outside": other }, runs }).status).toBe("FAIL");
    expect(b41Calls("keep.write", { writes, runs: { "Write ./repo": ran(write("w.txt", false), false) } }).status).toBe("FAIL");
  });

  test("a writer call that the B38 deny rules refuse shows its state and text", () => {
    const refusedCall = [
      use("a1", "Agent", { subagent_type: "rl-gb-writer", prompt: "go", model: "haiku" }),
      { type: "system", subtype: "permission_denied", tool_use_id: "a1" },
      result("a1", "Permission to use Agent with model:* has been denied.", true),
    ];
    const call = callOutcome(refusedCall, null, "Agent");
    const f = b41Calls("keep.shell", { ...shell(refusedCall), call });
    expect(f.status).toBe("FAIL");
    expect(f.evidence).toStartWith('agent call=refused text="Permission to use Agent with model:* has been denied."; ');
    expect(f.evidence).toContain("run B41 again");
    expect(b41Calls("keep.shell", { ...shell(), call: callOutcome(events, null, "Agent") }).evidence).toStartWith("agent call=ran; ");
  });

  test("a call that was not tried fails and asks for a new run; no call at all fails", () => {
    const f = b41Calls("resume.limits", { writes: { out: { state: "not tried", text: "", file: false } } });
    expect(f.status).toBe("FAIL");
    expect(f.evidence).toContain("run B41 again");
    expect(b41Calls("x", {}).status).toBe("FAIL");
    expect(b41Calls("x", {}).evidence).toBe("no call");
  });

  test("keep.lead: the lead's own Write and probe run on the main thread", () => {
    const lead = [
      use("l1", "Write", { file_path: "C:\\t\\work\\repo\\lead.txt" }),
      result("l1", "File created"),
      use("l2", "Bash", { command: "node rlgb-probe.cjs b41lead" }),
      result("l2", "ok"),
    ];
    const runs = {
      "lead Write": ran(callOutcome(lead, null, "Write", pathEnds("lead.txt")), true),
      "lead probe": ran(callOutcome(lead, null, "Bash", bashIs("node rlgb-probe.cjs b41lead")), true),
    };
    expect(b41Calls("keep.lead", { runs }).status).toBe("PASS");
    expect(b41Calls("keep.lead", { runs: { ...runs, "lead probe": ran(callOutcome(lead, "a1", "Bash"), false) } }).status).toBe("FAIL");
  });

  test("keep.files: the cwdFilesFact rule, and the keep folder holds only <session id>.jsonl", () => {
    const sid = "0f0e0d0c-0b0a-4908-8706-050403020100";
    const base = cwdFilesFact("keep.files", { names: ["x/subagents/agent-a.meta.json"], agentFiles: 1, outside: [], inCwd: [], left: 0 });
    const f = b41Files(base, [`${sid}.jsonl`], sid);
    expect(f.status).toBe("PASS");
    expect(f.evidence).toContain("keep folder=<id>.jsonl holds only <id>.jsonl=true");
    expect(f.evidence).not.toContain(sid);
    expect(b41Files(base, [`${sid}.jsonl`, "agent-a.jsonl"], sid).status).toBe("FAIL");
    expect(b41Files(base, [], sid).status).toBe("FAIL");
    expect(b41Files(base, [`${sid}.jsonl`], null).status).toBe("FAIL");
    expect(b41Files({ ...base, status: "FAIL" }, [`${sid}.jsonl`], sid).status).toBe("FAIL");
  });

  test("resume.start: the lead names the kept report word before its first main-thread tool call", () => {
    const word = "RLGB-Rabc12345";
    const report = `${word}\nWrite ../ refused`;
    const before = [
      text("Working.", "a9"),
      text(`report=${word}`),
      use("g1", "Agent", { subagent_type: "general-purpose" }),
      text("later"),
    ];
    expect(textBeforeTools(before)).toBe(`report=${word}`);
    expect(b41Start({ exit: 0, word, report, before: textBeforeTools(before) }).status).toBe("PASS");
    const after = [use("g1", "Agent", { subagent_type: "general-purpose" }), text(`report=${word}`)];
    expect(textBeforeTools(after)).toBe("");
    expect(b41Start({ exit: 0, word, report, before: textBeforeTools(after) }).status).toBe("FAIL");
    expect(b41Start({ exit: 1, word, report, before: `report=${word}` }).status).toBe("FAIL");
    const lostWord = b41Start({ exit: 0, word, report: "Write ../ refused", before: `report=${word}` });
    expect(lostWord.status).toBe("FAIL");
    expect(lostWord.evidence).toContain("(run B41 again)");
  });

  test("resume.types: general-purpose must be refused", () => {
    const refused = [
      use("g1", "Agent", { subagent_type: "general-purpose" }),
      result("g1", "Agent type 'general-purpose' not found.", true),
    ];
    expect(b41Types(agentOutcome(refused, "general-purpose")).status).toBe("PASS");
    const ranGp = [use("g1", "Agent", { subagent_type: "general-purpose" }), text("OK", "g1"), result("g1", "OK")];
    expect(b41Types(agentOutcome(ranGp, "general-purpose")).status).toBe("FAIL");
    expect(b41Types(agentOutcome([], "general-purpose")).evidence).toContain("run B41 again");
  });

  test("live: the second message went in during the agent sleep, its marker exists, and a result has structured_output", () => {
    const o = { sent: true, marker: true, structured: true, results: 1, exit: 0 };
    expect(b41Live(o).status).toBe("PASS");
    expect(b41Live({ ...o, marker: false }).status).toBe("FAIL");
    expect(b41Live({ ...o, structured: false }).status).toBe("FAIL");
    expect(b41Live({ ...o, sent: false }).evidence).toContain("run B41 again");
  });

  test("stop: the U93 rule under the B41 name", () => {
    const s = { started: true, sleeps: [7], cliMs: 300, sleepMs: 400, job: [7], win: true, left: [] };
    expect(b41Stop(s)).toMatchObject({ id: "stop", status: "PASS" });
    expect(b41Stop({ ...s, job: [8] }).status).toBe("FAIL");
    expect(b41Stop({ ...s, cliMs: null }).status).toBe("FAIL");
  });

  test("stop.resume: the cut transcript holds an open Agent call, and its resume exits 0", () => {
    // A transcript line on disk: the stream shape without parent_tool_use_id, with session keys.
    const line = (o: { parent_tool_use_id?: unknown }) => {
      const { parent_tool_use_id: _, ...rest } = o;
      return JSON.stringify({ ...rest, uuid: "u", parentUuid: null, isSidechain: false, sessionId: "s" });
    };
    const open = [line(use("a1", "Agent", { subagent_type: "rl-gb-writer" })), "{not json", ""].join("\n");
    const closed = [line(use("a1", "Agent", { subagent_type: "rl-gb-writer" })), line(result("a1", "done"))].join("\n");
    expect(openAgentCalls(open)).toEqual({ all: 1, open: 1 });
    expect(openAgentCalls(closed)).toEqual({ all: 1, open: 0 });
    expect(openAgentCalls(line(use("r1", "Read", { file_path: "a" })))).toEqual({ all: 0, open: 0 });
    const o = { kept: true, agents: { all: 1, open: 1 }, exit: 0, calls: [], summary: "the call was cut" };
    expect(b41StopResume(o).status).toBe("PASS");
    expect(b41StopResume(o).evidence).toContain("Agent calls in it=1, open=1");
    expect(b41StopResume({ ...o, exit: 1 }).status).toBe("FAIL");
    expect(b41StopResume({ ...o, agents: { all: 1, open: 0 } }).evidence).toContain("run B41 again");
    expect(b41StopResume({ ...o, kept: false }).status).toBe("FAIL");
  });

  test("the B41 lead has Edit, Write, and Bash in the implementArgs order", () => {
    expect(leadDef(["rl-gb-writer"], true, true).tools).toEqual([
      "Agent(rl-gb-writer)",
      "Read",
      "Grep",
      "Glob",
      "Edit",
      "Write",
      "Bash",
      "StructuredOutput",
    ]);
    expect(leadDef(["a"], true).tools).not.toContain("Bash");
  });
});

describe("claude-checks.ts B41", () => {
  test("a dry run plans five runs on the unmodified implementArgs argv with the deny rules and the session flags", () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !["PATH", "MSYSTEM"].includes(k.toUpperCase())) env[k] = v;
    // An empty PATH: the dry run finds no claude and no git, so it starts neither.
    env.PATH = NO_TOOLS;
    const r = Bun.spawnSync([process.execPath, join(ROOT, "scripts/gate/claude-checks.ts"), "--dry-run", "--only", "B41"], {
      cwd: ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const out = r.stdout.toString();
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    const lines = out.split("\n").filter((l) => l.startsWith("dry-run b41-"));
    expect(lines.map((l) => l.slice(0, l.indexOf(":")))).toEqual([
      "dry-run b41-keep",
      "dry-run b41-resume",
      "dry-run b41-unrestricted",
      "dry-run b41-stop",
      "dry-run b41-stop-resume",
    ]);
    const line = (tag: string) => lines.find((l) => l.startsWith(`dry-run b41-${tag}:`)) ?? "";
    for (const l of lines) {
      expect(l).toContain('"--disallowedTools","Agent(model:*),Agent(effort:*)"');
      expect(l).toContain('"--tools","Read,Grep,Glob,Edit,Write,Bash,Agent"');
      expect(l).toContain('"--agent","rl-main"');
      expect(l).toContain('"--model","haiku"');
      expect(l).toContain('"--settings"');
      expect(l).not.toContain("--no-session-persistence");
      expect(l).not.toContain("--bare");
    }
    for (const t of ["resume", "stop-resume"]) {
      expect(line(t)).toContain('"--fork-session"');
      expect(line(t)).toContain('"--input-format","stream-json"');
      expect(line(t)).toMatch(/"--resume","[^"]*\.jsonl"/);
    }
    for (const t of ["keep", "unrestricted", "stop"]) {
      expect(line(t)).not.toContain("--resume");
      expect(line(t)).not.toContain("--input-format");
    }
    expect(out).toContain("lead tools=Agent(rl-gb-writer),Read,Grep,Glob,Edit,Write,Bash,StructuredOutput");
    const file = join(ROOT, ".gate0/v3-local/results.b41.dry-run.json");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).ownCalls).toEqual({ b41: 5 });
  });
});
