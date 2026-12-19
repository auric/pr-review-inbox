// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B2 and MS4: a wave of review variants in blocks against one control. Each block runs, labels,
// and gives the MS3 verdict of each arm. "verdict" gives the offline verdict of stored result files. "record" writes a verdict to the repo
// (record.ts). Usage: see USAGE.
// Exit codes: 0 done, 1 a failed step, 2 a usage error, a refusal, or no --real (the plan prints), 3 the usage limit (run the same
// command again after the reset), 130 stopped. The output and the wave files hold no case ID and no finding text.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { createClaudeRunner } from "../../src/server/review/claude";
import { EFFORTS, type Effort, modelName, VARIANTS } from "../../src/shared/dto";
import { type EvalCase, loadCases, localDir, setDir } from "./cases";
import { onlyCases, readResult } from "./compare";
import { main as labelMain, labelsRoot, loadGrounding, openLabelWork, resultFiles, scoped } from "./label";
import { localRefusal, rescore, showUnsure } from "./rescore";
import { checkoutState, dropRuns, parseOptions, main as runMain } from "./run";
import { type EvalResult, endedOnLimit, keptRun, type Level } from "./score";
import {
  type Arm,
  type Class,
  classOf,
  designIds,
  estimate,
  reportText,
  type State,
  VERDICT_RULE,
  main as verdictMain,
  verdictOf,
  waiverRefusal,
} from "./verdict";

// eval-suite-code-review-2026-12-18.md C0.1 (user decision 2026-12-18): the goal of each arm, fixed in plan.json before block 1.
export const GOALS = ["gain", "cheaper", "target", "trade-off"] as const;
export type Goal = (typeof GOALS)[number];
// C1 and C2: the declared model or effort changes of a cheaper arm, by run.ts flag. The flag names the phase.
export const SWAP_FLAGS = ["model", "effort", "reviewer-effort", "verifier-model", "verifier-effort"] as const;
export type Swap = { flag: (typeof SWAP_FLAGS)[number]; value: string };

export const USAGE = `Usage: bun run eval:measure -- --arms <arm>[,<arm>...] --blocks N --results <folder> [--model <id>] [--effort ${EFFORTS.join("|")}] [--goal <n>=<goal>]... [--swap <n>=<flag>:<value>]... [--design <result.json> | --no-design-waiver "<reason>"] [--real] [--runner <command> <args...>]
       bun run eval:measure -- verdict <control.json>[#k][,<more.json>] <variant.json>[#k][,<more.json>] [--class arms] [--cases-from <c.json>] [--design <d.json> | --no-design-waiver "<reason>"] [--final]
       bun run eval:measure -- record <wave folder> | <variant> <control.json> <variant.json> [verdict options] | <variant> --not-measured "<reason>"
An arm is <variant>[+<variant>]@<subset>. A subset is in:<result.json> (the cases of that file), out:<result.json> (the other cases of the local set), large (the cases with the large field), or all.
The control is the shipped profile without a variant. It runs the cases of all arms in each block until no arm is live.
--goal: the goal of arm n (1 is the first arm): ${GOALS.join(", ")}. Default: gain. plan.json keeps it, and a later block refuses a change.
--swap: a model or effort change of arm n with goal cheaper: ${SWAP_FLAGS.join(", ")} (the run.ts flags). plan.json keeps it. The runs do not apply it yet.
--effort: the effort of all runs. Default: medium. --design: the result file of the design set. A compared case in it refuses a pass.
--no-design-waiver: the reason to run without a design set. The pass reason and the no-pass reason print it. Without --design or this flag, no arm passes.
A result file of verdict can end in #<repeat> to keep one repeat, for example r6.json#2.
Without --real, the plan and the open label work print. Nothing runs and nothing changes. --real needs --model.
--runner runs the given CLI instead of the claude CLI on PATH and must come last. Run the same command again to continue a cut wave.`;

const CONTROL = "control";
// run.ts and label.ts set these for their own runs and do not restore them.
const STEP_ENV = ["REVIEW_LOOP_DATA_DIR", "REVIEW_LOOP_SECRETS", "REVIEW_LOOP_EVAL_LOCAL"] as const;
const RESCORE_FILE = "rescore.json";

export type Subset = { kind: "in" | "out"; file: string } | { kind: "large" } | { kind: "all" };
// part: the key in plan.json and state.json. dir: the folder of its result file in the results folder. name: the arm without the
// path of its subset.
export type ArmSpec = { part: string; dir: string; name: string; variants: string[]; subset: Subset; cls: Class };
export type WaveArm = ArmSpec & { ids: string[]; goal: Goal; swaps: Swap[] };
export type Wave = {
  results: string;
  blocks: number;
  model: string | null;
  effort: Effort;
  real: boolean;
  runner: string[] | null;
  arms: WaveArm[];
  // The union of the cases of the arms, in set order.
  control: string[];
  // The case IDs of the --design file, for plan.json.
  design: Set<string> | null;
  // The cases of the local set in a PR group of the design set (designIds), for the verdict.
  dev: Set<string> | null;
  waiver: string | null;
  // All case IDs of the local set, for the output guard.
  all: string[];
};

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export const casesHash = (ids: Iterable<string>) =>
  createHash("sha256")
    .update([...ids].sort().join("\n"))
    .digest("hex");

export function parseArm(spec: string, n: number): ArmSpec {
  const at = spec.indexOf("@");
  if (at < 0) throw new Error(`Refused: arm ${n} needs @<subset>.`);
  const variants = spec.slice(0, at).split("+");
  const bad = variants.filter((v) => !(VARIANTS as readonly string[]).includes(v));
  if (bad.length || new Set(variants).size !== variants.length)
    throw new Error(`Refused: arm ${n} must name each variant once, from ${VARIANTS.join(", ")}.`);
  const rest = spec.slice(at + 1);
  const colon = rest.indexOf(":");
  const kind = colon < 0 ? rest : rest.slice(0, colon);
  const file = rest.slice(colon + 1);
  let subset: Subset;
  if ((kind === "in" || kind === "out") && colon >= 0 && file) subset = { kind, file: resolve(file) };
  else if (kind === "large" && colon < 0) subset = { kind };
  else if (kind === "all" && colon < 0) subset = { kind };
  else throw new Error(`Refused: the subset of arm ${n} must be in:<result.json>, out:<result.json>, large, or all.`);
  const v = variants.join("+");
  return { part: `arm${n}`, dir: `arm${n}-${v}`, name: `${v}@${kind}`, variants, subset, cls: classOf(variants) };
}

// The case IDs of a subset in set order. Refusals give counts only.
export function subsetIds(s: Subset, all: Pick<EvalCase, "id" | "large">[], n: number): string[] {
  if (s.kind === "all") return all.map((c) => c.id);
  if (s.kind === "large") {
    if (all.every((c) => c.large === undefined))
      throw new Error("Refused: the local set has no large field (local rules 5). Build it again with bun run eval:local.");
    return all.filter((c) => c.large).map((c) => c.id);
  }
  const listed = new Set(readResult(s.file).cases.map((c) => c.id));
  const known = new Set(all.map((c) => c.id));
  const unknown = [...listed].filter((id) => !known.has(id)).length;
  if (unknown)
    throw new Error(
      `Refused: ${unknown} of ${many(listed.size, "case")} in the ${s.kind}: file of arm ${n} are not in the local set. Use a result of this set build.`,
    );
  return all.map((c) => c.id).filter((id) => listed.has(id) === (s.kind === "in"));
}

// measurement.md B2: block b runs the control, then the finder arms in the given order; an even block runs the finder arms in
// reverse order and the control last. A replay or rescore arm uses the recording of the control, so it comes right after it.
export function blockOrder(b: number, arms: Pick<ArmSpec, "part" | "cls">[]): string[] {
  const finders = arms.filter((a) => a.cls === "arms" || a.cls === "addon").map((a) => a.part);
  const after = arms.filter((a) => a.cls === "replay" || a.cls === "rescore").map((a) => a.part);
  return b % 2 === 1 ? [CONTROL, ...after, ...finders] : [...finders.reverse(), CONTROL, ...after];
}

// The state of the control or an arm. running(b): the run step of block b is open (a rescore arm: its rescore). ran(b): its runs are
// done, and its label step is open. labelled(b): its labels are done, and the verdict is open. next(b): block b waits for it.
export type Step =
  | { at: "planned" }
  | { at: "running" | "ran" | "labelled" | "next"; b: number }
  | { at: "stopped"; b: number; state: State }
  | { at: "final"; b: number; state: State | null };
export type Event =
  | { kind: "start"; b: number }
  | { kind: "ran" }
  | { kind: "labelled" }
  | { kind: "verdict"; state: State; blocks: number }
  | { kind: "control"; live: boolean; blocks: number };
// measurement.md B3: only these states stop an arm before its final block.
export const FAIL: readonly State[] = ["fail-cost", "fail-fp", "harm", "no-gain"];

export const stepText = (s: Step) =>
  s.at === "planned"
    ? "planned"
    : s.at === "stopped"
      ? `stopped(${s.state}, block ${s.b})`
      : s.at === "final"
        ? `final(${s.state ?? "done"}, block ${s.b})`
        : `${s.at}(${s.b})`;

// The transitions. B is --blocks. A usage limit, a failed step, or a stop leaves the state as it is, and a rerun resumes there.
//   from          event                                        to
//   planned       start(1)                                     running(1)
//   next(b)       start(b)                                     running(b)
//   running(b)    the run step ends without a usage limit      ran(b)
//   running(b)    usage limit, failed step, or stop            running(b)
//   ran(b)        eval:label exits 0                           labelled(b)
//   ran(b)        eval:label exits 3 or fails                  ran(b)
//   labelled(b)   arm verdict fail-cost, fail-fp, harm, no-gain stopped(state, b)
//   labelled(b)   arm verdict at b = B                         final(state, b)
//   labelled(b)   arm verdict otherwise, b < B                 next(b + 1)
//   labelled(b)   control, an arm is next(b + 1)               next(b + 1)
//   labelled(b)   control, no arm is next(b + 1)               final(done, b)
// Each other pair throws.
export function advance(s: Step, e: Event): Step {
  const bad = () => new Error(`Invalid transition: ${stepText(s)} on ${e.kind}.`);
  switch (e.kind) {
    case "start":
      if ((s.at === "planned" && e.b === 1) || (s.at === "next" && s.b === e.b)) return { at: "running", b: e.b };
      throw bad();
    case "ran":
      if (s.at === "running") return { at: "ran", b: s.b };
      throw bad();
    case "labelled":
      if (s.at === "ran") return { at: "labelled", b: s.b };
      throw bad();
    case "verdict":
      if (s.at !== "labelled") throw bad();
      // measurement.md B3: a pass is never declared before the planned final block.
      if (e.state === "pass" && s.b < e.blocks) throw new Error(`A pass in block ${s.b} of ${e.blocks} is not allowed.`);
      if (FAIL.includes(e.state)) return { at: "stopped", b: s.b, state: e.state };
      return s.b >= e.blocks ? { at: "final", b: s.b, state: e.state } : { at: "next", b: s.b + 1 };
    case "control":
      if (s.at !== "labelled") throw bad();
      return e.live && s.b < e.blocks ? { at: "next", b: s.b + 1 } : { at: "final", b: s.b, state: null };
  }
}

const done = (s: Step) => s.at === "stopped" || s.at === "final";

// The wave settings of plan.json, without the checkout and the CLI.
type PlanKey = {
  blocks: number;
  model: string | null;
  effort: string;
  design: string | null;
  control: { cases: string; count: number };
  arms: { part: string; name: string; variants: string[]; class: Class; cases: string; count: number; goal?: Goal; swaps?: Swap[] }[];
};
// plan.json: never a case ID, a path, or a token. cases: casesHash of the case IDs.
export type Plan = PlanKey & {
  format: 1;
  createdAt: string;
  commit: string;
  dirty: boolean;
  model: string;
  cliVersion: string;
  authMethod: "claude.ai";
  rule: typeof VERDICT_RULE;
};
export type Saved = { format: 1; parts: Record<string, Step>; verdicts: { part: string; b: number; state: State; why: string }[] };

const planKey = (w: Wave): PlanKey => ({
  blocks: w.blocks,
  model: w.model,
  effort: w.effort,
  design: w.design && casesHash(w.design),
  control: { cases: casesHash(w.control), count: w.control.length },
  arms: w.arms.map((a) => ({
    part: a.part,
    name: a.name,
    variants: a.variants,
    class: a.cls,
    cases: casesHash(a.ids),
    count: a.ids.length,
    goal: a.goal,
    swaps: a.swaps,
  })),
});

// Why this command does not continue the wave of plan.json, or null. A dry run without --model skips the model.
export function planRefusal(p: PlanKey, now: PlanKey): string | null {
  const it = "Refused: the wave in this folder ran";
  if (p.blocks !== now.blocks) return `${it} --blocks ${p.blocks}, but this command has --blocks ${now.blocks}.`;
  if (now.model !== null && p.model !== now.model) return `${it} --model ${p.model}, but this command has --model ${now.model}.`;
  if (p.effort !== now.effort) return `${it} --effort ${p.effort}, but this command has --effort ${now.effort}.`;
  if (p.design !== now.design) return `${it} another --design set.`;
  // A plan.json made before the goal field: its arms had goal gain and no swap.
  const full = (x: PlanKey["arms"]) => x.map((a) => ({ ...a, goal: a.goal ?? "gain", swaps: a.swaps ?? [] }));
  const swaps = (x: Swap[]) => x.map((w) => `${w.flag}:${w.value}`).join(", ") || "none";
  const [arms, mine] = [full(p.arms), full(now.arms)];
  for (const [k, a] of arms.entries()) {
    const b = mine[k];
    if (b?.part !== a.part || b.name !== a.name) break;
    if (b.goal !== a.goal || swaps(b.swaps) !== swaps(a.swaps))
      return `${it} arm ${k + 1} with goal ${a.goal} and swaps ${swaps(a.swaps)}, but this command has goal ${b.goal} and swaps ${swaps(b.swaps)}. The goal is fixed before block 1.`;
  }
  if (JSON.stringify(arms) !== JSON.stringify(mine) || p.control.cases !== now.control.cases)
    return `${it} other arms or cases: ${p.arms.map((a) => a.name).join(", ")}. Give the arms of the wave, or use a new folder.`;
  return null;
}

const jsonIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const fileOf = (w: Wave, dir: string) => {
  const f = jsonIn(join(w.results, dir))[0];
  return f === undefined ? null : join(w.results, dir, f);
};
const dirOf = (w: Wave, part: string) => (part === CONTROL ? CONTROL : (w.arms.find((a) => a.part === part) as WaveArm).dir);
const nameOf = (w: Wave, part: string) => {
  const a = w.arms.find((x) => x.part === part);
  return a ? `arm ${a.part.slice(3)} ${a.name}` : CONTROL;
};

// A result file in the results folder that this wave did not make: outside the folder of a part, a second one in such a folder, or
// one made before plan.json. since: plan.json createdAt, null before the first block.
export function foreignRefusal(w: Wave, since: string | null): string | null {
  if (!existsSync(w.results)) return null;
  const dirs = new Set([CONTROL, ...w.arms.map((a) => a.dir)]);
  const seen = new Map<string, number>();
  let foreign = 0;
  for (const f of resultFiles(w.results)) {
    let r: EvalResult;
    try {
      r = readResult(f);
    } catch {
      // plan.json, state.json, or another file that is no eval result.
      continue;
    }
    const rel = relative(w.results, f).split(sep);
    const top = rel.length === 2 ? (rel[0] as string) : null;
    if (since === null || top === null || !dirs.has(top) || r.createdAt < since) foreign++;
    else seen.set(top, (seen.get(top) ?? 0) + 1);
  }
  foreign += [...seen.values()].reduce((s, n) => s + n - 1, 0);
  return foreign
    ? `Refused: the results folder holds ${many(foreign, "result file")} that this wave did not make. New runs never pool with stored runs. Use a new folder.`
    : null;
}

// The local set and the cases of each arm. Throws the refusal text.
export function resolveWave(o: Options): Wave {
  if (!existsSync(join(localDir(), "MANIFEST.json")))
    throw new Error("No local set. Build it with bun run eval:local, and point REVIEW_LOOP_EVAL_LOCAL at its folder (docs/eval/local.md).");
  const all = loadCases("all", setDir("local"));
  const arms = o.arms.map((spec, k) => {
    const a = parseArm(spec, k + 1);
    const ids = subsetIds(a.subset, all, k + 1);
    if (!ids.length) throw new Error(`Refused: arm ${k + 1} ${a.name} has no case.`);
    return { ...a, ids, goal: o.goals[k] ?? "gain", swaps: o.swaps[k] ?? [] };
  });
  const design = o.design === null ? null : readResult(o.design).cases;
  const union = new Set(arms.flatMap((a) => a.ids));
  return {
    results: o.results,
    blocks: o.blocks,
    model: o.model,
    effort: o.effort,
    real: o.real,
    runner: o.runner,
    arms,
    control: all.map((c) => c.id).filter((id) => union.has(id)),
    design: design && new Set(design.map((c) => c.id)),
    dev: design && designIds(design, all),
    waiver: o.waiver,
    all: all.map((c) => c.id),
  };
}

const runsOf = (w: Wave, part: string) => {
  if (part === CONTROL) return w.control.length;
  const a = w.arms.find((x) => x.part === part) as WaveArm;
  return a.cls === "rescore" ? 0 : a.ids.length;
};

export function planText(w: Wave): string {
  const orders = [1, 2]
    .filter((b) => b <= w.blocks)
    .map(
      (b) =>
        `Block ${b}${w.blocks > 2 ? (b === 1 ? " and each odd block" : " and each even block") : ""}: ${blockOrder(b, w.arms)
          .map((p) => nameOf(w, p))
          .join(", ")}.`,
    );
  const parts = [CONTROL, ...w.arms.map((a) => a.part)];
  const perBlock = parts.reduce((s, p) => s + runsOf(w, p), 0);
  const files = [
    "plan.json",
    "state.json",
    ...parts.map((p) => {
      const a = w.arms.find((x) => x.part === p);
      return a?.cls === "rescore" ? `${a.dir}/${RESCORE_FILE}` : `${dirOf(w, p)}/<time>-<commit>.json with its .calls folder`;
    }),
  ];
  return [
    `eval:measure plan: ${many(w.blocks, "block")}, model ${w.model ?? "not given (--real needs it)"}, effort ${w.effort}.`,
    `Control: the shipped profile without a variant, ${many(w.control.length, "case")}.`,
    ...w.arms.map(
      (a) =>
        `Arm ${a.part.slice(3)} ${a.name}: class ${a.cls}, goal ${a.goal}, ${many(a.ids.length, "case")}${a.cls === "rescore" ? ", no run (eval:rescore --show-unsure of the control)" : ""}${a.swaps.length ? `, declared swaps ${a.swaps.map((x) => `${x.flag}:${x.value}`).join(", ")} (the runs do not apply them yet)` : ""}.`,
    ),
    "Block order:",
    ...orders.map((x) => `  ${x}`),
    `Runs per block: ${perBlock} (${parts.map((p) => `${nameOf(w, p)} ${runsOf(w, p)}`).join(", ")}). Total runs: ${perBlock * w.blocks} at most. An arm that stops early runs fewer.`,
    "After each block: eval:label on each file with new runs, then the verdict of each arm. Only fail-cost, fail-fp, harm, and no-gain stop an arm early, by the 95% interval before the final block and the 90% interval at it. A pass needs the final block.",
    "The final block runs each failed run once more. A replay arm runs again each case whose control run runs again.",
    `Files in ${w.results}: ${files.join("; ")}.`,
    `eval:label keeps its answers in ${labelsRoot()}. A paid run writes only there and in the results folder.`,
    "Add --real and --model to run it. Each case run and each label run uses your plan quota.",
  ].join("\n");
}

// The saved states and the open label work of an existing wave, with no CLI run, no git call, and no write.
function savedText(w: Wave, st: Saved): string {
  const parts = [CONTROL, ...w.arms.map((a) => a.part)];
  const files = parts.map((p) => fileOf(w, dirOf(w, p))).filter((f): f is string => f !== null);
  const work = files.length ? openLabelWork(files) : null;
  return [
    `Saved state: ${parts.map((p) => `${nameOf(w, p)} ${stepText(st.parts[p] ?? { at: "planned" })}`).join("; ")}.`,
    work
      ? `Open label work: ${work.chunks} matcher chunk pairs or more, ${work.findings} findings without a judge label, ${many(work.calibrations, "case")} without calibration.`
      : "Open label work: no result file yet.",
  ].join("\n");
}

function writeJson(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  // Windows: another process can lock the folder for a short time, so the rename fails with EPERM, EACCES, or EBUSY. graceful-fs
  // 4.2.11 polyfills.js tries again for up to 60 s, and so does this.
  const start = Date.now();
  for (;;)
    try {
      renameSync(`${file}.tmp`, file);
      return;
    } catch (e) {
      if (Date.now() - start >= 60_000 || !["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Bun.sleepSync(100);
    }
}

type Main = (argv: string[]) => Promise<number>;
type Check = { ok: true; version: string } | { ok: false; message: string };
export type Verdict = { state: State; why: string; text: string };
export type Deps = {
  run: Main;
  label: Main;
  // The auth route check of the app (claude.ts): authMethod must be claude.ai. It starts no model call.
  check: (runner: string[] | null) => Promise<Check>;
  checkout: () => Promise<{ commit: string; dirty: boolean }>;
  verdict: (
    control: Arm,
    variant: Arm,
    cls: Class,
    o: { final: boolean; level: Level; design?: ReadonlySet<string>; waiver?: string },
  ) => Verdict;
};
export const DEPS: Deps = {
  run: runMain,
  label: labelMain,
  check: (runner) => createClaudeRunner({ command: runner ?? undefined }).check(),
  checkout: checkoutState,
  verdict: (control, variant, cls, o) => {
    const e = estimate(control, variant, cls, o.level);
    const v = verdictOf(e, o);
    return { ...v, text: reportText(e, v) };
  },
};

// Runs a step with its console output passed on, each case ID of the set replaced. run.ts --ordinals and eval:label on the local set
// print none, so this is a guard. The env vars that run.ts and label.ts set for their own runs come back after the step.
async function guarded(ids: string[], f: () => Promise<number>): Promise<number> {
  const env = STEP_ENV.map((k) => [k, process.env[k]] as const);
  const sorted = [...ids].sort((a, b) => b.length - a.length);
  const clean = (x: unknown) => sorted.reduce((s, id) => s.replaceAll(id, "<case>"), typeof x === "string" ? x : Bun.inspect(x));
  const out = { log: console.log, error: console.error, warn: console.warn };
  const wrap =
    (to: (...a: unknown[]) => void) =>
    (...a: unknown[]) =>
      to(a.map(clean).join(" "));
  console.log = wrap(out.log);
  console.error = wrap(out.error);
  console.warn = wrap(out.warn);
  try {
    return await f();
  } finally {
    Object.assign(console, out);
    for (const [k, v] of env)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

export type Options = {
  arms: string[];
  blocks: number;
  model: string | null;
  effort: Effort;
  results: string;
  design: string | null;
  waiver: string | null;
  real: boolean;
  runner: string[] | null;
  // By arm index.
  goals: Goal[];
  swaps: Swap[][];
};

// --goal and --swap: the goal and the swaps of each arm, or the error. n: the arm count.
export function parseGoals(goal: string[], swap: string[], n: number): { goals: Goal[]; swaps: Swap[][] } | { error: string } {
  const goals: Goal[] = Array.from({ length: n }, () => "gain");
  const swaps: Swap[][] = Array.from({ length: n }, () => []);
  const armOf = (x: string, flag: string) => {
    const k = Number(x.slice(0, x.indexOf("=")));
    return Number.isInteger(k) && k >= 1 && k <= n ? k - 1 : `${flag} ${x}: give the arm number 1 to ${n}, then =.`;
  };
  const named = new Set<number>();
  for (const x of goal) {
    const k = armOf(x, "--goal");
    if (typeof k === "string") return { error: k };
    const g = x.slice(x.indexOf("=") + 1);
    if (!(GOALS as readonly string[]).includes(g)) return { error: `--goal ${x}: the goal must be one of ${GOALS.join(", ")}.` };
    if (named.has(k)) return { error: `--goal: arm ${k + 1} has more than one goal.` };
    named.add(k);
    goals[k] = g as Goal;
  }
  for (const x of swap) {
    const k = armOf(x, "--swap");
    if (typeof k === "string") return { error: k };
    const rest = x.slice(x.indexOf("=") + 1);
    const flag = rest.slice(0, rest.indexOf(":")) as Swap["flag"];
    const value = rest.slice(rest.indexOf(":") + 1);
    if (!SWAP_FLAGS.includes(flag)) return { error: `--swap ${x}: give <n>=<flag>:<value>, with a flag of ${SWAP_FLAGS.join(", ")}.` };
    const ok = flag.endsWith("model") ? modelName.safeParse(value).success : (EFFORTS as readonly string[]).includes(value);
    if (!ok) return { error: `--swap ${x}: the value is no ${flag.endsWith("model") ? "model name" : "effort"}.` };
    if (goals[k] !== "cheaper") return { error: `--swap ${x}: only an arm with goal cheaper has swaps (C1).` };
    if (swaps[k]?.some((w) => w.flag === flag)) return { error: `--swap: arm ${k + 1} has more than one ${flag} swap.` };
    swaps[k]?.push({ flag, value });
  }
  return { goals, swaps };
}

export function parseMeasure(argv: string[]): Options | { error: string } {
  const at = argv.indexOf("--runner");
  const runner = at < 0 ? null : argv.slice(at + 1);
  if (runner?.length === 0) return { error: "--runner needs a command." };
  let v: {
    arms?: string;
    blocks?: string;
    model?: string;
    effort?: string;
    results?: string;
    design?: string;
    "no-design-waiver"?: string;
    real?: boolean;
    goal?: string[];
    swap?: string[];
  };
  try {
    v = parseArgs({
      args: at < 0 ? argv : argv.slice(0, at),
      strict: true,
      allowPositionals: false,
      options: {
        arms: { type: "string" },
        blocks: { type: "string" },
        model: { type: "string" },
        effort: { type: "string", default: "medium" },
        results: { type: "string" },
        design: { type: "string" },
        "no-design-waiver": { type: "string" },
        real: { type: "boolean", default: false },
        goal: { type: "string", multiple: true },
        swap: { type: "string", multiple: true },
      },
    }).values;
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!v.arms || !v.blocks || !v.results) return { error: "--arms, --blocks, and --results are required." };
  if (v.real && runner) return { error: "Pass --real or --runner, not both." };
  const waived = waiverRefusal(v["no-design-waiver"], v.design);
  if (waived) return { error: waived };
  // Block b runs run.ts --repeat b, so the limit of --repeat applies.
  const repeat = parseOptions(["--repeat", v.blocks]);
  if ("error" in repeat) return { error: repeat.error.replace("--repeat", "--blocks") };
  const model = v.model === undefined ? null : modelName.safeParse(v.model);
  if (model && !model.success) return { error: "--model must be a model alias such as opus, or a full model ID such as claude-opus-5-5." };
  const effort = v.effort ?? "medium";
  if (!(EFFORTS as readonly string[]).includes(effort)) return { error: `--effort must be one of ${EFFORTS.join(", ")}.` };
  const real = v.real === true || runner !== null;
  if (real && !model) return { error: "--real needs --model, so each run pins the same model." };
  const g = parseGoals(v.goal ?? [], v.swap ?? [], v.arms.split(",").length);
  if ("error" in g) return g;
  return {
    ...g,
    arms: v.arms.split(","),
    blocks: repeat.repeat,
    model: model?.data ?? null,
    effort: effort as Effort,
    results: resolve(v.results),
    design: v.design === undefined ? null : resolve(v.design),
    waiver: v["no-design-waiver"]?.trim() ?? null,
    real,
    runner,
  };
}

// The run.ts arguments of the control or a finder or replay arm in block b. file: its result file after block 1.
function runArgs(w: Wave, part: string, b: number, file: string | null): string[] {
  const a = w.arms.find((x) => x.part === part);
  const control = fileOf(w, CONTROL);
  // Without --replay-find, a replay arm would run its finder live.
  if (a?.cls === "replay" && !control) throw new Error("Refused: the replay arm needs the result file of the control.");
  return [
    ...["--set", "local", "--cases", (a?.ids ?? w.control).join(","), "--repeat", String(b)],
    ...(a ? ["--variants", a.variants.join(",")] : []),
    ...(w.model ? ["--model", w.model] : []),
    ...["--effort", w.effort],
    // run.ts recorder: repeat b replays <case>-<b>-<k>.json, so the control must have run repeat b first.
    ...(a?.cls === "replay" && control ? ["--replay-find", control] : []),
    ...(file ? ["--resume", file] : ["--out", join(w.results, dirOf(w, part))]),
    "--ordinals",
    ...(w.runner ? ["--runner", ...w.runner] : ["--real"]),
  ];
}

// eval:rescore --show-unsure of the control file. rescore.ts main prints a summary with case IDs, so this calls its parts. A local
// case has no fixture, so rescore() keeps the truth and only sets rescoredAt.
function rescoreArm(w: Wave, dir: string) {
  const control = fileOf(w, CONTROL);
  if (!control) throw new Error("The control has no result file.");
  const before = readResult(control);
  const refused = localRefusal(before, setDir("local"));
  if (refused) throw new Error(refused);
  const { result, n } = showUnsure(rescore(before, new Map(), new Date().toISOString()).result);
  mkdirSync(join(w.results, dir), { recursive: true });
  writeJson(join(w.results, dir, RESCORE_FILE), result);
  return n;
}

// A12: a replay arm replays the finder calls of the control run of the same case and repeat. Before the control runs again, each live
// replay arm drops its runs whose control run is not kept, so they replay the new finder calls.
function dropReplays(w: Wave, control: string, tag: string, stateOf: (part: string) => Step) {
  const kept = new Set(
    readResult(control)
      .runs.filter(keptRun)
      .map((x) => `${x.case}\n${x.repeat}`),
  );
  for (const a of w.arms) {
    const file = fileOf(w, a.dir);
    if (a.cls !== "replay" || done(stateOf(a.part)) || !file) continue;
    const n = dropRuns(file, (x) => !kept.has(`${x.case}\n${x.repeat}`));
    if (n) console.log(`${tag} ${nameOf(w, a.part)}: ${many(n, "run")} dropped. Their control runs run again, so they run again too.`);
  }
}

async function wave(w: Wave, plan: Plan | null, saved: Saved | null, deps: Deps): Promise<number> {
  const planFile = join(w.results, "plan.json");
  const stateFile = join(w.results, "state.json");
  const parts = [CONTROL, ...w.arms.map((a) => a.part)];
  const st: Saved = saved ?? { format: 1, parts: Object.fromEntries(parts.map((p) => [p, { at: "planned" }])), verdicts: [] };
  const set = (part: string, s: Step) => {
    st.parts[part] = s;
    writeJson(stateFile, st);
  };
  const stateOf = (part: string) => st.parts[part] ?? { at: "planned" };
  const summary = () =>
    w.arms.map((a) => {
      const last = st.verdicts.filter((v) => v.part === a.part).at(-1);
      return `${nameOf(w, a.part)}: ${stepText(stateOf(a.part))}${last ? `. ${last.why}` : ""}`;
    });
  if (stateOf(CONTROL).at === "final") {
    console.log(["The wave is complete.", ...summary()].join("\n"));
    return 0;
  }
  const check = async () => {
    const c = await deps.check(w.runner);
    if (!c.ok) console.error(`The Claude CLI check failed: ${c.message}`);
    return c;
  };
  let p = plan;
  if (!p) {
    const c = await check();
    if (!c.ok) return 2;
    const at = await deps.checkout();
    p = {
      format: 1,
      createdAt: new Date().toISOString(),
      ...planKey(w),
      model: w.model as string,
      commit: at.commit,
      dirty: at.dirty,
      cliVersion: c.version,
      authMethod: "claude.ai",
      rule: VERDICT_RULE,
    };
    mkdirSync(w.results, { recursive: true });
    writeJson(planFile, p);
    writeJson(stateFile, st);
    // A results folder that git tracks would change the dirty state after block 1.
    const again = await deps.checkout();
    if (again.commit !== at.commit || again.dirty !== at.dirty) {
      rmSync(planFile, { force: true });
      rmSync(stateFile, { force: true });
      try {
        rmdirSync(w.results);
      } catch {
        // The folder held other files.
      }
      console.error("Refused: the results folder changes the git state of this checkout. Use a folder outside it or in eval-results/.");
      return 2;
    }
    if (at.dirty) console.log("Warning: the checkout has uncommitted changes. A later change of them is not detected.");
    console.log(
      `Wave: ${many(w.blocks, "block")}, ${many(w.arms.length, "arm")}, model ${p.model}, effort ${p.effort}, commit ${p.commit}, CLI ${p.cliVersion}.`,
    );
  }
  const cli = w.runner ? ["--runner", ...w.runner] : ["--real"];
  const limit = (part: string, b: number, step: string) => {
    console.error(
      `The usage limit is reached: ${nameOf(w, part)}, block ${b}, step ${step}. The state is saved. Run the same command again after the limit resets.`,
    );
    return 3;
  };
  let fresh = !plan;
  for (;;) {
    const c = stateOf(CONTROL);
    if (c.at === "final") break;
    const b = c.at === "planned" ? 1 : c.b;
    const tag = `[block ${b}/${w.blocks}]`;
    if (!fresh) {
      // measurement.md B2: a dedicated worktree pins the code of the wave.
      const now = await deps.checkout();
      if (now.commit !== p.commit || now.dirty !== p.dirty) {
        const show = (x: { commit: string; dirty: boolean }) => `${x.commit}${x.dirty ? " with uncommitted changes" : ""}`;
        console.error(
          `Refused: the wave runs at commit ${show(p)}, but the checkout is at ${show(now)}. Run the wave in its own worktree.`,
        );
        return 2;
      }
      const v = await check();
      if (!v.ok) return 2;
      if (v.version !== p.cliVersion) console.log(`Warning: the wave started with CLI ${p.cliVersion}. Block ${b} runs CLI ${v.version}.`);
    }
    fresh = false;
    const live = w.arms.filter((a) => !done(stateOf(a.part)));
    const order = blockOrder(b, live);
    for (const part of order) {
      let s = stateOf(part);
      // A stop between the verdicts and the control step leaves an arm in next(b + 1).
      if (s.at === "next" && s.b > b) continue;
      if (s.at === "planned" || s.at === "next") {
        s = advance(s, { kind: "start", b });
        set(part, s);
      }
      if (s.at !== "running") continue;
      console.log(`${tag} ${nameOf(w, part)}: run, ${stepText(s)}`);
      const dir = dirOf(w, part);
      const arm = w.arms.find((a) => a.part === part);
      let note: string;
      if (arm?.cls === "rescore") {
        try {
          note = `${rescoreArm(w, dir)} unsure findings moved from fold to main`;
        } catch (e) {
          console.error(`${nameOf(w, part)}: ${(e as Error).message}`);
          return 2;
        }
      } else {
        // C0.3: the final block runs its failed runs once more. Earlier blocks leave them to the next block.
        let r: EvalResult | null = null;
        for (let tries = b === w.blocks ? 2 : 1; tries > 0; tries--) {
          if (r?.runs.every(keptRun)) break;
          const file = fileOf(w, dir);
          let args: string[];
          try {
            if (b > 1 && !file) throw new Error(`Refused: there is no result file from block 1 in ${dir}.`);
            args = runArgs(w, part, b, file);
          } catch (e) {
            console.error(`${nameOf(w, part)}: ${(e as Error).message}`);
            return 2;
          }
          if (part === CONTROL && file) dropReplays(w, file, tag, stateOf);
          const code = await guarded(w.all, () => deps.run(args));
          const now = fileOf(w, dir);
          r = now ? readResult(now) : null;
          if (r && endedOnLimit(r)) return limit(part, b, "run");
          if (code !== 0 || !r) {
            console.error(`${nameOf(w, part)}: the run step ended with exit code ${code}. Run the same command again to continue.`);
            return code === 130 || code === 2 ? code : 1;
          }
        }
        const ran = r as EvalResult;
        const failed = ran.runs.filter((x) => !keptRun(x)).length;
        const later = b === w.blocks ? "after one more try; the verdict leaves their cases out" : "a later block runs them again";
        note = `${many(ran.runs.length, "run")} in the file${failed ? `, ${failed} failed (${later})` : ""}`;
      }
      set(part, advance(s, { kind: "ran" }));
      console.log(`${tag} ${nameOf(w, part)}: ${note}, ${stepText(stateOf(part))}`);
    }
    for (const part of order) {
      const s = stateOf(part);
      if (s.at !== "ran") continue;
      console.log(`${tag} ${nameOf(w, part)}: label, ${stepText(s)}`);
      const code = await guarded(w.all, () => deps.label([fileOf(w, dirOf(w, part)) as string, ...cli]));
      if (code === 3) return limit(part, b, "label");
      if (code !== 0) {
        console.error(`${nameOf(w, part)}: eval:label ended with exit code ${code}. Run the same command again to continue.`);
        return code === 2 ? 2 : 1;
      }
      set(part, advance(s, { kind: "labelled" }));
      console.log(`${tag} ${nameOf(w, part)}: labelled, ${stepText(stateOf(part))}`);
    }
    const control = readResult(fileOf(w, CONTROL) as string);
    for (const a of live) {
      const s = stateOf(a.part);
      if (s.at !== "labelled") continue;
      const ids = new Set(a.ids);
      const arm = (r: EvalResult): Arm => ({ r: onlyCases(scoped(r), ids), g: loadGrounding(r) });
      let v: Verdict;
      try {
        v = deps.verdict(arm(control), arm(readResult(fileOf(w, a.dir) as string)), a.cls, {
          final: b === w.blocks,
          // A13 and C5: the stop states read the 95% interval before the final block.
          level: b < w.blocks ? 0.95 : 0.9,
          ...(w.dev && { design: w.dev }),
          ...(w.waiver && { waiver: w.waiver }),
        });
      } catch (e) {
        console.error(`${nameOf(w, a.part)}: ${(e as Error).message}`);
        return 2;
      }
      st.verdicts.push({ part: a.part, b, state: v.state, why: v.why });
      set(a.part, advance(s, { kind: "verdict", state: v.state, blocks: w.blocks }));
      console.log(`${tag} ${nameOf(w, a.part)}: verdict ${v.state}, ${stepText(stateOf(a.part))}\n${v.text.replace(/^/gm, "  ")}`);
    }
    const next = w.arms.some((a) => stateOf(a.part).at === "next");
    set(CONTROL, advance(stateOf(CONTROL), { kind: "control", live: next, blocks: w.blocks }));
    console.log(`${tag} control: ${stepText(stateOf(CONTROL))}`);
  }
  console.log(["", "The wave is complete.", ...summary()].join("\n"));
  return 0;
}

// eval:measure verdict: verdict.ts with the derived class. The control and the variant are the first two arguments.
function verdictCli(argv: string[]): Promise<number> {
  const [control, variant, ...rest] = argv;
  if (!control || !variant || control.startsWith("-") || variant.startsWith("-")) {
    console.error(USAGE);
    return Promise.resolve(2);
  }
  return verdictMain(["--control", control, "--variant", variant, ...rest]);
}

export async function main(argv: string[], deps: Deps = DEPS): Promise<number> {
  if (argv[0] === "verdict") return verdictCli(argv.slice(1));
  // record.ts imports this module.
  if (argv[0] === "record") return (await import("./record")).main(argv.slice(1));
  const o = parseMeasure(argv);
  if ("error" in o) {
    console.error(`${o.error}\n${USAGE}`);
    return 2;
  }
  let w: Wave;
  try {
    w = resolveWave(o);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const planFile = join(w.results, "plan.json");
  const stateFile = join(w.results, "state.json");
  const plan = existsSync(planFile) ? (JSON.parse(readFileSync(planFile, "utf8")) as Plan) : null;
  const saved = plan && existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as Saved) : null;
  // The plan check first: other arms have other folders, which the file check would call foreign.
  const refused = (plan && planRefusal(plan, planKey(w))) || foreignRefusal(w, plan?.createdAt ?? null);
  if (refused) {
    console.error(refused);
    return 2;
  }
  if (!w.real) {
    console.log(planText(w));
    if (plan) console.log(savedText(w, saved ?? { format: 1, parts: {}, verdicts: [] }));
    return 2;
  }
  return wave(w, plan, saved, deps);
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
