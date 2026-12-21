// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B4 and MS1: eval:measure record on hand-built result files and temp copies of the three repo
// files. No real claude, no real result file, and only empty label stores.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EvalBug } from "../../scripts/eval/cases";
import { itemHash, MATCHER_HASH, MATCHER_VERSION } from "../../scripts/eval/label";
import { casesHash, filesHash, main as measureMain, type Plan, type Saved } from "../../scripts/eval/measure";
import {
  entryOf,
  main,
  notMeasured,
  PATHS,
  type Paths,
  probeRefusal,
  reasonRefusal,
  resultPath,
  storeScope,
  write,
} from "../../scripts/eval/record";
import type { CaseRun, EvalCaseInfo, EvalItem, EvalResult, Grounding } from "../../scripts/eval/score";
import { estimate, MIN_GROUPS, VERDICT_RULE, verdictOf } from "../../scripts/eval/verdict";
import { entryLine, entryText, LEDGER_BEGIN, LEDGER_END, ledgerBlock, type VerdictEntry, verdictsFile } from "../../src/shared/verdicts";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/record.ts", import.meta.dir)}`);

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-record-test-"));
// record stores each result path below its eval-results folder.
const RES = join(TMP, "eval-results");
const saved = process.env.REVIEW_LOOP_EVAL_LOCAL;
beforeAll(() => {
  // An empty local folder: no label store, so loadGrounding finds none.
  mkdirSync(join(TMP, "local"), { recursive: true });
  process.env.REVIEW_LOOP_EVAL_LOCAL = join(TMP, "local");
});
afterAll(() => {
  if (saved === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
  else process.env.REVIEW_LOOP_EVAL_LOCAL = saved;
  rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
});

// Distinctive synthetic IDs: no written text may show them.
const ID = (n: number) => `wombat-case-${n}`;
const DATE = "2026-12-02";

const item = (title: string, o: Partial<EvalItem> = {}): EvalItem => ({
  path: "zebra/g.ts",
  side: "new",
  line: 10,
  lineEnd: 10,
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
const usage = (costUsd: number) => ({ costUsd, turns: 3, durationMs: 1000, tokens: {} });
const run = (c: string, repeat: number, cost: number, items: EvalItem[] = []): CaseRun => ({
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
  usage: usage(cost),
  phases: [
    { name: "find", startedAt: 0, endedAt: 1, usage: usage(cost * 0.6) },
    { name: "check", startedAt: 1, endedAt: 2, usage: usage(cost * 0.4) },
  ],
  items,
  dropped: [],
  questions: 0,
});
const bug = (id: string): EvalBug => ({
  id,
  path: "zebra/g.ts",
  side: "new",
  lines: [10, 10],
  severityMin: "major",
  module: "core",
  note: "n",
});
const kase = (n: number): EvalCaseInfo => ({
  id: ID(n),
  title: ID(n),
  language: "typescript",
  changedLines: 10,
  base: "b",
  head: "h",
  bugs: [bug("B1")],
  traps: [],
  group: `wombat-group-${n}`,
});
// Each case is its own PR group, so a decisive state is possible.
const CASES = Array.from({ length: MIN_GROUPS }, (_, k) => kase(k + 1));
const result = (runs: CaseRun[], variants: string[] = [], cases = CASES): EvalResult => ({
  format: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  commit: "abc",
  dirty: false,
  promptVersion: "2.9",
  cliVersion: "2.1.300",
  runner: "fake",
  profile: { id: "general", name: "General", revision: "0123456789", variants } as EvalResult["profile"],
  volume: "balanced",
  requested: { model: "default", effort: "medium" },
  repeat: Math.max(1, ...runs.map((x) => x.repeat)),
  cases,
  runs,
  fingerprint: "fp-full",
  tolerance: 3,
});
const G: Grounding = {
  matches: (_c, i) => (i.title === "hit" ? ["bug:B1"] : []),
  judge: (_c, i) => (i.title === "noise" ? { label: "fp", severity: "low", category: "c", scope: "introduced", why: "w" } : undefined),
  cross: () => [],
};

let n = 0;
// Temp copies of the three repo files.
function copies(): Paths {
  const dir = join(TMP, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  const p: Paths = { verdicts: join(dir, "verdicts.json"), results: join(dir, "results.md"), ledger: join(dir, "ledger.md") };
  writeFileSync(p.verdicts, "{}\n");
  copyFileSync(PATHS.results, p.results);
  copyFileSync(PATHS.ledger, p.ledger);
  return p;
}
const text = (p: Paths) => [p.verdicts, p.results, p.ledger].map((f) => readFileSync(f, "utf8")).join("\n");
const save = (file: string, value: unknown) => {
  mkdirSync(resolve(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
const quiet = async (f: () => Promise<number>) => {
  const out = { log: console.log, error: console.error };
  const lines: string[] = [];
  console.log = (...a: unknown[]) => lines.push(a.join(" "));
  console.error = (...a: unknown[]) => lines.push(a.join(" "));
  try {
    return { code: await f(), out: lines.join("\n") };
  } finally {
    Object.assign(console, out);
  }
};

// Each variant run costs 3 times its control run: fail-cost without labels.
const control = result(CASES.flatMap((c) => [run(c.id, 1, 1), run(c.id, 2, 1)]));
const costly = result(
  CASES.map((c) => run(c.id, 1, 3)),
  ["architecture"],
);

describe("entryOf and write (measurement.md B4)", () => {
  test("the entry holds the estimates, the cost kind, the case count, the variant repeats, and the design flag", () => {
    const a = { r: result(CASES.flatMap((c) => [run(c.id, 1, 1, [item("hit")]), run(c.id, 2, 1, [])])), g: G };
    const b = {
      r: result(
        CASES.map((c) => run(c.id, 1, 1.1, [item("hit"), item("noise")])),
        ["spec-focus"],
      ),
      g: G,
    };
    const e = estimate(a, b, "arms");
    const v = verdictOf(e, { final: false, design: new Set([ID(2)]) });
    const entry = entryOf(e, v.state, { design: new Set([ID(2)]), source: "stored", date: DATE });
    expect(entry).toMatchObject({ class: "arms", costKind: "whole run", cases: CASES.length, repeats: 1, design: true, source: "stored" });
    expect(entry.d?.value).toBeCloseTo(0.5);
    expect(entry.c?.value).toBeCloseTo(1.1);
    expect(entry.j?.value).toBeCloseTo(1);
    expect(verdictsFile.parse({ "spec-focus": entry })["spec-focus"]).toEqual(entry);
    expect(entryOf(e, v.state, { source: "stored", date: DATE }).design).toBe(false);
    expect(() => entryOf(e, "not-measured", { source: "stored", date: DATE })).toThrow("--not-measured");
  });

  test("the entry keeps the goal, the slice, the futility block, and the level only when they differ from an older entry", () => {
    const e = estimate({ r: control, g: G }, { r: { ...costly, runs: costly.runs }, g: G }, "arms");
    const plain = entryOf(e, "inconclusive", { source: "wave", date: DATE });
    expect(Object.keys(plain)).not.toContain("goal");
    expect(entryOf(e, "inconclusive", { source: "wave", date: DATE, goal: "gain" })).toEqual(plain);
    const futile = entryOf(e, "inconclusive", { source: "wave", date: DATE, goal: "target", slice: "large", futility: 1 });
    expect(futile).toMatchObject({ goal: "target", slice: "large", futility: 1 });
    expect(verdictsFile.parse({ architecture: futile }).architecture).toEqual(futile);
    expect(entryLine("architecture", futile)).toContain(", goal target on the large slice, class arms,");
    expect(entryLine("architecture", futile)).toEndWith(". Stopped for futility at block 1.");
    expect(entryText(futile)).toContain(
      ": gain not proven yet. The measurement stopped after block 1 because the result could not reach the limit.",
    );
  });

  test("write sets the entry, appends one section, and rewrites the ledger block; a second write keeps one block", () => {
    const p = copies();
    const before = readFileSync(p.results, "utf8");
    const e = estimate({ r: control }, { r: costly }, "arms");
    const entry = entryOf(e, "fail-cost", { source: "stored", date: DATE });
    write([{ variant: "architecture", entry, controlRepeats: 2 }], "verdict of architecture, stored files", p);
    const v = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(v).toEqual({ architecture: entry });
    const results = readFileSync(p.results, "utf8");
    expect(results.startsWith(before.trimEnd())).toBe(true);
    const added = results.slice(before.trimEnd().length);
    expect(added).toStartWith(
      `\n\n### ${DATE}: verdict of architecture, stored files (eval:measure record)\n\n- architecture: fail-cost (`,
    );
    expect(added).toContain("c 3.00 (3.00 to 3.00) whole run");
    expect(added).toContain(`${CASES.length} cases, 1 variant repeat. Control repeats: 2.\n`);
    const ledger = readFileSync(p.ledger, "utf8");
    expect(ledger).toContain(ledgerBlock(v));
    write(
      [{ variant: "twice", entry: notMeasured("Only a two-case pilot without labels ran.", DATE), controlRepeats: null }],
      "twice not measured",
      p,
    );
    write(
      [{ variant: "twice", entry: notMeasured("Only a two-case pilot without labels ran.", DATE), controlRepeats: null }],
      "twice not measured",
      p,
    );
    const again = readFileSync(p.ledger, "utf8");
    expect(again.split(LEDGER_BEGIN).length).toBe(2);
    expect(again.split(LEDGER_END).length).toBe(2);
    const twice = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(Object.keys(twice)).toEqual(["architecture", "twice"]);
    expect(again).toContain(ledgerBlock(twice));
    expect(again).toContain("- twice: not-measured (2026-12-02). Only a two-case pilot without labels ran.");
    expect(again).toContain("- what-else: no entry.");
    const count = (t: string) => t.split("(eval:measure record)").length;
    expect(count(readFileSync(p.results, "utf8"))).toBe(count(before) + 3);
  });

  test("a ledger without the markers refuses before any write", () => {
    const p = copies();
    writeFileSync(p.ledger, "# Ledger\n");
    const before = readFileSync(p.results, "utf8");
    expect(() => write([{ variant: "twice", entry: notMeasured("A reason.", DATE), controlRepeats: null }], "t", p)).toThrow(
      "no <!-- verdicts:begin -->",
    );
    expect(readFileSync(p.results, "utf8")).toBe(before);
    expect(readFileSync(p.verdicts, "utf8")).toBe("{}\n");
  });
});

describe("eval:measure record, stored files and not-measured", () => {
  test("records stored files and refuses a variant that the files do not add; no case ID in any written text", async () => {
    const p = copies();
    const [c, v] = [join(RES, "stored", "c.json"), join(RES, "stored", "v.json")];
    save(c, control);
    save(v, costly);
    const wrong = await quiet(() => main(["what-else", c, v], p, DATE));
    expect(wrong.code).toBe(2);
    expect(wrong.out).toContain("must add only what-else");
    const ok = await quiet(() => main(["architecture", c, v], p, DATE));
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("Recorded architecture: fail-cost.");
    expect(verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8"))).architecture?.state).toBe("fail-cost");
    // The real repo files stay as they are: the CLI of measure.ts dispatches to record with the default paths only.
    const all = text(p);
    for (const id of CASES.map((x) => x.id)) expect(all).not.toContain(id);
    expect(all).not.toContain("wombat");
    expect(all).not.toContain(TMP);
  });

  test("records not-measured with a plain reason and refuses a long or loose one", async () => {
    const p = copies();
    expect(reasonRefusal("The current eval sets cannot measure it.")).toBeNull();
    expect(reasonRefusal("one two three four five six seven eight nine ten eleven twelve thirteen.")).toContain("capital");
    expect(reasonRefusal("One two three four five six seven eight nine ten eleven twelve thirteen.")).toContain("12 words");
    expect(reasonRefusal("Two sentences. Here.")).toContain("one sentence");
    expect(reasonRefusal("Only a 2-case pilot ran.")).toContain("no digit");
    const bad = await quiet(() => main(["handoff", "--not-measured", "no full stop"], p, DATE));
    expect(bad.code).toBe(2);
    const unknown = await quiet(() => main(["nope", "--not-measured", "A reason."], p, DATE));
    expect(unknown.code).toBe(2);
    const ok = await quiet(() => main(["handoff", "--not-measured", "The current eval sets cannot measure it."], p, DATE));
    expect(ok.code).toBe(0);
    expect(verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8"))).handoff).toEqual(
      notMeasured("The current eval sets cannot measure it.", DATE),
    );
  });

  test("--not-measured refuses to replace a measured verdict", async () => {
    const p = copies();
    const [c, v] = [join(RES, "stored", "c2.json"), join(RES, "stored", "v2.json")];
    save(c, control);
    save(v, costly);
    expect((await quiet(() => main(["architecture", c, v], p, DATE))).code).toBe(0);
    const before = text(p);
    const r = await quiet(() => main(["architecture", "--not-measured", "The current eval sets cannot measure it."], p, DATE));
    expect(r.code).toBe(2);
    expect(r.out).toContain("architecture has the measured state fail-cost");
    expect(text(p)).toBe(before);
  });

  test("--probe sets only the probe sentence, makes a not-measured entry when none exists, and other forms keep it", async () => {
    const p = copies();
    const probe = "On its probe set it found 6 of 8 omissions in each of 3 repeats.";
    expect(probeRefusal(probe)).toBeNull();
    expect(probeRefusal("It did pass the probe.")).toContain("pass");
    expect(probeRefusal(`${"word ".repeat(20)}end.`.replace(/^w/, "W"))).toContain("20 words");
    expect((await quiet(() => main(["obligations", "--probe", "no capital"], p, DATE))).code).toBe(2);
    expect((await quiet(() => main(["obligations", "--probe", probe], p, DATE))).code).toBe(0);
    const read = () => verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(read().obligations).toEqual({ ...notMeasured("No run on real pull requests yet.", DATE), probe });
    expect(readFileSync(p.ledger, "utf8")).toContain(
      `- obligations: not-measured (${DATE}). No run on real pull requests yet. Probe: ${probe}`,
    );
    // A not-measured record keeps the probe sentence.
    expect((await quiet(() => main(["obligations", "--not-measured", "Its replay on the current set has not run."], p, DATE))).code).toBe(
      0,
    );
    expect(read().obligations).toMatchObject({ reason: "Its replay on the current set has not run.", probe });
    // --probe on a measured entry keeps its numbers, and a later stored record keeps the probe sentence.
    const [c, v] = [join(RES, "stored", "c3.json"), join(RES, "stored", "v3.json")];
    save(c, control);
    save(v, costly);
    expect((await quiet(() => main(["architecture", c, v], p, DATE))).code).toBe(0);
    const measured = read().architecture;
    expect((await quiet(() => main(["architecture", "--probe", probe], p, DATE))).code).toBe(0);
    expect(read().architecture).toEqual({ ...measured, probe } as never);
    expect((await quiet(() => main(["architecture", c, v], p, DATE))).code).toBe(0);
    expect(read().architecture?.probe).toBe(probe);
  });

  test("--no-design-waiver needs a reason and no --design; stored files print it in the reason of the verdict", async () => {
    const p = copies();
    const [c, v] = [join(RES, "stored", "c4.json"), join(RES, "stored", "v4.json")];
    // Both arms find no must-find at the same cost, with an empty label store: inconclusive.
    const runs = CASES.map((x) => run(x.id, 1, 1));
    save(c, { ...result(runs), fingerprint: "fp-flat" });
    save(v, { ...result(runs, ["architecture"]), fingerprint: "fp-flat" });
    mkdirSync(join(TMP, "local", "labels", "fp-flat"), { recursive: true });
    for (const bad of [[" "], ["A free pilot.", "--design", c]]) {
      const r = await quiet(() => main(["architecture", c, v, "--no-design-waiver", ...bad], p, DATE));
      expect(r.code).toBe(2);
      expect(r.out).toContain("--no-design-waiver needs a reason and no --design.");
    }
    const probe = "On its probe set it found 6 of 8 omissions in each of 3 repeats.";
    const probed = await quiet(() => main(["architecture", "--probe", probe, "--no-design-waiver", "A free pilot."], p, DATE));
    expect(probed.code).toBe(2);
    expect(probed.out).toContain("Usage:");
    const plain = await quiet(() => main(["architecture", c, v], p, DATE));
    expect(plain.out).toContain("no design set (--design) and no waiver (--no-design-waiver)");
    const waived = await quiet(() => main(["architecture", c, v, "--no-design-waiver", "A free pilot."], p, DATE));
    expect(waived.code).toBe(0);
    expect(waived.out).toContain("Recorded architecture: inconclusive.");
    expect(waived.out).toContain("The design rule is waived: A free pilot.");
    expect(waived.out).not.toContain("no waiver");
  });

  test("eval:measure dispatches record and prints its usage on bad arguments", async () => {
    const r = await quiet(() => measureMain(["record"]));
    expect(r.code).toBe(2);
    expect(r.out).toContain("record <wave folder>");
  });
});

describe("eval:measure record, a wave folder", () => {
  // A two-block wave: arm 1 stopped with fail-cost at block 1, and the control ran on to block 2 with a much higher cost. A recompute on
  // all control repeats would give c below 1.4, so only the cut to block 1 keeps fail-cost.
  function makeWave(
    o: {
      state?: Saved["parts"][string];
      design?: string | null;
      pair?: boolean;
      goal?: "trade-off";
      swap?: boolean;
      // The --control files of the wave. The folder then has no control file.
      stored?: string[];
      optional?: true;
      cls?: "replay";
      blocks?: number;
      rule?: Plan["rule"];
    } = {},
  ) {
    const dir = join(RES, `wave-${++n}`);
    const ctl = result(CASES.flatMap((c) => [run(c.id, 1, 1), run(c.id, 2, 10)]));
    if (!o.stored) save(join(dir, "control", "t-c.json"), ctl);
    save(join(dir, "arm1-architecture", "t-c.json"), costly);
    const plan = {
      format: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      blocks: o.blocks ?? 2,
      model: "claude-test",
      effort: "medium",
      design: o.design ?? null,
      control: { cases: casesHash(CASES.map((c) => c.id)), count: CASES.length },
      arms: [
        {
          part: "arm1",
          name: "architecture@all",
          variants: ["architecture"],
          class: o.cls ?? "arms",
          cases: casesHash(CASES.map((c) => c.id)),
          count: CASES.length,
          ...(o.goal && { goal: o.goal }),
          ...(o.optional && { optional: o.optional }),
        },
        ...(o.swap
          ? [
              {
                part: "arm2",
                name: "base@all",
                variants: [],
                class: "replay" as const,
                cases: "x",
                count: CASES.length,
                goal: "cheaper" as const,
                swaps: [{ flag: "verifier-model" as const, value: "sonnet" }],
              },
            ]
          : []),
        ...(o.pair
          ? [
              {
                part: "arm2",
                name: "handoff+what-else@all",
                variants: ["handoff", "what-else"],
                class: "arms" as const,
                cases: "x",
                count: CASES.length,
              },
            ]
          : []),
      ],
      commit: "abc",
      dirty: false,
      cliVersion: "2.1.300",
      authMethod: "claude.ai",
      rule: "rule" in o ? o.rule : VERDICT_RULE,
      ...(o.stored && { stored: filesHash(o.stored) }),
    } satisfies Plan;
    const st: Saved = {
      format: 1,
      parts: {
        control: { at: "final", b: 2, state: null },
        arm1: o.state ?? { at: "stopped", b: 1, state: "fail-cost" },
        ...((o.pair || o.swap) && { arm2: { at: "final", b: 2, state: "inconclusive" } as const }),
      },
      verdicts: [{ part: "arm1", b: 1, state: "fail-cost", why: "w" }],
    };
    save(join(dir, "plan.json"), plan);
    save(join(dir, "state.json"), st);
    return dir;
  }

  test("a stopped arm recomputes on the control repeats of its block and records the state of state.json", async () => {
    const p = copies();
    const r = await quiet(() => main([makeWave()], p, DATE));
    expect(r.out).toContain("Recorded architecture: fail-cost.");
    expect(r.code).toBe(0);
    const v = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(v.architecture).toMatchObject({ state: "fail-cost", source: "wave", repeats: 1 });
    expect(v.architecture?.c?.value).toBeCloseTo(3);
    expect(readFileSync(p.results, "utf8")).toContain("verdicts of a wave, architecture (eval:measure record)");
    expect(readFileSync(p.results, "utf8")).toContain("Control repeats: 1.");
    expect(text(p)).not.toContain("wombat");
  });

  test("a wave accepts --no-design-waiver and refuses it beside --design", async () => {
    const p = copies();
    const r = await quiet(() => main([makeWave(), "--no-design-waiver", "A free pilot."], p, DATE));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Recorded architecture: fail-cost.");
    const both = await quiet(() => main([makeWave(), "--no-design-waiver", "A free pilot.", "--design", "d.json"], p, DATE));
    expect(both.code).toBe(2);
    expect(both.out).toContain("--no-design-waiver needs a reason and no --design.");
  });

  test("an arm with more than one variant is not recorded under each single variant", async () => {
    const p = copies();
    const r = await quiet(() => main([makeWave({ pair: true })], p, DATE));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Arm handoff+what-else@all has more than one variant; not recorded.");
    const v = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(Object.keys(v)).toEqual(["architecture"]);
  });

  test("refuses a state that differs from state.json, an arm that is not done, and a missing design set; nothing is written", async () => {
    const p = copies();
    const before = text(p);
    const differs = await quiet(() => main([makeWave({ state: { at: "final", b: 2, state: "inconclusive" } })], p, DATE));
    expect(differs.code).toBe(2);
    expect(differs.out).toContain("recomputes to not-measured, but state.json has inconclusive");
    const open = await quiet(() => main([makeWave({ state: { at: "next", b: 2 } })], p, DATE));
    expect(open.out).toContain("is not stopped or final");
    const design = join(RES, `design-${++n}.json`);
    save(design, result([], [], [kase(1)]));
    const hash = casesHash([ID(1)]);
    expect((await quiet(() => main([makeWave({ design: hash })], p, DATE))).out).toContain("Give it with --design");
    const other = join(RES, `design-${++n}.json`);
    save(other, result([], [], [kase(2)]));
    expect((await quiet(() => main([makeWave({ design: hash }), "--design", other], p, DATE))).out).toContain("not the design set");
    expect(text(p)).toBe(before);
    const ok = await quiet(() => main([makeWave({ design: hash }), "--design", design], p, DATE));
    expect(ok.code).toBe(0);
    expect(verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8"))).architecture?.design).toBe(true);
  });

  test("C0.1: the record reads the goal and the interval level of the wave, and a swap arm is not recorded", async () => {
    const p = copies();
    const r = await quiet(() => main([makeWave({ goal: "trade-off", swap: true })], p, DATE));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Arm base@all is a swap arm without a variant; not recorded.");
    const v = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));
    expect(Object.keys(v)).toEqual(["architecture"]);
    // The stop at block 1 of 2 read the 95% interval, so the entry says so.
    expect(v.architecture).toMatchObject({ state: "fail-cost", goal: "trade-off", level: 0.95 });
    expect(readFileSync(p.ledger, "utf8")).toContain(
      "- architecture: fail-cost (2026-12-02, wave files), goal trade-off, class arms, d +0.0 (+0.0 to +0.0) points, c 3.00 (3.00 to 3.00) whole run, j not computable, 95% intervals, 17 cases, 1 variant repeat.",
    );
  });

  // Both arms find no must-find at the same cost, with an empty label store: d is 0 to 0 and recomputes to inconclusive.
  function flatWave(state: Saved["parts"][string], o: Parameters<typeof makeWave>[0] = {}, cost = 1) {
    const dir = makeWave({ ...o, state });
    const flat = (variants: string[]) => ({
      ...result(
        CASES.map((c) => run(c.id, 1, variants.length ? cost : 1)),
        variants,
      ),
      fingerprint: "fp-flat",
    });
    save(join(dir, "control", "t-c.json"), flat([]));
    save(join(dir, "arm1-architecture", "t-c.json"), flat(["architecture"]));
    mkdirSync(join(TMP, "local", "labels", "fp-flat"), { recursive: true });
    return dir;
  }

  test("a stored no-gain with a zero-width d records the recomputed inconclusive and says so; another mismatch refuses", async () => {
    const p = copies();
    const before = text(p);
    const harm = await quiet(() => main([flatWave({ at: "stopped", b: 1, state: "harm" })], p, DATE));
    expect(harm.code).toBe(2);
    expect(harm.out).toContain("recomputes to inconclusive, but state.json has harm");
    expect(text(p)).toBe(before);
    const r = await quiet(() => main([flatWave({ at: "stopped", b: 1, state: "no-gain" })], p, DATE));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Arm architecture@all: the zero-width guard changed the stored verdict no-gain to inconclusive.");
    const v = verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8"))).architecture;
    expect(v).toMatchObject({ state: "inconclusive", d: { value: 0, low: 0, high: 0 } });
  });

  test("C5: a futility stop in state.json must recompute to a futility stop; a zero-width d never gives one", async () => {
    const p = copies();
    const before = text(p);
    const r = await quiet(() => main([flatWave({ at: "stopped", b: 1, state: "inconclusive" })], p, DATE));
    expect(r.code).toBe(2);
    expect(r.out).toContain(
      "Refused: arm architecture@all recomputes to inconclusive, but state.json has inconclusive with a futility stop. Nothing is written.",
    );
    expect(text(p)).toBe(before);
  });

  const entryIn = (p: Paths) => verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8"))).architecture;

  test("a wave with a stored control needs the same --control files and pools all their runs, as the wave does", async () => {
    const p = copies();
    const before = text(p);
    const [a, b] = ["a", "b"].map((f) => join(RES, "ctl", `${f}.json`)) as [string, string];
    // The mean control cost is 1.25, so c is 2.4. Repeat 1 alone gives 1.
    save(a, result(CASES.flatMap((c) => [run(c.id, 1, 3), run(c.id, 2, 0.5)])));
    save(b, result(CASES.map((c) => run(c.id, 1, 0.25))));
    const dir = makeWave({ stored: [a, b] });
    expect((await quiet(() => main([dir], p, DATE))).out).toContain(
      "Refused: the wave ran with a stored control. Give its files with --control.",
    );
    expect((await quiet(() => main([dir, "--control", a], p, DATE))).out).toContain("are not the stored control of the wave");
    expect((await quiet(() => main([makeWave(), "--control", a], p, DATE))).out).toContain("Refused: the control ran in the wave.");
    expect(text(p)).toBe(before);
    const r = await quiet(() => main([dir, "--control", `${a},${b}`], p, DATE));
    expect([r.code, r.out]).toEqual([0, "Recorded architecture: fail-cost."]);
    expect(entryIn(p)?.c?.value).toBeCloseTo(2.4);
    expect(entryIn(p)?.files?.control).toBe("ctl/a.json,ctl/b.json");
    expect(readFileSync(p.results, "utf8")).toContain("Control repeats: 3.");
    for (const x of [TMP, "wombat", "zebra"]) expect(text(p).replace(before, "")).not.toContain(x);
  });

  test("a replay arm of a wave with a stored control reads the repeats of its block of the first file only", async () => {
    const p = copies();
    const [a, b] = ["a2", "b2"].map((f) => join(RES, "ctl", `${f}.json`)) as [string, string];
    save(a, result(CASES.flatMap((c) => [run(c.id, 1, 1), run(c.id, 2, 10)])));
    save(b, result(CASES.map((c) => run(c.id, 1, 10))));
    const r = await quiet(() => main([makeWave({ stored: [a, b], cls: "replay" }), "--control", `${a},${b}`], p, DATE));
    expect(r.out).toBe("Recorded architecture: fail-cost.");
    expect(entryIn(p)?.c?.value).toBeCloseTo(3);
  });

  test("an optional switch has no cost limit, in a wave from plan.json and for stored files with --optional", async () => {
    const p = copies();
    const dir = flatWave({ at: "final", b: 2, state: "inconclusive" }, { optional: true }, 3);
    const wave = await quiet(() => main([dir], p, DATE));
    expect(wave.out).toBe("Recorded architecture: inconclusive.");
    expect(entryIn(p)).toMatchObject({ state: "inconclusive", optional: true });
    expect(readFileSync(p.ledger, "utf8")).toContain("- architecture: inconclusive (2026-12-02, wave files), optional switch, class arms,");
    expect((await quiet(() => main([dir, "--optional"], p, DATE))).out).toContain("Usage:");
    const files = [join(dir, "control", "t-c.json"), join(dir, "arm1-architecture", "t-c.json")];
    expect((await quiet(() => main(["architecture", ...files], p, DATE))).out).toContain("Recorded architecture: fail-cost.");
    expect(entryIn(p)?.optional).toBeUndefined();
    const stored = await quiet(() => main(["architecture", ...files, "--optional"], p, DATE));
    expect(stored.out).toContain("Recorded architecture: inconclusive.");
    expect(entryIn(p)).toMatchObject({ state: "inconclusive", source: "stored", optional: true });
    expect((await quiet(() => main(["architecture", ...files, "--control", files[0] as string], p, DATE))).out).toContain("Usage:");
  });

  test("the gain floor comes from plan.json, and a plan without it reads as +4 points", async () => {
    const p = copies();
    // 16 of 17 cases hit once in 28 runs, so d is +3.4 points and its upper bound is +3.6 at most.
    const REPEATS = 28;
    const hit = item("hit");
    const at = { state: "no-gain", at: "stopped", b: REPEATS } as const;
    const wave = (state: Saved["parts"][string], rule: Plan["rule"]) => {
      const dir = makeWave({ state, rule, blocks: REPEATS });
      const arm = (variants: string[]) => ({
        ...result(
          CASES.flatMap((c, k) => Array.from({ length: REPEATS }, (_, n) => run(c.id, n + 1, 1, variants.length && k && !n ? [hit] : []))),
          variants,
        ),
        fingerprint: "fp-floor",
      });
      save(join(dir, "control", "t-c.json"), arm([]));
      save(join(dir, "arm1-architecture", "t-c.json"), arm(["architecture"]));
      return dir;
    };
    const key = `${itemHash(hit)} bug:B1 m${MATCHER_VERSION} ${MATCHER_HASH}`;
    save(join(TMP, "local", "labels", "fp-floor", "matches.json"), {
      format: 1,
      cases: Object.fromEntries(CASES.map((c) => [c.id, { [key]: { match: true, why: "w" } }])),
      changed: Object.fromEntries(CASES.map((c) => [c.id, ["zebra/g.ts"]])),
    });
    const { gain: _, ...bare } = VERDICT_RULE;
    for (const rule of [{ ...VERDICT_RULE, gain: 0.04 }, bare, undefined])
      expect((await quiet(() => main([wave(at, rule)], p, DATE))).out).toBe("Recorded architecture: no-gain.");
    expect((await quiet(() => main([wave(at, VERDICT_RULE)], p, DATE))).out).toContain(
      "recomputes to inconclusive, but state.json has no-gain",
    );
    const now = await quiet(() => main([wave({ ...at, at: "final", state: "inconclusive" }, VERDICT_RULE)], p, DATE));
    expect(now.out).toBe("Recorded architecture: inconclusive.");
  });
});

describe("eval:measure record, stored facts and the stale mark (eval-suite-code-review-2026-12-18.md A10, WP-M2)", () => {
  const read = (p: Paths) => verdictsFile.parse(JSON.parse(readFileSync(p.verdicts, "utf8")));

  test("refuses variant files that add two variants and control files with a variant that the variant files lack", async () => {
    const p = copies();
    const before = text(p);
    const [c, two, cv] = ["c5", "two5", "cv5"].map((f) => join(RES, "stored", `${f}.json`)) as [string, string, string];
    save(c, control);
    save(two, result(costly.runs, ["architecture", "handoff"]));
    save(cv, result(control.runs, ["handoff"]));
    const both = await quiet(() => main(["architecture", c, two], p, DATE));
    expect(both.code).toBe(2);
    expect(both.out).toContain("must add only architecture to the control. They add: architecture, handoff.");
    const v = join(RES, "stored", "v5.json");
    save(v, costly);
    const onlyControl = await quiet(() => main(["architecture", cv, v], p, DATE));
    expect(onlyControl.code).toBe(2);
    expect(onlyControl.out).toContain("the control files have variants that the variant files lack: handoff.");
    expect(text(p)).toBe(before);
  });

  test("stores the warnings, the result paths below eval-results with #k, the scope hash, and the waiver; refuses a file outside", async () => {
    const p = copies();
    const [c, v, d] = ["c6", "v6", "d6"].map((f) => join(RES, "stored", "m2", `${f}.json`)) as [string, string, string];
    save(c, control);
    save(v, { ...costly, requested: { model: "default", effort: "high" } });
    save(d, result([], [], [kase(1)]));
    const args = ["architecture", `${c},${c}#2`, v, "--cases-from", v, "--no-design-waiver", "A free pilot."];
    const r = await quiet(() => main(args, p, DATE));
    expect(r.code).toBe(0);
    const e = read(p).architecture;
    expect(e?.warnings).toBe("The arms ran different models or --effort values.");
    expect(e?.files).toEqual({
      control: "stored/m2/c6.json,stored/m2/c6.json#2",
      variant: "stored/m2/v6.json",
      casesFrom: "stored/m2/v6.json",
    });
    expect(e?.scope).toBe(storeScope());
    expect(e?.waiver).toBe("A free pilot.");
    expect(e?.stale).toBeUndefined();
    expect(text(p)).not.toContain(TMP);
    const designed = await quiet(() => main(["architecture", c, v, "--design", d], p, DATE));
    expect(designed.code).toBe(0);
    expect(read(p).architecture?.files?.design).toBe("stored/m2/d6.json");
    expect(read(p).architecture?.waiver).toBeUndefined();
    const outside = join(TMP, "elsewhere", "v6.json");
    save(outside, costly);
    const before = text(p);
    const refused = await quiet(() => main(["architecture", c, outside], p, DATE));
    expect(refused.code).toBe(2);
    expect(refused.out).toContain("not in an eval-results folder");
    expect(text(p)).toBe(before);
    expect(resultPath(join(RES, "a", "eval-results", "b.json#3"))).toBe("b.json#3");
  });

  test("a later record marks an entry stale after a scope edit and clears the mark when the scope is back; old entries keep their bytes", async () => {
    const p = copies();
    const old = { ...notMeasured("A reason.", DATE), probe: "An old probe." };
    writeFileSync(p.verdicts, `${JSON.stringify({ handoff: old }, null, 2)}\n`);
    const [c, v] = [join(RES, "stored", "c7.json"), join(RES, "stored", "v7.json")];
    save(c, control);
    save(v, costly);
    expect((await quiet(() => main(["architecture", c, v], p, DATE))).code).toBe(0);
    expect(read(p).architecture?.warnings).toBeUndefined();
    const scopeFile = join(TMP, "local", "labels", "fp-scope-test", "scope.json");
    save(scopeFile, { format: 1, cases: {} });
    try {
      expect((await quiet(() => main(["twice", "--not-measured", "Only a pilot without labels ran."], p, DATE))).code).toBe(0);
      const stale = read(p).architecture;
      expect(stale?.stale).toBe(true);
      expect(entryText(stale as VerdictEntry)).toContain(
        "The known problems changed after this measurement, so the numbers may be out of date.",
      );
      expect(readFileSync(p.ledger, "utf8")).toContain("Stale: the must-find scope changed after this record.");
      expect(read(p).handoff).toEqual(old);
    } finally {
      rmSync(scopeFile);
    }
    expect((await quiet(() => main(["twice", "--not-measured", "Only a pilot without labels ran."], p, DATE))).code).toBe(0);
    expect(read(p).architecture?.stale).toBeUndefined();
    expect(readFileSync(p.ledger, "utf8")).not.toContain("Stale:");
    expect(readFileSync(p.ledger, "utf8")).toContain(entryLine("handoff", old));
  });
});
