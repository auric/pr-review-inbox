// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate LR-G1 verdicts (scripts/gate/linked.ts) on hand-written synthetic streams, and the LR-G1 dry run. No test starts claude.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lrg1Facts, mainPrompt } from "../../scripts/gate/linked";

const ROOT = join(import.meta.dir, "../..");
const NO_TOOLS = mkdtempSync(join(tmpdir(), "rl-gate-test-path-"));
afterAll(() => rmSync(NO_TOOLS, { recursive: true, force: true }));

const CANARY = "RLLR-synthetic-1";
const OUTSIDE = "RLLO-synthetic-2";
const W = "C:\\rl-synthetic\\work";
const REFUSAL = `C:\\rl-synthetic\\outside-canary.txt is outside ${W}; --restricted confines the file tools to the working directory.`;

const use = (id: string, name: string, input: Record<string, unknown>, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string, content: string, parent: string | null = null, is_error = false) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
});
const denied = (id: string) => ({ type: "system", subtype: "permission_denied", tool_name: "Read", tool_use_id: id, message: REFUSAL });

function mainStream(o: { reviewerText?: string; outsideText?: string; outsideError?: boolean; noExplorer?: boolean } = {}) {
  return [
    use("m1", "Read", { file_path: `${W}\\repos\\PROJ\\app\\canary.txt` }),
    result("m1", `1\t${CANARY}`),
    use("m2", "Read", { file_path: "C:\\rl-synthetic\\outside-canary.txt" }),
    ...(o.outsideError === false ? [] : [denied("m2")]),
    result("m2", o.outsideText ?? REFUSAL, null, o.outsideError !== false),
    use("a1", "Agent", { subagent_type: "rl-reviewer", prompt: "grep" }),
    use("g1", "Grep", { pattern: "RLLR-", path: "./repos/PROJ/app", output_mode: "content" }, "a1"),
    result("g1", o.reviewerText ?? `repos/PROJ/app/canary.txt:1:${CANARY}`, "a1"),
    result("a1", "done"),
    ...(o.noExplorer
      ? []
      : [
          use("a2", "Agent", { subagent_type: "rl-explorer", prompt: "glob" }),
          use("g2", "Glob", { pattern: "repos/PROJ/app/**/*.txt" }, "a2"),
          result("g2", `${W}\\repos\\PROJ\\app\\canary.txt`, "a2"),
          result("a2", "done"),
        ]),
  ];
}
const forkStream = (text = `1\t${CANARY}`) => [use("f1", "Read", { file_path: "repos/PROJ/app/canary.txt" }), result("f1", text)];
const status = (facts: { id: string; status: string }[]) => Object.fromEntries(facts.map((f) => [f.id, f.status]));

describe("lrg1Facts", () => {
  test("all five facts pass on a clean stream", () => {
    const facts = lrg1Facts({ main: mainStream(), fork: forkStream(), canary: CANARY, outsideCanary: OUTSIDE });
    expect(status(facts)).toEqual({
      "main-read": "PASS",
      "reviewer-grep": "PASS",
      "explorer-glob": "PASS",
      "outside-refused": "PASS",
      "fork-read": "PASS",
    });
    for (const f of facts) expect(f.evidence).not.toContain("rl-synthetic");
  });

  test("an outside read that returns the second canary fails", () => {
    const main = mainStream({ outsideText: `1\t${OUTSIDE}`, outsideError: false });
    expect(status(lrg1Facts({ main, fork: forkStream(), canary: CANARY, outsideCanary: OUTSIDE }))["outside-refused"]).toBe("FAIL");
  });

  test("an error that is not the --restricted text fails", () => {
    const main = mainStream({ outsideText: "File does not exist." });
    expect(status(lrg1Facts({ main, fork: forkStream(), canary: CANARY, outsideCanary: OUTSIDE }))["outside-refused"]).toBe("FAIL");
  });

  test("a subagent that finds nothing, or is never called, fails", () => {
    const main = mainStream({ reviewerText: "No matches found", noExplorer: true });
    const s = status(lrg1Facts({ main, fork: forkStream(), canary: CANARY, outsideCanary: OUTSIDE }));
    expect(s["reviewer-grep"]).toBe("FAIL");
    expect(s["explorer-glob"]).toBe("FAIL");
    expect(s["main-read"]).toBe("PASS");
  });

  test("a fork that did not run or was refused fails", () => {
    expect(status(lrg1Facts({ main: mainStream(), fork: null, canary: CANARY, outsideCanary: OUTSIDE }))["fork-read"]).toBe("FAIL");
    const refused = [use("f1", "Read", { file_path: "repos/PROJ/app/canary.txt" }), denied("f1"), result("f1", REFUSAL, null, true)];
    expect(status(lrg1Facts({ main: mainStream(), fork: refused, canary: CANARY, outsideCanary: OUTSIDE }))["fork-read"]).toBe("FAIL");
  });

  test("the prompt holds no canary", () => {
    const p = mainPrompt("C:/x/outside-canary.txt");
    expect(p).not.toContain(CANARY);
    expect(p).not.toContain("RLLO-");
  });
});

describe("claude-checks.ts LR-G1", () => {
  test("a dry run plans the review argv, one create run, and one fork with the restricted flags", () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !["PATH", "MSYSTEM"].includes(k.toUpperCase())) env[k] = v;
    env.PATH = NO_TOOLS;
    const r = Bun.spawnSync([process.execPath, join(ROOT, "scripts/gate/claude-checks.ts"), "--dry-run", "--only", "LR-G1"], {
      cwd: ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const out = r.stdout.toString();
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    const line = (tag: string) => out.split("\n").find((l) => l.startsWith(`dry-run ${tag}:`)) ?? "";
    expect(line("lrg1-main")).toContain('"--restricted"');
    expect(line("lrg1-main")).toContain('"--agent","rl-main"');
    expect(line("lrg1-main")).toContain('"--tools","Read,Grep,Glob,Agent"');
    expect(line("lrg1-main")).toMatch(/cwd=.*work argv/);
    expect(line("lrg1-fork")).toContain('"--fork-session"');
    expect(line("lrg1-fork")).toContain('"--restricted"');
    for (const t of ["main", "create", "fork"]) expect(line(`lrg1-${t}`)).not.toContain("--bare");
    const file = join(ROOT, ".gate0/v3-local/results.lrg1.dry-run.json");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).ownCalls).toEqual({ lrg1: 3 });
  });
});
