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
import { profileRevision, promptVersion, verifierEffort } from "../../src/server/review/catalog";
import { createClaudeRunner } from "../../src/server/review/claude";
import { git, gitEnv } from "../../src/server/review/git";
import { RECHECK_POSTED } from "../../src/server/review/jobs";
import { EFFORTS, type Effort, modelName, VARIANTS } from "../../src/shared/dto";
import { type EvalCase, loadCases, localDir, NAMING, namingOf, setDir, setFingerprint } from "./cases";
import { onlyCases, readResult } from "./compare";
import { main as labelMain, labelsRoot, loadGrounding, openLabelWork, resultFiles, scoped } from "./label";
import { localRefusal, rescore, showUnsure } from "./rescore";
import { checkoutState, dropRuns, EVAL_PROFILE_VERSION, evalProfile, parseOptions, ranModels, resumeRefusal, main as runMain } from "./run";
import { type EvalResult, endedOnLimit, keptRun, type Level, LOCAL_TOLERANCE, mustFind } from "./score";
import {
  type Arm,
  type Verdict as ArmVerdict,
  type Class,
  classOf,
  cliVersions,
  designIds,
  EPS,
  estimate,
  GOALS,
  type Goal,
  type JudgeOptions,
  judge,
  pool,
  reportText,
  runNoise,
  SLICES,
  type Slice,
  type State,
  SWAP_FLAGS,
  type Swap,
  swapPhase,
  swapText,
  VERDICT_RULE,
  main as verdictMain,
  waiverRefusal,
  Z,
} from "./verdict";

export { GOALS, type Goal, SWAP_FLAGS, type Swap } from "./verdict";

export const USAGE = `Usage: bun run eval:measure -- --arms <arm>[,<arm>...] --blocks N --results <folder> [--model <id>] [--effort ${EFFORTS.join("|")}] [--advisor off] [--goal <n>=<goal>]... [--swap <n>=<flag>:<value>]... [--slice <n>=<slice>]... [--optional <n>]... [--control <c.json>[,<more.json>] [--control-range "<reason>"]] [--v-from <control.json>] [--design <result.json> | --no-design-waiver "<reason>"] [--real] [--runner <command> <args...>]
       bun run eval:measure -- --control <c.json>[,<more.json>] --extend --blocks N --results <folder> [--model <id>] [--effort <effort>] [--advisor off] [--control-range "<reason>"] [--real]
       bun run eval:measure -- verdict <control.json>[#k][,<more.json>] <variant.json>[#k][,<more.json>] [--class arms] [--cases-from <c.json>] [--design <d.json> | --no-design-waiver "<reason>"] [--goal <goal>] [--slice <slice>] [--optional] [--final]
       bun run eval:measure -- record <wave folder> [--control <c.json>[,<more.json>]] | <variant> <control.json> <variant.json> [verdict options] | <variant> --not-measured "<reason>"
An arm is <variant>[+<variant>]@<subset>, or @<subset> for a swap arm: the shipped profile without a variant, with the --swap changes of the arm. A subset is in:<result.json> (the cases of that file), out:<result.json> (the other cases of the local set, without each dev case and each PR group of that file), large (the cases with the large field), or all. With --design, a dev case in a subset blocks a pass: use out:<the --design file>.
The control is the shipped profile without a variant. It runs the cases of all arms in each block until no arm is live.
--goal: the goal of arm n (1 is the first arm): ${GOALS.join(", ")}. Default: gain. plan.json keeps it, and a later block refuses a change.
--swap: a model, effort, or advisor change of swap arm n with goal gain or cheaper: ${SWAP_FLAGS.join(", ")} (the run.ts flags). advisor and verifier-advisor take only the value off: no advisor in the whole review, or none in the check. plan.json keeps it, and the runs of the arm apply it. At most 2 swap arms per phase (main, reviewer, verify); with 2, their final verdicts read the 95% interval (C2). A swap arm with only verifier swaps, or with none, replays the finder calls of the control.
--slice: the case slice of arm n with goal target: ${SLICES.join(", ")} (C3). plan.json keeps it.
--optional: arm n is an optional switch, so c has no limit, and the report gives c beside d. Without it, the arm is a change of the default, and the limit of c applies. plan.json keeps it.
--control: finished control files of an earlier wave. The arms compare with their pooled runs, and no new control run starts. A replay or rescore arm uses the first file only. The set, prompt version, profile, model, effort, advisor, and CLI version must be the same, and so must the files that a review run executes.
--control-range: the reason why the control still counts when those files differ. The output and plan.json keep it.
--extend: no arms. Each block adds one control run on each case of --control with a counted must-find, in a new result file. Give the old and the new file with --control to the next arms.
--v-from: a stored control result with 2 repeats or more. The A/A of its repeats 1 and 2 gives V. A gain arm of class arms does not start when 1.645 × SE_B is above 6 points (C5). Without it, the check is skipped.
--effort: the effort of all runs. Default: medium.
--advisor off: the control and each arm run without the advisor. Give it for a --control file that ran with --advisor off. Without it, all runs have the advisor of the measured profile. plan.json keeps it. An advisor swap changes nothing then, so it is refused.
--design: the result file of the design set. A compared case in it refuses a pass.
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
// slice: goal target only (C3).
// optional: an optional switch, so c has no limit.
export type WaveArm = ArmSpec & { ids: string[]; goal: Goal; swaps: Swap[]; slice?: Slice; optional?: true };
// The files of --control. pooled: their runs as one result, with the must-find scope. hash: the SHA-256 of the files.
type Stored = { files: string[]; results: EvalResult[]; pooled: EvalResult; hash: string };
export type Wave = {
  results: string;
  blocks: number;
  model: string | null;
  effort: Effort;
  // --advisor of all runs. null: the advisor of the profile.
  advisor: "off" | null;
  real: boolean;
  runner: string[] | null;
  arms: WaveArm[];
  // The union of the cases of the arms, in set order. extend: the cases of the stored control with a counted must-find.
  control: string[];
  // null: the control runs in the wave.
  stored: Stored | null;
  // --extend: a wave without arms. Its control runs add to the stored control.
  extend: boolean;
  // --control-range.
  range: string | null;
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

// The hash of the --control files, in the order of the command.
export function filesHash(files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(readFileSync(file));
  return hash.digest("hex");
}

// An arm without a variant (@<subset>) is a swap arm (C2). Its name and folder say "base".
export function parseArm(spec: string, n: number): ArmSpec {
  const at = spec.indexOf("@");
  if (at < 0) throw new Error(`Refused: arm ${n} needs @<subset>.`);
  const variants = at === 0 ? [] : spec.slice(0, at).split("+");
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
  const v = variants.join("+") || "base";
  return { part: `arm${n}`, dir: `arm${n}-${v}`, name: `${v}@${kind}`, variants, subset, cls: classOf(variants) };
}

// The case IDs of a subset in set order. Refusals give counts only. out: leaves out what the verdict reads as the design set when the file
// is the --design file (designIds), because no such case can support a pass (measurement.md B8).
export function subsetIds(s: Subset, all: Pick<EvalCase, "id" | "large" | "group" | "split">[], n: number): string[] {
  if (s.kind === "all") return all.map((c) => c.id);
  if (s.kind === "large") {
    if (all.every((c) => c.large === undefined))
      throw new Error("Refused: the local set has no large field (local rules 5). Build it again with bun run eval:local.");
    return all.filter((c) => c.large).map((c) => c.id);
  }
  const { cases } = readResult(s.file);
  const listed = new Set(cases.map((c) => c.id));
  const known = new Set(all.map((c) => c.id));
  const unknown = [...listed].filter((id) => !known.has(id)).length;
  if (unknown)
    throw new Error(
      `Refused: ${unknown} of ${many(listed.size, "case")} in the ${s.kind}: file of arm ${n} are not in the local set. Use a result of this set build.`,
    );
  const dev = designIds(cases, all);
  return all.map((c) => c.id).filter((id) => (s.kind === "in" ? listed.has(id) : !dev.has(id)));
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
  // futile: the futility rule stopped the arm (C5). Its state is inconclusive.
  | { kind: "verdict"; state: State; blocks: number; futile?: boolean }
  | { kind: "control"; live: boolean; blocks: number };
// measurement.md B3: only these states, and the futility rule (C5), stop an arm before its final block.
export const FAIL: readonly State[] = ["fail-cost", "fail-fp", "harm", "no-gain"];
// The states that need the planned final block.
export const POSITIVE: readonly State[] = ["pass", "equal-cheaper", "target", "trade-off"];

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
//   labelled(b)   arm verdict inconclusive and futile, b < B   stopped(inconclusive, b)
//   labelled(b)   arm verdict at b = B                         final(state, b)
//   labelled(b)   arm verdict otherwise, b < B                 next(b + 1)
//   labelled(b)   control, an arm is next(b + 1)               next(b + 1)
//   labelled(b)   control, no arm is next(b + 1)               final(done, b)
// A wave of --extend has no arm: its control goes to next(b + 1) until b = B. A stored control (--control) takes the same steps: its run
// step runs nothing, and its label step labels the stored files in block 1.
// Each other pair throws, and so does a positive state (POSITIVE) or a futile verdict at b = B.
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
      if (POSITIVE.includes(e.state) && s.b < e.blocks)
        throw new Error(`A ${e.state === "pass" ? "pass" : `state ${e.state}`} in block ${s.b} of ${e.blocks} is not allowed.`);
      if (e.futile && (e.state !== "inconclusive" || s.b >= e.blocks))
        throw new Error(
          `A futility stop needs the state inconclusive before the final block, not ${e.state} in block ${s.b} of ${e.blocks}.`,
        );
      if (FAIL.includes(e.state) || e.futile) return { at: "stopped", b: s.b, state: e.state };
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
  // Absent: the advisor of the profile.
  advisor?: "off";
  design: string | null;
  control: { cases: string; count: number };
  arms: {
    part: string;
    name: string;
    variants: string[];
    class: Class;
    cases: string;
    count: number;
    goal?: Goal;
    swaps?: Swap[];
    slice?: Slice;
    optional?: true;
  }[];
  // The hash of the --control files. Absent: the control runs in the wave.
  stored?: string;
  range?: string;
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
  // The limits of the wave. record.ts reads the gain floor from it.
  rule?: Omit<typeof VERDICT_RULE, "gain" | "margin"> & { gain?: number; margin?: number };
};
export type Saved = { format: 1; parts: Record<string, Step>; verdicts: { part: string; b: number; state: State; why: string }[] };

const planKey = (w: Wave): PlanKey => ({
  blocks: w.blocks,
  model: w.model,
  effort: w.effort,
  ...(w.advisor && { advisor: w.advisor }),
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
    ...(a.slice && { slice: a.slice }),
    ...(a.optional && { optional: a.optional }),
  })),
  ...(w.stored && { stored: w.stored.hash }),
  ...(w.range && { range: w.range }),
});

// Why this command does not continue the wave of plan.json, or null. A dry run without --model skips the model.
export function planRefusal(p: PlanKey, now: PlanKey): string | null {
  const it = "Refused: the wave in this folder ran";
  if (p.blocks !== now.blocks) return `${it} --blocks ${p.blocks}, but this command has --blocks ${now.blocks}.`;
  if (now.model !== null && p.model !== now.model) return `${it} --model ${p.model}, but this command has --model ${now.model}.`;
  if (p.effort !== now.effort) return `${it} --effort ${p.effort}, but this command has --effort ${now.effort}.`;
  const advisor = (x: PlanKey) => (x.advisor ? `--advisor ${x.advisor}` : "no --advisor");
  if (p.advisor !== now.advisor) return `${it} ${advisor(p)}, but this command has ${advisor(now)}.`;
  if (p.design !== now.design) return `${it} another --design set.`;
  if (p.stored !== now.stored) return `${it} another stored control. Give the same --control files, without new runs in them.`;
  // A plan.json made before the goal field: its arms had goal gain and no swap.
  const full = (x: PlanKey["arms"]) => x.map((a) => ({ ...a, goal: a.goal ?? "gain", swaps: a.swaps ?? [] }));
  const goal = (x: { goal: Goal; slice?: Slice; optional?: true }) =>
    `${x.goal}${x.slice ? ` on slice ${x.slice}` : ""}${x.optional ? " as an optional switch" : ""}`;
  const [arms, mine] = [full(p.arms), full(now.arms)];
  for (const [k, a] of arms.entries()) {
    const b = mine[k];
    if (b?.part !== a.part || b.name !== a.name) break;
    if (goal(b) !== goal(a) || swapText(b.swaps) !== swapText(a.swaps))
      return `${it} arm ${k + 1} with goal ${goal(a)} and swaps ${swapText(a.swaps)}, but this command has goal ${goal(b)} and swaps ${swapText(b.swaps)}. The goal is fixed before block 1.`;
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

// The run.ts flag of a wave without the advisor.
const advisorArgs = (x: Pick<Wave, "advisor">) => (x.advisor ? ["--advisor", x.advisor] : []);

// bug-set.md WP-BS4: the control files of --control. Throws when a setting of a file differs from the control that this command would run.
// run.ts resumeRefusal holds the rule, so a stored control fits exactly when run.ts could continue it. The model has its own check,
// because resumeRefusal leaves it to the run. wave() checks the CLI version and the code.
function storedControl(o: Options, all: EvalCase[]): Stored {
  const p = parseOptions(["--set", "local", ...(o.model ? ["--model", o.model] : []), "--effort", o.effort, ...advisorArgs(o)]);
  if ("error" in p) throw new Error(p.error);
  const e = evalProfile(p);
  if ("error" in e) throw new Error(e.error);
  const { profile } = e;
  const it = "Refused: the stored control";
  const hashes = new Map(all.map((c) => [c.id, c.local?.hash]));
  const results = o.control.map((file) => {
    const r = readResult(file);
    if (r.unsureShown || r.refutedFolded) throw new Error(`${it} is a rescored file. Give the file of the control runs.`);
    const ran = [...ranModels(r)];
    if (o.model !== null && r.requested?.model !== o.model && ran.join() !== o.model)
      throw new Error(`${it} ran model ${ran.join(", ") || r.requested?.model}, but this command has --model ${o.model}.`);
    if (r.requested?.effort !== o.effort)
      throw new Error(`${it} ran --effort ${r.requested?.effort}, but this command has --effort ${o.effort}.`);
    const now: EvalResult = {
      ...r,
      promptVersion: promptVersion(profile),
      profileVersion: EVAL_PROFILE_VERSION,
      profile: { ...r.profile, revision: profileRevision({ ...profile, model: (r.profile.model as string | null) ?? null }) },
      volume: profile.volume ?? null,
      set: "local",
      tolerance: LOCAL_TOLERANCE,
      rereview: false,
      fingerprint: setFingerprint(r.cases.map((c) => ({ id: c.id, hash: hashes.get(c.id) ?? "" }))),
      // As run.ts main writes it.
      requested: {
        model: r.requested.model,
        effort: o.effort,
        verifier: profile.verifier.mode,
        verifierEffort: verifierEffort(profile),
        ...(profile.verifier.model && { verifierModel: profile.verifier.model }),
        ...(o.advisor && { advisor: o.advisor }),
        reviewerMode: profile.reviewer.mode,
        recheck: RECHECK_POSTED,
      },
    };
    const why = resumeRefusal(
      r,
      now,
      r.cases.map((c) => c.id),
    );
    if (why) throw new Error(why.replace("Refused: --resume: the saved result", it));
    const [kept, want] = [r.runs.filter(keptRun).length, r.cases.length * r.repeat];
    // A wave cut between two blocks: the header has the repeats of the next block, but no run of it exists.
    const repeat = kept / r.cases.length;
    if (kept < r.runs.length || !kept || !Number.isInteger(repeat) || r.runs.some((x) => x.repeat > repeat))
      throw new Error(`${it} is not finished: ${kept} of ${want} runs are done. Finish it with bun run eval -- --resume.`);
    return { ...r, repeat };
  });
  return { files: o.control, results, pooled: pool(results.map((r) => ({ r: scoped(r) }))).r, hash: filesHash(o.control) };
}

// Why arm n cannot use the stored control, or null. A replay or rescore arm reads the recording and the runs of one file.
function storedArmRefusal(a: ArmSpec, ids: string[], cls: Class, goal: Goal, s: Stored, blocks: number, n: number): string | null {
  const first = s.results[0] as EvalResult;
  const one = pairsRecording(cls);
  if (goal === "cheaper") return `Refused: arm ${n} ${a.name}: goal cheaper needs a control of the same wave (C1).`;
  if (one && blocks > first.repeat)
    return `Refused: arm ${n} ${a.name} replays the first stored control file, which has ${many(first.repeat, "repeat")}. Give --blocks ${first.repeat} or less.`;
  const known = new Set((one ? first : s.pooled).cases.map((c) => c.id));
  const missing = ids.filter((id) => !known.has(id)).length;
  return missing ? `Refused: arm ${n} ${a.name} has ${many(missing, "case")} without a run in the stored control.` : null;
}

// The runs per case of a stored control for d: the harmonic mean over the counted must-finds of the cases, because the variance of a
// mean falls with 1 / runs. undefined: no must-find.
export function controlRuns(r: EvalResult, ids: readonly string[]): number | undefined {
  const per = r.cases
    .filter((c) => ids.includes(c.id))
    .flatMap((c) => mustFind(c, r.volume).map(() => 1 / r.runs.filter((x) => x.case === c.id).length));
  return per.length ? per.length / per.reduce((sum, x) => sum + x, 0) : undefined;
}

// The local set and the cases of each arm. Throws the refusal text.
export function resolveWave(o: Options): Wave {
  if (!existsSync(join(localDir(), "MANIFEST.json")))
    throw new Error("No local set. Build it with bun run eval:local, and point REVIEW_LOOP_EVAL_LOCAL at its folder (docs/eval/local.md).");
  const all = loadCases("all", setDir("local"));
  const stored = o.control.length ? storedControl(o, all) : null;
  const arms = o.arms.map((spec, k): WaveArm => {
    const a = parseArm(spec, k + 1);
    const goal = o.goals[k] ?? "gain";
    const swaps = o.swaps[k] ?? [];
    const optional = o.optional[k] === true;
    const why = armRefusal(a, goal, swaps, optional);
    if (why) throw new Error(`Refused: arm ${k + 1} ${a.name}: ${why}`);
    const ids = subsetIds(a.subset, all, k + 1);
    if (!ids.length) throw new Error(`Refused: arm ${k + 1} ${a.name} has no case.`);
    // C2: verifier swaps reach only the verify call (run.ts finderChange), so such a swap arm, and one with no swap, replays the control.
    const cls = a.variants.length || swaps.some((w) => swapPhase(w.flag) !== "verify") ? a.cls : "replay";
    const unfit = stored && storedArmRefusal(a, ids, cls, goal, stored, o.blocks, k + 1);
    if (unfit) throw new Error(unfit);
    const slice = o.slices[k];
    return { ...a, cls, ids, goal, swaps, ...(slice && { slice }), ...(optional && { optional }) };
  });
  const limit = swapLimit(arms);
  if (limit) throw new Error(limit);
  const design = o.design === null ? null : readResult(o.design).cases;
  const counted = o.extend ? (stored?.pooled.cases ?? []).filter((c) => mustFind(c, stored?.pooled.volume ?? null).length) : [];
  if (o.extend && !counted.length) throw new Error("Refused: the stored control has no case with a counted must-find.");
  const union = new Set(o.extend ? counted.map((c) => c.id) : arms.flatMap((a) => a.ids));
  return {
    results: o.results,
    blocks: o.blocks,
    model: o.model,
    effort: o.effort,
    advisor: o.advisor,
    real: o.real,
    runner: o.runner,
    arms,
    control: all.map((c) => c.id).filter((id) => union.has(id)),
    stored,
    extend: o.extend,
    range: o.range,
    design: design && new Set(design.map((c) => c.id)),
    dev: design && designIds(design, all),
    waiver: o.waiver,
    all: all.map((c) => c.id),
  };
}

// Why an arm cannot have its goal or swaps, or null. C1 and C2: a swap or the goal cheaper needs an arm without a variant. C3 and C4:
// target and trade-off are rules for switches.
export function armRefusal(a: Pick<ArmSpec, "variants">, goal: Goal, swaps: readonly Swap[], optional = false): string | null {
  if (!a.variants.length && optional) return "only a variant can be an optional switch.";
  if (a.variants.length && swaps.length) return "a swap needs an arm without a variant (C2).";
  if (a.variants.length && goal === "cheaper") return "goal cheaper needs an arm without a variant (C1).";
  if (!a.variants.length && (goal === "target" || goal === "trade-off")) return `goal ${goal} needs a variant (C3, C4).`;
  return null;
}

// The phases that each arm changes by its swaps.
const phasesOf = (a: { swaps?: readonly Swap[] }) => new Set((a.swaps ?? []).map((w) => swapPhase(w.flag)));
// C2 (user decision 2026-12-18): at most 2 swap arms per phase on one control. Else the refusal.
export function swapLimit(arms: readonly { swaps?: readonly Swap[] }[]): string | null {
  for (const p of ["main", "reviewer", "verify"] as const) {
    const n = arms.filter((a) => phasesOf(a).has(p)).length;
    if (n > 2) return `Refused: ${n} swap arms change the ${p} phase. C2 allows at most 2 on one control.`;
  }
  return null;
}

type PlanArm = { variants: string[]; goal?: Goal; swaps?: Swap[]; slice?: Slice; optional?: true };
// The verdict options of arm k at block b of a wave: its goal, swaps, slice, interval level, and futility block. The wave and record.ts
// both use it, so a recorded state reads the rules of the wave. control: the runs per case of a stored control (controlRuns).
export function armJudge(
  arms: readonly PlanArm[],
  k: number,
  b: number,
  blocks: number,
  control?: number,
): JudgeOptions & { level: Level } {
  const a = arms[k] as PlanArm;
  return {
    final: b === blocks,
    level: levelOf(arms, k, b, blocks),
    goal: a.goal ?? "gain",
    ...(a.slice && { slice: a.slice }),
    ...(a.optional && { optional: true }),
    // C2: an arm without a variant is a swap arm.
    ...(a.variants.length === 0 && { swaps: a.swaps ?? [] }),
    block: { b, blocks, finalLevel: levelOf(arms, k, blocks, blocks), ...(control !== undefined && { control }) },
  };
}

// A13 and C2: the interval level of the verdict of arm k at block b. 95% before the final block, and at it for a swap arm in a phase that
// 2 swap arms change. record.ts uses it too, so a recorded state reads the level of the wave.
export function levelOf(arms: readonly { swaps?: readonly Swap[] }[], k: number, b: number, blocks: number): Level {
  if (b < blocks) return 0.95;
  const two = [...phasesOf(arms[k] ?? {})].some((p) => arms.filter((a) => phasesOf(a).has(p)).length === 2);
  return two ? 0.95 : 0.9;
}

// The control runs of an earlier wave stand in for the control step of this one.
const fixedControl = (w: Wave) => w.stored !== null && !w.extend;
// The names that each run of the wave gives the reviewer (cases.ts caseNames): those of the stored control, so both sides have one input.
const waveNaming = (w: Wave) => (w.stored ? namingOf(w.stored.pooled) : NAMING);
// The recording that a replay or rescore arm reads.
const controlFile = (w: Wave) => w.stored?.files[0] ?? fileOf(w, CONTROL);
const runsOf = (w: Wave, part: string) => {
  if (part === CONTROL) return fixedControl(w) ? 0 : w.control.length;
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
    ...parts
      .filter((p) => p !== CONTROL || !fixedControl(w))
      .map((p) => {
        const a = w.arms.find((x) => x.part === p);
        return a?.cls === "rescore" ? `${a.dir}/${RESCORE_FILE}` : `${dirOf(w, p)}/<time>-<commit>.json with its .calls folder`;
      }),
  ];
  return [
    `eval:measure plan: ${many(w.blocks, "block")}, model ${w.model ?? "not given (--real needs it)"}, effort ${w.effort}${w.advisor ? ", no advisor" : ""}.`,
    w.extend
      ? `Control: ${w.blocks} more runs on ${many(w.control.length, "case")} with a counted must-find. The stored control has ${many(w.stored?.pooled.cases.length ?? 0, "case")}.`
      : w.stored
        ? `Control: stored, ${many(w.stored.files.length, "file")} with ${many(w.stored.pooled.runs.length, "run")} of ${many(w.stored.pooled.cases.length, "case")}. No new control run. The CLI must be ${cliVersions(w.stored.pooled).join(", ")}.`
        : `Control: the shipped profile without a variant, ${many(w.control.length, "case")}.`,
    `Names: ${waveNaming(w) < 2 ? "old" : "neutral"}${w.stored ? ", as in the control" : ""}.`,
    ...w.arms.map(
      (a) =>
        `Arm ${a.part.slice(3)} ${a.name}: class ${a.cls}, goal ${a.goal}${a.slice ? ` on slice ${a.slice}` : ""}${a.optional ? ", optional switch without a cost limit" : ""}, ${many(a.ids.length, "case")}${a.cls === "rescore" ? ", no run (eval:rescore --show-unsure of the control)" : ""}${a.variants.length ? "" : `, swap arm ${a.swaps.length ? `with swaps ${swapText(a.swaps)}` : "without a swap"}${a.cls === "replay" ? ", replays the finder calls of the control" : ""}`}.`,
    ),
    "Block order:",
    ...orders.map((x) => `  ${x}`),
    `Runs per block: ${perBlock} (${parts.map((p) => `${nameOf(w, p)} ${runsOf(w, p)}`).join(", ")}). Total runs: ${perBlock * w.blocks} at most. An arm that stops early runs fewer.`,
    "After each block: eval:label on each file with new runs, then the verdict of each arm. Only fail-cost, fail-fp, harm, no-gain, and the futility rule of goals gain and cheaper (C5) stop an arm early, by the 95% interval before the final block and the 90% interval at it. A pass, equal-cheaper, target, or trade-off needs the final block.",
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
export type Verdict = ArmVerdict & { text: string };
export type Deps = {
  run: Main;
  label: Main;
  // The auth route check of the app (claude.ts): authMethod must be claude.ai. It starts no model call.
  check: (runner: string[] | null) => Promise<Check>;
  checkout: () => Promise<{ commit: string; dirty: boolean }>;
  // The run files (runFiles) that differ between a commit and this checkout with its uncommitted changes. null: git has no such commit.
  changed: (commit: string) => Promise<string[] | null>;
  verdict: (control: Arm, variant: Arm, cls: Class, o: JudgeOptions & { level: Level }) => Verdict;
};
const ROOT = resolve(import.meta.dir, "../..");
// The files that a review run executes: the imports of run.ts, from the bundler, and the lock file. The tools that read only the results
// are not in it, so a change of them keeps a stored control.
export async function runFiles(): Promise<string[]> {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "run.ts")], target: "bun", packages: "external", metafile: true });
  if (!built.metafile) throw new Error("The imports of run.ts do not resolve.");
  return [...Object.keys(built.metafile.inputs).map((x) => relative(ROOT, resolve(x)).replaceAll(sep, "/")), "bun.lock"];
}
async function changedFiles(commit: string): Promise<string[] | null> {
  if (!/^[0-9a-f]{7,64}$/.test(commit)) return null;
  const env = gitEnv("/dev/null");
  try {
    await git(["-C", ROOT, "cat-file", "-e", `${commit}^{commit}`], { env });
  } catch {
    return null;
  }
  const out = await git(["--no-optional-locks", "-C", ROOT, "diff", "--name-only", commit, "--", ...(await runFiles())], { env });
  return out.split("\n").filter(Boolean);
}
export const DEPS: Deps = {
  run: runMain,
  label: labelMain,
  check: (runner) => createClaudeRunner({ command: runner ?? undefined }).check(),
  checkout: checkoutState,
  changed: changedFiles,
  verdict: (control, variant, cls, o) => {
    const { e, off, v } = judge(control, variant, cls, o);
    return { ...v, text: reportText(e, v, o.goal, off, o.optional) };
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
  // --advisor of all runs. null: the advisor of the profile.
  advisor: "off" | null;
  results: string;
  design: string | null;
  waiver: string | null;
  real: boolean;
  runner: string[] | null;
  // By arm index.
  goals: Goal[];
  swaps: Swap[][];
  slices: (Slice | undefined)[];
  optional: boolean[];
  // --v-from: the stored control for the C5 check. null: no check.
  vFrom: string | null;
  // --control: the stored control files. Empty: the control runs in the wave.
  control: string[];
  extend: boolean;
  range: string | null;
};

// --goal, --swap, and --slice: the goal, the swaps, and the slice of each arm, or the error. n: the arm count.
export function parseGoals(
  goal: string[],
  swap: string[],
  n: number,
  slice: string[] = [],
): { goals: Goal[]; swaps: Swap[][]; slices: (Slice | undefined)[] } | { error: string } {
  const goals: Goal[] = Array.from({ length: n }, () => "gain");
  const swaps: Swap[][] = Array.from({ length: n }, () => []);
  const slices: (Slice | undefined)[] = Array.from({ length: n }, () => undefined);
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
    const [ok, want] = flag.endsWith("model")
      ? [modelName.safeParse(value).success, "is no model name"]
      : flag.endsWith("advisor")
        ? [value === "off", "must be off"]
        : [(EFFORTS as readonly string[]).includes(value), "is no effort"];
    if (!ok) return { error: `--swap ${x}: the value ${want}.` };
    if (goals[k] !== "cheaper" && goals[k] !== "gain")
      return { error: `--swap ${x}: only an arm with goal gain or cheaper has swaps (C2).` };
    if (swaps[k]?.some((w) => w.flag === flag)) return { error: `--swap: arm ${k + 1} has more than one ${flag} swap.` };
    swaps[k]?.push({ flag, value });
  }
  for (const x of slice) {
    const k = armOf(x, "--slice");
    if (typeof k === "string") return { error: k };
    const name = x.slice(x.indexOf("=") + 1);
    if (!(SLICES as readonly string[]).includes(name)) return { error: `--slice ${x}: the slice must be one of ${SLICES.join(", ")}.` };
    if (goals[k] !== "target") return { error: `--slice ${x}: only an arm with goal target has a slice (C3).` };
    if (slices[k]) return { error: `--slice: arm ${k + 1} has more than one slice.` };
    slices[k] = name as Slice;
  }
  const bare = goals.findIndex((g, k) => g === "target" && !slices[k]);
  if (bare >= 0) return { error: `--goal ${bare + 1}=target: give its slice with --slice ${bare + 1}=<slice> (C3).` };
  return { goals, swaps, slices };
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
    advisor?: string;
    results?: string;
    design?: string;
    "no-design-waiver"?: string;
    real?: boolean;
    goal?: string[];
    swap?: string[];
    slice?: string[];
    "v-from"?: string;
    optional?: string[];
    control?: string;
    "control-range"?: string;
    extend?: boolean;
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
        advisor: { type: "string" },
        results: { type: "string" },
        design: { type: "string" },
        "no-design-waiver": { type: "string" },
        real: { type: "boolean", default: false },
        goal: { type: "string", multiple: true },
        swap: { type: "string", multiple: true },
        slice: { type: "string", multiple: true },
        "v-from": { type: "string" },
        optional: { type: "string", multiple: true },
        control: { type: "string" },
        "control-range": { type: "string" },
        extend: { type: "boolean", default: false },
      },
    }).values;
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (v.extend && (!v.control || v.arms)) return { error: "--extend needs --control and takes no --arms." };
  if ((!v.arms && !v.extend) || !v.blocks || !v.results) return { error: "--arms, --blocks, and --results are required." };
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
  if (v.advisor !== undefined && v.advisor !== "off") return { error: "--advisor takes only the value off." };
  const real = v.real === true || runner !== null;
  if (real && !model) return { error: "--real needs --model, so each run pins the same model." };
  const arms = v.arms?.split(",") ?? [];
  const g = parseGoals(v.goal ?? [], v.swap ?? [], arms.length, v.slice ?? []);
  if ("error" in g) return g;
  const idle = v.advisor ? g.swaps.flatMap((s, k) => s.filter((x) => x.flag.endsWith("advisor")).map((x) => ({ k, x })))[0] : undefined;
  if (idle)
    return {
      error: `--swap ${idle.k + 1}=${idle.x.flag}:off changes nothing: --advisor off runs each arm without the advisor. Leave out the swap.`,
    };
  const named = (v.optional ?? []).map(Number);
  const bad = named.findIndex((n) => !Number.isInteger(n) || n < 1 || n > arms.length);
  if (bad >= 0) return { error: `--optional ${v.optional?.[bad]}: give the arm number 1 to ${arms.length}.` };
  const control = v.control?.split(",").map((x) => resolve(x)) ?? [];
  if (new Set(control).size < control.length) return { error: "--control names a file more than once." };
  const range = v["control-range"]?.trim();
  if (range === "" || (range && !control.length)) return { error: "--control-range needs a reason and --control." };
  return {
    ...g,
    vFrom: v["v-from"] === undefined ? null : resolve(v["v-from"]),
    arms,
    optional: arms.map((_, k) => named.includes(k + 1)),
    control,
    extend: v.extend === true,
    range: range ?? null,
    blocks: repeat.repeat,
    model: model?.data ?? null,
    effort: effort as Effort,
    advisor: v.advisor ? "off" : null,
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
  const control = controlFile(w);
  // Without --replay-find, a replay arm would run its finder live.
  if (a?.cls === "replay" && !control) throw new Error("Refused: the replay arm needs the result file of the control.");
  // C2: a swap replaces the wave value of its flag.
  const swap = (flag: Swap["flag"]) => a?.swaps.find((x) => x.flag === flag)?.value;
  const model = swap("model") ?? w.model;
  const phase = (["reviewer-effort", "verifier-model", "verifier-effort", "advisor", "verifier-advisor"] as const).flatMap((f) => {
    const value = swap(f);
    return value ? [`--${f}`, value] : [];
  });
  return [
    ...["--set", "local", "--cases", (a?.ids ?? w.control).join(","), "--repeat", String(b)],
    // A swap arm runs the profile of the control: no --variants, as the control.
    ...(a?.variants.length ? ["--variants", a.variants.join(",")] : []),
    ...(model ? ["--model", model] : []),
    ...["--effort", swap("effort") ?? w.effort],
    ...advisorArgs(w),
    ...phase,
    // run.ts recorder: repeat b replays <case>-<b>-<k>.json, so the control must have run repeat b first.
    ...(a?.cls === "replay" && control ? ["--replay-find", control] : []),
    ...(file ? ["--resume", file] : ["--out", join(w.results, dirOf(w, part))]),
    ...["--naming", String(waveNaming(w))],
    "--ordinals",
    ...(w.runner ? ["--runner", ...w.runner] : ["--real"]),
  ];
}

// eval:rescore --show-unsure of the control file. rescore.ts main prints a summary with case IDs, so this calls its parts. A local
// case has no fixture, so rescore() keeps the truth and only sets rescoredAt.
function rescoreArm(w: Wave, dir: string) {
  const control = controlFile(w);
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

// A replay or rescore arm pairs repeat by repeat with its recording, the first control file.
export const pairsRecording = (cls: Class) => cls === "replay" || cls === "rescore";
// The two arms of the verdict of an arm at block b. The wave and record.ts both use it. Each file keeps its repeats 1 to b, but an arm
// that pairs no recording reads all runs of a stored control.
export function verdictArms(
  control: readonly string[],
  variant: string,
  a: { ids: ReadonlySet<string>; cls: Class; stored: boolean },
  b: number,
): [Arm, Arm] {
  const own = pairsRecording(a.cls);
  const load = (file: string, all = false): Arm => {
    const r = readResult(file);
    return { r: onlyCases(scoped(all ? r : { ...r, runs: r.runs.filter((x) => x.repeat <= b) }), a.ids), g: loadGrounding(r) };
  };
  return [pool(control.slice(0, own ? 1 : undefined).map((f) => load(f, a.stored && !own))), load(variant)];
}

// Why the stored control does not fit this CLI or this checkout, or null. With a --control-range reason, other code gives a note.
async function controlRefusal(w: Wave, version: string, deps: Deps): Promise<string | null> {
  for (const r of w.stored?.results ?? []) {
    const cli = cliVersions(r).filter((x) => x !== version);
    if (cli.length) return `Refused: the stored control ran CLI ${cli.join(", ")}, but this CLI is ${version}. Use the CLI of the control.`;
    const at = new Map([r, ...(r.resumes ?? [])].map((x) => [`${x.commit} ${x.dirty}`, x]));
    for (const { commit, dirty } of at.values()) {
      const files = await deps.changed(commit);
      const more = files && files.length > 5 ? `, and ${files.length - 5} more` : "";
      const why = dirty
        ? " with uncommitted changes."
        : files === null
          ? ", which this repository does not have."
          : files.length
            ? `, and ${many(files.length, "file")} that a review run executes ${files.length === 1 ? "differs" : "differ"} in this checkout: ${files.slice(0, 5).join(", ")}${more}.`
            : null;
      if (why === null) continue;
      const text = `the stored control ran at commit ${commit}${why}`;
      if (!w.range) return `Refused: ${text} Run where these files are the same, or give the reason to compare with --control-range.`;
      console.log(`Note: ${text} Reason to compare: ${w.range}`);
    }
  }
  return null;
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
    const why = c.ok ? await controlRefusal(w, c.version, deps) : `The Claude CLI check failed: ${c.message}`;
    if (why) console.error(why);
    return c.ok && !why ? c : null;
  };
  let p = plan;
  if (!p) {
    const c = await check();
    if (!c) return 2;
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
      `Wave: ${many(w.blocks, "block")}, ${many(w.arms.length, "arm")}, model ${p.model}, effort ${p.effort}${p.advisor ? ", no advisor" : ""}, commit ${p.commit}, CLI ${p.cliVersion}.`,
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
      if (!v) return 2;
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
      if (part === CONTROL && fixedControl(w)) note = `${many(w.stored?.pooled.runs.length ?? 0, "stored run")}, no new run`;
      else if (arm?.cls === "rescore") {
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
        const models = w.stored && !arm?.swaps.some((x) => x.flag === "model") ? ranModels(w.stored.pooled) : new Set<string>();
        const other = [...ranModels(ran)].filter((m) => !models.has(m));
        if (models.size && other.length) {
          console.error(`Refused: ${nameOf(w, part)} ran model ${other.join(", ")}, but the stored control ran ${[...models].join(", ")}.`);
          return 2;
        }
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
      // Block 1 labels all runs of a stored control.
      const files = part === CONTROL && fixedControl(w) ? (b === 1 ? (w.stored?.files ?? []) : []) : [fileOf(w, dirOf(w, part)) as string];
      for (const file of files) {
        const code = await guarded(w.all, () => deps.label([file, ...cli]));
        if (code === 3) return limit(part, b, "label");
        if (code !== 0) {
          console.error(`${nameOf(w, part)}: eval:label ended with exit code ${code}. Run the same command again to continue.`);
          return code === 2 ? 2 : 1;
        }
      }
      set(part, advance(s, { kind: "labelled" }));
      console.log(`${tag} ${nameOf(w, part)}: labelled, ${stepText(stateOf(part))}`);
    }
    for (const a of live) {
      const s = stateOf(a.part);
      if (s.at !== "labelled") continue;
      const fixed = w.stored && !pairsRecording(a.cls) ? controlRuns(w.stored.pooled, a.ids) : undefined;
      const files = w.stored?.files ?? [fileOf(w, CONTROL) as string];
      const own = { ids: new Set(a.ids), cls: a.cls, stored: w.stored !== null };
      let v: Verdict;
      try {
        v = deps.verdict(...verdictArms(files, fileOf(w, a.dir) as string, own, b), a.cls, {
          ...armJudge(w.arms, w.arms.indexOf(a), b, w.blocks, fixed),
          ...(w.dev && { design: w.dev }),
          ...(w.waiver && { waiver: w.waiver }),
        });
      } catch (e) {
        console.error(`${nameOf(w, a.part)}: ${(e as Error).message}`);
        return 2;
      }
      st.verdicts.push({ part: a.part, b, state: v.state, why: v.why });
      set(a.part, advance(s, { kind: "verdict", state: v.state, blocks: w.blocks, futile: v.futile !== undefined }));
      console.log(`${tag} ${nameOf(w, a.part)}: verdict ${v.state}, ${stepText(stateOf(a.part))}\n${v.text.replace(/^/gm, "  ")}`);
    }
    const next = w.extend || w.arms.some((a) => stateOf(a.part).at === "next");
    set(CONTROL, advance(stateOf(CONTROL), { kind: "control", live: next, blocks: w.blocks }));
    console.log(`${tag} control: ${stepText(stateOf(CONTROL))}`);
  }
  console.log(["", "The wave is complete.", ...summary()].join("\n"));
  return 0;
}

// C5 (user decision 2026-12-18): a gain arm of class arms does not start when z × SE_B is above 6 points, with z of the level of its final
// block. V comes from the A/A of repeats 1 and 2 of a stored control. docs/eval/grow-set.md 3.1: SE² = V / M, and the V of B against B
// repeats is the V of 1 against 1 over B (runNoise gives it for a stored control). The other classes have a smaller V, so the V of class
// arms does not apply to them. The 6 points are a limit of their own, not the gain floor of B3.
const MAX_HALF = 0.06;
export function powerCheck(w: Wave, file: string | null): { refused: string | null; notes: string[] } {
  const gain = w.arms.filter((a) => a.goal === "gain");
  if (!gain.length) return { refused: null, notes: [] };
  if (file === null) return { refused: null, notes: ["Note: no --v-from file, so the C5 check of the gain arms is skipped."] };
  const stored = scoped(readResult(file));
  const g = loadGrounding(stored);
  const repeat = (k: number): Arm => ({ r: { ...stored, runs: stored.runs.filter((x) => x.repeat === k) }, g });
  const d = estimate(repeat(1), repeat(2), "arms").d;
  if (!d || d.high - d.low <= EPS)
    return { refused: "Refused: --v-from needs a result with 2 repeats whose A/A gives an interval of d (C5).", notes: [] };
  const v = d.mustFinds * ((d.high - d.low) / (2 * Z[0.9])) ** 2;
  const notes: string[] = [];
  for (const a of gain) {
    const name = nameOf(w, a.part);
    if (a.cls !== "arms") {
      notes.push(`Note: ${name} has class ${a.cls}. The V of --v-from is of class arms, so the C5 check skips it.`);
      continue;
    }
    const cases = stored.cases.filter((c) => a.ids.includes(c.id));
    if (cases.length < a.ids.length) {
      notes.push(`Note: --v-from lacks ${many(a.ids.length - cases.length, "case")} of ${name}, so the C5 check skips it.`);
      continue;
    }
    const m = cases.reduce((s, c) => s + mustFind(c, stored.volume).length, 0);
    const z = Z[levelOf(w.arms, w.arms.indexOf(a), w.blocks, w.blocks)];
    const control = w.stored ? controlRuns(w.stored.pooled, a.ids) : undefined;
    const half = z * Math.sqrt((v * runNoise(w.blocks, control)) / (2 * m));
    const line = `C5 check, ${name}: V ${v.toFixed(3)} (1 against 1, from --v-from), M ${m}, ${many(w.blocks, "block")}${control ? ` against ${control.toFixed(1)} control runs` : ""}: ${z} × SE_B = ${(half * 100).toFixed(1)} pts.`;
    if (half > MAX_HALF + EPS)
      return { refused: `Refused: ${line} It is above 6 pts, so the arm cannot show a gain. Give it more cases or blocks.`, notes };
    notes.push(line);
  }
  return { refused: null, notes };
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
  // C5: the check runs before block 1 only.
  if (!plan) {
    let power: ReturnType<typeof powerCheck>;
    try {
      power = powerCheck(w, o.vFrom);
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
    for (const n of power.notes) console.log(n);
    if (power.refused) {
      console.error(power.refused);
      return 2;
    }
  }
  if (!w.real) {
    console.log(planText(w));
    if (plan) console.log(savedText(w, saved ?? { format: 1, parts: {}, verdicts: [] }));
    return 2;
  }
  return wave(w, plan, saved, deps);
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
