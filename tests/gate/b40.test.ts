// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate B40 (docs/plans/review-v2/line-history.md section 5): the stub mode "issue" and the B40 dry run. No test starts claude.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const NO_TOOLS = mkdtempSync(join(tmpdir(), "rl-gate-test-path-"));
afterAll(() => rmSync(NO_TOOLS, { recursive: true, force: true }));

describe("stub-mcp-server.ts issue mode", () => {
  test("it lists one read-only get_issue tool and logs the arguments of each call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-gate-test-stub-"));
    try {
      const log = join(dir, "calls.log");
      const p = Bun.spawn([process.execPath, join(ROOT, "scripts/gate/stub-mcp-server.ts"), log, "F1", "issue"], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => p.kill(), 20_000);
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
      const args = { issue_key: "ABC-1 and more" };
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_issue", arguments: args } })}\n`);
      p.stdin.end();
      const out = await new Response(p.stdout).text();
      clearTimeout(timer);
      await p.exited;
      const replies = out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const tools = replies.find((r) => r.id === 1).result.tools;
      expect(tools.map((t: { name: string; annotations: unknown }) => [t.name, t.annotations])).toEqual([
        ["get_issue", { readOnlyHint: true }],
      ]);
      expect(Object.keys(tools[0].inputSchema.properties)).toEqual(["issue_key"]);
      expect(tools[0].inputSchema.properties.issue_key.pattern).toBeUndefined();
      expect(replies.find((r) => r.id === 2).result.content[0].text).toBe("F1");
      const logged = JSON.parse(readFileSync(log, "utf8").trim());
      expect([logged.tool, logged.args]).toEqual(["get_issue", args]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unknown mode is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-gate-test-stub-"));
    try {
      const r = Bun.spawnSync([process.execPath, join(ROOT, "scripts/gate/stub-mcp-server.ts"), join(dir, "c.log"), "F1", "issues"], {
        stdin: "ignore",
        timeout: 20_000,
      });
      expect(r.exitCode).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("claude-checks.ts B40", () => {
  test("a dry run plans one haiku review run with rl-git and the stub, and the verdict control passes a clean call only", () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !["PATH", "MSYSTEM"].includes(k.toUpperCase())) env[k] = v;
    // An empty PATH: the dry run finds no claude and no git, so it starts neither.
    env.PATH = NO_TOOLS;
    const r = Bun.spawnSync([process.execPath, join(ROOT, "scripts/gate/claude-checks.ts"), "--dry-run", "--only", "B40"], {
      cwd: ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const out = r.stdout.toString();
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    const line = out.split("\n").find((l) => l.startsWith("dry-run b40-main:")) ?? "";
    expect(line).toContain('"--restricted"');
    expect(line).toContain('"--agent","rl-main"');
    expect(line).toContain('"--allowedTools","Read,Grep,Glob,mcp__rl-git,mcp__rl-stub"');
    expect(line).toContain('"--model","haiku"');
    expect(line).toMatch(/cwd=.*work argv/);
    expect(line).not.toContain("--bare");
    const file = join(ROOT, ".gate0/v3-local/results.b40.dry-run.json");
    expect(existsSync(file)).toBe(true);
    const res = JSON.parse(readFileSync(file, "utf8"));
    expect(res.ownCalls).toEqual({ b40: 1 });
    const ev = res.results.find((x: { check: string }) => x.check === "B40").evidence;
    expect(ev).toContain("rl-git --line-history=true");
    expect(ev).toContain("clean call=PASS, call with commit text=FAIL, logged=2");
  });
});
