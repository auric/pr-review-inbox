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
import { advisorOf, baseRevision, compareText, onlyCases, refusal } from "../../scripts/eval/compare";
import {
  type CaseRun,
  type EvalCaseInfo,
  type EvalItem,
  type EvalResult,
  type Grounding,
  NOISE_RULE,
  noiseRule,
  pairedDelta,
} from "../../scripts/eval/score";
import {
  type Arm,
  addOnDelta,
  biased,
  cliVersions,
  costRatio,
  designIds,
  type Estimates,
  estimate,
  judge,
  MIN_GROUPS,
  pool,
  profileChanges,
  reportText,
  type State,
  sliceIds,
  storedVerdict,
  VERDICT_RULE,
  verdictOf,
} from "../../scripts/eval/verdict";
import { profileRevision, SHIPPED_PROFILES } from "../../src/server/review/catalog";
import { VARIANTS } from "../../src/shared/dto";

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
// judge.ts: a usage limit in the check phase ends the run incomplete, with verify.failed.kind usage_limit.
const LIMITED: Partial<CaseRun> = {
  status: "incomplete",
  verify: {
    candidates: 1,
    confirmed: 0,
    refuted: 0,
    unsure: 0,
    questions: 0,
    duplicates: 0,
    unchecked: 1,
    failed: { kind: "usage_limit", text: null },
  },
};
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
    const other2 = result([kase(ID(1))], [run(ID(1), 1, [item("x")], { model: "claude-other" })]);
    expect(() => pool([{ r: one }, { r: other2 }])).toThrow("ran different models or --effort values");
    expect(() => pool([{ r: one }, { r: { ...one, requested: { model: "default", effort: "high" } } }])).toThrow("--effort");
    expect(() => pool([])).toThrow("at least one result file");
  });

  test("pools by the model that ran: default that resolved to a model pools with that model, and two defaults that ran apart do not", () => {
    const ran = (model: string | null, requested: string) =>
      result([kase(ID(1))], [run(ID(1), 1, [item("x")], { model })], { requested: { model: requested, effort: "medium" } });
    expect(pool([{ r: ran("claude-opus-5-5", "default") }, { r: ran("claude-opus-5-5", "claude-opus-5-5") }]).r.runs).toHaveLength(2);
    expect(() => pool([{ r: ran("claude-opus-5-5", "default") }, { r: ran("claude-opus-5-6", "default") }])).toThrow("different models");
    // A file whose runs record no model compares its --model value.
    const blind = (requested: string) => ran(null, requested);
    expect(() => pool([{ r: blind("default") }, { r: blind("opus") }])).toThrow("different models");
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

  test("the lower bound leaves 0 only with credits in 3 of MIN_GROUPS PR groups", () => {
    const cases = Array.from({ length: MIN_GROUPS }, (_, n) => kase(ID(n + 1), { group: `g${n}` }));
    const control = result(
      cases,
      cases.map((c) => run(c.id, 1, [item("hit")])),
    );
    // The first k cases credit B1 by a pass-2 item. The others show it by a pass-1 item.
    const credited = (k: number) =>
      addOnDelta(
        { r: control, g: G },
        {
          r: result(
            cases,
            cases.map((c, n) => run(c.id, 1, [item(n < k ? "p2" : "p1", { pass: n < k ? 2 : 1 })])),
          ),
          g: G,
        },
      );
    expect([1, 2, 3].map((k) => credited(k)?.low)).toEqual([0, 0, expect.any(Number)]);
    expect(credited(3)?.low).toBeGreaterThan(0);
    expect(credited(3)?.groups).toBe(MIN_GROUPS);
  });

  test("a failed or usage-limit run is no run without a credit", () => {
    const failed = { ...ADD_VARIANT, runs: [...ADD_VARIANT.runs, run(ID(1), 2, [], { status: "failed", errorKind: "usage_limit" })] };
    expect(addOnDelta({ r: ADD_CONTROL, g: G }, { r: failed, g: G })).toMatchObject({ value: 1 / 5, credited: [1], pass2: { of: 5 } });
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

  test("add-on: one run without the pass-2 cost beside runs with it gives no c and no whole-run fallback (A11)", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const b = result(two, [
      run(ID(1), 1, [], { usage: usage(1.5), whatElse: { found: 1 } }),
      run(ID(2), 1, [], { usage: usage(2), secondLook: { found: 1, costUsd: 0.2 } }),
    ]);
    const c = costRatio(a, b, true);
    expect(c.addOn).toMatchObject({ pass2: null, missing: 1, runs: 2, check: 0, estimator: "add-on" });
    expect(c.ratio).toBeNull();
    expect(c.addOn?.whole?.value).toBeCloseTo(Math.sqrt(1.5 * 2), 12);
    // An arm that records no pass-2 cost in any run (twice, twice-small, older files) keeps the whole-run ratio (B1, 2026-12-02).
    const older = result(two, [run(ID(1), 1, [item("p2", { pass: 2 })]), run(ID(2), 1, [])]);
    expect(costRatio(a, older, true).addOn).toMatchObject({ pass2: null, missing: 2, estimator: "whole" });
    expect(costRatio(a, older, true).ratio?.value).toBeCloseTo(1, 12);
    const small = result(two, [run(ID(1), 1, [], { twiceSmall: { lines: 9, max: 9, ran: false } }), run(ID(2), 1, [])]);
    expect(costRatio(a, small, true).addOn).toMatchObject({ missing: 1, estimator: "whole" });
  });

  test("a failed, usage-limit, or error run leaves the cost: no cost 0, and no flip to the whole-run ratio (A1)", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const ok = [
      run(ID(1), 1, [], { usage: usage(1.2), phases: phases(0.7, 0.5), whatElse: { found: 0, costUsd: 0.1 } }),
      run(ID(2), 1, [], { usage: usage(1.2), phases: phases(0.7, 0.5), whatElse: { found: 0, costUsd: 0.1 } }),
    ];
    const clean = costRatio(a, result(two, ok), true);
    expect(clean.addOn?.estimator).toBe("add-on");
    const bad = [
      // An error run: no phases, cost 0, no pass-2 cost.
      run(ID(1), 2, [], { status: "error", usage: usage(0), phases: [] }),
      run(ID(2), 2, [], { status: "failed", errorKind: "usage_limit", usage: usage(0) }),
      run(ID(2), 3, [], { ...LIMITED, usage: usage(0.4) }),
    ];
    expect(costRatio(a, result(two, [...ok, ...bad]), true)).toEqual(clean);
    expect(costRatio(a, result(two, [...ok, ...bad]))).toEqual(costRatio(a, result(two, ok)));
    // A case whose only run failed has no cost on that arm.
    expect(costRatio(a, result(two, [ok[0] as CaseRun, run(ID(2), 1, [], { status: "failed", usage: usage(0) })]))).toMatchObject({
      cases: 1,
      skipped: 0,
    });
  });

  test("add-on: the test pass cost; a pass under the line limit cost nothing, and a run without its cost gives no c", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const ran = run(ID(1), 1, [], {
      usage: usage(1.6),
      phases: phases(1.1, 0.5),
      testPass: { lines: 300, min: 200, found: 1, costUsd: 0.1 },
    });
    const small = run(ID(2), 1, [], { usage: usage(1.1), phases: phases(0.6, 0.5), testPass: { lines: 9, min: 200 } });
    const c = costRatio(a, result(two, [ran, small]), true);
    expect(c.ratio?.value).toBeCloseTo(Math.sqrt(1.2 * 1.1), 12);
    expect(c.addOn).toMatchObject({ missing: 0, estimator: "add-on" });
    expect(c.addOn?.usd?.pass2).toBeCloseTo(0.05, 12);
    expect(c.addOn?.usd?.check).toBeCloseTo(0.1, 12);
    expect(c.addOn?.usd?.control).toBe(1);
    const lost = run(ID(2), 1, [], { testPass: { lines: 300, min: 200, found: 0, failed: "process" } });
    expect(costRatio(a, result(two, [ran, lost]), true)).toMatchObject({ ratio: null, addOn: { missing: 1, estimator: "add-on" } });
  });

  test("add-on: a check phase without usage gives no c, and no whole-run fallback", () => {
    const a = result(two, [run(ID(1), 1, []), run(ID(2), 1, [])]);
    const blind = phases(0.7, 0.5)?.map((p) => (p.name === "check" ? { ...p, usage: null } : p));
    const b = result(two, [
      run(ID(1), 1, [], { usage: usage(1.2), phases: blind, whatElse: { found: 0, costUsd: 0.1 } }),
      run(ID(2), 1, [], { usage: usage(1.2), whatElse: { found: 0, costUsd: 0.1 } }),
    ]);
    const c = costRatio(a, b, true);
    expect(c.addOn).toMatchObject({ check: null, missing: 0, estimator: "add-on" });
    expect(c.ratio).toBeNull();
  });
});

// Hand-built estimates for the state rule. ids: the paired cases.
const est = (o: Partial<Estimates> = {}): Estimates => ({
  cls: "arms",
  ids: [ID(1), ID(2)],
  groups: MIN_GROUPS,
  arms: { control: { repeats: 2, runs: 4 }, variant: { repeats: 2, runs: 4 } },
  d: { value: 0.06, low: 0.01, high: 0.1, mustFinds: 10, groups: MIN_GROUPS, grounded: true },
  addOn: null,
  cost: { ratio: { value: 1.2, low: 1.1, high: 1.3 }, cases: 2, skipped: 0 },
  j: { value: 0, low: -0.05, high: 0.05, a: 0.2, b: 0.2, unlabeled: [0, 0] },
  warnings: [],
  ...o,
});
const FINAL = { final: true, design: new Set<string>() };

describe("verdictOf (measurement.md B3, user decision 2026-12-01)", () => {
  test("the limits come from one constant, and the judge fp limits are those of the noise rule", () => {
    expect(VERDICT_RULE).toEqual({
      gain: 0.03,
      margin: 0.04,
      cost: 1.4,
      judgeFp: { replay: NOISE_RULE.replay.judgeFp, full: NOISE_RULE.full.judgeFp },
    });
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
    const d = { value: -0.05, low: -0.09, high: -0.01, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    expect(verdictOf(est({ d }), FINAL).state).toBe("harm");
  });

  test("no-gain: the upper bound of d is below the gain floor of +3 points", () => {
    const d = { value: 0.01, low: -0.02, high: 0.0299, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    expect(verdictOf(est({ d }), FINAL).state).toBe("no-gain");
    expect(verdictOf(est({ d: { ...d, high: 0.03 } }), FINAL).state).toBe("inconclusive");
  });

  test("a zero-width range of d never gives no-gain (user decision 2026-12-04)", () => {
    const d = { value: 0, low: 0, high: 0, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    const v = verdictOf(est({ d }), FINAL);
    expect(v.state).toBe("inconclusive");
    expect(v.why).toContain("the range of d has no spread");
    expect(verdictOf(est({ d: { ...d, high: 0.0001 } }), FINAL).state).toBe("no-gain");
  });

  test("inconclusive: the interval of d spans the rule, and the text names each open condition", () => {
    const d = { value: 0.0299, low: -0.02, high: 0.08, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    expect(verdictOf(est({ d }), FINAL)).toEqual({
      state: "inconclusive",
      why: "No pass: d is below +3 points; the lower bound of d is not above 0.",
    });
    const noCost = verdictOf(est({ cost: { ratio: null, cases: 0, skipped: 2 } }), FINAL);
    expect(noCost).toEqual({ state: "inconclusive", why: "No pass: c is not computable." });
  });

  test("a pass is refused on the design set and before the planned final block", () => {
    expect(verdictOf(est(), { final: true, design: new Set([ID(2), "other"]) })).toEqual({
      state: "inconclusive",
      why: "No pass: 1 compared case is in the design set.",
    });
    expect(verdictOf(est(), { final: false, design: new Set() })).toEqual({
      state: "inconclusive",
      why: "No pass: this is not the planned final block.",
    });
  });

  test("the design rule is always on: no pass without a design set or a written waiver, and the report prints the waiver", () => {
    expect(verdictOf(est(), { final: true })).toEqual({
      state: "inconclusive",
      why: "No pass: no design set (--design) and no waiver (--no-design-waiver).",
    });
    expect(verdictOf(est(), { final: true, waiver: "  " }).state).toBe("inconclusive");
    const waived = verdictOf(est(), { final: true, waiver: "a model swap on the dev cases" });
    expect(waived).toEqual({
      state: "pass",
      why: "All pass conditions hold at the planned final block. The design rule is waived: a model swap on the dev cases.",
    });
    expect(reportText(est(), waived)).toContain("The design rule is waived: a model swap on the dev cases.");
    // A design set makes the waiver moot.
    expect(verdictOf(est(), { ...FINAL, waiver: "x" }).why).toBe("All pass conditions hold at the planned final block.");
  });

  test("C0.2: each decisive state needs MIN_GROUPS PR groups in the bootstrap of d; the text gives the count", () => {
    const few = { groups: MIN_GROUPS - 1 };
    const d = (value: number, low: number, high: number) => ({ value, low, high, mustFinds: 10, ...few, grounded: true });
    const j = { value: 0.1, low: 0.08, high: 0.12, a: 0.1, b: 0.2, unlabeled: [0, 0] as [number, number] };
    const cost = { ratio: { value: 1.6, low: 1.45, high: 1.8 }, cases: 2, skipped: 0 };
    const cases: [Partial<Estimates>, string][] = [
      [{ d: d(0.06, 0.01, 0.1) }, "No pass: the bootstrap has 16 PR groups, fewer than 17."],
      [{ d: d(-0.05, -0.09, -0.01) }, "The upper bound of d is below 0. No decisive state: the bootstrap has 16 PR groups, fewer than 17."],
      [
        { d: d(0.01, -0.02, 0.029) },
        "The upper bound of d is below +3 points. No decisive state: the bootstrap has 16 PR groups, fewer than 17.",
      ],
      [
        { d: d(0.06, 0.01, 0.1), j },
        "The lower bound of j is above +0.07. No decisive state: the bootstrap has 16 PR groups, fewer than 17.",
      ],
      [
        { d: d(0.06, 0.01, 0.1), cost },
        "The lower bound of c is above 1.4. No decisive state: the bootstrap has 16 PR groups, fewer than 17.",
      ],
    ];
    for (const [o, why] of cases) expect(verdictOf(est(o), FINAL)).toEqual({ state: "inconclusive", why });
    // One PR group gives a zero-width range: neither harm nor pass.
    const flat = { value: -0.05, low: -0.05, high: -0.05, mustFinds: 3, groups: 1, grounded: true };
    expect(verdictOf(est({ d: flat }), FINAL).state).toBe("inconclusive");
    expect(verdictOf(est({ d: { ...flat, value: 0.1, low: 0.1, high: 0.1 } }), FINAL).state).toBe("inconclusive");
    // Without d, the paired groups count.
    expect(verdictOf(est({ d: null, j: null, cost, groups: 3 }), FINAL).state).toBe("inconclusive");
  });

  test("C0: a dropped case or an unlabelled shown item blocks each decisive state; a warning blocks a pass only", () => {
    const harm = { d: { value: -0.05, low: -0.09, high: -0.01, mustFinds: 10, groups: MIN_GROUPS, grounded: true } };
    const j = { value: 0, low: -0.05, high: 0.05, a: 0.2, b: 0.2, unlabeled: [2, 1] as [number, number] };
    expect(verdictOf(est({ ...harm, dropped: 1 }), FINAL)).toEqual({
      state: "inconclusive",
      why: "The upper bound of d is below 0. No decisive state: 1 paired case with a failed or usage-limit run left out.",
    });
    expect(verdictOf(est({ ...harm, j }), FINAL).why).toContain("No decisive state: 3 shown items without a judge label.");
    expect(verdictOf(est({ j }), FINAL)).toEqual({ state: "inconclusive", why: "No pass: 3 shown items without a judge label." });
    expect(verdictOf(est({ dropped: 2 }), FINAL).why).toBe("No pass: 2 paired cases with a failed or usage-limit run left out.");
    // A2: a pass with a warning is impossible. A model swap stays a warning until the declared swap rule exists (C2).
    for (const w of ["The compared runs ran more than one CLI version.", "The arms ran different models or --effort values."]) {
      expect(verdictOf(est({ warnings: [w] }), FINAL)).toEqual({ state: "inconclusive", why: "No pass: the report has 1 warning." });
      expect(verdictOf(est({ ...harm, warnings: [w] }), FINAL).state).toBe("harm");
    }
  });

  test("the flat guard covers no-gain only: at MIN_GROUPS a zero-width d still gives harm, pass, fail-cost, and fail-fp", () => {
    const flat = (x: number) => ({ value: x, low: x, high: x, mustFinds: 10, groups: MIN_GROUPS, grounded: true });
    expect(verdictOf(est({ d: flat(-0.05) }), FINAL).state).toBe("harm");
    expect(verdictOf(est({ d: flat(0.06) }), FINAL).state).toBe("pass");
    expect(verdictOf(est({ d: flat(0.02) }), FINAL).state).toBe("inconclusive");
    const cost = { ratio: { value: 1.6, low: 1.45, high: 1.8 }, cases: 2, skipped: 0 };
    expect(verdictOf(est({ d: flat(0.02), cost }), FINAL).state).toBe("fail-cost");
    const j = { value: 0.1, low: 0.08, high: 0.12, a: 0.1, b: 0.2, unlabeled: [0, 0] as [number, number] };
    expect(verdictOf(est({ d: flat(0.02), j }), FINAL).state).toBe("fail-fp");
  });

  test("a2: harm of an add-on arm reads the whole-run d, because the add-on d counts credits only", () => {
    const credits = { value: 0.02, low: 0, high: 0.05, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    const whole = { value: -0.08, low: -0.15, high: -0.01, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    const addOn = { ...credits, credited: [1], shownOnly: [1], shown: { variant: 1, control: 1 }, pass1: 0 };
    const e = est({
      cls: "addon",
      d: credits,
      addOn: { ...addOn, loss: { variant: 0, control: 0 }, perRepeat: 10, pass2: { runs: 1, of: 2 } },
      whole,
    });
    expect(verdictOf(e, FINAL)).toEqual({ state: "harm", why: "The upper bound of the whole-run d is below 0." });
    expect(verdictOf({ ...e, whole: { ...whole, high: 0.01 } }, FINAL).state).not.toBe("harm");
    expect(reportText(e, verdictOf(e, FINAL))).toContain(
      "Whole-run d (variant - control hit rate; harm reads it): -8.0 pts, 90% interval -15.0 to -1.0 pts",
    );
  });

  test("a NaN c is not computable and never passes", () => {
    const v = verdictOf(est({ cost: { ratio: { value: Number.NaN, low: Number.NaN, high: Number.NaN }, cases: 2, skipped: 0 } }), FINAL);
    expect(v).toEqual({ state: "inconclusive", why: "No pass: c is not computable." });
  });

  test("not-measured: no paired must-find, or an arm without labels", () => {
    expect(verdictOf(est({ d: null }), FINAL).state).toBe("not-measured");
    const d = { value: 0.06, low: 0.01, high: 0.1, mustFinds: 10, groups: MIN_GROUPS, grounded: false };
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
    expect(text).toContain(
      "Verdict: inconclusive. The lower bound of c is above 1.4. No decisive state: the bootstrap has 2 PR groups, fewer than 17.",
    );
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

  test("refuses arms of other fixtures or base prompt versions, and warns when the arms differ in more than their variants", () => {
    const moved = { r: result([kase(ID(1), { bugs: [bug("B1", 30)] })], [run(ID(1), 1, [])]) };
    expect(() => estimate(control, moved, "arms")).toThrow("different fixtures of 1 common case");
    // A2: the variants change the prompt version by design, so only the base version must match.
    const later = { ...variant, r: { ...variant.r, promptVersion: "2.10+what-else" } };
    expect(() => estimate(control, later, "arms")).toThrow("Refused: the arms ran prompt versions 2.9 and 2.10.");
    expect(estimate(control, { ...variant, r: { ...variant.r, promptVersion: "2.9+what-else" } }, "arms").warnings).toEqual([]);
    // A model or effort swap stays a warning, and a warning blocks a pass.
    const effort = { ...variant, r: { ...variant.r, requested: { model: "default", effort: "high" } } };
    expect(estimate(control, effort, "arms").warnings).toEqual(["The arms ran different models or --effort values."]);
    const swapped = { ...variant, r: { ...variant.r, runs: variant.r.runs.map((x) => ({ ...x, model: "claude-other" })) } };
    expect(estimate(control, swapped, "arms").warnings).toEqual(["The arms ran different models or --effort values."]);
    // A4: default that ran the same model as an explicit --model gives no warning.
    const asked = { ...variant, r: { ...variant.r, requested: { model: "claude-test", effort: "medium" } } };
    expect(estimate(control, asked, "arms").warnings).toEqual([]);
  });

  test("C0.3: a paired case with a failed or usage-limit run on either arm leaves d, c, and j on both arms, and the report counts it", () => {
    // Case 2 gets a usage-limit run on the variant, and case 1 a failed run on the control.
    const limited = { ...variant, r: { ...variant.r, runs: [...variant.r.runs, run(ID(2), 2, [], { ...LIMITED, usage: usage(0.1) })] } };
    const failed = { ...control, r: { ...control.r, runs: [...control.r.runs, run(ID(1), 2, [], { status: "failed", usage: usage(0) })] } };
    const e = estimate(failed, limited, "arms");
    expect(e.ids).toEqual([]);
    expect(e).toMatchObject({ dropped: 2, d: null, j: null, cost: { ratio: null, cases: 0 } });
    const one = estimate(control, limited, "arms");
    expect(one).toMatchObject({ ids: [ID(1)], dropped: 1, groups: 1 });
    expect(one.d).toMatchObject({ value: 1, mustFinds: 1 });
    expect(one.j).toMatchObject({ value: -1, a: 1, b: 0 });
    expect(one.cost.ratio?.value).toBeCloseTo(2, 12);
    const text = reportText(one, verdictOf(one, FINAL));
    expect(text).toContain("Left out: 1 paired case with a failed or usage-limit run on an arm. No estimate reads them.");
    expect(text).toContain("1 paired case with a failed or usage-limit run left out");
    expect(estimate(control, variant, "arms").dropped).toBe(0);
  });

  test("A9: a variant that replayed the finder is class replay with the replay j limit, and a live verify-only arm is arms", () => {
    const replayed = { ...variant, r: { ...variant.r, requested: { model: "default", effort: "medium", replayOf: "control.json" } } };
    expect(estimate(control, replayed, "arms").cls).toBe("replay");
    expect(estimate(control, variant, "replay").cls).toBe("arms");
    expect(estimate(control, replayed, "replay").cls).toBe("replay");
    const j = { value: 0.08, low: 0.06, high: 0.1, a: 0.1, b: 0.2, unlabeled: [0, 0] as [number, number] };
    expect(verdictOf(est({ cls: estimate(control, replayed, "arms").cls, j }), FINAL).state).toBe("fail-fp");
  });

  test("addon: the whole-run d of pairedDelta stands beside the add-on d", () => {
    const e = estimate({ r: ADD_CONTROL, g: G }, { r: ADD_VARIANT, g: G }, "addon");
    const pd = pairedDelta(ADD_CONTROL, ADD_VARIANT, G, G);
    expect(e.whole).toMatchObject({ value: pd?.delta, low: pd?.low, high: pd?.high, mustFinds: 5, groups: 5 });
    expect(e.d).toMatchObject({ value: 1 / 5 });
    expect(reportText(e, verdictOf(e, FINAL))).toContain("Whole-run d (variant - control hit rate; harm reads it): -20.0 pts");
    expect(estimate(control, variant, "arms").whole).toBeUndefined();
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

  test("truth origin matches exact variant names today: a must-find from a twice run counts for what-else (A15)", () => {
    const cs = [kase(ID(1), { group: "g1", bugs: [{ ...bug("B1"), origin: ["twice"] }] })];
    const g = grounding({ b1: ["bug:B1"] });
    const a: Arm = { r: result(cs, [run(ID(1), 1, [])]), g };
    const b: Arm = { r: result(cs, [run(ID(1), 1, [item("b1")])], { profile: { ...a.r.profile, variants: ["what-else"] } }), g };
    const e = estimate(a, b, "arms");
    expect(e.d).toMatchObject({ mustFinds: 1, value: 1 });
    expect(e.scope).toContain("Truth origin: 0 must-finds come from review runs with what-else");
  });

  test("a mined bug (origin fix) counts for every arm, and it is no must-find without an origin mark", () => {
    const cs = [kase(ID(1), { group: "g1", bugs: [{ ...bug("B1"), source: "mined", origin: "fix" }] })];
    const g = grounding({ b1: ["bug:B1"] });
    const a: Arm = { r: result(cs, [run(ID(1), 1, [])]), g };
    for (const v of VARIANTS) {
      expect(biased(cs[0]?.bugs[0] as EvalBug, [v])).toBe(false);
      const b: Arm = { r: result(cs, [run(ID(1), 1, [item("b1")])], { profile: { ...a.r.profile, variants: [v] } }), g };
      const e = estimate(a, b, "arms");
      expect(e.d).toMatchObject({ mustFinds: 1, value: 1 });
      expect(e.scope).toContain(`Truth origin: 0 must-finds come from review runs with ${v}`);
      expect(e.scope).toContain("0 counted must-finds have no origin mark");
    }
  });

  test("a case of split dev makes its PR group a design group (mined.ts)", () => {
    const cases = [
      { id: "m1", group: "g1", split: "dev" as const },
      { id: "m2", group: "g1" },
      { id: "m3", group: "g2" },
    ];
    expect([...designIds([], cases)]).toEqual(["m1", "m2"]);
    expect([...designIds([{ id: "x", group: "g2" }], cases)]).toEqual(["m1", "m2", "m3"]);
  });

  test("labels from two folders: each pooled file reads its own label for the same finding (A3)", () => {
    const one = result([kase(ID(1))], [run(ID(1), 1, [item("x")])]);
    const two = result([kase(ID(1))], [run(ID(1), 1, [item("x")])], { fingerprint: "fp-subset" });
    const arm = pool([
      { r: one, g: grounding({ x: ["bug:B1"] }) },
      { r: two, g: grounding({ x: [] }) },
    ]);
    const base: Arm = { r: result([kase(ID(1))], [run(ID(1), 1, [item("x")])]), g: grounding({ x: [] }) };
    expect(estimate(base, arm, "arms").d).toMatchObject({ value: 0.5, mustFinds: 1 });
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

// test-pass.md section 5. Each case has one bug in a source file (B1) and one in a test file (T1), in its own PR group. The control shows
// B1 in each case and T1 in case 1.
describe("the rules of the test pass (test-pass.md section 5)", () => {
  const TEST = "zebra/g.test.ts";
  const cases = [1, 2, 3, 4, 5].map((n) => kase(ID(n), { bugs: [bug("B1"), { ...bug("T1"), path: TEST }] }));
  const g = grounding({ hit: ["bug:B1"], t1: ["bug:T1"], own: [], bad: [], open: [] }, ["bad"]);
  const labels: Grounding = { ...g, judge: (c, i) => (i.title === "open" ? undefined : g.judge(c, i)) };
  const at = (title: string, pass: number, o: Partial<EvalItem> = {}) => item(title, { path: TEST, pass, ...o });
  const a = result(
    cases,
    cases.map((c, n) => run(c.id, 1, [item("hit", { pass: 1 }), ...(n === 0 ? [at("t1", 1)] : [])], { usage: usage(4) })),
  );
  // extra: the items beyond the replayed ones, by case. cost: the test pass cost of each case.
  const variant = (extra: EvalItem[][], cost = 1, o: Partial<EvalResult> = {}) =>
    result(
      cases,
      cases.map((c, n) =>
        run(c.id, 1, [item("hit", { pass: 1 }), ...(n === 0 ? [at("t1", 1)] : []), ...(extra[n] ?? [])], {
          usage: usage(4 + cost),
          phases: phases(0.6 + cost, 0.4),
          testPass: { lines: 300, min: 200, found: extra[n]?.length ?? 0, costUsd: cost },
        }),
      ),
      {
        profile: { id: "general", name: "General", revision: "0123456789", variants: ["test-pass"] },
        promptVersion: "2.9+test-pass",
        ...o,
      },
    );
  const text = (b: EvalResult, bg: Grounding | null = labels) => {
    const e = estimate({ r: a, g }, { r: b, g: bg ?? undefined }, "addon");
    return { e, out: reportText(e, verdictOf(e, { final: false })) };
  };
  const NEW = [[], [at("t1", 2)], [at("t1", 2)], [at("t1", 2)]];

  test("counts only the test bugs that the control misses and that no first-pass finding raised", () => {
    const { e, out } = text(variant(NEW));
    expect(e.testPass).toEqual({
      runs: 5,
      ran: 5,
      failed: 0,
      grounded: true,
      bugs: 5,
      found: 1,
      fresh: 3,
      groups: 3,
      wrong: 0,
      other: 0,
      unlabeled: 0,
    });
    expect(out).toContain("Test bugs: 5. The control shows 1 and misses 4. New from the test pass: 3 in 3 PR groups.");
    expect(out).toContain("Added cost per change: $1.00 (test pass $1.00, check $0.00), +25.0% of the control ($4.00).");
    expect(out).toContain("First look: go on.");
    expect(out).toContain("Fair test, stop rules: none holds.");
    expect(out).toContain("Fair test, limits beside the verdict pass: all hold.");
    for (const c of cases) expect(out).not.toContain(c.id);
    expect(out).not.toContain(TEST);
    // Not new: a bug that the control shows, a hidden first-pass finding of the bug, and a hidden finding of the test pass.
    const raised = [[at("t1", 2)], [at("t1", 1, hidden), at("t1", 2)], [at("t1", 2, hidden)], [at("t1", 2)]];
    expect(text(variant(raised)).e.testPass).toMatchObject({ fresh: 1, groups: 1 });
  });

  test("the first look stops at 2 new bugs, 2 wrong findings in tests, or more than $1.18 per change", () => {
    expect(text(variant(NEW.slice(0, 3))).out).toContain("First look: stop: fewer than 3 new test bugs.");
    const bad = (n: number, path = TEST) => [[...Array.from({ length: n }, () => at("bad", 2, { path }))], ...NEW.slice(1)];
    expect(text(variant(bad(1))).out).toContain("First look: go on.");
    expect(text(variant(bad(2))).out).toContain("First look: stop: more than 1 wrong finding in test files.");
    // A wrong finding outside the tests, and one of the first pass, are no wrong finding of the test pass in tests.
    expect(text(variant(bad(2, "zebra/g.ts"))).e.testPass).toMatchObject({ wrong: 0, other: 2 });
    expect(text(variant([[at("bad", 1), at("bad", 1)], ...NEW.slice(1)])).e.testPass).toMatchObject({ wrong: 0, other: 0 });
    expect(text(variant(NEW, 1.18)).out).toContain("First look: go on.");
    expect(text(variant(NEW, 1.19)).out).toContain("First look: stop: the added cost is above $1.18 per change.");
  });

  test("the fair test stops with no new bug, 3 wrong findings, or more than half the cost", () => {
    expect(text(variant([])).out).toContain("Fair test, stop rules: stop: no new test bug.");
    const three = [[at("bad", 2), at("bad", 2), at("bad", 2)], ...NEW.slice(1)];
    expect(text(variant(three)).out).toContain("Fair test, stop rules: stop: 3 or more wrong findings in test files.");
    expect(text(variant(NEW, 2)).out).toContain("Fair test, stop rules: none holds.");
    const dear = text(variant(NEW, 2.1)).out;
    expect(dear).toContain("Fair test, stop rules: stop: the added cost is above half the control cost.");
    expect(dear).toContain("limits beside the verdict pass: stop: the added cost is above one third of the control cost.");
  });

  test("a missing label or a dropped case decides no rule", () => {
    const open = text(variant([[at("own", 2, { title: "open" })], ...NEW.slice(1)]), { ...labels, judge: () => undefined }).out;
    expect(open).toContain("First look: not decided: 1 finding of the test pass without a judge label.");
    expect(text(variant(NEW), null).out).toContain("First look: not decided: an arm has no eval:label labels.");
    const cut = variant(NEW);
    const limited = { ...cut, runs: cut.runs.map((x, n) => (n === 4 ? { ...x, ...LIMITED } : x)) };
    expect(text(limited).out).toContain("not decided: 1 paired case with a failed or usage-limit run left out.");
  });

  test("a replay takes the limits of a full run, and another add-on gets no test pass lines", () => {
    const b = variant(NEW, 1, { requested: { model: "default", effort: "medium", replayOf: "a.json" } });
    expect(text(b).e.cls).toBe("addon");
    expect(text(b).out).toContain(`limit +${NOISE_RULE.full.judgeFp}`);
    expect(noiseRule(a, b, g, labels)).toMatchObject({ replay: false, testPass: true, judgeFp: { limit: NOISE_RULE.full.judgeFp } });
    const plain = { ...b, runs: b.runs.map(({ testPass: _, ...x }) => x) };
    expect(noiseRule(a, plain, g, labels)).toMatchObject({ replay: true, judgeFp: { limit: NOISE_RULE.replay.judgeFp } });
    const e = estimate({ r: ADD_CONTROL, g: G }, { r: ADD_VARIANT, g: G }, "addon");
    expect(e).not.toHaveProperty("testPass");
    expect(reportText(e, { state: "inconclusive", why: "x" })).not.toContain("est pass");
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
    // Cases 1 and 2 share PR group g1, case 3 is in g2. The design file holds case 1 only.
    const grouped = [kase(ID(1), { group: "g1" }), kase(ID(2), { group: "g1" }), kase(ID(3), { group: "g2" })];
    const twice = grouped.flatMap((c) => [run(c.id, 1, [item("hit")]), run(c.id, 2, [])]);
    return {
      control: write("control.json", result(cases, [run(ID(1), 1, [item("hit")]), run(ID(2), 1, [item("hit")])])),
      v1: write("v1.json", result([kase(ID(1))], [run(ID(1), 1, [item("hit")])], { fingerprint: "fp-subset" })),
      v2: write("v2.json", result([kase(ID(1))], [run(ID(1), 1, [item("hit")])], { fingerprint: "fp-subset" })),
      twice: write("twice.json", result(grouped, twice)),
      design: write("design.json", result([grouped[0] as EvalCaseInfo], [run(ID(1), 1, [])], { fingerprint: "fp-design" })),
      // An older design file: case 3 without its group field.
      older: write("older.json", result([kase(ID(3))], [run(ID(3), 1, [])], { fingerprint: "fp-older" })),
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

  test("a2: file#k keeps one repeat, so two repeats of one file give an A/A pair", () => {
    const r = cli(["--control", `${files.twice}#1`, "--variant", `${files.twice}#2`]);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Control: 1 repeat, 3 runs. Variant: 1 repeat, 3 runs. Paired: 3 cases in 2 PR groups.");
    expect(cli(["--control", files.twice, "--variant", files.twice]).stdout).toContain("Control: 2 repeats, 6 runs.");
    const none = cli(["--control", `${files.twice}#3`, "--variant", files.twice]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("has no repeat 3");
  });

  test("--no-design-waiver needs a reason and no --design", () => {
    const base = ["--control", files.control, "--variant", files.v1];
    expect(cli([...base, "--no-design-waiver", " "]).code).toBe(2);
    expect(cli([...base, "--no-design-waiver", "x", "--design", files.v1]).stderr).toContain("--no-design-waiver needs a reason");
    expect(cli([...base, "--no-design-waiver", "a model swap"]).code).toBe(0);
  });

  test("C1: --goal cheaper on stored files refuses; --goal target needs --slice; an unknown goal prints the usage", () => {
    const base = ["--control", files.control, "--variant", files.v1];
    const cheaper = cli([...base, "--goal", "cheaper"]);
    expect(cheaper.code).toBe(2);
    expect(cheaper.stderr).toContain("Refused: goal cheaper needs a control of the same wave. A stored control is not allowed (C1).");
    expect(cli([...base, "--goal", "target"]).stderr).toContain("goal target needs a slice (--slice)");
    expect(cli([...base, "--goal", "faster"]).stderr).toContain("Usage: bun scripts/eval/verdict.ts");
    const trade = cli([...base, "--goal", "trade-off"]);
    expect(trade.code).toBe(0);
    expect(trade.stdout).toContain("Limits (goal trade-off, C4)");
  });

  test("a1: the design set is each compared case in a PR group of the --design file (measurement.md B8)", async () => {
    const prior = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = join(TMP, "no-local");
    try {
      const { design } = await storedVerdict({ control: files.twice, variant: files.twice, design: files.design, final: true });
      expect([...(design ?? [])].sort()).toEqual([ID(1), ID(2)]);
      const older = await storedVerdict({ control: files.twice, variant: files.twice, design: files.older, final: true });
      expect([...(older.design ?? [])]).toEqual([ID(3)]);
    } finally {
      if (prior === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = prior;
    }
  });
});

// eval-suite-code-review-2026-12-18.md C1 to C5 (user decision 2026-12-18): the goals cheaper, target, and trade-off, the swap rule, and
// the futility stop. Each limit has a value at it and a value just past it.
describe("goals and the futility rule (eval-suite-code-review-2026-12-18.md C1 to C5)", () => {
  const iv = (value: number, low: number, high: number) => ({ value, low, high });
  const dv = (value: number, low: number, high: number, groups = MIN_GROUPS) => ({
    value,
    low,
    high,
    mustFinds: 10,
    groups,
    grounded: true,
  });
  const jv = (value: number, low: number, high: number) => ({ value, low, high, a: 0.2, b: 0.2, unlabeled: [0, 0] as [number, number] });
  const cost = (value: number, low: number, high: number) => ({ ratio: iv(value, low, high), cases: 2, skipped: 0 });
  const SWAPS = [{ flag: "verifier-model" as const, value: "sonnet" }];
  // A swap arm at the same recall for less usage.
  const swap = (o: Partial<Estimates> = {}) =>
    est({ swaps: SWAPS, d: dv(0, -0.03, 0.03), cost: cost(0.8, 0.7, 0.9), j: jv(0, -0.02, 0.03), ...o });
  const CHEAP = { final: true, goal: "cheaper" as const };
  const state = (e: Estimates, o: Parameters<typeof verdictOf>[1]) => verdictOf(e, o).state;

  test("C1 cheaper: each condition at its limit and just past it", () => {
    expect(verdictOf(swap(), CHEAP)).toEqual({
      state: "equal-cheaper",
      why: "All equal-cheaper conditions hold at the planned final block.",
    });
    const table: [Partial<Estimates>, State][] = [
      [{ d: dv(0, -0.0399, 0.03) }, "equal-cheaper"],
      [{ d: dv(0, -0.04, 0.03) }, "inconclusive"],
      [{ cost: cost(0.9, 0.8, 0.999) }, "equal-cheaper"],
      [{ cost: cost(0.95, 0.9, 1) }, "inconclusive"],
      [{ j: jv(0.07, -0.01, 0.15) }, "equal-cheaper"],
      [{ j: jv(0.0701, -0.01, 0.15) }, "inconclusive"],
      [{ j: jv(0.05, 0, 0.1) }, "equal-cheaper"],
      [{ j: jv(0.05, 0.001, 0.1) }, "inconclusive"],
      // Replay: L is 0.05.
      [{ cls: "replay", j: jv(0.05, -0.01, 0.06) }, "equal-cheaper"],
      [{ cls: "replay", j: jv(0.0501, -0.01, 0.06) }, "inconclusive"],
      // c above 1.00 stops as fail-cost; a lower bound at 1.00 does not.
      [{ cost: cost(1.1, 1, 1.2) }, "inconclusive"],
      [{ cost: cost(1.1, 1.001, 1.2) }, "fail-cost"],
      // No no-gain for this goal, but harm and fail-fp still stop.
      [{ d: dv(0, -0.01, 0.01) }, "equal-cheaper"],
      [{ d: dv(-0.05, -0.09, -0.001) }, "harm"],
      [{ j: jv(0.1, 0.071, 0.13) }, "fail-fp"],
      [{ warnings: ["The compared runs ran more than one CLI version."] }, "inconclusive"],
      [{ d: dv(0, -0.03, 0.03, MIN_GROUPS - 1) }, "inconclusive"],
    ];
    for (const [o, want] of table) expect(state(swap(o), CHEAP), JSON.stringify(o)).toBe(want);
    expect(verdictOf(swap({ cost: cost(0.95, 0.9, 1) }), CHEAP).why).toBe("No equal-cheaper: the upper bound of c is not below 1.00.");
    expect(verdictOf(swap({ cost: cost(1.1, 1.001, 1.2) }), CHEAP).why).toBe("The lower bound of c is above 1.00.");
    expect(verdictOf(swap(), { final: false, goal: "cheaper" }).why).toBe("No equal-cheaper: this is not the planned final block.");
  });

  test("C1 and C2 refusals: a stored control, and goal cheaper on an arm that is no swap arm", () => {
    expect(() => verdictOf(swap(), { ...CHEAP, stored: true })).toThrow(
      "Refused: goal cheaper needs a control of the same wave. A stored control is not allowed (C1).",
    );
    expect(() => verdictOf(est(), CHEAP)).toThrow("Refused: goal cheaper needs a swap arm");
  });

  test("C2: a swap arm with goal gain passes without a design set; a variant arm still needs one", () => {
    const gain = est({ swaps: SWAPS });
    expect(verdictOf(gain, { final: true })).toEqual({ state: "pass", why: "All pass conditions hold at the planned final block." });
    expect(verdictOf(gain, { final: true, design: new Set([ID(1)]) }).state).toBe("pass");
    expect(verdictOf(est(), { final: true }).why).toContain("no design set (--design) and no waiver (--no-design-waiver)");
  });

  test("C2: estimate refuses a variant or a profile field that no swap declares, and the declared swaps give no warning", () => {
    const cases = [kase(ID(1))];
    const runs = (model: string) => [run(ID(1), 1, [item("hit")], { model })];
    const profile = (o: Record<string, unknown>) => ({ id: "general", name: "General", revision: JSON.stringify(o), ...o });
    const a: Arm = { r: result(cases, runs("claude-test"), { profile: profile({ verifier: { mode: "on" } }) }) };
    const arm = (o: Record<string, unknown>, model = "claude-test", requested?: EvalResult["requested"]) => ({
      r: result(cases, runs(model), { profile: profile(o), ...(requested && { requested }) }),
    });
    const sonnet = arm({ verifier: { mode: "on", model: "sonnet" } });
    expect(estimate(a, sonnet, "arms", 0.9, SWAPS).warnings).toEqual([]);
    expect(estimate(a, sonnet, "arms", 0.9, SWAPS).scope).toContain("Swap arm (C2): declared swaps verifier-model:sonnet.");
    // A variant change hidden in a swap arm.
    expect(() => estimate(a, arm({ verifier: { mode: "on", model: "sonnet" }, variants: ["obligations"] }), "arms", 0.9, SWAPS)).toThrow(
      "Refused: the swap arm differs from its control in more than its declared swaps (verifier-model:sonnet): variant obligations (C2).",
    );
    expect(() => estimate(a, arm({ verifier: { mode: "on", model: "sonnet", effort: "high" } }), "arms", 0.9, SWAPS)).toThrow(
      "verifier.effort (C2)",
    );
    // docs/plans/review-v2/advisor.md: the profile holds the advisor of the review, and requested the check without it.
    const fable = arm({ verifier: { mode: "on" }, advisor: "fable" });
    const asked = { model: "default", effort: "default", ...a.r.requested };
    const whole = arm({ verifier: { mode: "on" }, advisor: null }, "claude-test", { ...asked, advisor: "off" });
    const check = arm({ verifier: { mode: "on" }, advisor: "fable" }, "claude-test", { ...asked, verifierAdvisor: "off" });
    expect(estimate(fable, whole, "arms", 0.9, [{ flag: "advisor", value: "off" }]).warnings).toEqual([]);
    expect(estimate(fable, check, "arms", 0.9, [{ flag: "verifier-advisor", value: "off" }]).warnings).toEqual([]);
    expect(() => estimate(fable, whole, "arms", 0.9, [{ flag: "verifier-advisor", value: "off" }])).toThrow(": advisor (C2)");
    expect(() => estimate(fable, check, "arms", 0.9, [{ flag: "advisor", value: "off" }])).toThrow(": verifier.advisor (C2)");
    for (const x of [whole, check]) expect(estimate(fable, x, "arms").warnings).toContain("The arms ran different advisors.");
    expect(() => pool([fable, check])).toThrow("A and B ran different advisors.");
    // A version 12 profile holds fable, but its reviews ran without it. A file from before the field ran reviews with the advisor.
    const v12 = arm({ verifier: { mode: "on" }, advisor: "fable", advisorInReviews: false });
    const v10 = arm({ verifier: { mode: "on" }, advisor: "fable", advisorInReviews: true });
    expect([fable, v10, v12, whole, check, a].map((x) => advisorOf(x.r))).toEqual([
      "fable",
      "fable",
      "off",
      "off",
      "fable (off in the check)",
      "not recorded",
    ]);
    // A model that ran apart needs a declared model swap; without it the warning stays.
    const other = arm({ verifier: { mode: "on" }, model: "sonnet" }, "claude-other", { model: "sonnet", effort: "medium" });
    expect(estimate(a, other, "arms", 0.9, [{ flag: "model", value: "sonnet" }]).warnings).toEqual([]);
    expect(() => estimate(a, other, "arms", 0.9, [])).toThrow("model (C2)");
    expect(estimate(a, other, "arms").warnings).toContain("The arms ran different models or --effort values.");
    expect(profileChanges({ a: 1, revision: "x", n: { p: 1 } }, { a: 1, revision: "y", n: { p: 2, q: 3 } })).toEqual(["n.p", "n.q"]);
  });

  test("C3 target: the slice gives d, off the slice gives c, j, and the guard on d; each condition at its limit and past it", () => {
    const on = (o: Partial<Estimates> = {}) => est({ cost: cost(3, 2.5, 3.5), j: jv(0.2, 0.1, 0.3), ...o });
    const off = (o: Partial<Estimates> = {}) => est({ ids: [ID(3)], d: dv(0, -0.03, 0.03, 5), ...o });
    const target = (e: Estimates, x: Estimates, final = true) => verdictOf(e, { final, goal: "target", off: x, waiver: "a test" });
    expect(target(on(), off())).toEqual({
      state: "target",
      why: "All target conditions hold at the planned final block. The design rule is waived: a test.",
    });
    const table: [Partial<Estimates>, Partial<Estimates>, State][] = [
      [{ d: dv(0.03, 0.01, 0.1) }, {}, "target"],
      [{ d: dv(0.0299, 0.01, 0.1) }, {}, "inconclusive"],
      [{ d: dv(0.06, 0.0001, 0.1) }, {}, "target"],
      [{ d: dv(0.06, 0, 0.1) }, {}, "inconclusive"],
      [{}, { d: dv(0, -0.0399, 0.03, 5) }, "target"],
      [{}, { d: dv(0, -0.04, 0.03, 5) }, "inconclusive"],
      [{}, { d: null }, "inconclusive"],
      [{}, { cost: cost(1.4, 1.3, 1.5) }, "target"],
      [{}, { cost: cost(1.4001, 1.3, 1.5) }, "inconclusive"],
      [{}, { cost: cost(1.5, 1.41, 1.6) }, "fail-cost"],
      [{}, { j: jv(0.07, -0.01, 0.1) }, "target"],
      [{}, { j: jv(0.0701, -0.01, 0.1) }, "inconclusive"],
      [{}, { d: dv(-0.05, -0.09, -0.001, 5) }, "harm"],
      // C0 counts read the slice: its bootstrap needs MIN_GROUPS PR groups.
      [{ d: dv(0.06, 0.01, 0.1, MIN_GROUPS - 1) }, {}, "inconclusive"],
      [{ d: dv(0.01, -0.01, 0.029) }, {}, "no-gain"],
    ];
    for (const [a, b, want] of table) expect(target(on(a), off(b)).state, JSON.stringify([a, b])).toBe(want);
    expect(target(on(), off(), false).why).toBe("No target: this is not the planned final block. The design rule is waived: a test.");
    expect(target(on({ d: dv(0.0299, 0.01, 0.1) }), off({ cost: cost(1.4001, 1.3, 1.5) })).why).toBe(
      "No target: on the slice, d is below +3 points; off the slice, c is above 1.4. The design rule is waived: a test.",
    );
    expect(() => verdictOf(on(), { final: true, goal: "target" })).toThrow("Refused: goal target needs the estimates off its slice (C3).");
  });

  test("C4 trade-off: more hits for more noise, with rho in the text; each condition at its limit and past it", () => {
    const t = (o: Partial<Estimates> = {}) => est({ j: jv(0.08, 0, 0.16), ...o });
    const TRADE = { final: true, goal: "trade-off" as const, waiver: "a test" };
    expect(verdictOf(t(), TRADE)).toEqual({
      state: "trade-off",
      why: "All trade-off conditions hold at the planned final block. The design rule is waived: a test. ρ = 0.27 extra judge fp per extra must-find (C4).",
    });
    const table: [Partial<Estimates>, State][] = [
      [{ j: jv(0.0701, 0, 0.16) }, "trade-off"],
      [{ j: jv(0.07, 0, 0.16) }, "inconclusive"],
      [{ d: dv(0.03, 0.01, 0.1) }, "trade-off"],
      [{ d: dv(0.0299, 0.01, 0.1) }, "inconclusive"],
      [{ d: dv(0.06, 0, 0.1) }, "inconclusive"],
      [{ cost: cost(1.4, 1.3, 1.5) }, "trade-off"],
      [{ cost: cost(1.4001, 1.3, 1.5) }, "inconclusive"],
      // The four stops still apply.
      [{ j: jv(0.1, 0.0701, 0.16) }, "fail-fp"],
      [{ d: dv(0.01, -0.01, 0.029) }, "no-gain"],
    ];
    for (const [o, want] of table) expect(state(t(o), TRADE), JSON.stringify(o)).toBe(want);
    expect(verdictOf(t({ j: jv(0.07, 0, 0.16) }), TRADE).why).toContain("j is not above +0.07, so the gain goal fits");
  });

  test("C5 futility: B = 2 stops at block 1 below T - 0.64 x SE_1, with T = max(3, 1.645 x SE_B) for gain", () => {
    // The 95% interval of block 1: SE_1 = width / 3.92 = 0.1.
    const half = 0.196;
    const se = 0.1;
    const t = Math.max(0.03, 1.645 * se * Math.sqrt(1 / 2));
    const bound = t - 0.6408 * se;
    const at = (value: number, goal: "gain" | "cheaper" = "gain", o: Partial<Estimates> = {}) =>
      verdictOf((goal === "cheaper" ? swap : est)({ level: 0.95, d: dv(value, value - half, value + half), ...o }), {
        final: false,
        goal,
        block: { b: 1, blocks: 2, finalLevel: 0.9 },
      });
    const stop = at(bound - 0.0005);
    expect(stop.state).toBe("inconclusive");
    expect(stop.futile).toBe(1);
    expect(stop.why).toBe(
      "Stopped for futility at block 1: d +5.2 pts is below +5.2 pts, so the final d is not likely to reach +11.6 pts (C5).",
    );
    expect(at(bound + 0.0005).futile).toBeUndefined();
    // Cheaper: T = -4 + 1.645 x SE_B.
    const cheap = -0.04 + 1.645 * se * Math.sqrt(1 / 2) - 0.6408 * se;
    expect(at(cheap - 0.0005, "cheaper").futile).toBe(1);
    expect(at(cheap + 0.0005, "cheaper").futile).toBeUndefined();
    // B = 3, b = 1: the conditional SD is SE_1 x sqrt(2) / 3, and the final level of a 2-swap phase raises z to 1.96.
    const three = (value: number) =>
      verdictOf(est({ level: 0.95, d: dv(value, value - half, value + half) }), {
        final: false,
        block: { b: 1, blocks: 3, finalLevel: 0.95 },
      }).futile;
    const bound3 = Math.max(0.03, 1.96 * se * Math.sqrt(1 / 3)) - (1.2816 * se * Math.sqrt(2)) / 3;
    expect(three(bound3 - 0.0005)).toBe(1);
    expect(three(bound3 + 0.0005)).toBeUndefined();
    // No stop: a zero-width range, the final block, an open C0 count, and the goals target and trade-off.
    expect(at(0.01, "gain", { d: dv(0.01, 0.01, 0.01) }).futile).toBeUndefined();
    expect(
      verdictOf(est({ d: dv(0.0, -0.1, 0.2) }), { final: true, waiver: "w", block: { b: 2, blocks: 2, finalLevel: 0.9 } }).futile,
    ).toBeUndefined();
    expect(at(bound - 0.0005, "gain", { groups: 3, d: { ...dv(0, -half, half), groups: 3 } }).futile).toBeUndefined();
    const trade = verdictOf(est({ level: 0.95, d: dv(0, -half, half), j: jv(0.08, 0, 0.16) }), {
      final: false,
      goal: "trade-off",
      block: { b: 1, blocks: 2, finalLevel: 0.9 },
    });
    expect(trade.futile).toBeUndefined();
  });

  test("judge: goal target splits the cases by the slice field, and a slice needs goal target", () => {
    const cases = [kase(ID(1), { large: true }), kase(ID(2), { large: false }), kase(ID(3), { large: true })];
    const runs = cases.map((c) => run(c.id, 1, [item("hit")]));
    const arm: Arm = { r: result(cases, runs), g: G };
    const j = judge(arm, arm, "arms", { final: true, goal: "target", slice: "large" });
    expect(j.e.ids).toEqual([ID(1), ID(3)]);
    expect(j.off?.ids).toEqual([ID(2)]);
    expect(reportText(j.e, j.v, "target", j.off)).toContain("\nOff the slice: 1 paired case in 1 PR group. d +0.0 pts");
    expect([...sliceIds(cases, "small")]).toEqual([ID(2)]);
    expect([...sliceIds([kase(ID(4), { task: "t" }), kase(ID(5))], "no-task")]).toEqual([ID(5)]);
    expect(() => sliceIds([kase(ID(4))], "large")).toThrow("the cases have no large field");
    expect(() => judge(arm, arm, "arms", { final: true, goal: "target" })).toThrow("goal target needs a slice");
    expect(() => judge(arm, arm, "arms", { final: true, slice: "large" })).toThrow("only goal target takes one");
  });

  test("the limits line names the rule of each goal", () => {
    const v = { state: "inconclusive" as const, why: "Open." };
    expect(reportText(est(), v)).toContain("\nLimits (measurement.md B3): d at least +3 pts with a lower bound above 0, c at most 1.4,");
    expect(reportText(est(), v, "cheaper")).toContain(
      "\nLimits (goal cheaper, C1): the lower bound of d above -4 pts, the upper bound of c below 1.00, j at most +0.07 with a lower bound at most 0.",
    );
    expect(reportText(est(), v, "trade-off")).toContain("j above +0.07.");
    expect(reportText(est(), v, "target")).toContain("off the slice, the lower bound of d above -4 pts");
  });
});

// docs/plans/review-v2/bug-set.md section 4 (user decision 2026-12-22) and WP-BS4.
describe("the pass rule of 2026-12-22 and unequal runs (bug-set.md)", () => {
  const cost = (value: number, low: number, high: number) => ({ ratio: { value, low, high }, cases: 2, skipped: 0 });

  test("the gain floor is +3 points: a d of +3 passes, and a d just below it does not", () => {
    const d = (value: number) => ({ value, low: 0.001, high: 0.1, mustFinds: 10, groups: MIN_GROUPS, grounded: true });
    expect(verdictOf(est({ d: d(0.03) }), FINAL).state).toBe("pass");
    expect(verdictOf(est({ d: d(0.0299) }), FINAL).why).toBe("No pass: d is below +3 points.");
    expect(verdictOf(est({ d: { ...d(0.03), low: 0 } }), FINAL).why).toBe("No pass: the lower bound of d is not above 0.");
  });

  test("cost: an optional switch has no limit and no cost stop, and the report gives c beside d; without the statement 1.4 applies", () => {
    const e = est({ cost: cost(2, 1.8, 2.2) });
    expect(verdictOf(e, FINAL).state).toBe("fail-cost");
    expect(verdictOf(e, { ...FINAL, optional: false }).state).toBe("fail-cost");
    const v = verdictOf(e, { ...FINAL, optional: true });
    expect(v.state).toBe("pass");
    // Before the final block, neither the cost stop nor the futility stop ends the arm.
    const block = { b: 1, blocks: 4, finalLevel: 0.9 as const };
    const open = verdictOf(est({ level: 0.95, cost: cost(3, 2.5, 3.5) }), { ...FINAL, final: false, optional: true, block });
    expect(open).toEqual({ state: "inconclusive", why: "No pass: this is not the planned final block." });
    const text = reportText(e, v, "gain", undefined, true);
    expect(text).toContain("\nOptional switch, no cost limit: d +6.0 pts at 2.00 times the control cost.\n");
    expect(text).toContain("with a lower bound above 0, no limit on c (optional switch), j at most +0.07.");
    expect(reportText(e, v)).not.toContain("Optional switch");
    // The other stops stay, and a pass still needs a computable c, because the report must show it.
    const harm = { value: -0.05, low: -0.09, high: -0.01, mustFinds: 10, groups: MIN_GROUPS, grounded: true };
    expect(verdictOf(est({ d: harm }), { ...FINAL, optional: true }).state).toBe("harm");
    expect(verdictOf(est({ cost: { ratio: null, cases: 0, skipped: 2 } }), { ...FINAL, optional: true }).why).toBe(
      "No pass: c is not computable.",
    );
    expect(() => verdictOf(est({ swaps: [] }), { ...FINAL, optional: true })).toThrow("Refused: only a variant can be an optional switch.");
  });

  test("the report gives the provable gain, 2.49 x SE", () => {
    // A half-width of 5.55 points at 90% gives SE 3.374 points: 2.49 x 3.374 = 8.4.
    const d = { value: 0.06, low: 0.06 - 0.0555, high: 0.06 + 0.0555, mustFinds: 60, groups: 18, grounded: true };
    expect(reportText(est({ d }), { state: "inconclusive", why: "x" })).toContain("\nProvable gain at 80% power: 2.49 × SE = 8.4 pts.\n");
    expect(reportText(est({ d: { ...d, low: 0.06, high: 0.06 } }), { state: "inconclusive", why: "x" })).not.toContain("Provable gain");
  });

  // 17 natural cases and mined cases, each with one must-find in its own PR group. won: the cases where only the variant shows it. lost:
  // the cases where only the control shows it.
  const REPO = { a: "aaaaaaaa", b: "bbbbbbbb", c: "cccccccc" };
  const mined = (repo: string, n: number) => `mined-${repo}-${String(n).padStart(12, "0")}-00000000`;
  const arms = (natural: number, minedIds: string[], won: string[], lost: string[] = []) => {
    const source = "mined" as NonNullable<EvalBug["source"]>;
    const cases = [
      ...Array.from({ length: natural }, (_, n) => kase(ID(n + 1))),
      ...minedIds.map((id) => kase(id, { bugs: [{ ...bug("B1"), source }] })),
    ];
    const arm = (hit: string[], variants: string[]): Arm => ({
      r: result(
        cases,
        cases.map((c) => run(c.id, 1, hit.includes(c.id) ? [item("hit")] : [])),
        { profile: { id: "general", name: "General", revision: "0123456789", variants } },
      ),
      g: G,
    });
    return estimate(arm(lost, []), arm(won, ["blind-spots"]), "arms");
  };

  test("mined bugs: a pass needs a mined d that is not negative and a gain that no single repository carries", () => {
    const ids = [mined(REPO.a, 1), mined(REPO.a, 2), mined(REPO.b, 1), mined(REPO.c, 1)];
    const natural = Array.from({ length: 6 }, (_, n) => ID(n + 1));
    // Mined: +1 in a, -1 in b, 0 else, so the mined d is 0. All: (6 + 1 - 1) / 21.
    const ok = arms(17, ids, [...natural, ids[0] as string], [ids[2] as string]);
    expect(ok.mined).toEqual({ d: 0, mustFinds: 4, without: [5 / 19, 7 / 20, 6 / 20], unknown: 0 });
    expect(ok.d?.value).toBeCloseTo(6 / 21, 12);
    const text = reportText(ok, verdictOf(ok, FINAL));
    expect(text).toContain(
      "Mined bugs: d +0.0 pts (4 counted must-finds). d without each one of 3 mined repositories: +26.3 pts, +35.0 pts, +30.0 pts.",
    );
    for (const x of [...Object.values(REPO), "quokka", "mined-"]) expect(text).not.toContain(x);
    expect(verdictOf(ok, FINAL).state).toBe("pass");
    const loss = arms(17, ids, natural, [ids[2] as string]);
    expect(loss.mined?.d).toBe(-1 / 4);
    expect(verdictOf(loss, FINAL).why).toBe("No pass: d of the mined bugs is below 0.");
    // All hits come from repository a.
    const many = Array.from({ length: 6 }, (_, n) => mined(REPO.a, n + 1));
    const one = arms(17, [...many, ids[2] as string], many);
    expect(one.mined?.without).toEqual([0, 6 / 23]);
    expect(verdictOf(one, FINAL).why).toBe("No pass: one repository carries the gain.");
    // Dropping the only repository leaves no must-find.
    const only = Array.from({ length: 17 }, (_, n) => mined(REPO.a, n + 1));
    expect(arms(0, only, only).mined?.without).toEqual([null]);
    expect(verdictOf(arms(0, only, only), FINAL).why).toBe("No pass: one repository carries the gain.");
    // An ID without a repository cannot pass the repository check.
    expect(verdictOf(arms(17, ["mined-x"], natural), FINAL).why).toBe("No pass: 1 mined case without a repository in the ID.");
  });

  test("without a mined case, or without a counted mined must-find, nothing changes", () => {
    const natural = Array.from({ length: 6 }, (_, n) => ID(n + 1));
    const e = arms(17, [], natural);
    expect(e.mined).toBeUndefined();
    expect(verdictOf(e, FINAL).state).toBe("pass");
    expect(reportText(e, verdictOf(e, FINAL))).not.toContain("Mined");
  });

  test("unequal runs per case: d weighs each must-find once, c and j weigh each case once (hand-computed)", () => {
    // Case 1: 2 must-finds, control 6 runs, variant 4 runs. Case 2: 1 must-find, control 2 runs, variant 4. Case 3: none, 2 against 4.
    const cs = [kase(ID(1), { bugs: [bug("B1"), bug("B2", 40)] }), kase(ID(2), { bugs: [bug("B3", 70)] }), kase(ID(3), { bugs: [] })];
    const g = grounding({ b1: ["bug:B1"], b2: ["bug:B2"], b3: ["bug:B3"], noise: [] }, ["noise"]);
    const runs = (id: string, items: string[][], costs: number[], from = 1) =>
      items.map((x, n) =>
        run(
          id,
          n + from,
          x.map((t) => item(t)),
          { usage: usage(costs[n] as number) },
        ),
      );
    // The control: 2 runs of each case in one file, and 4 more runs of case 1 in another file.
    const base = result(cs, [
      ...runs(ID(1), [["b1", "noise"], []], [1, 1]),
      ...runs(ID(2), [["b3"], []], [2, 4]),
      ...runs(ID(3), [["noise"], []], [1, 1]),
    ]);
    const more = result(cs.slice(0, 1), runs(ID(1), [["b1"], ["b1", "b2"], [], []], [1, 1, 1, 7]), { fingerprint: "fp-counted" });
    const control = pool([
      { r: base, g },
      { r: more, g },
    ]);
    const variant: Arm = {
      r: result(cs, [
        ...runs(ID(1), [["b1", "noise"], ["b1", "noise"], ["b1", "b2"], ["b1"]], [2, 2, 2, 2]),
        ...runs(ID(2), [["b3"], [], [], []], [6, 6, 6, 6]),
        ...runs(ID(3), [["noise"], [], [], []], [1, 1, 1, 1]),
      ]),
      g,
    };
    const e = estimate(control, variant, "arms");
    // B1: 4/4 - 3/6. B2: 1/4 - 1/6. B3: 1/4 - 1/2.
    expect(e.d?.value).toBeCloseTo((1 / 2 + 1 / 12 - 1 / 4) / 3, 12);
    expect(e.d?.mustFinds).toBe(3);
    // Case 1: 2/4 - 1/6. Case 2: 0. Case 3: 1/4 - 1/2.
    expect(e.j?.value).toBeCloseTo((1 / 3 + 0 - 1 / 4) / 3, 12);
    // Case 1: 2 / (12 / 6). Case 2: 6 / 3. Case 3: 1.
    expect(e.cost.ratio?.value).toBeCloseTo(Math.cbrt(1 * 2 * 1), 12);
    expect(e.arms).toEqual({ control: { repeats: 6, runs: 10, perCase: [2, 6] }, variant: { repeats: 4, runs: 12 } });
    expect(e.dropped).toBe(0);
    expect(reportText(e, verdictOf(e, FINAL))).toContain(
      "Control: 6 repeats, 10 runs (2 to 6 per case). Variant: 4 repeats, 12 runs. Paired",
    );
  });

  test("unequal runs per case: the add-on information rows are means over the runs of each case", () => {
    const two = ADD_CASES.slice(0, 2);
    const hits = (id: string, n: number) => Array.from({ length: n }, (_, k) => run(id, k + 1, [item("hit")]));
    const x = addOnDelta(
      { r: result(two, [...hits(ID(1), 6), ...hits(ID(2), 2)]), g: G },
      { r: result(two, [run(ID(1), 1, [item("p2", { pass: 2 })]), run(ID(2), 1, [item("p1", { pass: 1 })])]), g: G },
    );
    expect(x?.shown.control).toBeCloseTo(2, 12);
    expect(x?.shown.variant).toBe(2);
    expect(x?.value).toBe(0.5);
  });

  test("A/A: two repeats of one control never pass, also with a gain by luck in every PR group; a real change of the setup can", () => {
    const cases = Array.from({ length: MIN_GROUPS }, (_, n) => kase(ID(n + 1)));
    const luck = result(
      cases,
      cases.flatMap((c) => [run(c.id, 1, []), run(c.id, 2, [item("hit")])]),
    );
    const repeat = (k: number, o: Partial<EvalResult> = {}): Arm => ({
      r: { ...luck, ...o, runs: luck.runs.filter((x) => x.repeat === k) },
      g: G,
    });
    const aa = estimate(repeat(1), repeat(2), "arms");
    expect(aa.d?.value).toBe(1);
    expect(verdictOf(aa, FINAL)).toEqual({ state: "inconclusive", why: "No pass: both arms ran the same setup (A/A)." });
    // Two stored files, one asked with an alias: the model that ran is the same.
    const asked = repeat(2, { requested: { model: "claude-test", effort: "medium" }, commit: "def" });
    expect(verdictOf(estimate(repeat(1), asked, "arms"), FINAL).state).toBe("inconclusive");
    // The A/A arm of a wave, a swap arm without a swap.
    expect(verdictOf(estimate(repeat(1), repeat(2), "arms", 0.9, []), FINAL).state).toBe("inconclusive");
    const profile = { ...luck.profile, variants: ["blind-spots"] };
    expect(verdictOf(estimate(repeat(1), repeat(2, { profile }), "arms"), FINAL).state).toBe("pass");
    const notes = { model: "default", effort: "medium", notes: true as const };
    expect(verdictOf(estimate(repeat(1), repeat(2, { requested: notes }), "arms"), FINAL).state).toBe("pass");
  });

  test("futility with a stored control: only the open runs of the arm can still change d", () => {
    // Block 1 of 4 against 6 control runs, SE_1 = 0.1: one run gives 0.1 / sqrt(1/6 + 1).
    const one = 0.1 / Math.sqrt(1 / 6 + 1);
    const t = Math.max(0.03, 1.645 * one * Math.sqrt(1 / 6 + 1 / 4));
    const bound = t - (1.2816 * one * Math.sqrt(3)) / 4;
    const at = (value: number) =>
      verdictOf(
        est({ level: 0.95, d: { value, low: value - 0.196, high: value + 0.196, mustFinds: 10, groups: MIN_GROUPS, grounded: true } }),
        {
          final: false,
          block: { b: 1, blocks: 4, finalLevel: 0.9, control: 6 },
        },
      ).futile;
    expect(at(bound - 0.0005)).toBe(1);
    expect(at(bound + 0.0005)).toBeUndefined();
  });

  test("the CLI: --optional lifts the limit of c on stored files, and the files with unequal runs pool", () => {
    const dir = join(TMP, "bs");
    mkdirSync(dir, { recursive: true });
    const write = (name: string, r: EvalResult) => {
      writeFileSync(join(dir, name), JSON.stringify(r));
      return join(dir, name);
    };
    const cases = Array.from({ length: MIN_GROUPS }, (_, n) => kase(ID(n + 1)));
    const all = (cost: number, list = cases, repeats = 1) =>
      result(
        list,
        list.flatMap((c) => Array.from({ length: repeats }, (_, k) => run(c.id, k + 1, [], { usage: usage(cost) }))),
      );
    const a = write("a.json", all(1, cases, 2));
    const b = write("b.json", { ...all(1, cases.slice(0, 5), 4), fingerprint: "fp-counted" });
    const v = write("v.json", {
      ...all(3, cases, 4),
      profile: { id: "general", name: "General", revision: "x", variants: ["blind-spots"] },
    });
    const cli = (...more: string[]) =>
      Bun.spawnSync([process.execPath, join(ROOT, "scripts/eval/verdict.ts"), "--control", `${a},${b}`, "--variant", v, ...more], {
        cwd: ROOT,
        env: { ...process.env, REVIEW_LOOP_EVAL_LOCAL: join(TMP, "no-local") },
      }).stdout.toString();
    const [limit, optional] = [cli(), cli("--optional")];
    expect(limit).toContain("Verdict: fail-cost.");
    expect(limit).toContain("Control: 6 repeats, 54 runs (2 to 6 per case). Variant: 4 repeats, 68 runs.");
    expect(optional).toContain("Verdict: not-measured.");
    expect(optional).toContain("Optional switch, no cost limit: d +0.0 pts at 3.00 times the control cost.");
  });
});
