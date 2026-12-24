// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md MS4: bun run eval:measure. Stand-ins of run.ts and label.ts drive the wave logic on a temp local
// set; one wave runs the real run.ts and eval:label with the fake CLI. Every CLI path gets the fake CLI. No real claude.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { NAMING, setFingerprint } from "../../scripts/eval/cases";
import {
  advance,
  armJudge,
  armRefusal,
  blockOrder,
  casesHash,
  DEPS,
  type Deps,
  FAIL,
  levelOf,
  main,
  type Plan,
  POSITIVE,
  parseArm,
  parseGoals,
  parseMeasure,
  planRefusal,
  runFiles,
  type Saved,
  type Step,
  type Swap,
  stepText,
  subsetIds,
  swapLimit,
} from "../../scripts/eval/measure";
import { callsDir, EVAL_PROFILE_VERSION, evalProfile, parseOptions, replayRefusal, main as runMain } from "../../scripts/eval/run";
import { type CaseRun, type EvalCaseInfo, type EvalResult, groupBootstrap, keptRun, LOCAL_TOLERANCE } from "../../scripts/eval/score";
import {
  chosenClass,
  classOf,
  type Estimates,
  estimate,
  MIN_GROUPS,
  pool,
  profileChanges,
  reportText,
  storedClass,
  verdictOf,
} from "../../scripts/eval/verdict";
import { profileRevision, promptVersion, verifierEffort } from "../../src/server/review/catalog";
import { RECHECK_POSTED } from "../../src/server/review/jobs";
import { readRecords } from "../support/fake-claude";
import { claudeStream } from "../support/review-fixture";
import { makeNaturalSet, type NaturalSet } from "../support/seed-fixture";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/measure.ts", import.meta.dir)}`);

const SLOW = 180_000;
const ROOT = resolve(import.meta.dir, "../..");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const TMP = mkdtempSync(join(tmpdir(), "rl-eval-measure-test-"));
const ENV = ["REVIEW_LOOP_EVAL_LOCAL", "REVIEW_LOOP_DATA_DIR", "REVIEW_LOOP_SECRETS"] as const;
const savedEnv = ENV.map((k) => [k, process.env[k]] as const);
let nat: NaturalSet;
let ids: string[];
let scenario: string;
let runner: string[];

beforeAll(async () => {
  nat = await makeNaturalSet(join(TMP, "fx"));
  process.env.REVIEW_LOOP_EVAL_LOCAL = nat.dir;
  ids = [nat.host, nat.mergeHost].sort();
  scenario = join(TMP, "scenario.json");
  writeFileSync(
    scenario,
    JSON.stringify({
      record: join(TMP, "calls.jsonl"),
      auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(TMP, "projects") },
      fixture: claudeStream(TMP, "measure", "claude-synthetic/review-agent-tree.jsonl", {
        summary: "Fake review.",
        risks: [],
        questions: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        findings: [],
      }),
      delayMs: 1,
    }),
  );
  runner = ["--runner", process.execPath, FAKE, scenario];
}, SLOW);
afterAll(() => {
  for (const [k, v] of savedEnv)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
});

const read = <T = EvalResult>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;
const jsonIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const fileIn = (dir: string) => join(dir, jsonIn(dir)[0] as string);
let folders = 0;
const folder = (name: string) => join(TMP, `${name}-${++folders}`);
const fingerprintOf = (list: string[]) =>
  setFingerprint(
    list.map((id) => ({
      id,
      hash: createHash("sha256")
        .update(readFileSync(join(nat.dir, "cases", id, "case.json"), "utf8"))
        .digest("hex"),
    })),
  );
const info = (id: string): EvalCaseInfo => ({
  id,
  title: "Synthetic title",
  language: "typescript",
  changedLines: 20,
  base: "b",
  head: "h",
  bugs: [],
  traps: [],
  extras: [],
});
// A result of the given cases with no run, as run.ts starts one. A list with a case outside the natural set gets no real fingerprint.
function synth(list: string[], variants: string[], repeat: number, createdAt = new Date().toISOString()): EvalResult {
  const known = list.every((id) => existsSync(join(nat.dir, "cases", id, "case.json")));
  return {
    format: 1,
    naming: NAMING,
    createdAt,
    commit: "abc123",
    dirty: false,
    promptVersion: "2.9",
    cliVersion: "2.1.300",
    runner: "fake",
    profile: { id: "general", name: "Review", revision: `rev-${variants.join("+")}`, variants },
    volume: "balanced",
    requested: { model: "opus", effort: "medium" },
    set: "local",
    tolerance: 3,
    fingerprint: known ? fingerprintOf(list) : "synthetic",
    repeat,
    cases: list.map(info),
    runs: [],
  };
}
const caseRun = (id: string, repeat: number, cost: number, limit: boolean): CaseRun => ({
  case: id,
  repeat,
  run: 1,
  status: limit ? "failed" : "completed",
  errorKind: limit ? "usage_limit" : null,
  error: null,
  model: "opus",
  effort: "medium",
  effortDefault: null,
  startedAt: 1,
  finishedAt: 2,
  minutes: 1,
  usage: { costUsd: cost } as CaseRun["usage"],
  items: [],
  dropped: [],
  questions: 0,
});
// A result file with the given cases, for in: and out: subsets and foreign files.
function caseFile(name: string, list: string[], createdAt?: string) {
  const f = join(TMP, `${name}.json`);
  writeFileSync(f, JSON.stringify(synth(list, [], 1, createdAt)));
  return f;
}

// Case IDs that the tests add to reach MIN_GROUPS PR groups.
const EXTRA = Array.from({ length: MIN_GROUPS }, (_, k) => `extra-case-${k + 1}`);
// A copy of the natural set with more cases, each in its own PR group, so that a wave verdict can reach MIN_GROUPS groups.
function wideSet(): string {
  const dir = folder("wide");
  cpSync(nat.dir, dir, { recursive: true });
  const host = JSON.parse(readFileSync(join(nat.dir, "cases", nat.host, "case.json"), "utf8"));
  for (let k = 1; k <= MIN_GROUPS - ids.length; k++) {
    const id = EXTRA[k - 1] as string;
    mkdirSync(join(dir, "cases", id));
    writeFileSync(join(dir, "cases", id, "case.json"), JSON.stringify({ ...host, id, group: `pr${100 + k}` }));
  }
  return dir;
}

// Console output of f, captured.
async function capture(f: () => Promise<number>) {
  const lines: string[] = [];
  const out = { log: console.log, error: console.error, warn: console.warn };
  const keep = (...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  };
  console.log = keep;
  console.error = keep;
  console.warn = keep;
  try {
    return { code: await f(), text: lines.join("\n") };
  } finally {
    Object.assign(console, out);
  }
}
const noCaseId = (text: string) => {
  for (const id of [...ids, ...EXTRA]) expect(text).not.toContain(id);
};

type Call = {
  kind: "run" | "label";
  part: string;
  repeat?: number;
  resume?: boolean;
  replay?: string | null;
  variants?: string[];
  cases?: number;
  // The run.ts arguments.
  args?: string[];
};
type Script = {
  limit?: (c: Call) => boolean;
  // A run that fails without a usage limit, as a failed check phase leaves it.
  fail?: (c: Call, id: string, repeat: number) => boolean;
  labelCode?: (part: string, n: number) => number;
  cost?: Record<string, number>;
  checkout?: () => { commit: string; dirty: boolean };
  version?: () => string;
  verdict?: Deps["verdict"];
  // Each step prints a case ID, as a leak would.
  leak?: boolean;
  // The run files that differ from the commit of the stored control. Default: none.
  changed?: string[] | null;
  // A new result takes its header and its cases from this one.
  like?: EvalResult;
};
// Stand-ins of run.ts main and label.ts main. The run stand-in parses the arguments with run.ts parseOptions, writes a synthetic
// result, and keeps the kept runs on --resume, as run.ts does.
function standIns(s: Script = {}) {
  const calls: Call[] = [];
  let labels = 0;
  const deps: Deps = {
    run: async (argv) => {
      const p = parseOptions(argv);
      if ("error" in p) throw new Error(p.error);
      const variants = p.variants ?? [];
      const list = p.cases.split(",");
      const call: Call = {
        kind: "run",
        part: basename(p.resume ? dirname(p.resume) : p.out),
        repeat: p.repeat,
        resume: p.resume !== null,
        replay: p.replayFind,
        variants,
        cases: list.length,
        args: argv,
      };
      calls.push(call);
      if (s.leak) console.log(`Run of ${list.join(", ")}.`);
      const limit = s.limit?.(call) ?? false;
      let file: string;
      let r: EvalResult;
      if (p.resume) {
        file = p.resume;
        const saved = read(file);
        r = { ...saved, repeat: p.repeat, runs: saved.runs.filter(keptRun) };
      } else {
        mkdirSync(callsDir(join(p.out, "x.json")), { recursive: true });
        file = join(p.out, "2026-12-02T00-00-00-000Z-abc123.json");
        r = synth(list, variants, p.repeat);
        if (s.like)
          r = { ...s.like, createdAt: r.createdAt, repeat: p.repeat, cases: s.like.cases.filter((c) => list.includes(c.id)), runs: [] };
        // As run.ts evalProfile and its requested field: the model and verifier flags reach the profile, and a replay names its recording.
        const verifier = { ...(p.verifierModel && { model: p.verifierModel }), ...(p.verifierEffort && { effort: p.verifierEffort }) };
        r.profile = { ...r.profile, ...(p.model && { model: p.model }), ...(Object.keys(verifier).length && { verifier }) };
        if (p.advisor) r.profile.advisor = null;
        if (p.effort) r.profile.effort = p.effort;
        r.requested = {
          model: p.model ?? "default",
          effort: p.effort ?? "default",
          ...(p.advisor && { advisor: p.advisor }),
          ...(p.replayFind && { replayOf: basename(p.replayFind) }),
        };
      }
      const cost = s.cost?.[variants.join("+")] ?? 1;
      // startedAt: the number of the run call, so a test sees which call made a run.
      const made = (id: string, k: number): CaseRun => ({
        ...caseRun(id, k, cost, limit),
        ...(s.fail?.(call, id, k) && { status: "failed" as const, errorKind: "process" as const }),
        startedAt: runs(calls).length,
      });
      for (let k = 1; k <= p.repeat; k++)
        for (const id of list) if (!r.runs.some((x) => x.case === id && x.repeat === k)) r.runs.push(made(id, k));
      writeFileSync(file, JSON.stringify(r));
      return 0;
    },
    label: async (argv) => {
      const part = basename(dirname(argv[0] as string));
      calls.push({ kind: "label", part });
      if (s.leak) console.error(`Label of ${ids.join(", ")}.`);
      return s.labelCode?.(part, ++labels) ?? 0;
    },
    check: async () => ({ ok: true, version: s.version?.() ?? "2.1.300" }),
    checkout: async () => s.checkout?.() ?? { commit: "abc123", dirty: false },
    changed: async () => (s.changed === undefined ? [] : s.changed),
    verdict: s.verdict ?? DEPS.verdict,
  };
  return { deps, calls };
}
const argvAfter = (a: string[], flag: string) => a[a.indexOf(flag) + 1] as string;
const runs = (calls: Call[]) => calls.filter((c) => c.kind === "run");
const argv = (results: string, arms: string, more: string[] = []) => [
  "--arms",
  arms,
  "--blocks",
  "2",
  "--model",
  "opus",
  "--results",
  results,
  ...more,
  ...runner,
];
const stateOf = (results: string) => read<Saved>(join(results, "state.json"));
const steps = (results: string) => Object.fromEntries(Object.entries(stateOf(results).parts).map(([k, v]) => [k, stepText(v)]));

describe("arms and classes (measurement.md B1)", () => {
  test("the class of each variant comes from code, and an arm of two classes is refused", () => {
    expect(classOf(["what-else"])).toBe("addon");
    expect(classOf(["second-look"])).toBe("addon");
    expect(classOf(["twice-small"])).toBe("addon");
    expect(classOf(["twice"])).toBe("addon");
    expect(classOf(["verify-scope"])).toBe("replay");
    expect(classOf(["obligations", "verify-scope"])).toBe("replay");
    // show-unsure is in VERIFY_ONLY, but it rescores.
    expect(classOf(["show-unsure"])).toBe("rescore");
    expect(classOf(["architecture", "handoff"])).toBe("arms");
    expect(classOf([])).toBe("arms");
    expect(parseArm("lists2@all", 1)).toMatchObject({ name: "lists2@all", variants: ["lists2"], subset: { kind: "all" } });
    expect(classOf(["lists2"])).toBe("arms");
    expect(() => classOf(["what-else", "architecture"])).toThrow("Refused: the variants what-else, architecture have different classes");
    expect(() => parseArm("what-else+obligations@all", 1)).toThrow("different classes (addon, replay)");
  });

  test("the arm parser: variants, subsets, folders, and refusals", () => {
    expect(parseArm("what-else@out:C:/x/p10.json", 1)).toEqual({
      part: "arm1",
      dir: "arm1-what-else",
      name: "what-else@out",
      variants: ["what-else"],
      subset: { kind: "out", file: resolve("C:/x/p10.json") },
      cls: "addon",
    });
    expect(parseArm("architecture+handoff@large", 2)).toMatchObject({
      dir: "arm2-architecture+handoff",
      subset: { kind: "large" },
      cls: "arms",
    });
    for (const bad of ["what-else", "what-else@", "what-else@in", "what-else@all:x", "nope@all", "what-else+what-else@all"])
      expect(() => parseArm(bad, 1)).toThrow("Refused:");
  });

  test("stored files: the class of the variants that the variant profile has and the control lacks; --class arms overrides", () => {
    const plain = synth(ids, [], 1);
    expect(storedClass(plain, synth(ids, ["what-else"], 1))).toBe("addon");
    expect(storedClass(plain, plain)).toBe("arms");
    expect(storedClass(synth(ids, ["architecture"], 1), synth(ids, ["architecture", "verify-scope"], 1))).toBe("replay");
    expect(storedClass(plain, { ...plain, unsureShown: true })).toBe("rescore");
    expect(chosenClass(undefined, "addon")).toBe("addon");
    expect(chosenClass("arms", "addon")).toBe("arms");
    expect(chosenClass("replay", "replay")).toBe("replay");
    expect(() => chosenClass("addon", "arms")).toThrow("Refused: --class addon does not fit the variant. Its class is arms.");
    expect(() => chosenClass("rescore", "replay")).toThrow("Refused:");
  });

  test("subsets: in, out, all, and large, with refusals in counts only", () => {
    const all = [{ id: "a" }, { id: "b", large: undefined }, { id: "c" }];
    const f = caseFile("subset-ac", ["a", "c"]);
    expect(subsetIds({ kind: "in", file: f }, all, 1)).toEqual(["a", "c"]);
    expect(subsetIds({ kind: "out", file: f }, all, 1)).toEqual(["b"]);
    expect(subsetIds({ kind: "all" }, all, 1)).toEqual(["a", "b", "c"]);
    expect(() => subsetIds({ kind: "large" }, all, 1)).toThrow("Refused: the local set has no large field");
    expect(
      subsetIds(
        { kind: "large" },
        [
          { id: "a", large: true },
          { id: "b", large: false },
        ],
        1,
      ),
    ).toEqual(["a"]);
    const other = caseFile("subset-x", ["a", "zebracorn-x"]);
    expect(() => subsetIds({ kind: "out", file: other }, all, 3)).toThrow(
      "Refused: 1 of 2 cases in the out: file of arm 3 are not in the local set.",
    );
  });

  test("out: names the cases that can count beside its file as --design: no dev case, and no case of a PR group with one", () => {
    const set = [
      { id: "a", group: "g1" },
      { id: "b", group: "g1" },
      { id: "c", group: "g2", split: "dev" as const },
      { id: "d", group: "g2" },
      { id: "e", group: "g3" },
    ];
    const file = join(TMP, "subset-design.json");
    const r = synth(["a"], [], 1);
    writeFileSync(file, JSON.stringify({ ...r, cases: r.cases.map((c) => ({ ...c, group: "g1" })) }));
    expect(subsetIds({ kind: "out", file }, set, 1)).toEqual(["e"]);
    expect(subsetIds({ kind: "in", file }, set, 1)).toEqual(["a"]);
    expect(subsetIds({ kind: "all" }, set, 1)).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("the options: --real needs --model, --real and --runner refuse each other, and --blocks keeps the --repeat limit", () => {
    const base = ["--arms", "architecture@all", "--blocks", "2", "--results", "r"];
    expect(parseMeasure([...base, "--real"])).toEqual({ error: "--real needs --model, so each run pins the same model." });
    expect(parseMeasure([...base, ...runner])).toEqual({ error: "--real needs --model, so each run pins the same model." });
    expect(parseMeasure([...base, "--model", "opus", "--real", ...runner])).toEqual({ error: "Pass --real or --runner, not both." });
    expect(parseMeasure(["--arms", "architecture@all", "--blocks", "11", "--results", "r"])).toEqual({
      error: "--blocks must be 1 to 10.",
    });
    expect(parseMeasure([...base, "--effort", "huge"])).toMatchObject({ error: expect.stringContaining("--effort must be one of") });
    expect(parseMeasure([...base, "--advisor", "on"])).toEqual({ error: "--advisor takes only the value off." });
    for (const flag of ["advisor", "verifier-advisor"])
      expect(parseMeasure(["--arms", "@all", "--blocks", "1", "--results", "r", "--advisor", "off", "--swap", `1=${flag}:off`])).toEqual({
        error: `--swap 1=${flag}:off changes nothing: --advisor off runs each arm without the advisor. Leave out the swap.`,
      });
    expect(parseMeasure(base)).toMatchObject({ advisor: null, real: false, model: null, effort: "medium", blocks: 2, waiver: null });
    expect(parseMeasure([...base, "--no-design-waiver", " A free pilot. "])).toMatchObject({ waiver: "A free pilot.", design: null });
    for (const bad of [[" "], ["A free pilot.", "--design", "d.json"]])
      expect(parseMeasure([...base, "--no-design-waiver", ...bad])).toEqual({
        error: "--no-design-waiver needs a reason and no --design.",
      });
  });
});

describe("block order and arm states (measurement.md B2)", () => {
  const arms = [
    { part: "arm1", cls: "arms" as const },
    { part: "arm2", cls: "replay" as const },
    { part: "arm3", cls: "addon" as const },
    { part: "arm4", cls: "rescore" as const },
  ];

  test("odd blocks run the control first; even blocks reverse the finder arms and run the control last; replay and rescore follow it", () => {
    expect(blockOrder(1, arms)).toEqual(["control", "arm2", "arm4", "arm1", "arm3"]);
    expect(blockOrder(2, arms)).toEqual(["arm3", "arm1", "control", "arm2", "arm4"]);
    expect(blockOrder(3, arms)).toEqual(blockOrder(1, arms));
    expect(blockOrder(4, arms.slice(0, 1))).toEqual(["arm1", "control"]);
  });

  test("each transition of the table", () => {
    const B = 2;
    const run1: Step = { at: "running", b: 1 };
    expect(advance({ at: "planned" }, { kind: "start", b: 1 })).toEqual(run1);
    expect(advance({ at: "next", b: 2 }, { kind: "start", b: 2 })).toEqual({ at: "running", b: 2 });
    expect(advance(run1, { kind: "ran" })).toEqual({ at: "ran", b: 1 });
    expect(advance({ at: "ran", b: 1 }, { kind: "labelled" })).toEqual({ at: "labelled", b: 1 });
    const lab = (b: number): Step => ({ at: "labelled", b });
    for (const state of FAIL) expect(advance(lab(1), { kind: "verdict", state, blocks: B })).toEqual({ at: "stopped", b: 1, state });
    expect(advance(lab(1), { kind: "verdict", state: "inconclusive", blocks: B })).toEqual({ at: "next", b: 2 });
    expect(advance(lab(1), { kind: "verdict", state: "not-measured", blocks: B })).toEqual({ at: "next", b: 2 });
    expect(advance(lab(2), { kind: "verdict", state: "pass", blocks: B })).toEqual({ at: "final", b: 2, state: "pass" });
    expect(advance(lab(2), { kind: "verdict", state: "inconclusive", blocks: B })).toEqual({ at: "final", b: 2, state: "inconclusive" });
    expect(advance(lab(1), { kind: "control", live: true, blocks: B })).toEqual({ at: "next", b: 2 });
    expect(advance(lab(1), { kind: "control", live: false, blocks: B })).toEqual({ at: "final", b: 1, state: null });
    expect(advance(lab(2), { kind: "control", live: true, blocks: B })).toEqual({ at: "final", b: 2, state: null });
  });

  test("each other pair throws, and a pass before the final block throws", () => {
    expect(() => advance({ at: "planned" }, { kind: "start", b: 2 })).toThrow("Invalid transition: planned on start.");
    expect(() => advance({ at: "next", b: 3 }, { kind: "start", b: 2 })).toThrow("Invalid transition");
    expect(() => advance({ at: "planned" }, { kind: "ran" })).toThrow("Invalid transition");
    expect(() => advance({ at: "running", b: 1 }, { kind: "labelled" })).toThrow("Invalid transition");
    expect(() => advance({ at: "ran", b: 1 }, { kind: "verdict", state: "harm", blocks: 2 })).toThrow("Invalid transition");
    expect(() => advance({ at: "final", b: 2, state: "pass" }, { kind: "start", b: 3 })).toThrow("Invalid transition");
    expect(() => advance({ at: "stopped", b: 1, state: "harm" }, { kind: "start", b: 2 })).toThrow("Invalid transition");
    expect(() => advance({ at: "running", b: 1 }, { kind: "control", live: true, blocks: 2 })).toThrow("Invalid transition");
    expect(() => advance({ at: "labelled", b: 1 }, { kind: "verdict", state: "pass", blocks: 2 })).toThrow(
      "A pass in block 1 of 2 is not allowed.",
    );
  });

  test("C5: a futile inconclusive verdict stops the arm before the final block; a positive state needs the final block", () => {
    const labelled: Step = { at: "labelled", b: 1 };
    expect(advance(labelled, { kind: "verdict", state: "inconclusive", blocks: 2, futile: true })).toEqual({
      at: "stopped",
      b: 1,
      state: "inconclusive",
    });
    expect(stepText({ at: "stopped", b: 1, state: "inconclusive" })).toBe("stopped(inconclusive, block 1)");
    expect(() => advance({ at: "labelled", b: 2 }, { kind: "verdict", state: "inconclusive", blocks: 2, futile: true })).toThrow(
      "A futility stop needs the state inconclusive before the final block, not inconclusive in block 2 of 2.",
    );
    expect(() => advance(labelled, { kind: "verdict", state: "no-gain", blocks: 2, futile: true })).toThrow("A futility stop needs");
    expect(POSITIVE).toEqual(["pass", "equal-cheaper", "target", "trade-off"]);
    for (const state of POSITIVE) {
      expect(() => advance(labelled, { kind: "verdict", state, blocks: 2 })).toThrow("in block 1 of 2 is not allowed.");
      expect(advance({ at: "labelled", b: 2 }, { kind: "verdict", state, blocks: 2 })).toEqual({ at: "final", b: 2, state });
    }
  });

  test("C1 to C4: the arm rules, the swap limit per phase, the interval level, and the verdict options of each arm", () => {
    const sw = (...flags: Swap["flag"][]) => ({ swaps: flags.map((flag) => ({ flag, value: "x" })) });
    expect(armRefusal({ variants: ["architecture"] }, "gain", sw("model").swaps)).toBe("a swap needs an arm without a variant (C2).");
    expect(armRefusal({ variants: ["architecture"] }, "cheaper", [])).toBe("goal cheaper needs an arm without a variant (C1).");
    expect(armRefusal({ variants: [] }, "target", [])).toBe("goal target needs a variant (C3, C4).");
    expect(armRefusal({ variants: [] }, "trade-off", [])).toBe("goal trade-off needs a variant (C3, C4).");
    expect(armRefusal({ variants: [] }, "cheaper", [])).toBeNull();
    expect(armRefusal({ variants: ["architecture"] }, "trade-off", [])).toBeNull();
    // A swap arm counts once in each phase that it changes; the A/A arm (no swap) counts in none.
    const three = [sw("verifier-model"), sw("verifier-effort"), sw("verifier-model", "verifier-effort")];
    expect(swapLimit(three)).toBe("Refused: 3 swap arms change the verify phase. C2 allows at most 2 on one control.");
    expect(swapLimit([sw("verifier-model"), sw("verifier-effort", "model"), sw("model"), sw()])).toBeNull();
    const two = [sw(), sw("verifier-model"), sw("verifier-model", "verifier-effort"), sw("model")];
    expect([0, 1, 2, 3].map((k) => levelOf(two, k, 2, 2))).toEqual([0.9, 0.95, 0.95, 0.9]);
    expect([0, 3].map((k) => levelOf(two, k, 1, 2))).toEqual([0.95, 0.95]);
    expect(armJudge([{ variants: [], goal: "cheaper", ...sw("verifier-model") }], 0, 1, 2)).toEqual({
      final: false,
      level: 0.95,
      goal: "cheaper",
      swaps: [{ flag: "verifier-model", value: "x" }],
      block: { b: 1, blocks: 2, finalLevel: 0.9 },
    });
    // A plan.json made before the goal field: goal gain, and a variant arm is no swap arm.
    expect(armJudge([{ variants: ["architecture"] }], 0, 2, 2)).toEqual({
      final: true,
      level: 0.9,
      goal: "gain",
      block: { b: 2, blocks: 2, finalLevel: 0.9 },
    });
  });

  test("planRefusal names the first setting that differs from plan.json", () => {
    const key = {
      blocks: 2,
      model: "opus",
      effort: "medium",
      design: null,
      control: { cases: "h", count: 2 },
      arms: [{ part: "arm1", name: "architecture@all", variants: ["architecture"], class: "arms" as const, cases: "h", count: 2 }],
    };
    expect(planRefusal(key, key)).toBeNull();
    expect(planRefusal(key, { ...key, model: null })).toBeNull();
    expect(planRefusal(key, { ...key, blocks: 3 })).toBe(
      "Refused: the wave in this folder ran --blocks 2, but this command has --blocks 3.",
    );
    expect(planRefusal(key, { ...key, model: "sonnet" })).toContain("--model opus");
    expect(planRefusal(key, { ...key, effort: "high" })).toContain("--effort medium");
    expect(planRefusal({ ...key, advisor: "off" }, key)).toBe(
      "Refused: the wave in this folder ran --advisor off, but this command has no --advisor.",
    );
    expect(planRefusal(key, { ...key, design: "d" })).toContain("another --design set");
    expect(planRefusal(key, { ...key, arms: [] })).toContain("other arms or cases: architecture@all");
    // C0.1: a plan.json made before the goal field reads as goal gain with no swap.
    const arm = key.arms[0] as (typeof key.arms)[number];
    const gain = { ...key, arms: [{ ...arm, goal: "gain" as const, swaps: [] }] };
    expect(planRefusal(key, gain)).toBeNull();
    expect(
      planRefusal(gain, {
        ...key,
        arms: [{ ...arm, goal: "cheaper" as const, swaps: [{ flag: "verifier-model" as const, value: "sonnet" }] }],
      }),
    ).toBe(
      "Refused: the wave in this folder ran arm 1 with goal gain and swaps none, but this command has goal cheaper and swaps verifier-model:sonnet. The goal is fixed before block 1.",
    );
  });

  test("--goal, --swap, and --slice: one goal per arm, gain by default; swaps on a gain or cheaper arm; a slice on each target arm", () => {
    expect(parseGoals([], [], 2)).toEqual({ goals: ["gain", "gain"], swaps: [[], []], slices: [undefined, undefined] });
    expect(parseGoals(["2=cheaper"], ["2=verifier-model:sonnet", "2=effort:low", "1=model:sonnet"], 2)).toEqual({
      goals: ["gain", "cheaper"],
      swaps: [
        [{ flag: "model", value: "sonnet" }],
        [
          { flag: "verifier-model", value: "sonnet" },
          { flag: "effort", value: "low" },
        ],
      ],
      slices: [undefined, undefined],
    });
    expect(parseGoals(["1=target"], [], 2, ["1=large"])).toEqual({
      goals: ["target", "gain"],
      swaps: [[], []],
      slices: ["large", undefined],
    });
    const error = (g: string[], w: string[]) => {
      const x = parseGoals(g, w, 2);
      return "error" in x ? x.error : null;
    };
    expect(error(["3=gain"], [])).toBe("--goal 3=gain: give the arm number 1 to 2, then =.");
    expect(error(["x=gain"], [])).toContain("give the arm number");
    expect(error(["1=faster"], [])).toBe("--goal 1=faster: the goal must be one of gain, cheaper, target, trade-off.");
    expect(error(["1=gain", "1=target"], [])).toBe("--goal: arm 1 has more than one goal.");
    expect(error(["1=trade-off"], ["1=model:sonnet"])).toBe("--swap 1=model:sonnet: only an arm with goal gain or cheaper has swaps (C2).");
    expect(error(["1=target"], [])).toBe("--goal 1=target: give its slice with --slice 1=<slice> (C3).");
    const slice = (g: string[], x: string[]) => {
      const r = parseGoals(g, [], 2, x);
      return "error" in r ? r.error : null;
    };
    expect(slice([], ["1=large"])).toBe("--slice 1=large: only an arm with goal target has a slice (C3).");
    expect(slice(["1=target"], ["1=huge"])).toBe("--slice 1=huge: the slice must be one of large, small, task, no-task, clean.");
    expect(slice(["1=target"], ["1=large", "1=small"])).toBe("--slice: arm 1 has more than one slice.");
    expect(error(["1=cheaper"], ["1=prompt:x"])).toContain(
      "with a flag of model, effort, reviewer-effort, verifier-model, verifier-effort, advisor, verifier-advisor",
    );
    expect(error(["1=cheaper"], ["1=advisor:opus"])).toBe("--swap 1=advisor:opus: the value must be off.");
    expect(error(["1=cheaper"], ["1=verifier-advisor:off"])).toBeNull();
    expect(error(["1=cheaper"], ["1=effort:fast"])).toBe("--swap 1=effort:fast: the value is no effort.");
    expect(error(["1=cheaper"], ["1=model:a b"])).toBe("--swap 1=model:a b: the value is no model name.");
    expect(error(["1=cheaper"], ["1=model:sonnet", "1=model:haiku"])).toBe("--swap: arm 1 has more than one model swap.");
    const o = parseMeasure([
      "--arms",
      "architecture@all,obligations@all",
      "--blocks",
      "2",
      "--results",
      "r",
      "--goal",
      "2=cheaper",
      "--swap",
      "2=verifier-effort:low",
    ]);
    expect("error" in o ? o.error : o.goals).toEqual(["gain", "cheaper"]);
    expect(parseMeasure(["--arms", "architecture@all", "--blocks", "2", "--results", "r", "--goal", "2=gain"])).toEqual({
      error: "--goal 2=gain: give the arm number 1 to 1, then =.",
    });
  });

  test("groupBootstrap: the 95% interval holds the 90% interval, and 0.9 stays the default (A13)", () => {
    const groups = Array.from({ length: 18 }, (_, k) => [((k * 7) % 11) / 10 - 0.5, ((k * 5) % 13) / 10 - 0.6]);
    const [d90, d95] = [groupBootstrap(groups), groupBootstrap(groups, 0.95)];
    expect(groupBootstrap(groups, 0.9)).toEqual(d90);
    expect(d95.low).toBeLessThan(d90.low);
    expect(d95.high).toBeGreaterThan(d90.high);
  });
});

describe("the add-on guard (measurement.md MS4)", () => {
  const addOn = {
    value: 0,
    low: 0,
    high: 0.02,
    mustFinds: 5,
    groups: MIN_GROUPS,
    grounded: true,
    credited: [0],
    shownOnly: [0],
    shown: { variant: 1, control: 1 },
    pass1: 1,
    loss: { variant: 0, control: 0 },
    perRepeat: 5,
    pass2: { runs: 0, of: 10 },
  };
  const e = (runs: number): Estimates => ({
    cls: "addon",
    ids: ["x"],
    groups: MIN_GROUPS,
    arms: { control: { repeats: 1, runs: 10 }, variant: { repeats: 1, runs: 10 } },
    d: addOn,
    addOn: { ...addOn, pass2: { runs, of: 10 } },
    cost: { ratio: { value: 1.1, low: 1, high: 1.2 }, cases: 3, skipped: 0 },
    j: { value: 0, low: -0.01, high: 0.01, a: 0, b: 0, unlabeled: [0, 0] },
    warnings: [],
  });

  test("an add-on arm without a pass-2 item is not-measured, never no-gain; the report gives the count", () => {
    const none = verdictOf(e(0), { final: true });
    expect(none).toEqual({
      state: "not-measured",
      why: "No variant run has an item of pass 2. The add-on did not run or found nothing, or the file predates the pass mark.",
    });
    expect(verdictOf(e(1), { final: true }).state).toBe("no-gain");
    expect(reportText(e(0), none)).toContain("Information: variant runs with an item of pass 2: 0 of 10.");
    expect(reportText({ ...e(1), cls: "arms", derived: "addon" }, none)).toContain("Class arms (it overrides the derived class addon).");
  });
});

describe("eval:measure verdict (offline)", () => {
  test("derives the class from the files, prints the override of --class arms, and refuses another class", async () => {
    const dir = folder("verdict");
    mkdirSync(dir);
    const control = join(dir, "c.json");
    const variant = join(dir, "v.json");
    const withRuns = (r: EvalResult, cost: number) => ({
      ...r,
      runs: r.cases.map((c) => caseRun(c.id, 1, cost, false)),
    });
    // Each case is its own PR group, so the verdict has MIN_GROUPS groups.
    const list = [...ids, ...EXTRA.slice(0, MIN_GROUPS - ids.length)];
    writeFileSync(control, JSON.stringify(withRuns(synth(list, [], 1), 1)));
    writeFileSync(variant, JSON.stringify(withRuns(synth(list, ["what-else"], 1), 2)));
    const derived = await capture(() => main(["verdict", control, variant]));
    expect(derived.code).toBe(0);
    expect(derived.text).toContain(`Class addon. Control: 1 repeat, ${MIN_GROUPS} runs.`);
    expect(derived.text).toContain("Verdict: fail-cost.");
    expect(derived.text).toContain("c, estimator whole run (no pass-2 cost recorded), variant over control run cost: 2.00");
    const arms = await capture(() => main(["verdict", control, variant, "--class", "arms"]));
    expect(arms.code).toBe(0);
    expect(arms.text).toContain("Verdict: fail-cost.");
    expect(arms.text).toContain("Class arms (it overrides the derived class addon).");
    const wrong = await capture(() => main(["verdict", control, variant, "--class", "replay"]));
    expect(wrong.code).toBe(2);
    expect(wrong.text).toContain("Refused: --class replay does not fit the variant. Its class is addon.");
    expect((await capture(() => main(["verdict", control]))).code).toBe(2);
    for (const t of [derived.text, arms.text]) {
      noCaseId(t);
      expect(t).not.toContain(dir);
    }
  });
});

describe("the wave with stand-ins of run.ts and eval:label", () => {
  test("the dry run starts no CLI, writes nothing, and prints the plan without a case ID", async () => {
    const results = folder("dry");
    const fail = async () => {
      throw new Error("The dry run started a step.");
    };
    const deps: Deps = { run: fail, label: fail, check: fail, checkout: fail, changed: fail, verdict: DEPS.verdict };
    const host = caseFile("dry-host", [nat.host]);
    const { code, text } = await capture(() =>
      main(["--arms", `what-else@out:${host},obligations@all,show-unsure@in:${host}`, "--blocks", "2", "--results", results], deps),
    );
    expect(code).toBe(2);
    expect(existsSync(results)).toBe(false);
    expect(text).toContain("eval:measure plan: 2 blocks, model not given (--real needs it), effort medium.");
    expect(text).toContain("Control: the shipped profile without a variant, 2 cases.");
    expect(text).toContain("Arm 1 what-else@out: class addon, goal gain, 1 case.");
    expect(text).toContain("Arm 3 show-unsure@in: class rescore, goal gain, 1 case, no run (eval:rescore --show-unsure of the control).");
    expect(text).toContain("Block 1: control, arm 2 obligations@all, arm 3 show-unsure@in, arm 1 what-else@out.");
    expect(text).toContain("Block 2: arm 1 what-else@out, control, arm 2 obligations@all, arm 3 show-unsure@in.");
    expect(text).toContain(
      "Runs per block: 5 (control 2, arm 1 what-else@out 1, arm 2 obligations@all 2, arm 3 show-unsure@in 0). Total runs: 10 at most.",
    );
    expect(text).toContain("arm3-show-unsure/rescore.json");
    noCaseId(text);
  });

  test(
    "a full wave: block order, --resume with --repeat b, the replay of the control, the rescore after it, labels, and final states",
    async () => {
      const results = folder("wave");
      const host = caseFile("wave-host", [nat.host]);
      // The steps print case IDs: the output guard replaces each one.
      const { deps, calls } = standIns({ leak: true });
      const arms = `architecture@all,obligations@all,show-unsure@all,what-else@in:${host}`;
      const { code, text } = await capture(() => main(argv(results, arms), deps));
      expect(code).toBe(0);
      const controlFile = fileIn(join(results, "control"));
      const r = runs(calls);
      expect(r.map((c) => `${c.part}#${c.repeat}`)).toEqual([
        "control#1",
        "arm2-obligations#1",
        "arm1-architecture#1",
        "arm4-what-else#1",
        "arm4-what-else#2",
        "arm1-architecture#2",
        "control#2",
        "arm2-obligations#2",
      ]);
      expect(r.map((c) => c.resume)).toEqual([false, false, false, false, true, true, true, true]);
      expect(r.filter((c) => c.part === "arm2-obligations").map((c) => c.replay)).toEqual([controlFile, controlFile]);
      expect(r.filter((c) => c.part !== "arm2-obligations").every((c) => c.replay === null)).toBe(true);
      expect(r.find((c) => c.part === "control")?.variants).toEqual([]);
      expect(r.find((c) => c.part === "arm4-what-else")?.cases).toBe(1);
      const labels = calls.filter((c) => c.kind === "label").map((c) => c.part);
      expect(labels).toEqual([
        "control",
        "arm2-obligations",
        "arm3-show-unsure",
        "arm1-architecture",
        "arm4-what-else",
        "arm4-what-else",
        "arm1-architecture",
        "control",
        "arm2-obligations",
        "arm3-show-unsure",
      ]);
      const rescored = read(join(results, "arm3-show-unsure", "rescore.json"));
      expect(rescored.unsureShown).toBe(true);
      expect(rescored.runs.length).toBe(4);
      expect(read(controlFile).runs.map((x) => `#${x.repeat}`)).toEqual(["#1", "#1", "#2", "#2"]);
      expect(steps(results)).toEqual({
        control: "final(done, block 2)",
        arm1: "final(not-measured, block 2)",
        arm2: "final(not-measured, block 2)",
        arm3: "final(not-measured, block 2)",
        arm4: "final(not-measured, block 2)",
      });
      const plan = read<Plan>(join(results, "plan.json"));
      expect(plan).toMatchObject({
        blocks: 2,
        model: "opus",
        effort: "medium",
        commit: "abc123",
        dirty: false,
        cliVersion: "2.1.300",
        authMethod: "claude.ai",
        design: null,
        control: { cases: casesHash(ids), count: 2 },
      });
      expect(plan.arms.map((a) => [a.name, a.class, a.count])).toEqual([
        ["architecture@all", "arms", 2],
        ["obligations@all", "replay", 2],
        ["show-unsure@all", "rescore", 2],
        ["what-else@in", "addon", 1],
      ]);
      expect(plan.arms[3]?.cases).toBe(casesHash([nat.host]));
      expect(plan.rule).toEqual({ gain: 0.03, margin: 0.04, cost: 1.4, judgeFp: { replay: 0.05, full: 0.07 } });
      for (const f of ["plan.json", "state.json"]) {
        const t = readFileSync(join(results, f), "utf8");
        noCaseId(t);
        expect(t).not.toContain(TMP);
      }
      expect(text).toContain("[block 1/2] control: run, running(1)");
      expect(text).toContain("[block 2/2] arm 4 what-else@in: verdict not-measured, final(not-measured, block 2)");
      expect(text).toContain("The wave is complete.");
      expect(text).toContain("Run of <case>, <case>.");
      expect(text).toContain("Label of <case>, <case>.");
      noCaseId(text);
      // A rerun of a complete wave runs nothing.
      const again = standIns();
      expect((await capture(() => main(argv(results, arms), again.deps))).code).toBe(0);
      expect(again.calls).toEqual([]);
    },
    SLOW,
  );

  test(
    "a usage limit in the run step saves running(b) and exits 3; the rerun resumes into it and runs nothing twice",
    async () => {
      const results = folder("limit");
      let cut = true;
      const s1 = standIns({ limit: (c) => c.part === "control" && c.repeat === 2 && cut });
      const first = await capture(() => main(argv(results, "architecture@all,obligations@all"), s1.deps));
      expect(first.code).toBe(3);
      expect(first.text).toContain("The usage limit is reached: control, block 2, step run. The state is saved.");
      expect(steps(results)).toEqual({ control: "running(2)", arm1: "ran(2)", arm2: "next(2)" });
      cut = false;
      const s2 = standIns();
      const second = await capture(() => main(argv(results, "architecture@all,obligations@all"), s2.deps));
      expect(second.code).toBe(0);
      expect(runs(s2.calls).map((c) => `${c.part}#${c.repeat}${c.resume ? " resume" : ""}`)).toEqual([
        "control#2 resume",
        "arm2-obligations#2 resume",
      ]);
      expect(s2.calls.filter((c) => c.kind === "label").map((c) => c.part)).toEqual(["arm1-architecture", "control", "arm2-obligations"]);
      const control = read(fileIn(join(results, "control")));
      expect(control.runs.every(keptRun)).toBe(true);
      expect(control.runs.length).toBe(4);
      expect(steps(results).arm1).toBe("final(not-measured, block 2)");
      noCaseId(first.text + second.text);
    },
    SLOW,
  );

  test(
    "a usage limit of eval:label (exit 3) saves ran(b); the rerun labels again and runs no case",
    async () => {
      const results = folder("label-limit");
      const s1 = standIns({ labelCode: (part, n) => (part === "arm1-architecture" && n === 2 ? 3 : 0) });
      const first = await capture(() => main(argv(results, "architecture@all"), s1.deps));
      expect(first.code).toBe(3);
      expect(first.text).toContain("The usage limit is reached: arm 1 architecture@all, block 1, step label.");
      expect(steps(results)).toEqual({ control: "labelled(1)", arm1: "ran(1)" });
      const s2 = standIns();
      expect((await capture(() => main(argv(results, "architecture@all"), s2.deps))).code).toBe(0);
      expect(s2.calls.slice(0, 1)).toEqual([{ kind: "label", part: "arm1-architecture" }]);
      expect(runs(s2.calls).map((c) => `${c.part}#${c.repeat}`)).toEqual(["arm1-architecture#2", "control#2"]);
    },
    SLOW,
  );

  test(
    "a later block is refused when the commit or the dirty state differs from plan.json; a new CLI version only warns",
    async () => {
      for (const change of [
        { commit: "def456", dirty: false },
        { commit: "abc123", dirty: true },
      ]) {
        const results = folder("commit");
        let n = 0;
        // plan.json and its check take the first two calls. Block 2 sees the change.
        const s = standIns({ checkout: () => (++n <= 2 ? { commit: "abc123", dirty: false } : change) });
        const { code, text } = await capture(() => main(argv(results, "architecture@all"), s.deps));
        expect(code).toBe(2);
        expect(text).toContain("Refused: the wave runs at commit abc123, but the checkout is at");
        expect(runs(s.calls).map((c) => c.repeat)).toEqual([1, 1]);
        expect(steps(results)).toEqual({ control: "next(2)", arm1: "next(2)" });
        // The rerun at the changed checkout is refused before any run.
        const again = standIns({ checkout: () => change });
        expect((await capture(() => main(argv(results, "architecture@all"), again.deps))).code).toBe(2);
        expect(again.calls).toEqual([]);
      }
      const results = folder("cli");
      let k = 0;
      const s = standIns({ version: () => (++k > 1 ? "2.1.301" : "2.1.300") });
      const { code, text } = await capture(() => main(argv(results, "architecture@all"), s.deps));
      expect(code).toBe(0);
      expect(text).toContain("Warning: the wave started with CLI 2.1.300. Block 2 runs CLI 2.1.301.");
    },
    SLOW,
  );

  test("a results folder that changes the git state of the checkout is refused before block 1, and its plan files go", async () => {
    const results = folder("tracked");
    let n = 0;
    const s = standIns({ checkout: () => ({ commit: "abc123", dirty: ++n > 1 }) });
    const { code, text } = await capture(() => main(argv(results, "architecture@all"), s.deps));
    expect(code).toBe(2);
    expect(text).toContain("Refused: the results folder changes the git state of this checkout.");
    expect(existsSync(join(results, "plan.json"))).toBe(false);
    expect(existsSync(join(results, "state.json"))).toBe(false);
    expect(existsSync(results)).toBe(false);
    expect(runs(s.calls)).toEqual([]);
  });

  test(
    "a rerun with other arms, blocks, model, or effort than plan.json is refused before any step",
    async () => {
      const results = folder("mismatch");
      const s = standIns({ limit: (c) => c.part === "control" && c.repeat === 2 });
      expect((await capture(() => main(argv(results, "architecture@all"), s.deps))).code).toBe(3);
      const host = caseFile("mismatch-host", [nat.host]);
      const variants = [
        argv(results, "architecture@all").map((x) => (x === "2" ? "3" : x)),
        argv(results, "architecture@all", ["--effort", "high"]),
        argv(results, "architecture@all").map((x) => (x === "opus" ? "sonnet" : x)),
        argv(results, "spec-focus@all"),
        argv(results, `architecture@in:${host}`),
      ];
      for (const a of variants) {
        const again = standIns();
        const { code, text } = await capture(() => main(a, again.deps));
        expect(code).toBe(2);
        expect(text).toContain("Refused: the wave in this folder ran");
        expect(again.calls).toEqual([]);
      }
    },
    SLOW,
  );

  test("a results folder with result files that the wave did not make is refused, also in the dry run", async () => {
    const results = folder("foreign");
    mkdirSync(results);
    writeFileSync(join(results, "stored.json"), JSON.stringify(synth(ids, [], 1)));
    const s = standIns();
    const real = await capture(() => main(argv(results, "architecture@all"), s.deps));
    expect(real.code).toBe(2);
    expect(real.text).toContain(
      "Refused: the results folder holds 1 result file that this wave did not make. New runs never pool with stored runs.",
    );
    expect(s.calls).toEqual([]);
    const dry = await capture(() => main(["--arms", "architecture@all", "--blocks", "2", "--results", results], s.deps));
    expect(dry.code).toBe(2);
    expect(dry.text).toContain("Refused: the results folder holds 1 result file");
    // A stored file copied into the folder of the control after the plan: it is older than plan.json.
    const cut = folder("foreign-cut");
    const s1 = standIns({ limit: (c) => c.part === "control" && c.repeat === 2 });
    expect((await capture(() => main(argv(cut, "architecture@all"), s1.deps))).code).toBe(3);
    writeFileSync(join(cut, "control", "old.json"), JSON.stringify(synth(ids, [], 1, "2026-01-01T00:00:00.000Z")));
    const s2 = standIns();
    const again = await capture(() => main(argv(cut, "architecture@all"), s2.deps));
    expect(again.code).toBe(2);
    expect(again.text).toContain("Refused: the results folder holds 1 result file");
    expect(s2.calls).toEqual([]);
  });

  test(
    "a fail state stops only its arm; the control keeps running the union; the dry run shows the saved states",
    async () => {
      const results = folder("stop");
      const host = caseFile("stop-host", [nat.host]);
      // architecture costs 3 times the control: fail-cost after block 1 with the real verdict, which needs MIN_GROUPS PR groups.
      process.env.REVIEW_LOOP_EVAL_LOCAL = wideSet();
      try {
        const s = standIns({ cost: { architecture: 3 } });
        const arms = `architecture@all,spec-focus@in:${host}`;
        const { code, text } = await capture(() => main(argv(results, arms), s.deps));
        expect(code).toBe(0);
        expect(runs(s.calls).map((c) => `${c.part}#${c.repeat}:${c.cases}`)).toEqual([
          `control#1:${MIN_GROUPS}`,
          `arm1-architecture#1:${MIN_GROUPS}`,
          "arm2-spec-focus#1:1",
          "arm2-spec-focus#2:1",
          `control#2:${MIN_GROUPS}`,
        ]);
        expect(steps(results)).toEqual({
          control: "final(done, block 2)",
          arm1: "stopped(fail-cost, block 1)",
          arm2: "final(not-measured, block 2)",
        });
        expect(text).toContain("[block 1/2] arm 1 architecture@all: verdict fail-cost, stopped(fail-cost, block 1)");
        // A13: the stop before the final block reads the 95% interval.
        expect(text).toContain("c (variant over control run cost): 3.00, 95% interval 3.00 to 3.00");
        expect(stateOf(results).verdicts.map((v) => [v.part, v.b, v.state])).toEqual([
          ["arm1", 1, "fail-cost"],
          ["arm2", 1, "not-measured"],
          ["arm2", 2, "not-measured"],
        ]);
        const dry = await capture(() => main(["--arms", arms, "--blocks", "2", "--results", results], s.deps));
        expect(dry.code).toBe(2);
        expect(dry.text).toContain(
          "Saved state: control final(done, block 2); arm 1 architecture@all stopped(fail-cost, block 1); arm 2 spec-focus@in final(not-measured, block 2).",
        );
        expect(dry.text).toContain(
          "Open label work: 0 matcher chunk pairs or more, 0 findings without a judge label, 0 cases without calibration.",
        );
        noCaseId(text + dry.text);
      } finally {
        process.env.REVIEW_LOOP_EVAL_LOCAL = nat.dir;
      }
    },
    SLOW,
  );

  test(
    "no pass before the final block: the verdict gets final only in the last block, and each verdict gets the waiver",
    async () => {
      const results = folder("pass");
      const finals: boolean[] = [];
      const waivers: (string | undefined)[] = [];
      const s = standIns({
        verdict: (_c, _v, _cls, o) => {
          finals.push(o.final);
          waivers.push(o.waiver);
          return o.final
            ? { state: "pass", why: "All pass conditions hold.", text: "Verdict: pass." }
            : { state: "inconclusive", why: "Not final.", text: "Verdict: inconclusive." };
        },
      });
      expect((await capture(() => main(argv(results, "architecture@all", ["--no-design-waiver", "A free pilot."]), s.deps))).code).toBe(0);
      expect(finals).toEqual([false, true]);
      expect(waivers).toEqual(["A free pilot.", "A free pilot."]);
      expect(steps(results).arm1).toBe("final(pass, block 2)");
    },
    SLOW,
  );

  test(
    "A13: the verdict reads the 95% interval before the final block and the 90% interval at it",
    async () => {
      const results = folder("level");
      const levels: number[] = [];
      const s = standIns({
        verdict: (_c, _v, _cls, o) => {
          levels.push(o.level);
          return { state: "inconclusive", why: "Open.", text: "Verdict: inconclusive." };
        },
      });
      const three = argv(results, "architecture@all").map((x) => (x === "2" ? "3" : x));
      expect((await capture(() => main(three, s.deps))).code).toBe(0);
      expect(levels).toEqual([0.95, 0.95, 0.9]);
    },
    SLOW,
  );

  test(
    "C0.1: plan.json keeps the goal and the swaps of each arm, and a later block refuses a change of them",
    async () => {
      const results = folder("goal");
      const more = ["--goal", "2=cheaper", "--swap", "2=verifier-model:sonnet"];
      const arms = "architecture@all,@all";
      const s = standIns({ limit: (c) => c.part === "control" && c.repeat === 2 });
      const first = await capture(() => main(argv(results, arms, more), s.deps));
      expect(first.code).toBe(3);
      const plan = read<Plan>(join(results, "plan.json"));
      expect(plan.arms.map((a) => [a.goal, a.swaps])).toEqual([
        ["gain", []],
        ["cheaper", [{ flag: "verifier-model", value: "sonnet" }]],
      ]);
      for (const changed of [
        argv(results, arms),
        argv(results, arms, ["--goal", "2=cheaper", "--swap", "2=verifier-model:haiku"]),
        argv(results, arms, ["--goal", "1=trade-off", ...more]),
      ]) {
        const again = standIns();
        const { code, text } = await capture(() => main(changed, again.deps));
        expect(code).toBe(2);
        expect(text).toContain("The goal is fixed before block 1.");
        expect(again.calls).toEqual([]);
      }
      const dry = await capture(() => main(["--arms", arms, "--blocks", "2", "--results", folder("goal-dry"), ...more], s.deps));
      expect(dry.text).toContain(
        "Arm 2 base@all: class replay, goal cheaper, 2 cases, swap arm with swaps verifier-model:sonnet, replays the finder calls of the control.",
      );
    },
    SLOW,
  );

  test(
    "C2: swap arms apply their swaps to their runs; a verifier swap and the A/A arm replay the control; the verdict gets goal and swaps",
    async () => {
      const results = folder("swap");
      const seen: unknown[] = [];
      const s = standIns({
        verdict: (c, v, cls, o) => {
          seen.push([cls, o.goal, o.swaps, o.level, o.block]);
          return DEPS.verdict(c, v, cls, o);
        },
      });
      const more = [
        ...["--goal", "1=cheaper", "--goal", "2=cheaper", "--swap", "2=verifier-model:sonnet", "--swap", "2=verifier-effort:medium"],
        ...["--swap", "3=model:sonnet"],
      ];
      const one = argv(results, "@all,@all,@all", more).map((x) => (x === "2" ? "1" : x));
      const { code, text } = await capture(() => main(one, s.deps));
      expect(code).toBe(0);
      expect(text).toContain("Note: no --v-from file, so the C5 check of the gain arms is skipped.");
      const control = fileIn(join(results, "control"));
      const first = (dir: string) => runs(s.calls).find((c) => c.part === dir) as Call;
      const [aa, sonnet, model] = ["arm1-base", "arm2-base", "arm3-base"].map(first) as [Call, Call, Call];
      const after = (c: Call, flag: string) => {
        const args = c.args ?? [];
        return args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
      };
      expect([aa.replay, sonnet.replay, model.replay]).toEqual([control, control, null]);
      for (const c of [aa, sonnet, model]) expect(c.args).not.toContain("--variants");
      expect([after(aa, "--verifier-model"), after(aa, "--model"), after(aa, "--effort")]).toEqual([null, "opus", "medium"]);
      expect([after(sonnet, "--verifier-model"), after(sonnet, "--verifier-effort"), after(sonnet, "--model")]).toEqual([
        "sonnet",
        "medium",
        "opus",
      ]);
      // A model swap replaces the --model of the wave.
      expect(model.args?.filter((x) => x === "--model")).toHaveLength(1);
      expect(after(model, "--model")).toBe("sonnet");
      const block = { b: 1, blocks: 1, finalLevel: 0.9 };
      expect(seen).toEqual([
        ["replay", "cheaper", [], 0.9, block],
        [
          "replay",
          "cheaper",
          [
            { flag: "verifier-model", value: "sonnet" },
            { flag: "verifier-effort", value: "medium" },
          ],
          0.9,
          block,
        ],
        ["arms", "gain", [{ flag: "model", value: "sonnet" }], 0.9, block],
      ]);
      // The synthetic cases hold no must-find, so the real verdict ran the swap check and found nothing to measure.
      expect(steps(results)).toEqual({
        control: "final(done, block 1)",
        arm1: "final(not-measured, block 1)",
        arm2: "final(not-measured, block 1)",
        arm3: "final(not-measured, block 1)",
      });
      const plan = read<Plan>(join(results, "plan.json"));
      expect(plan.arms.map((a) => [a.name, a.class, a.goal])).toEqual([
        ["base@all", "replay", "cheaper"],
        ["base@all", "replay", "cheaper"],
        ["base@all", "arms", "gain"],
      ]);
      // The run.ts side of the same arguments: its option parser, its profile, and its replay check. The shipped profile already
      // has verifier effort medium, so the Sonnet arm changes only the verifier model.
      const side = (c: Call) => {
        const o = parseOptions(c.args ?? []);
        if ("error" in o) throw new Error(o.error);
        const p = evalProfile(o);
        if ("error" in p) throw new Error(p.error);
        const profile = { ...p.profile, revision: profileRevision(p.profile) };
        // As run.ts main writes requested.
        const requested = {
          model: profile.model ?? "default",
          effort: profile.effort ?? "default",
          verifier: profile.verifier.mode,
          verifierEffort: verifierEffort(profile),
          ...(profile.verifier.model && { verifierModel: profile.verifier.model }),
          reviewerMode: profile.reviewer.mode,
          ...(o.replayFind && { replayOf: basename(o.replayFind) }),
          recheck: o.recheck,
        };
        return { o, profile, requested };
      };
      const ctl = side(first("control"));
      const rec: EvalResult = {
        ...synth([...ids], [], 1),
        promptVersion: promptVersion(ctl.profile),
        profile: ctl.profile as unknown as EvalResult["profile"],
        requested: ctl.requested,
        runs: ids.map((id) => caseRun(id, 1, 1, false)),
      };
      mkdirSync(callsDir(control), { recursive: true });
      const arm = (c: Call) => {
        const x = side(c);
        expect(replayRefusal(rec, x.o, x.profile)).toBeNull();
        return { ...rec, profile: x.profile as unknown as EvalResult["profile"], requested: x.requested };
      };
      const [same, other] = [arm(aa), arm(sonnet)];
      expect(profileChanges(rec.profile, same.profile)).toEqual([]);
      expect(profileChanges(rec.profile, other.profile)).toEqual(["verifier.model"]);
      const declared = [
        { flag: "verifier-model" as const, value: "sonnet" },
        { flag: "verifier-effort" as const, value: "medium" },
      ];
      for (const [r, swaps] of [
        [same, []],
        [other, declared],
      ] as const) {
        const e = estimate({ r: rec }, { r }, "replay", 0.9, swaps);
        expect([e.cls, e.warnings]).toEqual(["replay", []]);
      }
    },
    SLOW,
  );

  test(
    "C5: a futility stop leaves the arm stopped(inconclusive) after block 1, and it runs no more",
    async () => {
      const results = folder("futile");
      const s = standIns({
        verdict: () => ({ state: "inconclusive", why: "Stopped for futility at block 1.", futile: 1, text: "Verdict: inconclusive." }),
      });
      const { code, text } = await capture(() => main(argv(results, "architecture@all"), s.deps));
      expect(code).toBe(0);
      expect(steps(results)).toEqual({ control: "final(done, block 1)", arm1: "stopped(inconclusive, block 1)" });
      expect(runs(s.calls).map((c) => [c.part, c.repeat])).toEqual([
        ["control", 1],
        ["arm1-architecture", 1],
      ]);
      expect(text).toContain("arm 1 architecture@all: stopped(inconclusive, block 1). Stopped for futility at block 1.");
    },
    SLOW,
  );

  test("C1 and C2 refusals before any run: a swap or goal cheaper on a variant arm, and 3 swap arms in one phase", async () => {
    const dry = (arms: string, more: string[]) =>
      capture(() => main(["--arms", arms, "--blocks", "2", "--results", folder("refuse"), ...more], standIns().deps));
    const swap = await dry("architecture@all", ["--swap", "1=model:sonnet"]);
    expect(swap.code).toBe(2);
    expect(swap.text).toBe("Refused: arm 1 architecture@all: a swap needs an arm without a variant (C2).");
    expect((await dry("architecture@all", ["--goal", "1=cheaper"])).text).toBe(
      "Refused: arm 1 architecture@all: goal cheaper needs an arm without a variant (C1).",
    );
    const three = await dry("@all,@all,@all", [
      ...["--swap", "1=verifier-model:sonnet", "--swap", "2=verifier-model:haiku", "--swap", "3=verifier-effort:high"],
    ]);
    expect(three.code).toBe(2);
    expect(three.text).toBe("Refused: 3 swap arms change the verify phase. C2 allows at most 2 on one control.");
  });

  test("C5: --v-from gives V from the A/A of its repeats 1 and 2, and a gain arm of class arms with a wide SE_B does not start", async () => {
    // Two cases with two must-finds each. Repeat 1 finds B1 of the first case, repeat 2 B1 of the second, so the A/A d has a range.
    const bugAt = (id: string) => ({
      id,
      path: "zebra/g.ts",
      side: "new" as const,
      lines: [10, 10] as [number, number],
      severityMin: "major" as const,
      module: "core" as const,
      note: "n",
    });
    const hit = {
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
      title: "t",
      body: "b",
      category: "logic",
      module: null,
      trigger: null,
      confidence: "high",
      evidenceStatus: "code",
      agent: null,
    } as unknown as CaseRun["items"][number];
    const stored = synth(ids, [], 2);
    stored.cases = ids.map((id) => ({ ...info(id), bugs: [bugAt("B1"), bugAt("B2")] }));
    stored.runs = [
      { ...caseRun(ids[0] as string, 1, 1, false), items: [hit] },
      caseRun(ids[1] as string, 1, 1, false),
      caseRun(ids[0] as string, 2, 1, false),
      { ...caseRun(ids[1] as string, 2, 1, false), items: [hit] },
    ];
    const file = join(TMP, "v-from.json");
    writeFileSync(file, JSON.stringify(stored));
    const dry = (arms: string, more: string[] = []) =>
      capture(() => main(["--arms", arms, "--blocks", "2", "--results", folder("vfrom"), ...more], standIns().deps));
    const d = estimate(
      { r: { ...stored, runs: stored.runs.filter((x) => x.repeat === 1) } },
      { r: { ...stored, runs: stored.runs.filter((x) => x.repeat === 2) } },
      "arms",
    ).d;
    if (!d) throw new Error("no d");
    const v = d.mustFinds * ((d.high - d.low) / 3.29) ** 2;
    const wide = await dry("architecture@all", ["--v-from", file]);
    expect(wide.code).toBe(2);
    expect(wide.text).toBe(
      `Refused: C5 check, arm 1 architecture@all: V ${v.toFixed(3)} (1 against 1, from --v-from), M 4, 2 blocks: 1.645 × SE_B = ${(1.645 * Math.sqrt(v / 8) * 100).toFixed(1)} pts. It is above 6 pts, so the arm cannot show a gain. Give it more cases or blocks.`,
    );
    // Another class has a smaller V; a cheaper arm has no such check.
    const replay = await dry("obligations@all", ["--v-from", file]);
    expect(replay.text).toContain(
      "Note: arm 1 obligations@all has class replay. The V of --v-from is of class arms, so the C5 check skips it.",
    );
    expect((await dry("@all", ["--goal", "1=cheaper", "--v-from", file])).text).not.toMatch(/Note:|C5 check/);
    const one = join(TMP, "v-from-one.json");
    writeFileSync(one, JSON.stringify({ ...stored, runs: stored.runs.filter((x) => x.repeat === 1) }));
    expect((await dry("architecture@all", ["--v-from", one])).text).toBe(
      "Refused: --v-from needs a result with 2 repeats whose A/A gives an interval of d (C5).",
    );
  });

  test(
    "the design set reaches the verdict by PR group: a wave case in a PR group of a design case counts as a design case",
    async () => {
      const results = folder("design");
      process.env.REVIEW_LOOP_EVAL_LOCAL = wideSet();
      try {
        // The design file names one case of PR group pr102 by another case ID, and one case without a group by its ID.
        const design = join(TMP, `design-${folders}.json`);
        const r = synth([], [], 1);
        writeFileSync(design, JSON.stringify({ ...r, cases: [{ ...info("other-case"), group: "pr102" }, info(EXTRA[0] as string)] }));
        const seen: string[][] = [];
        const s = standIns({
          verdict: (_c, _v, _cls, o) => {
            seen.push([...(o.design ?? [])].sort());
            return { state: "inconclusive", why: "Open.", text: "Verdict: inconclusive." };
          },
        });
        expect((await capture(() => main(argv(results, "architecture@all", ["--design", design]), s.deps))).code).toBe(0);
        expect(seen).toEqual([[EXTRA[0], EXTRA[1]].sort(), [EXTRA[0], EXTRA[1]].sort()] as string[][]);
        // plan.json keeps the hash of the IDs of the design file.
        expect(read<Plan>(join(results, "plan.json")).design).toBe(casesHash(["other-case", EXTRA[0] as string]));
      } finally {
        process.env.REVIEW_LOOP_EVAL_LOCAL = nat.dir;
      }
    },
    SLOW,
  );

  test(
    "A12: a control run that failed runs again in the next block, and the replay arm drops and reruns its run of that case",
    async () => {
      const results = folder("replay-rerun");
      const [a] = ids as [string];
      // The first control call fails case a of repeat 1, as a failed check phase leaves it.
      const s = standIns({ fail: (c, id, k) => c.part === "control" && c.repeat === 1 && id === a && k === 1 });
      const { code, text } = await capture(() => main(argv(results, "obligations@all"), s.deps));
      expect(code).toBe(0);
      expect(runs(s.calls).map((c) => `${c.part}#${c.repeat}`)).toEqual([
        "control#1",
        "arm1-obligations#1",
        "control#2",
        "arm1-obligations#2",
      ]);
      const control = read(fileIn(join(results, "control")));
      const replay = read(fileIn(join(results, "arm1-obligations")));
      const at = (r: EvalResult) => r.runs.find((x) => x.case === a && x.repeat === 1) as CaseRun;
      expect(at(control).status).toBe("completed");
      // The kept replay run of case a, repeat 1, came after the control ran it again in block 2.
      expect(at(replay).startedAt).toBeGreaterThan(at(control).startedAt as number);
      expect(replay.runs).toHaveLength(4);
      expect(text).toContain("[block 2/2] arm 1 obligations@all: 1 run dropped. Their control runs run again, so they run again too.");
      noCaseId(text);
    },
    SLOW,
  );

  test(
    "C0.3: the final block runs a failed run once more; a run that fails again stays failed, and no third try runs",
    async () => {
      const once = folder("final-once");
      const [a, b] = ids as [string, string];
      let n = 0;
      // The first call of block 2 fails case b of repeat 2. The second call runs it again.
      const s1 = standIns({ fail: (c, id, k) => c.part === "arm1-architecture" && c.repeat === 2 && id === b && k === 2 && ++n === 1 });
      const r1 = await capture(() => main(argv(once, "architecture@all"), s1.deps));
      expect(r1.code).toBe(0);
      expect(runs(s1.calls).map((c) => `${c.part}#${c.repeat}`)).toEqual([
        "control#1",
        "arm1-architecture#1",
        "arm1-architecture#2",
        "arm1-architecture#2",
        "control#2",
      ]);
      expect(read(fileIn(join(once, "arm1-architecture"))).runs.every(keptRun)).toBe(true);

      const twice = folder("final-twice");
      const s2 = standIns({ fail: (c, id, k) => c.part === "control" && id === a && k === 2 });
      const r2 = await capture(() => main(argv(twice, "architecture@all"), s2.deps));
      expect(r2.code).toBe(0);
      expect(
        runs(s2.calls)
          .filter((c) => c.part === "control")
          .map((c) => c.repeat),
      ).toEqual([1, 2, 2]);
      expect(r2.text).toContain("1 failed (after one more try; the verdict leaves their cases out)");
      // A failed run of an earlier block waits for the next block.
      const early = folder("early");
      const s3 = standIns({ fail: (c, id, k) => c.repeat === 1 && c.part === "control" && id === a && k === 1 });
      const r3 = await capture(() => main(argv(early, "architecture@all"), s3.deps));
      expect(
        runs(s3.calls)
          .filter((c) => c.part === "control")
          .map((c) => c.repeat),
      ).toEqual([1, 2]);
      expect(r3.text).toContain("1 failed (a later block runs them again)");
    },
    SLOW,
  );
});

// The arguments of a wave with a stored control.
const cmd = (results: string, blocks: number, more: string[]) => [
  ...["--blocks", String(blocks), "--model", "opus", "--results", results],
  ...more,
  ...runner,
];

// docs/plans/review-v2/bug-set.md WP-BS4.
describe("a stored control (--control and --extend)", () => {
  const BUG = {
    id: "B1",
    path: "zebra/g.ts",
    side: "new" as const,
    lines: [10, 10] as [number, number],
    severityMin: "major" as const,
    module: "core" as const,
    note: "n",
  };
  // A finished control of the natural set, with the header that run.ts writes. The first case holds the only counted must-find.
  function stored(repeat = 2, list = ids, o: Partial<EvalResult> = {}): EvalResult {
    const p = parseOptions(["--set", "local", "--model", "opus", "--effort", "medium"]);
    if ("error" in p) throw new Error(p.error);
    const e = evalProfile(p);
    if ("error" in e) throw new Error(e.error);
    const { profile } = e;
    return {
      ...synth(list, [], repeat),
      promptVersion: promptVersion(profile),
      profileVersion: EVAL_PROFILE_VERSION,
      profile: { ...profile, revision: profileRevision(profile) } as unknown as EvalResult["profile"],
      volume: profile.volume ?? null,
      tolerance: LOCAL_TOLERANCE,
      naming: NAMING,
      requested: {
        model: "opus",
        effort: "medium",
        verifier: profile.verifier.mode,
        verifierEffort: verifierEffort(profile),
        ...(profile.verifier.model && { verifierModel: profile.verifier.model }),
        reviewerMode: profile.reviewer.mode,
        recheck: RECHECK_POSTED,
      },
      cases: list.map((id) => ({ ...info(id), bugs: id === ids[0] ? [BUG] : [] })),
      runs: Array.from({ length: repeat }, (_, k) => list.map((id) => caseRun(id, k + 1, 1, false))).flat(),
      ...o,
    };
  }
  const save = (name: string, r: EvalResult) => {
    const f = join(folder(name), "x.json");
    mkdirSync(dirname(f));
    writeFileSync(f, JSON.stringify(r));
    return f;
  };
  test(
    "--extend adds runs on the cases with a counted must-find only; a usage limit resumes; no old run runs again",
    async () => {
      const control = save("control", stored());
      const bytes = readFileSync(control, "utf8");
      const results = folder("extend");
      const args = cmd(results, 4, ["--control", control, "--extend"]);
      const s1 = standIns({ like: stored(), limit: (c) => c.repeat === 3 });
      const first = await capture(() => main(args, s1.deps));
      expect(first.code).toBe(3);
      expect(first.text).toContain("The usage limit is reached: control, block 3, step run. The state is saved.");
      expect(steps(results)).toEqual({ control: "running(3)" });
      const s2 = standIns();
      const second = await capture(() => main(args, s2.deps));
      expect(second.code).toBe(0);
      expect(steps(results)).toEqual({ control: "final(done, block 4)" });
      const calls = [...runs(s1.calls), ...runs(s2.calls)];
      expect(calls.map((c) => [c.part, c.repeat, c.cases])).toEqual([1, 2, 3, 3, 4].map((k) => ["control", k, 1]));
      expect(calls.every((c) => c.variants?.length === 0 && c.replay === null)).toBe(true);
      const more = read(fileIn(join(results, "control")));
      expect(more.runs.map((x) => [x.case, x.repeat, x.status])).toEqual([1, 2, 3, 4].map((k) => [ids[0] as string, k, "completed"]));
      // The kept runs of blocks 1 and 2 come from the first command.
      expect(more.runs.map((x) => x.startedAt)).toEqual([1, 2, 1, 2]);
      expect(readFileSync(control, "utf8")).toBe(bytes);
      noCaseId(first.text + second.text + readFileSync(join(results, "plan.json"), "utf8"));
      // The control has 6 runs of the counted case and 2 of the other.
      const all = pool([{ r: read(control) }, { r: more }]).r;
      expect(ids.map((id) => all.runs.filter((x) => x.case === id).length)).toEqual([6, 2]);
      const dry = await capture(() =>
        main(["--blocks", "4", "--results", folder("extend-dry"), "--control", control, "--extend"], s2.deps),
      );
      expect(dry.text).toContain("Control: 4 more runs on 1 case with a counted must-find. The stored control has 2 cases.");
      expect(dry.text).toContain("Runs per block: 1 (control 1). Total runs: 4 at most.");
      noCaseId(dry.text);
    },
    SLOW,
  );

  test(
    "an optional arm runs 4 blocks against the pooled stored control: no control run, unequal runs per case, and no cost stop",
    async () => {
      const files = [save("control", stored()), save("more", stored(4, [ids[0] as string]))];
      const results = folder("arm");
      const args = (more: string[], control = files.join(",")) =>
        cmd(results, 4, ["--arms", "architecture@all", "--control", control, ...more]);
      const seen: unknown[] = [];
      const s = standIns({
        like: stored(),
        limit: (c) => c.repeat === 3,
        verdict: (c, v, cls, o) => {
          const per = (r: EvalResult) => ids.map((id) => r.runs.filter((x) => x.case === id).length);
          seen.push([per(c.r), per(v.r), cls, o.optional, o.block]);
          return DEPS.verdict(c, v, cls, o);
        },
      });
      expect((await capture(() => main(args(["--optional", "1"]), s.deps))).code).toBe(3);
      expect(s.calls.map((c) => `${c.kind} ${c.part}#${c.repeat ?? ""}`)).toEqual([
        "run arm1-architecture#1",
        // Block 1 labels each file of the control.
        `label ${basename(dirname(files[0] as string))}#`,
        `label ${basename(dirname(files[1] as string))}#`,
        "label arm1-architecture#",
        "run arm1-architecture#2",
        "label arm1-architecture#",
        "run arm1-architecture#3",
      ]);
      const block = (b: number) => ({ b, blocks: 4, finalLevel: 0.9, control: 6 });
      expect(seen).toEqual([1, 2].map((b) => [[6, 2], [b, b], "arms", true, block(b)]));
      const plan = read<Plan>(join(results, "plan.json"));
      expect(plan.arms[0]?.optional).toBe(true);
      expect(plan.stored).toMatch(/^[0-9a-f]{64}$/);
      // The statement and the control are fixed before block 1.
      const change = async (a: string[]) => (await capture(() => main(a, standIns().deps))).text;
      expect(await change(args([]))).toContain(
        "ran arm 1 with goal gain as an optional switch and swaps none, but this command has goal gain and",
      );
      expect(await change(args(["--optional", "1"], files[0]))).toContain("Refused: the wave in this folder ran another stored control.");
      expect(existsSync(join(results, "control"))).toBe(false);
      const s2 = standIns({ like: stored() });
      const end = await capture(() => main(args(["--optional", "1"]), s2.deps));
      expect(end.code).toBe(0);
      expect(steps(results)).toEqual({ control: "final(done, block 4)", arm1: "final(not-measured, block 4)" });
      expect(end.text).toContain("Control: 6 repeats, 8 runs (2 to 6 per case). Variant: 4 repeats, 8 runs.");
      expect(end.text).toContain("Optional switch, no cost limit:");
      noCaseId(end.text);
    },
    SLOW,
  );

  test("the refusals: each setting of the stored control that differs, before any run and with a clear text", async () => {
    const base = ["--arms", "architecture@all"];
    const refused = async (
      r: EvalResult,
      want: string,
      o: { more?: string[]; script?: Script; blocks?: number; mix?: EvalResult } = {},
    ) => {
      const results = folder("refused");
      const s = standIns({ like: stored(), ...o.script });
      const { code, text } = await capture(() =>
        main(
          cmd(results, o.blocks ?? 2, [
            ...(o.more ?? base),
            "--control",
            (o.mix ? [o.mix, r] : [r]).map((x) => save("control", x)).join(","),
          ]),
          s.deps,
        ),
      );
      expect(text).toContain(want);
      expect(code).toBe(2);
      expect(s.calls).toEqual([]);
      expect(existsSync(results)).toBe(false);
      noCaseId(text);
    };
    const version = stored().promptVersion;
    await refused(
      stored(2, ids, { promptVersion: "2.1" }),
      `Refused: the stored control ran prompt version 2.1, but this run has ${version}.`,
    );
    await refused(
      stored(2, ids, { profile: { ...stored().profile, revision: "0123456789abcdef" } }),
      "Refused: the stored control ran profile revision 0123456789ab, but this run has",
    );
    await refused(stored(), "Refused: the stored control ran --effort medium, but this command has --effort high.", {
      more: [...base, "--effort", "high"],
    });
    await refused(
      stored(2, ids, {
        requested: { ...stored().requested, model: "claude-old", effort: "medium" },
        runs: stored().runs.map((x) => ({ ...x, model: "claude-old" })),
      }),
      "Refused: the stored control ran model claude-old, but this command has --model opus.",
    );
    await refused(
      stored(2, ids, { fingerprint: "f".repeat(64) }),
      "Refused: the stored control ran set fingerprint ffffffffffff, but this run has",
    );
    await refused(stored(), "A and B gave the reviewer different case names: naming 1 and 2.", {
      more: ["--arms", "architecture@all", "--control-range", "x"],
      mix: stored(2, ids, { naming: undefined }),
    });
    await refused(
      stored(2, ids, { requested: { ...(stored().requested as object), notes: true } as EvalResult["requested"] }),
      "ran requested notes true",
    );
    await refused(stored(2, ids, { unsureShown: true }), "Refused: the stored control is a rescored file.");
    await refused({ ...stored(), runs: stored().runs.slice(1) }, "Refused: the stored control is not finished: 3 of 4 runs are done.");
    // 2 kept runs of 2 cases, but of one case only.
    const [one] = stored().runs;
    await refused(
      { ...stored(), runs: stored().runs.filter((x) => x.case === one?.case) },
      "Refused: the stored control is not finished: 2 of 4 runs are done.",
    );
    await refused(
      stored(2, ids, { requested: { ...stored().requested, verifierAdvisor: "off" } as EvalResult["requested"] }),
      "Refused: the stored control ran requested verifierAdvisor off, but this run has none.",
    );
    // The CLI version and the code, which the dry run does not check.
    await refused(stored(), "Refused: the stored control ran CLI 2.1.300, but this CLI is 2.1.301.", {
      script: { version: () => "2.1.301" },
    });
    await refused(
      stored(),
      "Refused: the stored control ran at commit abc123, and 2 files that a review run executes differ in this checkout: src/a.ts, src/b.ts.",
      { script: { changed: ["src/a.ts", "src/b.ts"] } },
    );
    await refused(stored(), "Refused: the stored control ran at commit abc123, which this repository does not have.", {
      script: { changed: null },
    });
    await refused(stored(2, ids, { dirty: true }), "Refused: the stored control ran at commit abc123 with uncommitted changes.");
    // The arms.
    await refused(stored(2, ids.slice(0, 1)), "Refused: arm 1 architecture@all has 1 case without a run in the stored control.");
    await refused(stored(), "goal cheaper needs a control of the same wave (C1).", { more: ["--arms", "@all", "--goal", "1=cheaper"] });
    await refused(stored(), "only a variant can be an optional switch.", { more: ["--arms", "@all", "--optional", "1"] });
    await refused(
      stored(),
      "Refused: arm 1 obligations@all replays the first stored control file, which has 2 repeats. Give --blocks 2 or less.",
      {
        more: ["--arms", "obligations@all"],
        blocks: 3,
      },
    );
    await refused(stored(2, ids, { cases: ids.map(info) }), "Refused: the stored control has no case with a counted must-find.", {
      more: ["--extend"],
    });
  });

  test("the two advisor arms: the plan names each swap, only the check arm replays, and a control cut between two blocks counts its full blocks", async () => {
    const cut = { ...stored(), runs: stored().runs.filter((x) => x.repeat === 1) };
    const arms = ["--arms", "@all,@all", "--swap", "1=advisor:off", "--swap", "2=verifier-advisor:off"];
    const base = [...arms, "--results", folder("advisor"), "--control", save("control", cut), "--model", "opus"];
    const one = await capture(() => main([...base, "--blocks", "1"], standIns().deps));
    expect(one.text).toContain("Arm 1 base@all: class arms, goal gain, 2 cases, swap arm with swaps advisor:off.");
    expect(one.text).toContain(
      "Arm 2 base@all: class replay, goal gain, 2 cases, swap arm with swaps verifier-advisor:off, replays the finder calls of the control.",
    );
    const two = await capture(() => main([...base, "--blocks", "2"], standIns().deps));
    expect(two.text).toContain("replays the first stored control file, which has 1 repeat.");
  });

  test(
    "--advisor off: a control without the advisor is accepted, each run gets the flag, and the verdict names only the effort swap",
    async () => {
      const like = stored(1, ids, {
        profile: { ...stored().profile, advisor: null },
        requested: { ...stored().requested, advisor: "off" } as EvalResult["requested"],
      });
      const control = save("control", like);
      const swap = ["--arms", "@all", "--swap", "1=effort:high", "--control", control];
      const bare = await capture(() => main(cmd(folder("no-flag"), 1, swap), standIns().deps));
      expect(bare.code).toBe(2);
      expect(bare.text).toContain("Refused: the stored control ran requested advisor off, but this run has none.");
      const other = save("control", stored(1));
      const wrong = await capture(() =>
        main(cmd(folder("with"), 1, ["--arms", "@all", "--control", other, "--advisor", "off"]), standIns().deps),
      );
      expect(wrong.code).toBe(2);
      expect(wrong.text).toContain("Refused: the stored control ran requested advisor none, but this run has off.");

      const results = folder("no-advisor");
      const s = standIns({ like });
      const args = cmd(results, 1, [...swap, "--advisor", "off"]);
      const { code, text } = await capture(() => main(args, s.deps));
      expect(code).toBe(0);
      expect(text).toContain("effort medium, no advisor, commit abc123");
      expect(text).toContain("effort:high");
      expect(text).not.toContain("advisor:off");
      expect(text).not.toContain("different advisors");
      const [run] = runs(s.calls);
      expect(runs(s.calls)).toHaveLength(1);
      expect(argvAfter(run?.args ?? [], "--effort")).toBe("high");
      expect(run?.args?.join(" ")).toContain("--advisor off");
      expect(read<Plan>(join(results, "plan.json"))).toMatchObject({ advisor: "off", effort: "medium" });
      // A continue without the option, on a control that ran in the wave, so only plan.json can refuse it.
      const live = folder("live");
      const wave = ["--arms", "@all", "--swap", "1=effort:high"];
      const s2 = standIns({ like, labelCode: () => 1 });
      expect((await capture(() => main(cmd(live, 1, [...wave, "--advisor", "off"]), s2.deps))).code).toBe(1);
      expect(runs(s2.calls).map((c) => [c.part, argvAfter(c.args ?? [], "--effort"), argvAfter(c.args ?? [], "--advisor")])).toEqual([
        ["control", "medium", "off"],
        ["arm1-base", "high", "off"],
      ]);
      const next = await capture(() => main(cmd(live, 1, wave), standIns().deps));
      expect(next.code).toBe(2);
      expect(next.text).toContain("ran --advisor off, but this command has no --advisor.");
      const grown = standIns({ like });
      expect(
        (await capture(() => main(cmd(folder("grown"), 1, ["--control", control, "--extend", "--advisor", "off"]), grown.deps))).code,
      ).toBe(0);
      expect(argvAfter(runs(grown.calls)[0]?.args ?? [], "--advisor")).toBe("off");
    },
    SLOW,
  );

  test(
    "--control-range: a written reason lets an arm run when the code differs, and plan.json and the output keep it",
    async () => {
      const results = folder("range");
      const args = cmd(results, 1, [
        ...["--arms", "architecture@all", "--control", save("control", stored())],
        ...["--control-range", "Only a new variant."],
      ]);
      const { code, text } = await capture(() => main(args, standIns({ like: stored(), changed: ["src/a.ts"] }).deps));
      expect(code).toBe(0);
      expect(text).toContain(
        "Note: the stored control ran at commit abc123, and 1 file that a review run executes differs in this checkout: src/a.ts. Reason to compare: Only a new variant.",
      );
      expect(read<Plan>(join(results, "plan.json")).range).toBe("Only a new variant.");
    },
    SLOW,
  );

  test(
    "an arm that ran another model than the stored control stops after its first run step",
    async () => {
      const like = stored();
      const s = standIns({ like });
      const run = s.deps.run;
      s.deps.run = async (a) => {
        const code = await run(a);
        const f = fileIn(argvAfter(a, "--out"));
        writeFileSync(f, JSON.stringify({ ...read(f), runs: read(f).runs.map((x) => ({ ...x, model: "claude-next" })) }));
        return code;
      };
      const { code, text } = await capture(() =>
        main(cmd(folder("model"), 2, ["--arms", "architecture@all", "--control", save("control", like)]), s.deps),
      );
      expect(code).toBe(2);
      expect(text).toContain("Refused: arm 1 architecture@all ran model claude-next, but the stored control ran opus.");
      expect(runs(s.calls)).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "a replay arm and a rescore arm read the first stored file, repeat by repeat",
    async () => {
      // A control of the old case names: these arms keep the names of the recording, so it still counts.
      const old = { naming: undefined };
      const first = save("control", stored(2, ids, old));
      const files = [first, save("more", stored(4, [ids[0] as string], old))].join(",");
      const seen: unknown[] = [];
      const s = standIns({
        like: stored(2, ids, old),
        verdict: (c, v, cls, o) => {
          seen.push([cls, c.r.runs.length, v.r.runs.length, o.block?.control]);
          return DEPS.verdict(c, v, cls, o);
        },
      });
      const results = folder("replay-stored");
      const { code } = await capture(() =>
        main(cmd(results, 2, ["--arms", "obligations@all,show-unsure@all", "--control", files]), s.deps),
      );
      expect(code).toBe(0);
      expect(runs(s.calls).map((c) => [c.part, c.repeat, c.replay])).toEqual([
        ["arm1-obligations", 1, first],
        ["arm1-obligations", 2, first],
      ]);
      expect(read(join(results, "arm2-show-unsure", "rescore.json")).runs).toHaveLength(4);
      expect(seen).toEqual([
        ["replay", 2, 2, undefined],
        ["rescore", 2, 2, undefined],
        ["replay", 4, 4, undefined],
        ["rescore", 4, 4, undefined],
      ]);
    },
    SLOW,
  );

  test("C5 with a stored control: SE_B reads the runs per must-find of the control", async () => {
    const hit = { group: "main", verdict: "confirmed", severity: "major", path: BUG.path, side: "new", line: 10, lineEnd: 10 };
    const items = [hit] as unknown as CaseRun["items"];
    const r = stored(2, ids, { cases: ids.map((id) => ({ ...info(id), bugs: [BUG, { ...BUG, id: "B2", lines: [90, 90] }] })) });
    r.runs = r.runs.map((x) => ((x.case === ids[0]) === (x.repeat === 1) ? { ...x, items } : x));
    const control = save("control", r);
    const more = save("more", { ...stored(4, [ids[0] as string]), cases: r.cases.slice(0, 1) });
    const cut = (k: number) => ({ r: { ...r, runs: r.runs.filter((x) => x.repeat === k) } });
    const d = estimate(cut(1), cut(2), "arms").d;
    if (!d) throw new Error("no d");
    const v = d.mustFinds * ((d.high - d.low) / 3.29) ** 2;
    // Two must-finds have 6 control runs, and two have 2: the mean of 1/6 and 1/2 is 1/3, so 3 runs.
    const half = 1.645 * Math.sqrt((v * (1 / 3 + 1 / 4)) / (2 * 4));
    const { text } = await capture(() =>
      main(
        [
          "--arms",
          "architecture@all",
          "--blocks",
          "4",
          "--results",
          folder("power"),
          "--control",
          `${control},${more}`,
          "--v-from",
          control,
        ],
        standIns().deps,
      ),
    );
    expect(text).toContain(`M 4, 4 blocks against 3.0 control runs: 1.645 × SE_B = ${(half * 100).toFixed(1)} pts.`);
  });

  test("the options of a stored control, and the files that a review run executes", async () => {
    const error = (...a: string[]) => {
      const o = parseMeasure(["--blocks", "2", "--results", "r", ...a]);
      return "error" in o ? o.error : null;
    };
    expect(error("--extend")).toBe("--extend needs --control and takes no --arms.");
    expect(error("--extend", "--control", "a.json", "--arms", "architecture@all")).toBe("--extend needs --control and takes no --arms.");
    expect(error("--control", "a.json")).toBe("--arms, --blocks, and --results are required.");
    expect(error("--arms", "architecture@all", "--control", "a.json,a.json")).toBe("--control names a file more than once.");
    expect(error("--arms", "architecture@all", "--control-range", "x")).toBe("--control-range needs a reason and --control.");
    expect(error("--arms", "architecture@all", "--control", "a.json", "--control-range", " ")).toBe(
      "--control-range needs a reason and --control.",
    );
    expect(error("--arms", "architecture@all", "--optional", "2")).toBe("--optional 2: give the arm number 1 to 1.");
    expect(parseMeasure(["--blocks", "2", "--results", "r", "--arms", "architecture@all,handoff@all", "--optional", "2"])).toMatchObject({
      optional: [false, true],
      control: [],
      extend: false,
    });
    const files = await runFiles();
    for (const f of ["scripts/eval/run.ts", "src/server/review/catalog.ts", "src/server/review/jobs.ts", "bun.lock"])
      expect(files).toContain(f);
    // The tools that only read the results: a change of them keeps a stored control.
    for (const f of ["scripts/eval/measure.ts", "scripts/eval/verdict.ts", "scripts/eval/label.ts"]) expect(files).not.toContain(f);
    expect(await DEPS.changed("0000000000000000")).toBeNull();
    expect(await DEPS.changed("unknown")).toBeNull();
  });
});

// Every file under dir with its size and time, by path.
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else out.set(relative(dir, p), `${s.size} ${s.mtimeMs}`);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

describe("a wave with the real run.ts and eval:label and the fake CLI", () => {
  test(
    "block 2 resumes each file with a higher repeat, the replay arm replays the control recording, and nothing is written outside the results folder and the labels folder",
    async () => {
      const results = folder("e2e");
      // The clean case: no gold, so eval:label has no open work and calls no CLI.
      const clean = caseFile("e2e-clean", [nat.mergeHost]);
      const before = snapshot(TMP);
      const repoResults = snapshot(join(ROOT, "eval-results"));
      // obligations adds a verify call on a case without candidates, so the real verdict stops its arm at block 1 with fail-cost.
      // This test checks resume, replay, and the write scope, so no arm stops early.
      const verdict: Deps["verdict"] = () => ({ state: "not-measured", why: "Stand-in.", text: "Verdict: not-measured." });
      const deps: Deps = { ...DEPS, checkout: async () => ({ commit: "abc123", dirty: false }), verdict };
      const { code, text } = await capture(() => main(argv(results, `spec-focus@in:${clean},obligations@in:${clean}`), deps));
      expect(text).not.toContain("The usage limit");
      expect(code).toBe(0);
      const control = fileIn(join(results, "control"));
      const replay = fileIn(join(results, "arm2-obligations"));
      // A wave with its own control gives the neutral names.
      expect([read(control).naming, read(replay).naming]).toEqual([NAMING, NAMING]);
      const spec = fileIn(join(results, "arm1-spec-focus"));
      for (const f of [control, replay, spec]) {
        const r = read(f);
        expect(r.runs.map((x) => `#${x.repeat} ${x.status}`)).toEqual(["#1 completed", "#2 completed"]);
        expect(r.repeat).toBe(2);
        expect(r.resumes?.length).toBe(1);
        expect(r.requested?.model).toBe("opus");
        expect(r.requested?.effort).toBe("medium");
      }
      expect(read(replay).requested?.replayOf).toBe(basename(control));
      expect(read(replay).profile.variants).toEqual(["obligations"]);
      expect(read(spec).profile.variants).toEqual(["spec-focus"]);
      expect(read(control).profile.variants).toEqual([]);
      // The replay arm takes its finder calls of repeat 2 from the control recording of repeat 2.
      const finds = (f: string, k: number) =>
        readdirSync(callsDir(f))
          .filter((x) => x.startsWith(`${nat.mergeHost}-${k}-`))
          .map((x) => read<{ kind: string; outcome: unknown }>(join(callsDir(f), x)))
          .filter((x) => x.kind === "find")
          .map((x) => JSON.stringify(x.outcome));
      for (const k of [1, 2]) {
        expect(finds(replay, k).length).toBeGreaterThan(0);
        expect(finds(replay, k)).toEqual(finds(control, k));
      }
      // The model calls of the fake CLI: each call of the control and spec-focus, and only the verify calls of the replay arm.
      const kinds = (f: string) => readdirSync(callsDir(f)).map((x) => read<{ kind: string }>(join(callsDir(f), x)).kind);
      const live = readRecords<{ argv: string[] }>(join(TMP, "calls.jsonl")).filter((x) => x.argv.includes("-p")).length;
      expect(live).toBe(kinds(control).length + kinds(spec).length + kinds(replay).filter((x) => x === "verify").length);
      expect(steps(results)).toEqual({
        control: "final(done, block 2)",
        arm1: "final(not-measured, block 2)",
        arm2: "final(not-measured, block 2)",
      });
      // A paid run writes only in the results folder and in the labels folder of the local set. The fake CLI keeps its own record.
      const after = snapshot(TMP);
      const own = (p: string) =>
        [relative(TMP, results), relative(TMP, join(nat.dir, "labels")), "calls.jsonl", "projects"].some(
          (x) => p === x || p.startsWith(`${x}${sep}`),
        );
      const changed = [...after].filter(([p, v]) => before.get(p) !== v && !own(p)).map(([p]) => p);
      const gone = [...before.keys()].filter((p) => !after.has(p));
      expect(changed).toEqual([]);
      expect(gone).toEqual([]);
      expect(existsSync(join(nat.dir, "labels"))).toBe(true);
      expect(snapshot(join(ROOT, "eval-results"))).toEqual(repoResults);
      expect(readRecords(join(TMP, "calls.jsonl")).length).toBeGreaterThan(0);
      noCaseId(text);
      for (const f of ["plan.json", "state.json"]) noCaseId(readFileSync(join(results, f), "utf8"));
    },
    SLOW,
  );
});

// The last test of the file: the wave above counts the calls of the fake CLI.
describe("a stored control of a real run", () => {
  test(
    "the real run.ts and the fake CLI: its control result passes the check, --extend adds a file, and an arm runs against both",
    async () => {
      const control = folder("real-control");
      const base = [
        "--set",
        "local",
        "--cases",
        ids.join(","),
        "--repeat",
        "1",
        "--model",
        "opus",
        "--effort",
        "medium",
        "--naming",
        "1",
        "--out",
        control,
      ];
      expect((await capture(() => runMain([...base, "--ordinals", ...runner]))).code).toBe(0);
      // run.ts sets these for its own process.
      for (const [k, v] of savedEnv) if (k !== "REVIEW_LOOP_EVAL_LOCAL" && v === undefined) delete process.env[k];
      const deps: Deps = {
        ...DEPS,
        label: async () => 0,
        checkout: async () => ({ commit: "abc123", dirty: false }),
        changed: async () => [],
      };
      // This checkout can have uncommitted changes, and the check refuses a control with them.
      const clean = (file: string) => {
        const r = read(file);
        writeFileSync(
          file,
          JSON.stringify({ ...r, commit: "abc123", dirty: false, resumes: r.resumes?.map((x) => ({ ...x, dirty: false })) }),
        );
        return file;
      };
      const f = clean(fileIn(control));
      // A control of the old names: each new run takes them, and the verdict compares.
      expect(read(f).naming).toBeUndefined();
      const counted = read(f).cases.filter((c) => c.bugs.length).length;
      expect(counted).toBeGreaterThan(0);
      const extra = folder("real-extend");
      const ext = await capture(() => main(cmd(extra, 2, ["--control", f, "--extend"]), deps));
      expect(ext.text).not.toContain("Refused");
      expect(ext.code).toBe(0);
      const more = clean(fileIn(join(extra, "control")));
      expect(read(more).runs.map((x) => `#${x.repeat} ${x.status}`)).toHaveLength(2 * counted);
      const results = folder("real-arm");
      const arm = await capture(() => main(cmd(results, 1, ["--arms", "spec-focus@all", "--control", `${f},${more}`]), deps));
      expect(arm.text).not.toContain("Refused");
      expect(arm.code).toBe(0);
      expect(read(more).naming).toBeUndefined();
      expect(read(fileIn(join(results, "arm1-spec-focus"))).naming).toBeUndefined();
      const planned = cmd(folder("real-plan"), 1, ["--arms", "spec-focus@all", "--control", f]).slice(0, -runner.length);
      expect((await capture(() => main(planned, deps))).text).toContain("Names: old, as in the control.");
      expect(arm.text).toContain(`Control: 3 repeats, ${ids.length + 2 * counted} runs`);
      expect(steps(results)).toEqual({ control: "final(done, block 1)", arm1: "final(not-measured, block 1)" });
      noCaseId(ext.text + arm.text);
      // docs/plans/review-v2/advisor.md: the two advisor arms against the stored control.
      const off = folder("real-advisor");
      const swaps = ["--arms", "@all,@all", "--swap", "1=advisor:off", "--swap", "2=verifier-advisor:off", "--control", f];
      const adv = await capture(() => main(cmd(off, 1, swaps), deps));
      expect(adv.text).not.toContain("Refused");
      expect(adv.code).toBe(0);
      const asked = readdirSync(off, { withFileTypes: true })
        .filter((x) => x.isDirectory())
        .sort((x, y) => (x.name < y.name ? -1 : 1))
        .map((x) => read(fileIn(join(off, x.name))).requested);
      expect(asked.map((x) => [x?.advisor, x?.verifierAdvisor, x?.replayOf])).toEqual([
        ["off", undefined, undefined],
        [undefined, "off", basename(f)],
      ]);
    },
    SLOW,
  );
});
