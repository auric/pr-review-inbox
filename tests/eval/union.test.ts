// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// remeasure.md F1 and M5 reading 2: the offline union of two arms on hand-made labeled results. No process, no file.
import { describe, expect, test } from "bun:test";
import type { CaseRun, EvalCaseInfo, EvalItem, EvalResult, Grounding } from "../../scripts/eval/score";
import { type Arm, armOf, parseArgs, unionText } from "../../scripts/eval/union";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/union.ts", import.meta.dir)}`);

// title: the bug ID that the fake matcher matches, or "" for none. A title "fp" gets the judge label fp.
const item = (path: string, line: number, title: string, o: Partial<EvalItem> = {}): EvalItem => ({
  path,
  side: "new",
  line,
  lineEnd: line,
  anchorState: "exact",
  severity: "minor",
  finderSeverity: "minor",
  verdict: null,
  check: null,
  group: "main",
  status: "new",
  title,
  body: "A finding.",
  category: "logic",
  module: null,
  trigger: null,
  confidence: "high",
  evidenceStatus: "code",
  agent: null,
  ...o,
});

const run = (c: string, repeat: number, cost: number, items: EvalItem[]): CaseRun => ({
  case: c,
  repeat,
  run: 1,
  status: "completed",
  errorKind: null,
  error: null,
  model: "claude-test",
  effort: "default",
  effortDefault: null,
  startedAt: 0,
  finishedAt: 0,
  minutes: 2,
  usage: { costUsd: cost, turns: 1, durationMs: 1, tokens: {} },
  items,
  dropped: [],
  questions: 0,
});

const bug = (id: string, path: string, line: number) => ({
  id,
  path,
  side: "new" as const,
  lines: [line, line] as [number, number],
  severityMin: "minor" as const,
  module: "core" as const,
  note: "n",
});
const kase = (id: string, bugs: ReturnType<typeof bug>[]): EvalCaseInfo => ({
  id,
  title: `Case ${id}`,
  language: "typescript",
  changedLines: 100,
  base: "b",
  head: `h-${id}`,
  bugs,
  traps: [],
});
const CASES = [kase("x", [bug("B1", "a.ts", 10), bug("B2", "a.ts", 30)]), kase("y", [bug("B3", "b.ts", 5)]), kase("z", [])];

const result = (runs: CaseRun[], cases = CASES): EvalResult => ({
  format: 1,
  createdAt: "2026-11-28T00:00:00.000Z",
  commit: "abc",
  dirty: false,
  promptVersion: "2.9",
  cliVersion: "2.1.0",
  runner: "fake",
  profile: { id: "general", name: "General", revision: "0123456789" },
  volume: null,
  repeat: Math.max(...runs.map((r) => r.repeat)),
  cases,
  runs,
});

const G: Grounding = {
  matches: (_c, i) => (i.title && i.title !== "fp" ? [`bug:${i.title}`] : []),
  judge: (_c, i) => ({ label: i.title === "fp" ? "fp" : "tp", severity: "medium", category: "logic", scope: "s", why: "w" }),
};
const arm = (name: string, r: EvalResult, repeat = 1): Arm => ({ name, file: `${name}.json`, r, repeat, g: G });

// A: x shows B1, y shows a false finding, z runs only here. B: x shows B2 and a copy of B1, y shows B3.
const A = result([run("x", 1, 1, [item("a.ts", 10, "B1")]), run("y", 1, 1, [item("b.ts", 50, "fp")]), run("z", 1, 1, [])]);
const B = (cost: number) =>
  result([
    run("x", 1, cost, [item("a.ts", 30, "B2"), item("a.ts", 11, "B1", { severity: "major" })]),
    run("y", 1, cost, [item("b.ts", 5, "B3")]),
  ]);
// The reference: one result with two repeats. Each repeat finds all three must-finds at $1 per case.
const REF = result(
  [1, 2].flatMap((k) => [run("x", k, 1, [item("a.ts", 10, "B1"), item("a.ts", 30, "B2")]), run("y", k, 1, [item("b.ts", 5, "B3")])]),
);

const line = (text: string, start: string) => text.split("\n").find((l) => l.startsWith(start)) ?? "";

describe("eval:union (remeasure.md F1)", () => {
  test("counts a must-find that either arm shows, hides the D2 copy, and sums the cost", () => {
    const t = unionText([arm("A", A), arm("B", B(0.5))], null, null);
    expect(t).toContain("Cases: 2 in both arms.");
    expect(t).toContain("Skipped cases: z (no run in B).");
    expect(line(t, "must-finds shown")).toMatch(/3\/3$/);
    expect(line(t, "grounded recall")).toMatch(/100\.0%$/);
    // y: one false finding over two cases. The B1 copy of B is hidden, so it adds no noise.
    expect(line(t, "grounded noise per case")).toMatch(/0\.50$/);
    expect(line(t, "judge fp per case")).toMatch(/0\.50$/);
    expect(line(t, "hidden copies")).toMatch(/1$/);
    expect(line(t, "cost, both arms")).toMatch(/\$3\.00$/);
    expect(line(t, "cost, second arm")).toMatch(/\$1\.00$/);
    expect(line(t, "minutes per case")).toMatch(/2\.0$/);
    expect(t).not.toContain("A finding.");
  });

  test("keeps the D2 survivor: the higher severity wins over the earlier arm", () => {
    const a = result([run("x", 1, 1, [item("a.ts", 10, "")])]);
    const b = result([run("x", 1, 1, [item("a.ts", 11, "B1", { severity: "major" })])]);
    const t = unionText([arm("A", a), arm("B", b)], null, ["x"]);
    expect(line(t, "must-finds shown")).toMatch(/1\/2$/);
    expect(line(t, "grounded noise per case")).toMatch(/0\.00$/);
  });

  test("drops a must-find when the losing copy holds it: the earlier arm wins a tie", () => {
    const a = result([run("x", 1, 1, [item("a.ts", 10, "", { severity: "major" })])]);
    const b = result([run("x", 1, 1, [item("a.ts", 11, "B1", { severity: "major" })])]);
    const t = unionText([arm("A", a), arm("B", b)], null, ["x"]);
    expect(line(t, "must-finds shown")).toMatch(/0\/2$/);
    expect(line(t, "grounded noise per case")).toMatch(/1\.00$/);
  });

  test("reports runs that did not finish and the subset note of the verdict", () => {
    const failed = result([{ ...run("x", 1, 0.2, []), status: "failed" }, ...A.runs.slice(1)]);
    const t = unionText([arm("A", failed), arm("B", B(0.5))], [arm("C", REF, 1), arm("D", REF, 2)], ["x", "y"]);
    expect(t).toContain("Runs that did not finish: A 1.");
    expect(t).toContain("Note: the R1 limit of 2 must-finds is set for the full case set.");
  });

  test("--cases restricts the cases by ID and reports an unknown ID", () => {
    const t = unionText([arm("A", A), arm("B", B(0.5))], null, ["x", "q"]);
    expect(t).toContain("Cases: 1 in both arms.");
    expect(t).toContain("Skipped cases: q (no run in A, B).");
    expect(line(t, "must-finds shown")).toMatch(/2\/2$/);
  });

  test("skips a case whose truth differs between the arms", () => {
    const other = result(B(0.5).runs, [kase("x", [bug("B1", "a.ts", 12)]), CASES[1] as EvalCaseInfo]);
    const t = unionText([arm("A", A), arm("B", other)], null, null);
    expect(t).toContain("x (case truth differs)");
    expect(t).toContain("Cases: 1 in both arms.");
  });

  test("R1 passes at 2 fewer must-finds or less and a cost ratio of 0.75 or less", () => {
    const t = unionText([arm("A", A), arm("B", B(0.5))], [arm("C", REF, 1), arm("D", REF, 2)], null);
    expect(t).toContain("Cases: 2 in all four arms.");
    expect(t).toContain("- must-finds: A+B 3/3, C+D 3/3, 0 fewer (limit 2): pass");
    expect(t).toContain("- cost: B $1.00, D $2.00, ratio 0.50x (limit 0.75x): pass");
    expect(t).toContain("- R1: pass");
  });

  test("R1 fails on cost above 0.75x and on more than 2 fewer must-finds", () => {
    expect(unionText([arm("A", A), arm("B", B(0.8))], [arm("C", REF, 1), arm("D", REF, 2)], null)).toContain(
      "- cost: B $1.60, D $2.00, ratio 0.80x (limit 0.75x): fail",
    );
    // Three must-finds per case in the reference, none in the pair.
    const cases = [kase("x", [bug("B1", "a.ts", 10), bug("B2", "a.ts", 30), bug("B4", "a.ts", 70)])];
    const empty = result([run("x", 1, 0.1, [])], cases);
    const full = result([run("x", 1, 1, [item("a.ts", 10, "B1"), item("a.ts", 30, "B2"), item("a.ts", 70, "B4")])], cases);
    const t = unionText([arm("A", empty), arm("B", empty)], [arm("C", full), arm("D", full)], null);
    expect(t).toContain("- must-finds: A+B 0/3, C+D 3/3, 3 fewer (limit 2): fail");
    expect(t).toContain("- R1: fail");
  });

  test("gives no verdict without labels", () => {
    const t = unionText([arm("A", A), { ...arm("B", B(0.5)), g: undefined }], [arm("C", REF, 1), arm("D", REF, 2)], null);
    expect(t).toContain("R1 verdict (remeasure.md M5 reading 2): no verdict.");
    expect(t).toContain("must-finds shown (line match)");
  });

  test("counts a cross-file match as grounded in recall and the verdict, and prints the same-file row next to it", () => {
    // B3 lives in b.ts. A finding in c.ts matches it only across files.
    const X: Grounding = { ...G, cross: (_c, i) => (i.path === "c.ts" ? ["bug:B3"] : []) };
    const a = result([run("x", 1, 1, [item("a.ts", 10, "B1"), item("a.ts", 30, "B2")]), run("y", 1, 1, [item("c.ts", 5, "")])]);
    const b = result([run("x", 1, 0.5, []), run("y", 1, 0.5, [])]);
    const crossArm = (name: string, r: EvalResult): Arm => ({ ...arm(name, r), g: X });
    const t = unionText([crossArm("A", a), crossArm("B", b)], [arm("C", REF, 1), arm("D", REF, 2)], null);
    expect(line(t, "grounded recall  ")).toMatch(/100\.0%\s+100\.0%\s+\+0\.0 pts$/);
    expect(line(t, "grounded recall (same file)")).toMatch(/66\.7%\s+100\.0%\s+-33\.3 pts$/);
    expect(t).toContain("- must-finds: A+B 3/3, C+D 3/3, 0 fewer (limit 2): pass");
  });

  test("shows no grounded row when a cross-file pair has no matcher answer, and no same-file row without labels", () => {
    const none: Grounding = { ...G, cross: () => undefined };
    const t = unionText([{ ...arm("A", A), g: none }, arm("B", B(0.5))], null, null);
    expect(line(t, "grounded recall  ")).toBe("");
    expect(line(t, "recall (line match)")).toMatch(/66\.7%$/);
    expect(line(t, "grounded recall (same file)")).toMatch(/100\.0%$/);
    const u = unionText([arm("A", A), { ...arm("B", B(0.5)), g: undefined }], null, null);
    expect(line(u, "grounded recall (same file)")).toMatch(/-$/);
  });

  test("parses the arguments and picks a repeat", () => {
    expect(parseArgs(["a.json", "b.json", "--against", "c.json", "d.json", "--cases", "x,y"])).toEqual({
      pair: ["a.json", "b.json"],
      against: ["c.json", "d.json"],
      cases: ["x", "y"],
    });
    expect(parseArgs(["a.json"])).toBeNull();
    expect(parseArgs(["a.json", "b.json", "--against", "c.json"])).toBeNull();
    expect(armOf("C", "r6.json#2", REF).repeat).toBe(2);
    expect(armOf("A", "a.json", A).repeat).toBe(1);
    expect(() => armOf("C", "r6.json", REF)).toThrow("Pick one with r6.json#<repeat>.");
    expect(() => armOf("C", "r6.json#3", REF)).toThrow("has no repeat 3");
  });
});
