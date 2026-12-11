// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md MS3: the estimators, the verdict states, and the report of verdict.ts on hand-built results, and
// the eval:compare case cut. No real claude, no real result file.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { baseRevision as abBaseRevision } from "../../scripts/eval/ab";
import type { EvalBug } from "../../scripts/eval/cases";
import { baseRevision, compareText, onlyCases, refusal } from "../../scripts/eval/compare";
import {
  type CaseRun,
  type EvalCaseInfo,
  type EvalItem,
  type EvalResult,
  type Grounding,
  NOISE_RULE,
  pairedDelta,
} from "../../scripts/eval/score";
import {
  type Arm,
  addOnDelta,
  cliVersions,
  costRatio,
  type Estimates,
  estimate,
  pool,
  reportText,
  VERDICT_RULE,
  verdictOf,
} from "../../scripts/eval/verdict";
import { profileRevision, SHIPPED_PROFILES } from "../../src/server/review/catalog";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/verdict.ts", import.meta.dir)}`);

const ROOT = resolve(import.meta.dir, "../..");
const TMP = mkdtempSync(join(tmpdir(), "rl-eval-verdict-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

// Distinctive synthetic IDs and texts: no report may show them.
const ID = (n: number) => `quokka-case-${n}`;

const item = (title: string, o: Partial<EvalItem> = {}): EvalItem => ({
  path: "zebra/g.ts",
  side: "new",
  line: 1,
  lineEnd: 1,
  anchorState: "exact",
  severity: "major",
  finderSeverity: "major",
  verdict: "confirmed",
  check: "checked",
  group: "main",
  status: "new",
  title,
  body: "A secret finding text.",
  category: "logic",
  module: null,
  trigger: null,
  confidence: "high",
  evidenceStatus: "code",
  agent: null,
  ...o,
});
const hidden = { group: "hidden", verdict: "refuted" } as const;
const usage = (costUsd: number) => ({ costUsd, turns: 3, durationMs: 1000, tokens: {} });
const phases = (find: number, check: number): CaseRun["phases"] => [
  { name: "find", startedAt: 0, endedAt: 1, usage: usage(find) },
  { name: "check", startedAt: 1, endedAt: 2, usage: usage(check) },
];
const run = (c: string, repeat: number, items: EvalItem[], o: Partial<CaseRun> = {}): CaseRun => ({
  case: c,
  repeat,
  run: 1,
  status: "completed",
  errorKind: null,
  error: null,
  model: "claude-test",
  effort: "medium",
  effortDefault: null,
  startedAt: 0,
  finishedAt: 0,
  minutes: 1,
  usage: usage(1),
  phases: phases(0.6, 0.4),
  items,
  dropped: [],
  questions: 0,
  ...o,
});
const bug = (id: string, line = 10): EvalBug => ({
  id,
  path: "zebra/g.ts",
  side: "new",
  lines: [line, line],
  severityMin: "major",
  module: "core",
  note: "n",
});
const kase = (id: string, o: Partial<EvalCaseInfo> = {}): EvalCaseInfo => ({
  id,
  title: id,
  language: "typescript",
  changedLines: 10,
  base: "b",
  head: "h",
  bugs: [bug("B1")],
  traps: [],
  ...o,
});
const result = (cases: EvalCaseInfo[], runs: CaseRun[], o: Partial<EvalResult> = {}): EvalResult => ({
  format: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  commit: "abc",
  dirty: false,
  promptVersion: "2.9",
  cliVersion: "2.1.300",
  runner: "fake",
  profile: { id: "general", name: "General", revision: "0123456789" },
  volume: "balanced",
  requested: { model: "default", effort: "medium" },
  repeat: Math.max(1, ...runs.map((x) => x.repeat)),
  cases,
  runs,
  fingerprint: "fp-full",
  tolerance: 3,
  ...o,
});
// A hand grounding: the matcher answer and the judge label of each item by its title. An item without an answer has none.
const grounding = (m: Record<string, string[]>, fp: string[] = []): Grounding => ({
  matches: (_c, i) => m[i.title],
  judge: (_c, i) => (fp.includes(i.title) ? { label: "fp", severity: "low", category: "c", scope: "introduced", why: "w" } : undefined),
  cross: () => [],
});
const G = grounding({ hit: ["bug:B1"], p1: ["bug:B1"], p2: ["bug:B1"], risk: ["bug:B1"], noise: [], miss: [] }, ["noise"]);

describe("pool (measurement.md B2)", () => {
  test("numbers the repeats on across the files, and each item keeps the labels of its file", () => {
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    const two = result([kase(ID(1))], [run(ID(1), 1, [item("x")]), run(ID(1), 2, [item("x")])], { fingerprint: "fp-subset" });
    const p = pool([
      { r: one, g: grounding({ x: ["bug:B1"] }) },
      { r: two, g: grounding({ x: [] }) },
    ]);
    expect(p.r.runs.map((x) => x.repeat)).toEqual([1, 2, 3]);
    expect(p.r.repeat).toBe(3);
    expect(p.r.cases).toHaveLength(1);
    const c = p.r.cases[0] as EvalCaseInfo;
    expect(p.r.runs.map((x) => p.g?.matches(c, x.items[0] as EvalItem))).toEqual([["bug:B1"], [], []]);
  });

  test("a cross-file answer passes as its file gives it: missing stays missing, and no cross answers match nothing", () => {
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    const two = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    const open: Grounding = { ...grounding({ x: [] }), cross: () => undefined };
    const { cross: _, ...none } = grounding({ x: [] });
    const p = pool([
      { r: one, g: open },
      { r: two, g: none },
    ]);
    const c = p.r.cases[0] as EvalCaseInfo;
    expect(p.r.runs.map((x) => p.g?.cross?.(c, x.items[0] as EvalItem))).toEqual([undefined, []]);
  });

  test("keeps the CLI versions of every file and resume", () => {
    const resume = { commit: "abc", dirty: false, cliVersion: "2.1.301", at: "2026-12-02T00:00:00.000Z" };
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])], { resumes: [resume] });
    const two = result([kase(ID(1))], [run(ID(1), 1, [item("x")])], { cliVersion: "2.1.302", fingerprint: "fp-subset" });
    expect(cliVersions(pool([{ r: one }, { r: two }]).r)).toEqual(["2.1.300", "2.1.301", "2.1.302"]);
    expect(cliVersions(pool([{ r: two }, { r: two }]).r)).toEqual(["2.1.302"]);
    expect(cliVersions(pool([{ r: two }]).r)).toEqual(["2.1.302"]);
  });

  test("a file without labels leaves the pool without labels", () => {
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    expect(pool([{ r: one, g: G }, { r: one }]).g).toBeUndefined();
  });

  test("refuses files of other fixtures or profiles, and names no case", () => {
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    const moved = result([kase(ID(1), { bugs: [bug("B1", 20)] })], [run(ID(1), 1, [item("x")])]);
    const why = (() => {
      try {
        pool([{ r: one }, { r: moved }]);
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(why).toContain("different fixtures of 1 common case");
    expect(why).not.toContain(ID(1));
    const other = { ...one, profile: { ...one.profile, revision: "fedcba9876" } };
    expect(() => pool([{ r: one }, { r: other }])).toThrow("ran different profiles");
    expect(() => pool([{ r: one }, { r: { ...one, requested: { model: "opus", effort: "medium" } } }])).toThrow("--model or --effort");
    expect(() => pool([])).toThrow("at least one result file");
  });
});

// One counted must-find (B1) per case, each case in its own PR group. The control shows B1 in each case by item "hit".
// Case 1: only a pass-2 item shows B1: credited.
// Case 2: a pass-1 item and a pass-2 item show B1: not credited.
// Case 3: a hidden pass-1 item raises B1, and a pass-2 item shows it: not credited. The shown-only rule credits it.
// Case 4: a hidden pass-1 item raises B1, and no item shows it: the add-on loss.
// Case 5: a risk finding without a pass and a pass-2 item show B1: not credited.
const ADD_CASES = [1, 2, 3, 4, 5].map((n) => kase(ID(n)));
const ADD_CONTROL = result(
  ADD_CASES,
  ADD_CASES.map((c) => run(c.id, 1, [item("hit")])),
);
const ADD_VARIANT = result(ADD_CASES, [
  run(ID(1), 1, [item("p2", { pass: 2 }), item("miss", { pass: 1 })]),
  run(ID(2), 1, [item("p1", { pass: 1 }), item("p2", { pass: 2 })]),
  run(ID(3), 1, [item("p1", { pass: 1, ...hidden }), item("p2", { pass: 2 })]),
  run(ID(4), 1, [item("p1", { pass: 1, ...hidden })]),
  run(ID(5), 1, [item("risk"), item("p2", { pass: 2 })]),
]);

describe("addOnDelta (measurement.md B1, user decision 2026-12-01)", () => {
  const a = addOnDelta({ r: ADD_CONTROL, g: G }, { r: ADD_VARIANT, g: G });

  test("credits only must-finds that a run shows and that no item outside pass 2 raised", () => {
    expect(a?.grounded).toBe(true);
    expect(a?.credited).toEqual([1]);
    expect(a?.shownOnly).toEqual([2]);
    expect(a?.mustFinds).toBe(5);
    expect(a?.groups).toBe(5);
    expect(a?.value).toBeCloseTo(1 / 5, 12);
    expect(a?.low).toBeGreaterThanOrEqual(0);
    expect(a?.high).toBeLessThanOrEqual(1);
  });

  test("the add-on loss case: pass 1 raised a must-find and the check showed it in no item", () => {
    expect(a?.loss).toEqual({ variant: 1, control: 0 });
    const lossOnly = addOnDelta(
      { r: onlyCases(ADD_CONTROL, new Set([ID(4)])), g: G },
      { r: onlyCases(ADD_VARIANT, new Set([ID(4)])), g: G },
    );
    expect(lossOnly).toMatchObject({ credited: [0], value: 0, loss: { variant: 1, control: 0 } });
  });

  test("the information rows: shown and pass-1 shown must-finds per repeat against the control", () => {
    expect(a?.shown).toEqual({ variant: 4, control: 5 });
    expect(a?.pass1).toBe(2);
    expect(a?.perRepeat).toBe(5);
  });

  test("the share of the runs of a case: a pooled arm averages its repeats", () => {
    const again = result(ADD_CASES, [run(ID(1), 1, [item("miss", { pass: 1 })])]);
    const pooled = pool([
      { r: onlyCases(ADD_VARIANT, new Set([ID(1)])), g: G },
      { r: again, g: G },
    ]);
    const x = addOnDelta({ r: onlyCases(ADD_CONTROL, new Set([ID(1)])), g: G }, pooled);
    expect(x?.credited).toEqual([1, 0]);
    expect(x?.value).toBeCloseTo(0.5, 12);
  });

  test("without labels on an arm, both arms use the line match", () => {
    const x = addOnDelta({ r: ADD_CONTROL }, { r: ADD_VARIANT, g: G });
    expect(x?.grounded).toBe(false);
  });
});

describe("costRatio (measurement.md B1, user decision 2026-12-01)", () => {
  const two = [kase(ID(1), { group: "g1" }), kase(ID(2), { group: "g2" })];

  test("the geometric mean of the per-case paired ratios, with the bootstrap interval", () => {
    const a = result(two, [run(ID(1), 1, [], { usage: usage(1) }), run(ID(2), 1, [], { usage: usage(2) })]);
    const b = result(two, [run(ID(1), 1, [], { usage: usage(2) }), run(ID(2), 1, [], { usage: usage(2) })]);
    const c = costRatio(a, b);
    expect(c.ratio?.value).toBeCloseTo(Math.SQRT2, 12);
    expect(c.ratio?.low).toBeGreaterThanOrEqual(1);
    expect(c.ratio?.high).toBeLessThanOrEqual(2);
    expect(c).toMatchObject({ cases: 2, skipped: 0 });
    expect(c.addOn).toBeUndefined();
  });

  test("a case without a cost on an arm leaves the ratio and counts as skipped", () => {
    const a = result(two, [run(ID(1), 1, [], { usage: usage(1) }), run(ID(2), 1, [], { usage: null })]);
    const b = result(two, [run(ID(1), 1, [], { usage: usage(1.5) }), run(ID(2), 1, [], { usage: usage(2) })]);
    const c = costRatio(a, b);
    expect(c).toMatchObject({ cases: 1, skipped: 1 });
    expect(c.ratio?.value).toBeCloseTo(1.5, 12);
  });

  test("add-on: control plus the pass-2 find cost plus the paired check-phase delta, over control", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const b = result(two, [
      run(ID(1), 1, [], { usage: usage(1.6), phases: phases(1.1, 0.5), whatElse: { found: 1, costUsd: 0.1 } }),
      run(ID(2), 1, [], { usage: usage(1.6), phases: phases(1.1, 0.5), whatElse: { found: 0, failed: "not sent" } }),
    ]);
    const c = costRatio(a, b, true);
    // Case 1: (1 + 0.1 + 0.1) / 1. Case 2: the turn was not sent, so (1 + 0 + 0.1) / 1.
    expect(c.ratio?.value).toBeCloseTo(Math.sqrt(1.2 * 1.1), 12);
    expect(c.addOn?.pass2).toBeCloseTo(0.05, 12);
    expect(c.addOn?.check).toBeCloseTo(0.1, 12);
    expect(c.addOn?.missing).toBe(0);
    expect(c.addOn?.estimator).toBe("add-on");
    expect(c.addOn?.whole?.value).toBeCloseTo(1.6, 12);
  });

  test("add-on: one run without the whatElse or secondLook cost makes c the whole-run ratio for the arm", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const b = result(two, [
      run(ID(1), 1, [], { usage: usage(1.5), whatElse: { found: 1 } }),
      run(ID(2), 1, [], { usage: usage(2), secondLook: { found: 1, costUsd: 0.2 } }),
    ]);
    const c = costRatio(a, b, true);
    expect(c.addOn).toMatchObject({ pass2: null, missing: 1, runs: 2, check: 0, estimator: "whole" });
    expect(c.ratio?.value).toBeCloseTo(Math.sqrt(1.5 * 2), 12);
    expect(c.ratio).toEqual(c.addOn?.whole ?? null);
    const older = result(two, [run(ID(1), 1, [item("p2", { pass: 2 })]), run(ID(2), 1, [])]);
    expect(costRatio(a, older, true).addOn).toMatchObject({ pass2: null, missing: 2, estimator: "whole" });
    expect(costRatio(a, older, true).ratio?.value).toBeCloseTo(1, 12);
  });
});

// Hand-built estimates for the state rule. ids: the paired cases.
const est = (o: Partial<Estimates> = {}): Estimates => ({
  cls: "arms",
  ids: [ID(1), ID(2)],
  groups: 2,
  arms: { control: { repeats: 2, runs: 4 }, variant: { repeats: 2, runs: 4 } },
  d: { value: 0.06, low: 0.01, high: 0.1, mustFinds: 10, groups: 2, grounded: true },
  addOn: null,
  cost: { ratio: { value: 1.2, low: 1.1, high: 1.3 }, cases: 2, skipped: 0 },
  j: { value: 0, low: -0.05, high: 0.05, a: 0.2, b: 0.2, unlabeled: [0, 0] },
  warnings: [],
  ...o,
});
const FINAL = { final: true, design: new Set<string>() };

describe("verdictOf (measurement.md B3, user decision 2026-12-01)", () => {
  test("the limits come from one constant, and the judge fp limits are those of the noise rule", () => {
    expect(VERDICT_RULE).toEqual({ gain: 0.04, cost: 1.4, judgeFp: { replay: NOISE_RULE.replay.judgeFp, full: NOISE_RULE.full.judgeFp } });
  });

  test("pass: at the final block, outside the design set, with every condition", () => {
    expect(verdictOf(est(), FINAL).state).toBe("pass");
  });

  test("fail-cost: the lower bound of c is above 1.4, before any other state", () => {
    const c = { ratio: { value: 1.6, low: 1.45, high: 1.8 }, cases: 2, skipped: 0 };
    expect(verdictOf(est({ cost: c }), FINAL)).toEqual({ state: "fail-cost", why: "The lower bound of c is above 1.4." });
    expect(verdictOf(est({ cost: c, d: null, j: null }), FINAL).state).toBe("fail-cost");
    expect(verdictOf(est({ cost: { ...c, ratio: { value: 1.6, low: 1.4, high: 1.8 } } }), FINAL).state).not.toBe("fail-cost");
  });

  test("fail-fp: the lower bound of j is above 0.07, or above 0.05 for a replay", () => {
    const j = (low: number) => ({ value: low + 0.02, low, high: low + 0.04, a: 0.1, b: 0.2, unlabeled: [0, 0] as [number, number] });
    expect(verdictOf(est({ j: j(0.08) }), FINAL).state).toBe("fail-fp");
    expect(verdictOf(est({ j: j(0.06) }), FINAL).state).not.toBe("fail-fp");
    expect(verdictOf(est({ j: j(0.06), cls: "replay" }), FINAL).state).toBe("fail-fp");
  });

  test("harm: the upper bound of d is below 0", () => {
    const d = { value: -0.05, low: -0.09, high: -0.01, mustFinds: 10, groups: 2, grounded: true };
    expect(verdictOf(est({ d }), FINAL).state).toBe("harm");
  });

  test("no-gain: the upper bound of d is below +4 points", () => {
    const d = { value: 0.01, low: -0.02, high: 0.03, mustFinds: 10, groups: 2, grounded: true };
    expect(verdictOf(est({ d }), FINAL).state).toBe("no-gain");
  });

  test("a zero-width range of d never gives no-gain (user decision 2026-12-04)", () => {
    const d = { value: 0, low: 0, high: 0, mustFinds: 10, groups: 2, grounded: true };
    const v = verdictOf(est({ d }), FINAL);
    expect(v.state).toBe("inconclusive");
    expect(v.why).toContain("the range of d has no spread");
    expect(verdictOf(est({ d: { ...d, high: 0.0001 } }), FINAL).state).toBe("no-gain");
  });

  test("inconclusive: the interval of d spans the rule, and the text names each open condition", () => {
    const d = { value: 0.03, low: -0.02, high: 0.08, mustFinds: 10, groups: 2, grounded: true };
    expect(verdictOf(est({ d }), FINAL)).toEqual({
      state: "inconclusive",
      why: "No pass: d is below +4 points; the lower bound of d is not above 0.",
    });
    const noCost = verdictOf(est({ cost: { ratio: null, cases: 0, skipped: 2 } }), FINAL);
    expect(noCost).toEqual({ state: "inconclusive", why: "No pass: c is not computable." });
  });

  test("a pass is refused on the design set and before the planned final block", () => {
    expect(verdictOf(est(), { final: true, design: new Set([ID(2), "other"]) })).toEqual({
      state: "inconclusive",
      why: "No pass: 1 compared case is in the design set.",
    });
    expect(verdictOf(est(), { final: false })).toEqual({ state: "inconclusive", why: "No pass: this is not the planned final block." });
  });

  test("not-measured: no paired must-find, or an arm without labels", () => {
    expect(verdictOf(est({ d: null }), FINAL).state).toBe("not-measured");
    const d = { value: 0.06, low: 0.01, high: 0.1, mustFinds: 10, groups: 2, grounded: false };
    expect(verdictOf(est({ d }), FINAL)).toEqual({ state: "not-measured", why: "An arm has no eval:label labels. Run eval:label on it." });
    expect(verdictOf(est({ j: null }), FINAL).state).toBe("not-measured");
  });
});

describe("estimate and reportText", () => {
  // Case 1: the control misses B1 and shows a judge fp; the variant shows B1. Case 2: both show B1. Case 3: control only.
  const cases = [kase(ID(1), { group: "g1" }), kase(ID(2), { group: "g2" }), kase(ID(3), { group: "g3" })];
  const control: Arm = {
    r: result(cases, [run(ID(1), 1, [item("noise")]), run(ID(2), 1, [item("hit")]), run(ID(3), 1, [item("hit")], { usage: usage(9) })]),
    g: G,
  };
  const variant: Arm = {
    r: result(cases.slice(0, 2), [run(ID(1), 1, [item("hit")], { usage: usage(2) }), run(ID(2), 1, [item("hit")], { usage: usage(2) })]),
    g: G,
  };

  test("arms: pairs by case ID, and d is pairedDelta of the paired cases", () => {
    const e = estimate(control, variant, "arms");
    expect(e.ids).toEqual([ID(1), ID(2)]);
    expect(e.arms).toEqual({ control: { repeats: 1, runs: 2 }, variant: { repeats: 1, runs: 2 } });
    const pd = pairedDelta(control.r, variant.r, G, G);
    expect(e.d).toMatchObject({ value: pd?.delta, low: pd?.low, high: pd?.high, mustFinds: 2, grounded: true });
    expect(e.d?.value).toBeCloseTo(0.5, 12);
    expect(e.cost.ratio?.value).toBeCloseTo(2, 12);
    // Two PR groups with deltas -1 and 0: the bootstrap means are -1, -0.5, and 0.
    expect(e.j).toMatchObject({ a: 0.5, b: 0, value: -0.5, low: -1, high: 0 });
    expect(e.warnings).toEqual([]);
  });

  test("the report gives the state, d, c, and j, and names no case, path, or finding text", () => {
    const e = estimate(control, variant, "arms");
    const text = reportText(e, verdictOf(e, FINAL));
    expect(text).toContain("Verdict: fail-cost. The lower bound of c is above 1.4.");
    expect(text).toContain("d (variant - control hit rate): +50.0 pts");
    expect(text).toContain("c (variant over control run cost): 2.00");
    expect(text).toContain("j (judge fp per run, variant - control): -0.500");
    for (const s of [ID(1), ID(2), ID(3), "quokka", "zebra", "secret", "noise"]) expect(text).not.toContain(s);
  });

  test("addon: the report gives the add-on rows and the whole-run c when no run records a pass-2 cost", () => {
    const e = estimate({ r: ADD_CONTROL, g: G }, { r: ADD_VARIANT, g: G }, "addon");
    const text = reportText(e, verdictOf(e, { final: false }));
    expect(text).toContain("Information: add-on must-finds per repeat: 1. By the shown-only rule");
    expect(text).toContain("Pass-2 find cost: not computable (5 of 5 variant runs record no whatElse or secondLook cost)");
    expect(text).toContain("c, estimator whole run (no pass-2 cost recorded), variant over control run cost: ");
    expect(text).not.toContain("Whole-run cost ratio");
    expect(text).toContain("variant 1.00; control (all items) 0.00");
    for (const s of ["quokka", "zebra", "secret"]) expect(text).not.toContain(s);
  });

  test("addon: a recorded pass-2 cost names the add-on estimator and keeps the whole-run ratio as information", () => {
    const cost = {
      ratio: { value: 1.15, low: 1.1, high: 1.2 },
      cases: 2,
      skipped: 0,
      addOn: { pass2: 0.05, missing: 0, runs: 4, check: 0.1, whole: { value: 1.6, low: 1.5, high: 1.7 }, estimator: "add-on" as const },
    };
    const text = reportText(est({ cls: "addon", cost }), { state: "inconclusive", why: "x" });
    expect(text).toContain(
      "c, estimator add-on (control + pass-2 find + check-phase delta, over control): 1.15, 90% interval 1.10 to 1.20",
    );
    expect(text).toContain("Pass-2 find cost: +5.0% of the control cost. Check-phase delta: +10.0% of the control cost.");
    expect(text).toContain("Whole-run cost ratio (information): 1.60, 90% interval 1.50 to 1.70");
  });

  test("refuses arms of other fixtures, and warns when the arms differ in more than their variants", () => {
    const moved = { r: result([kase(ID(1), { bugs: [bug("B1", 30)] })], [run(ID(1), 1, [])]) };
    expect(() => estimate(control, moved, "arms")).toThrow("different fixtures of 1 common case");
    const effort = { ...variant, r: { ...variant.r, requested: { model: "default", effort: "high" } } };
    expect(estimate(control, effort, "arms").warnings).toEqual(["The arms ran different --model or --effort values."]);
  });

  test("pooled files with two CLI versions give a warning, and the report names the versions of each arm", () => {
    const later = { ...control.r, cliVersion: "2.1.305", fingerprint: "fp-later" };
    const e = estimate(pool([control, { r: later, g: G }]), variant, "arms");
    expect(e.cli).toEqual({ control: ["2.1.300", "2.1.305"], variant: ["2.1.300"] });
    expect(e.warnings).toEqual(["The compared runs ran more than one CLI version."]);
    const text = reportText(e, verdictOf(e, FINAL));
    expect(text).toContain("Warning: The compared runs ran more than one CLI version.");
    expect(text).toContain("CLI versions: control 2.1.300, 2.1.305; variant 2.1.300.");
    expect(estimate(control, variant, "arms").cli).toEqual({ control: ["2.1.300"], variant: ["2.1.300"] });
  });

  test("truth origin (measurement.md B9): a must-find from a run with the compared variant leaves d, and one without origin counts", () => {
    // Case 1: B1 comes from a run with blind-spots and twice, and B2 from a run with stack. Case 2: B3 is a comment of a reviewer,
    // and B4 has no origin. The control shows B2. The variant shows B1, B2, and B3.
    const cs = [
      kase(ID(1), {
        group: "g1",
        bugs: [
          { ...bug("B1"), origin: ["blind-spots", "twice"] },
          { ...bug("B2", 20), origin: ["stack"] },
        ],
      }),
      kase(ID(2), { group: "g2", bugs: [{ ...bug("B3"), origin: "comment" }, bug("B4", 20)] }),
    ];
    const g = grounding({ b1: ["bug:B1"], b2: ["bug:B2"], b3: ["bug:B3"] });
    const a: Arm = { r: result(cs, [run(ID(1), 1, [item("b2")]), run(ID(2), 1, [])]), g };
    const runs = [run(ID(1), 1, [item("b1"), item("b2")]), run(ID(2), 1, [item("b3")])];
    const b: Arm = { r: result(cs, runs, { profile: { ...a.r.profile, variants: ["blind-spots"] } }), g };
    const e = estimate(a, b, "arms");
    // B1 is out on both arms: B2 gives 0, B3 gives +1, and B4 gives 0.
    expect(e.d?.mustFinds).toBe(3);
    expect(e.d?.value).toBeCloseTo(1 / 3, 12);
    expect(e.scope).toBe(
      "Truth origin: 1 must-finds come from review runs with blind-spots, so d leaves them out on both arms. 1 counted must-finds have no origin mark, so they count.",
    );
    expect(reportText(e, verdictOf(e, FINAL))).toContain("Truth origin: 1 must-finds come from review runs with blind-spots");
    // The same holds when only the control runs the variant.
    expect(estimate(b, a, "arms").d?.mustFinds).toBe(3);
    // Arms with the same variants compare on all four must-finds, and the report has no origin line.
    const same = estimate(a, { ...b, r: { ...b.r, profile: a.r.profile } }, "arms");
    expect(same.d?.mustFinds).toBe(4);
    expect(same.d?.value).toBeCloseTo(0.5, 12);
    expect(same.scope).toBeUndefined();
    // The add-on estimator reads the same copies. Case 1 holds the only must-find that the add-on gets credit for.
    const marked = ADD_CASES.map((c, n) => (n ? c : { ...c, bugs: [{ ...bug("B1"), origin: ["what-else"] }] }));
    const add = estimate(
      { r: { ...ADD_CONTROL, cases: marked }, g: G },
      { r: { ...ADD_VARIANT, cases: marked, profile: { ...ADD_VARIANT.profile, variants: ["what-else"] } }, g: G },
      "addon",
    );
    expect(add.addOn).toMatchObject({ mustFinds: 4, credited: [0], value: 0 });
    // A set without any origin mark predates the field: no line, and every must-find counts.
    expect(estimate(control, { ...variant, r: { ...variant.r, profile: b.r.profile } }, "arms")).toMatchObject({ d: { mustFinds: 2 } });
    expect(estimate(control, { ...variant, r: { ...variant.r, profile: b.r.profile } }, "arms").scope).toBeUndefined();
  });

  test("the report gives V = M x SE squared from the 90% interval of d (grow-set.md 3.1)", () => {
    // grow-set.md 3.1: M 60 with a half-width of 5.55 points gives V 0.068.
    const d = { value: 0.06, low: 0.06 - 0.0555, high: 0.06 + 0.0555, mustFinds: 60, groups: 18, grounded: true };
    const text = reportText(est({ d }), { state: "inconclusive", why: "x" });
    expect(text).toContain("Information: V = M × SE² = 0.068 (M 60, SE 3.37 pts from the 90% interval; docs/eval/grow-set.md 3.1).");
    expect(reportText(est({ d: null }), { state: "not-measured", why: "x" })).not.toContain("V = M");
    expect(text).not.toContain("CLI versions");
  });
});

describe("eval:compare --cases-from and the base revision (measurement.md Invariants)", () => {
  const p = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];
  const stored = (o: Partial<typeof p>) => {
    const q = { ...p, ...o };
    return { ...q, revision: profileRevision(q) };
  };
  const two = [kase(ID(1)), kase(ID(2))];

  test("onlyCases keeps the cases of the list, and a cut pairs by case truth instead of the fingerprint", () => {
    const full = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const sub = result([kase(ID(1))], [run(ID(1), 1, [])], { fingerprint: "fp-subset" });
    const cut = onlyCases(full, new Set([ID(1)]));
    expect(cut.cases.map((c) => c.id)).toEqual([ID(1)]);
    expect(cut.runs.map((x) => x.case)).toEqual([ID(1)]);
    expect(cut.fingerprint).toBe("fp-full");
    expect(refusal(cut, sub)).toContain("different case sets");
    expect(refusal(cut, sub, true)).toBeNull();
    const moved = { ...sub, cases: [kase(ID(1), { head: "h2" })] };
    expect(refusal(cut, moved, true)).toBe("A and B ran different fixtures of 1 common case. Run both on one build of the local set.");
  });

  test("a variant of the same base profile gives no profile warning; another base still warns", () => {
    const base = result(two, [run(ID(1), 1, [])], { profile: stored({ variants: [] }) });
    const what = result(two, [run(ID(1), 1, [])], { profile: stored({ variants: ["what-else"] }) });
    expect(what.profile.revision).not.toBe(base.profile.revision);
    expect(baseRevision(base, what)).toBe(base.profile.revision);
    expect(compareText(base, what)).not.toContain("used different profiles");
    const other = result(two, [run(ID(1), 1, [])], { profile: stored({ variants: ["what-else"], note: "another base" }) });
    expect(compareText(base, other)).toContain("A and B used different profiles");
    expect(abBaseRevision).toBe(baseRevision);
  });

  test("a stored profile that does not give back its revision keeps it", () => {
    const base = result(two, [], { profile: stored({ variants: [] }) });
    const odd = result(two, [], { profile: { ...stored({ variants: ["what-else"] }), revision: "abcdef0123" } });
    expect(baseRevision(base, odd)).toBe("abcdef0123");
    expect(baseRevision(base, result(two, []))).toBe("0123456789");
  });
});

describe("verdict.ts CLI", () => {
  const files = (() => {
    const dir = join(TMP, "results");
    mkdirSync(dir, { recursive: true });
    const write = (name: string, r: EvalResult) => {
      const f = join(dir, name);
      writeFileSync(f, JSON.stringify(r));
      return f;
    };
    const cases = [kase(ID(1)), kase(ID(2))];
    return {
      control: write("control.json", result(cases, [run(ID(1), 1, [item("hit")]), run(ID(2), 1, [item("hit")])])),
      v1: write("v1.json", result([kase(ID(1))], [run(ID(1), 1, [item("hit")])], { fingerprint: "fp-subset" })),
      v2: write("v2.json", result([kase(ID(1))], [run(ID(1), 1, [item("hit")])], { fingerprint: "fp-subset" })),
    };
  })();
  const cli = (args: string[]) => {
    const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/eval/verdict.ts"), ...args], {
      cwd: ROOT,
      env: { ...process.env, REVIEW_LOOP_EVAL_LOCAL: join(TMP, "no-local") },
    });
    return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
  };

  test("pools the variant files, cuts the cases, and prints the report without a case ID or path", () => {
    const r = cli([
      "--control",
      files.control,
      "--variant",
      `${files.v1},${files.v2}`,
      "--class",
      "arms",
      "--cases-from",
      files.v1,
      "--design",
      files.v1,
    ]);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Verdict: not-measured. An arm has no eval:label labels.");
    expect(r.stdout).toContain("Control: 1 repeat, 1 run. Variant: 2 repeats, 2 runs. Paired: 1 case in 1 PR group.");
    for (const s of ["quokka", TMP, "results", "zebra"]) expect(r.stdout).not.toContain(s);
  });

  test("without --class, the class comes from the variants of the files (MS4)", () => {
    const r = cli(["--control", files.control, "--variant", files.v1]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("\nClass arms. Control:");
  });

  test("a missing flag or an unknown class prints the usage and exits 2", () => {
    expect(cli(["--control", files.control]).code).toBe(2);
    const r = cli(["--control", files.control, "--variant", files.v1, "--class", "other"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Usage: bun scripts/eval/verdict.ts");
  });
});
