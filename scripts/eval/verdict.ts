// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B1 and B3: the verdict of a variant against its control, from stored result files. No run, no write.
// Usage: see USAGE. Exit codes: 0 done, 2 a usage error, an unreadable file, or a refusal. The report holds aggregates only: no case
// ID, no path, and no finding text.
import { parseArgs } from "node:util";
import { sameValue } from "../../src/server/review/catalog";
import { fileKind } from "../../src/server/review/file-kind";
import type { Variant } from "../../src/shared/dto";
import { CLASSES, type Class, GOALS, type Goal, SLICES, type Slice, type State } from "../../src/shared/verdicts";
import { advisorOf, baseRevision, onlyCases, readResult, refusal } from "./compare";
import { VERIFY_ONLY, withDefaults } from "./run";
import {
  BOOTSTRAP,
  type CaseRun,
  type EvalItem,
  type EvalResult,
  type Grounding,
  groupBootstrap,
  judgeFpDeltas,
  keptRun,
  keptRuns,
  type Level,
  mustFind,
  NOISE_RULE,
  noiseRule,
  pairedDelta,
  prTextOther,
  type ScoredBug,
  scopeText,
  tallies,
} from "./score";

export const USAGE = `Usage: bun scripts/eval/verdict.ts --control <a.json>[,<a2.json>] --variant <b.json>[,<b2.json>] [--class arms|addon|replay|rescore] [--cases-from <c.json>] [--design <subset.json> | --no-design-waiver "<reason>"] [--goal ${GOALS.filter((g) => g !== "cheaper").join("|")}] [--slice ${SLICES.join("|")}] [--optional] [--final]
--control, --variant: the result files of each arm. The repeats of several files pool, paired by case ID. A file can end in #<repeat> to keep one repeat, for example r6.json#2.
--class: the estimator. Default: the class of the variants that the variant profile has and the control profile lacks. arms is allowed on any variant. Another class must be the derived one. A variant that replayed the finder (--replay-find) stays replay under --class arms. A verify-only variant that ran its finder is arms.
--cases-from: keep only the cases of this result file on both arms.
--design: the result file of the design set. A compared case in a PR group of it refuses a pass.
--no-design-waiver: the reason to measure without a design set. The pass reason and the no-pass reason print it. Without --design or this flag, no pass.
--goal: the decision rule (eval-suite-code-review-2026-12-18.md C1 to C4). Default: gain. Goal cheaper needs a control of the same wave, so stored files refuse it.
--slice: the case slice of goal target (C3). Only goal target takes it.
--optional: the variant is an optional switch, so c has no limit, and the report gives c beside d. Without it, the variant is a change of the default, and the limit of c applies.
--final: this is the planned final block. Without it, no pass.`;

export {
  CLASSES,
  type Class,
  GOALS,
  type Goal,
  SLICES,
  type Slice,
  STATES,
  type State,
} from "../../src/shared/verdicts";

// eval-suite-code-review-2026-12-18.md C1 and C2: a model, effort, or advisor change of a swap arm, by run.ts flag. The flag names the phase.
export const SWAP_FLAGS = [
  "model",
  "effort",
  "reviewer-effort",
  "verifier-model",
  "verifier-effort",
  "advisor",
  "verifier-advisor",
] as const;
export type Swap = { flag: (typeof SWAP_FLAGS)[number]; value: string };
// The profile field that each flag sets (run.ts evalProfile). verifier.advisor is no profile field: the result has it in requested.
const SWAP_FIELD: Record<Swap["flag"], string> = {
  model: "model",
  effort: "effort",
  "reviewer-effort": "reviewer.effort",
  "verifier-model": "verifier.model",
  "verifier-effort": "verifier.effort",
  advisor: "advisor",
  "verifier-advisor": "verifier.advisor",
};
// C2: the phase of a swap. run.ts finderChange: the verifier swaps reach only the verify call, so a verify swap can replay.
export const swapPhase = (flag: Swap["flag"]) =>
  flag.startsWith("verifier-") ? "verify" : flag.startsWith("reviewer-") ? "reviewer" : "main";
export const swapText = (swaps: readonly Swap[]) => swaps.map((w) => `${w.flag}:${w.value}`).join(", ") || "none";

// measurement.md B1: the variants whose extra pass marks its items with pass 2. The removed variants "twice-small",
// "second-look", and "what-else" stay in the list, so a stored result with one of them keeps its class.
export const ADD_ON: readonly string[] = [...(["twice", "test-pass"] satisfies Variant[]), "twice-small", "second-look", "what-else"];

// measurement.md B1: the class of an arm from its variants. show-unsure is in VERIFY_ONLY, but it only changes the display, so it rescores.
// No variant: arms. Throws on variants of different classes.
export function classOf(variants: readonly string[]): Class {
  const of = (v: string): Class =>
    v === "show-unsure" ? "rescore" : VERIFY_ONLY.includes(v) ? "replay" : ADD_ON.includes(v) ? "addon" : "arms";
  const found = [...new Set(variants.map(of))];
  if (found.length > 1)
    throw new Error(
      `Refused: the variants ${variants.join(", ")} have different classes (${found.join(", ")}). Measure each class in its own arm.`,
    );
  return found[0] ?? "arms";
}

// The variants of a stored result. eval:rescore --show-unsure keeps the profile and sets unsureShown.
const variantsOf = (r: EvalResult) => [...((r.profile.variants as string[] | undefined) ?? []), ...(r.unsureShown ? ["show-unsure"] : [])];
// The class of stored result files: the variants that the variant profile has and the control profile lacks.
export const storedClass = (control: EvalResult, variant: EvalResult): Class =>
  classOf(variantsOf(variant).filter((v) => !variantsOf(control).includes(v)));

// --class: the class to use, or why it is refused. An explicit arms is allowed on any variant.
export function chosenClass(asked: Class | undefined, derived: Class): Class {
  if (asked === undefined || asked === derived || asked === "arms") return asked ?? derived;
  throw new Error(`Refused: --class ${asked} does not fit the variant. Its class is ${derived}. Only arms can override it.`);
}

// measurement.md B3, decided by the user on 2026-12-01. d is a recall share: 0.03 is 3 points. gain: the floor of d (bug-set.md section 4,
// user decision 2026-12-22). margin: the loss of d that goal cheaper and the cases off a slice allow. cost: c, for a change of the default
// only. judgeFp: j, the limits of the noise rule.
export const VERDICT_RULE = {
  gain: 0.03,
  margin: 0.04,
  cost: 1.4,
  judgeFp: { replay: NOISE_RULE.replay.judgeFp, full: NOISE_RULE.full.judgeFp },
} as const;
// The float error of a mean, so a value exactly at a limit counts as at the limit (as noiseRule does).
export const EPS = 1e-9;
// eval-suite-code-review-2026-12-18.md C0.2 (user decision 2026-12-18): a decisive state needs at least this many PR groups in the
// bootstrap of d. Below it, the percentile interval is too narrow.
export const MIN_GROUPS = 17;

// One result of an arm with its eval:label labels.
export type Arm = { r: EvalResult; g?: Grounding };
// value: the estimate. low, high: the interval of the PR-group bootstrap (BOOTSTRAP) at the level of the estimates (90% by default).
export type Interval = { value: number; low: number; high: number };

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const groupOf = (c: { id: string; group?: string }) => c.group ?? c.id;
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);

// The models that ran. CaseRun.model holds the model of the init event, so "default" equals the model that it resolved to. A file
// whose runs hold no model gives its --model value.
const ranModel = (r: EvalResult) =>
  [...new Set(r.runs.flatMap((x) => (x.model ? [x.model] : [])))].sort().join(", ") || (r.requested?.model ?? "");
// The prompt version without its variants (catalog.ts promptVersion).
const basePrompt = (r: EvalResult) => r.promptVersion.split("+")[0];

// Why two result files cannot pool as one arm, or null.
function poolRefusal(a: EvalResult, b: EvalResult): string | null {
  if (a.profile.revision !== b.profile.revision || a.promptVersion !== b.promptVersion) return "A and B ran different profiles.";
  if (ranModel(a) !== ranModel(b) || (a.requested?.effort ?? null) !== (b.requested?.effort ?? null))
    return "A and B ran different models or --effort values.";
  if (advisorOf(a) !== advisorOf(b)) return "A and B ran different advisors.";
  return refusal(a, b, true);
}

// measurement.md B2: the repeats of several result files of one arm as one result. The repeats number on across the files in file order.
// Each item keeps the labels of its own file, because eval:label keys the labels by the set fingerprint of the file. resumes: the resumes
// of the first file, then the first run and the resumes of each later file, so cliVersions sees every file.
export function pool(arms: Arm[]): Arm {
  const [first, ...rest] = arms;
  if (!first) throw new Error("Refused: an arm needs at least one result file.");
  arms.forEach((x, n) => {
    for (const y of arms.slice(n + 1)) {
      const why = poolRefusal(x.r, y.r);
      if (why) throw new Error(`Refused: two result files of one arm do not pool. ${why}`);
    }
  });
  if (!rest.length) return first;
  const owner = new Map<EvalItem, Grounding | undefined>();
  const cases = new Map<string, EvalResult["cases"][number]>();
  const runs: CaseRun[] = [];
  let offset = 0;
  for (const { r, g } of arms) {
    for (const c of r.cases) if (!cases.has(c.id)) cases.set(c.id, c);
    for (const x of r.runs) {
      for (const i of x.items) owner.set(i, g);
      runs.push({ ...x, repeat: x.repeat + offset });
    }
    offset += Math.max(r.repeat, ...r.runs.map((x) => x.repeat));
  }
  const g: Grounding | undefined = arms.every((x) => x.g)
    ? {
        matches: (c, i) => owner.get(i)?.matches(c, i),
        judge: (c, i) => owner.get(i)?.judge(c, i),
        // As score.ts ground: a file without cross-file answers matches no cross-file pair.
        cross: (c, i) => {
          const o = owner.get(i);
          return o ? (o.cross ? o.cross(c, i) : []) : undefined;
        },
      }
    : undefined;
  const resumes = [
    ...(first.r.resumes ?? []),
    ...rest.flatMap(({ r }) => [{ commit: r.commit, dirty: r.dirty, cliVersion: r.cliVersion, at: r.createdAt }, ...(r.resumes ?? [])]),
  ];
  return { r: { ...first.r, repeat: offset, cases: [...cases.values()], runs, resumes }, g };
}

// The CLI versions that ran the result, in first-seen order.
export const cliVersions = (r: EvalResult) => [...new Set([r.cliVersion, ...(r.resumes ?? []).map((x) => x.cliVersion)])];

// d with its counts. grounded: by the matcher on both arms, else by the line match on both.
export type Delta = Interval & { mustFinds: number; groups: number; grounded: boolean };

// The add-on rows. credited, shownOnly: the sums over the cases per repeat, in repeat order. shownOnly is the rule of the earlier scratch
// counts: shown, and shown by no item outside pass 2. The other rows are means per repeat. pass1: shown by an item outside pass 2.
// loss: raised by an item outside pass 2 and shown by no item; the control row counts all its items. perRepeat: the counted must-finds of
// the paired cases. pass2: the variant runs with an item of pass 2, of all variant runs.
export type AddOn = Delta & {
  credited: number[];
  shownOnly: number[];
  shown: { variant: number; control: number };
  pass1: number;
  loss: { variant: number; control: number };
  perRepeat: number;
  pass2: { runs: number; of: number };
};

// measurement.md B1 and question 2 (user decision 2026-12-01): a must-find counts for the add-on in a run when the run shows it and no
// item outside pass 2 raised it. judge.ts mergeFound and the twice arms set pass 2 on the add-on items only. An item without a pass (a
// risk finding of the check, or a run without the add-on) is no add-on item. d is the mean over the counted must-finds of the share of
// the variant runs of their case that credit them. Both arms hold the same cases (estimate). Only the kept runs (keptRun) count.
export function addOnDelta(controlArm: Arm, variantArm: Arm, level: Level = 0.9): AddOn | null {
  const [control, variant] = [controlArm, variantArm].map((x) => ({ ...x, r: keptRuns(x.r) })) as [Arm, Arm];
  const grounded = tallies(control.r, control.g).grounded && tallies(variant.r, variant.g).grounded;
  const tc = tallies(control.r, grounded ? control.g : undefined);
  const tv = tallies(variant.r, grounded ? variant.g : undefined);
  const base = { ...variant.r, runs: variant.r.runs.map((x) => ({ ...x, items: x.items.filter((i) => i.pass !== 2) })) };
  const t1 = tallies(base, grounded ? variant.g : undefined);
  const keys = new Map<string, Set<string>>();
  for (const c of variant.r.cases) {
    const other = control.r.cases.find((x) => x.id === c.id);
    if (!other) continue;
    const inA = new Set(mustFind(other, control.r.volume).map((b) => `bug:${b.id}`));
    keys.set(c.id, new Set(mustFind(c, variant.r.volume).flatMap((b) => (inA.has(`bug:${b.id}`) ? [`bug:${b.id}`] : []))));
  }
  // The counted keys of the case of a run that are in xs and not in not.
  const count = (id: string, xs: ReadonlySet<string>, not: ReadonlySet<string> = new Set()) =>
    [...(keys.get(id) ?? [])].filter((k) => xs.has(k) && !not.has(k));
  const credits = new Map<string, Map<string, number>>();
  const sums = { credited: new Map<number, number>(), shownOnly: new Map<number, number>() };
  const add = (m: Map<number, number>, k: number, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  let [shownV, pass1, lossV] = [0, 0, 0];
  // The rows are sums over the cases of the mean over the runs of the case, because the cases can have unequal runs.
  const share = (rs: typeof tv.runs, id: string) => 1 / rs.filter((x) => x.c.id === id).length;
  tv.runs.forEach((x, n) => {
    const shown = tv.hits(x).shown;
    const outside = t1.hits(t1.runs[n] as (typeof t1.runs)[number]);
    const credited = count(x.c.id, shown, outside.raised);
    const mine = credits.get(x.c.id) ?? new Map<string, number>();
    credits.set(x.c.id, mine);
    for (const k of credited) mine.set(k, (mine.get(k) ?? 0) + 1);
    add(sums.credited, x.repeat, credited.length);
    add(sums.shownOnly, x.repeat, count(x.c.id, shown, outside.shown).length);
    const w = share(tv.runs, x.c.id);
    shownV += w * count(x.c.id, shown).length;
    pass1 += w * count(x.c.id, outside.shown).length;
    lossV += w * count(x.c.id, outside.raised, shown).length;
  });
  let [shownC, lossC] = [0, 0];
  for (const z of tc.runs) {
    const h = tc.hits(z);
    const w = share(tc.runs, z.c.id);
    shownC += w * count(z.c.id, h.shown).length;
    lossC += w * count(z.c.id, h.raised, h.shown).length;
  }
  const byGroup = new Map<string, number[]>();
  for (const c of variant.r.cases) {
    const runs = tv.runs.filter((x) => x.c.id === c.id).length;
    if (!runs || !tc.runs.some((z) => z.c.id === c.id)) continue;
    for (const k of keys.get(c.id) ?? []) push(byGroup, groupOf(c), (credits.get(c.id)?.get(k) ?? 0) / runs);
  }
  const groups = [...byGroup.values()];
  const all = groups.flat();
  if (!all.length) return null;
  const order = [...sums.credited.keys()].sort((p, q) => p - q);
  return {
    value: mean(all),
    ...groupBootstrap(groups, level),
    mustFinds: all.length,
    groups: groups.length,
    grounded,
    credited: order.map((k) => sums.credited.get(k) ?? 0),
    shownOnly: order.map((k) => sums.shownOnly.get(k) ?? 0),
    shown: { variant: shownV, control: shownC },
    pass1,
    loss: { variant: lossV, control: lossC },
    perRepeat: [...keys.values()].reduce((s, x) => s + x.size, 0),
    pass2: { runs: variant.r.runs.filter((x) => x.items.some((i) => i.pass === 2)).length, of: variant.r.runs.length },
  };
}

const runCost = (x: CaseRun) => x.usage?.costUsd ?? null;
// null: a run without phases (prompt version 1), or a check phase without usage. A run without a check phase spent nothing on it.
// The second check counts as check cost.
const checkCost = (x: CaseRun) => {
  const check = (x.phases ?? []).filter((p) => p.name === "check" || p.name === "second-check");
  return !x.phases || check.some((p) => !p.usage) ? null : check.reduce((s, p) => s + (p.usage?.costUsd ?? 0), 0);
};
// The cost of the add-on find of a run (dto.ts RunSummary). A stored what-else turn that was not sent cost nothing, and a stored twice-small run whose
// arm 2 did not start has no add-on. A test pass under its line limit (no found count) did not run. null: the run records no add-on cost, as in files made before 2026-12-01 and in "twice".
const pass2Cost = (x: CaseRun) => {
  if (x.whatElse) return x.whatElse.costUsd ?? (x.whatElse.failed === "not sent" ? 0 : null);
  if (x.secondLook) return x.secondLook.costUsd ?? null;
  if (x.testPass) return x.testPass.costUsd ?? (x.testPass.found === undefined && !x.testPass.failed ? 0 : null);
  if (x.twiceSmall && !x.twiceSmall.ran) return 0;
  return null;
};
// The mean over the runs of a case that have a value. null: no run has one.
const caseMean = (runs: CaseRun[], f: (x: CaseRun) => number | null) => {
  const v = runs.map(f).filter((x): x is number => x !== null);
  return v.length ? mean(v) : null;
};

// The geometric mean of positive ratios, with the bootstrap interval of the mean of their logs. null: no ratio.
function geoMean(xs: { group: string; ratio: number }[], level: Level): Interval | null {
  if (!xs.length) return null;
  const byGroup = new Map<string, number[]>();
  for (const x of xs) push(byGroup, x.group, Math.log(x.ratio));
  const { low, high } = groupBootstrap([...byGroup.values()], level);
  return { value: Math.exp(mean(xs.map((x) => Math.log(x.ratio)))), low: Math.exp(low), high: Math.exp(high) };
}

// ratio: c of the verdict, null when it cannot be computed. cases: the paired cases with a cost on both arms. skipped: the others.
// addOn: pass2 and check are the means over the cases of the pass-2 find cost and of the paired check-phase delta, each over the control
// cost of the case; null when not computable. missing: the variant runs without a pass-2 cost. whole: the whole-run ratio. estimator:
// "whole" when runs miss a pass-2 cost and no run records one, so c is the whole-run ratio (measurement.md B1, decided 2026-12-02).
// When some runs record it and others miss it, c is null (eval-suite-code-review-2026-12-18.md A11). usd: the means over the cases in dollars. Only the kept runs (keptRun) count.
export type Cost = {
  ratio: Interval | null;
  cases: number;
  skipped: number;
  addOn?: {
    pass2: number | null;
    missing: number;
    runs: number;
    check: number | null;
    whole: Interval | null;
    estimator: "add-on" | "whole";
    usd?: { pass2: number | null; check: number | null; control: number | null };
  };
};

// measurement.md B1 and question 3 (user decision 2026-12-01): the geometric mean of the per-case paired ratios of the mean run cost,
// variant over control. addOn: each case ratio is (control + pass-2 find + check-phase delta) over control instead.
export function costRatio(control: EvalResult, variant: EvalResult, addOn = false, level: Level = 0.9): Cost {
  const per = control.cases.flatMap((c) => {
    const ra = control.runs.filter((x) => x.case === c.id && keptRun(x));
    const rb = variant.runs.filter((x) => x.case === c.id && keptRun(x));
    if (!ra.length || !rb.length) return [];
    const [ca, cb] = [caseMean(ra, runCost), caseMean(rb, runCost)];
    const [ka, kb] = [caseMean(ra, checkCost), caseMean(rb, checkCost)];
    const p2 = rb.some((x) => pass2Cost(x) === null) ? null : caseMean(rb, pass2Cost);
    return [{ group: groupOf(c), ca, cb, p2, check: ka === null || kb === null ? null : kb - ka, runs: rb }];
  });
  const costed = per.flatMap((x) => (x.ca !== null && x.ca > 0 && x.cb !== null && x.cb > 0 ? [{ ...x, ca: x.ca, cb: x.cb }] : []));
  const whole = geoMean(
    costed.map((x) => ({ group: x.group, ratio: x.cb / x.ca })),
    level,
  );
  const out = { cases: costed.length, skipped: per.length - costed.length };
  if (!addOn) return { ratio: whole, ...out };
  const runs = costed.flatMap((x) => x.runs);
  const missing = runs.filter((x) => pass2Cost(x) === null).length;
  const share = (f: (x: (typeof costed)[number]) => number | null) => {
    const v = costed.map(f);
    return v.length && v.every((x) => x !== null) ? mean(v as number[]) : null;
  };
  const pass2 = share((x) => (x.p2 === null ? null : x.p2 / x.ca));
  const check = share((x) => (x.check === null ? null : x.check / x.ca));
  const recorded = runs.some((x) => typeof (x.whatElse ?? x.secondLook ?? x.testPass)?.costUsd === "number");
  const estimator = missing > 0 && !recorded ? "whole" : "add-on";
  const ratio =
    estimator === "whole"
      ? whole
      : pass2 === null || check === null
        ? null
        : geoMean(
            costed.map((x) => ({ group: x.group, ratio: (x.ca + (x.p2 as number) + (x.check as number)) / x.ca })),
            level,
          );
  const usd = { pass2: share((x) => x.p2), check: share((x) => x.check), control: share((x) => x.ca) };
  return { ratio, ...out, addOn: { pass2, missing, runs: runs.length, check, whole, estimator, usd } };
}

// j: the paired judge fp delta per run, variant - control (score.ts judgeFpDeltas). a, b: the judge fp per run of each arm. unlabeled:
// the unmatched shown items without a judge label on each arm.
export type JudgeFp = Interval & { a: number; b: number; unlabeled: [number, number] };

function judgeFp(control: Arm, variant: Arm, level: Level): JudgeFp | null {
  const rule = noiseRule(control.r, variant.r, control.g, variant.g);
  const ds = judgeFpDeltas(control.r, variant.r, control.g, variant.g);
  if (!rule || !ds?.length) return null;
  const byGroup = new Map<string, number[]>();
  for (const x of ds) push(byGroup, x.group, x.delta);
  return {
    value: mean(ds.map((x) => x.delta)),
    ...groupBootstrap([...byGroup.values()], level),
    a: rule.judgeFp.a,
    b: rule.judgeFp.b,
    unlabeled: rule.unlabeled,
  };
}

// test-pass.md section 5: the limits of the first look, the stop rules of the fair test, and its limits beside the verdict. cost: a share
// of the control cost. added: dollars per change.
export const TEST_PASS_RULE = {
  first: { fresh: 3, wrong: 1, added: 1.18 },
  stop: { room: 0.8, wrong: 3, cost: 0.5 },
  passed: { fresh: 3, groups: 3, cost: 1 / 3 },
} as const;
// The counts of the test pass. ran, failed: variant runs. bugs: the counted must-finds in test files. found: those that a control run
// shows. fresh: the others that a variant run shows and that no item outside pass 2 raised; groups: their PR groups. wrong, other: the
// shown items of pass 2 that match a trap or have the judge label fp, in test files and in other files. unlabeled: the shown items of
// pass 2 that match nothing and have no judge label.
export type TestPass = {
  runs: number;
  ran: number;
  failed: number;
  grounded: boolean;
  bugs: number;
  found: number;
  fresh: number;
  groups: number;
  wrong: number;
  other: number;
  unlabeled: number;
};
// The arms after the pairing and the origin rule of estimate.
function testPassOf(control: Arm, variant: Arm): TestPass {
  const only = (keep: (i: EvalItem) => boolean) =>
    tallies({ ...variant.r, runs: variant.r.runs.map((x) => ({ ...x, items: x.items.filter(keep) })) }, variant.g);
  const tc = tallies(control.r, control.g);
  const tv = tallies(variant.r, variant.g);
  const outside = only((i) => i.pass !== 2);
  const out = { bugs: 0, found: 0, fresh: 0, wrong: 0, other: 0, unlabeled: 0 };
  const groups = new Set<string>();
  for (const c of control.r.cases) {
    const v = variant.r.cases.find((x) => x.id === c.id);
    const inV = new Set((v ? mustFind(v, variant.r.volume) : []).map((b) => b.id));
    for (const b of mustFind(c, control.r.volume)) {
      if (!inV.has(b.id) || fileKind(b.path) !== "test") continue;
      const key = `bug:${b.id}`;
      out.bugs++;
      if (tc.runs.some((x) => x.c.id === c.id && tc.hits(x).shown.has(key))) out.found++;
      else if (
        tv.runs.some(
          (x, n) =>
            x.c.id === c.id && tv.hits(x).shown.has(key) && !outside.hits(outside.runs[n] as (typeof outside.runs)[number]).raised.has(key),
        )
      ) {
        out.fresh++;
        groups.add(groupOf(c));
      }
    }
  }
  for (const [k, inTests] of [
    ["wrong", true],
    ["other", false],
  ] as const)
    for (const { t } of only((i) => i.pass === 2 && (fileKind(i.path) === "test") === inTests).runs) {
      out[k] += (t.ground?.fp ?? 0) + (t.ground?.all.fp ?? 0);
      out.unlabeled += t.ground?.all.unlabeled ?? 0;
    }
  const passes = variant.r.runs.flatMap((x) => (x.testPass ? [x.testPass] : []));
  return {
    runs: variant.r.runs.length,
    ran: passes.filter((x) => x.found !== undefined || x.failed).length,
    failed: passes.filter((x) => x.failed).length,
    grounded: tc.grounded && tv.grounded,
    groups: groups.size,
    ...out,
  };
}

// bug-set.md section 4. d: d of the mined cases only. without: d of all cases without the mined cases of one repository, one value per
// repository; null: no must-find is left. unknown: the mined cases whose ID names no repository.
export type Mined = { d: number; mustFinds: number; without: (number | null)[]; unknown: number };
// One arm after the pairing. perCase: the fewest and the most runs of a case. Absent: each case has the same count.
export type Side = { repeats: number; runs: number; perCase?: [number, number] };

// ids: the paired case IDs, for the design set only and never printed. arms: the repeats and runs of each arm after the pairing.
// warnings: the arms differ in more than their variants. derived: the class of the variants, when --class arms overrides it.
export type Estimates = {
  cls: Class;
  derived?: Class;
  ids: string[];
  groups: number;
  arms: { control: Side; variant: Side };
  d: Delta | null;
  addOn: AddOn | null;
  cost: Cost;
  j: JudgeFp | null;
  warnings: string[];
  // The must-find scope line, the PR text line (score.ts applyScope), and the truth origin line (fair). Absent: no arm has a scope or a
  // PR text mark, and the origin rule has no must-find with an origin.
  scope?: string;
  // The CLI versions of each arm (cliVersions). Absent in hand-built estimates.
  cli?: { control: string[]; variant: string[] };
  // The paired cases that left every estimate for a failed or usage-limit run on an arm (keptRun). Absent: 0.
  dropped?: number;
  // The add-on class only: the whole-run d (pairedDelta), which harm reads. The add-on d counts credits only, so it cannot fall below 0.
  whole?: Delta | null;
  // The interval level of d, c, and j. Absent: 0.9.
  level?: 0.95;
  // A swap arm (C2): the declared swaps, which explain every profile difference. Absent: the arm is no swap arm.
  swaps?: Swap[];
  // Absent: no paired case has a counted mined must-find.
  mined?: Mined;
  // Both arms ran one setup (A/A), so a gain is luck.
  same?: true;
  // The add-on class with the variant "test-pass" on the variant arm only.
  testPass?: TestPass;
};

// The profile fields of two results that differ, as paths ("verifier.model"), without the revision and the variants. Names only: a
// profile can hold the prompt and the note of the user.
export function profileChanges(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const flat = (p: Record<string, unknown>) =>
    new Map(
      Object.entries(p).flatMap(([k, v]): [string, unknown][] =>
        k === "revision" || k === "variants"
          ? []
          : v && typeof v === "object" && !Array.isArray(v)
            ? Object.entries(v).map(([n, x]): [string, unknown] => [`${k}.${n}`, x])
            : [[k, v]],
      ),
    );
  const [x, y] = [flat(withDefaults(a)), flat(withDefaults(b))];
  return [...new Set([...x.keys(), ...y.keys()])].filter((k) => !sameValue(x.get(k) ?? null, y.get(k) ?? null)).sort();
}

// The out-of-scope value of the origin rule. It is no module ID and not VOID_TRUTH, and it stays on the copies that d reads.
const ORIGIN = "origin";
// measurement.md B9 (user decision 2026-12-10): a must-find that a review run with a compared variant found gives that variant no fair
// verdict. tested: the variants that only one arm runs. Such a must-find leaves d, and it stays gold. A must-find without origin (a
// case built before the field), a comment of a reviewer, and a mined bug count.
export const biased = (b: ScoredBug, tested: readonly string[]) => Array.isArray(b.origin) && b.origin.some((v) => tested.includes(v));
const fair = (x: Arm, tested: readonly string[]): Arm => ({
  ...x,
  r: {
    ...x.r,
    cases: x.r.cases.map((c) => ({
      ...c,
      bugs: c.bugs.map((b) => (biased(b, tested) && b.outOfScope === undefined ? { ...b, outOfScope: ORIGIN } : b)),
    })),
  },
});

// mined.ts: the ID of a mined case is mined-<8 hex of the repository>-<head>-<base>.
const MINED_ID = /^mined-([0-9a-f]{8})-/;
// bug-set.md section 4: the checks of the mined cases. dOf: the d of the class of the arm. The other cases name no repository in a result
// file, so the check drops the repositories of the mined cases only.
function minedCheck(cases: EvalResult["cases"], volume: EvalResult["volume"], dOf: (ids: ReadonlySet<string>) => Delta | null) {
  const mined = cases.filter((c) => mustFind(c, volume).some((b) => b.source === "mined"));
  const own = dOf(new Set(mined.map((c) => c.id)));
  if (!own) return undefined;
  const repo = (c: { id: string }) => MINED_ID.exec(c.id)?.[1];
  const repos = new Set(mined.flatMap((c) => repo(c) ?? []));
  const without = [...repos].map((x) => dOf(new Set(cases.filter((c) => repo(c) !== x).map((c) => c.id)))?.value ?? null);
  return { d: own.value, mustFinds: own.mustFinds, without, unknown: mined.filter((c) => !repo(c)).length } satisfies Mined;
}

// The setup of a result that the profile does not hold. A replay and its recording have one setup.
const setupOf = (r: EvalResult) => ({
  recheck: false,
  ...r.requested,
  model: ranModel(r),
  replayOf: undefined,
  folded: r.refutedFolded === true,
});

// measurement.md B2: both arms keep only the cases that have runs on both, so every estimator and every row pairs the same cases.
// eval-suite-code-review-2026-12-18.md C0.3, A2, A9: a paired case with a run that keptRun drops on either arm leaves both arms. The
// variants change the prompt version, so only the base version must match. cls replay needs a variant that replayed the finder. level:
// the interval level of d, c, and j. swaps: the declared swaps of a swap arm (C2). A variant or a profile field that no swap declares
// refuses, and the declared changes give no warning.
export function estimate(control: Arm, variant: Arm, asked: Class, level: Level = 0.9, swaps?: readonly Swap[]): Estimates {
  const refused = refusal(control.r, variant.r, true);
  if (refused) throw new Error(`Refused: ${refused}`);
  const [pa, pb] = [basePrompt(control.r), basePrompt(variant.r)];
  if (pa !== pb) throw new Error(`Refused: the arms ran prompt versions ${pa} and ${pb}. Compare runs of one prompt version.`);
  const replayed = !!variant.r.requested?.replayOf;
  const cls = replayed && asked === "arms" ? "replay" : !replayed && asked === "replay" ? "arms" : asked;
  const has = (r: EvalResult, id: string) => r.cases.some((c) => c.id === id) && r.runs.some((x) => x.case === id);
  const failed = (r: EvalResult, id: string) => r.runs.some((x) => x.case === id && !keptRun(x));
  const paired = control.r.cases.map((c) => c.id).filter((id) => has(control.r, id) && has(variant.r, id));
  const ids = paired.filter((id) => !failed(control.r, id) && !failed(variant.r, id));
  const keep = new Set(ids);
  const a = { ...control, r: onlyCases(control.r, keep) };
  const b = { ...variant, r: onlyCases(variant.r, keep) };
  const [va, vb] = [variantsOf(a.r), variantsOf(b.r)];
  const tested = [...vb.filter((v) => !va.includes(v)), ...va.filter((v) => !vb.includes(v))];
  const declared = new Set(swaps?.map((w) => SWAP_FIELD[w.flag]));
  const hidden = swaps && [
    ...tested.map((v) => `variant ${v}`),
    ...[
      ...profileChanges(a.r.profile, b.r.profile),
      ...(a.r.requested?.verifierAdvisor === b.r.requested?.verifierAdvisor ? [] : ["verifier.advisor"]),
    ].filter((k) => !declared.has(k)),
  ];
  if (hidden?.length)
    throw new Error(
      `Refused: the swap arm differs from its control in more than its declared swaps (${swapText(swaps ?? [])}): ${hidden.join(", ")} (C2).`,
    );
  // Both arms get the mark, so the pair stays paired. The other rows read a and b.
  const [fa, fb] = [fair(a, tested), fair(b, tested)];
  const addOn = cls === "addon" ? addOnDelta(fa, fb, level) : null;
  const pd = pairedDelta(fa.r, fb.r, fa.g, fb.g, level);
  const whole = pd && { value: pd.delta, low: pd.low, high: pd.high, mustFinds: pd.mustFinds, groups: pd.groups, grounded: pd.grounded };
  const side = (r: EvalResult): Side => {
    const per = r.cases.map((c) => r.runs.filter((x) => x.case === c.id).length);
    const [low, high] = [Math.min(...per), Math.max(...per)];
    return { repeats: new Set(r.runs.map((x) => x.repeat)).size, runs: r.runs.length, ...(low < high && { perCase: [low, high] }) };
  };
  const mined = minedCheck(fa.r.cases, fa.r.volume, (keepIds) => {
    const [x, y] = [fa, fb].map((z) => ({ ...z, r: onlyCases(z.r, keepIds) })) as [Arm, Arm];
    if (cls === "addon") return addOnDelta(x, y, level);
    const p = pairedDelta(x.r, y.r, x.g, y.g, level);
    return p && { ...p, value: p.delta };
  });
  const same = !tested.length && !profileChanges(a.r.profile, b.r.profile).length && sameValue(setupOf(a.r), setupOf(b.r));
  const cost = costRatio(a.r, b.r, cls === "addon", level);
  const warnings: string[] = [];
  // A swap arm: the check above found only declared profile changes.
  if (!swaps && baseRevision(a.r, b.r) !== a.r.profile.revision)
    warnings.push("The arms differ in more than their variants (profile revision).");
  if (!swaps && advisorOf(a.r) !== advisorOf(b.r)) warnings.push("The arms ran different advisors.");
  const [qa, qb] = [a.r.requested, b.r.requested];
  const swapped = (flag: Swap["flag"]) => swaps?.some((w) => w.flag === flag) === true;
  if ((ranModel(a.r) !== ranModel(b.r) && !swapped("model")) || (qa && qb && qa.effort !== qb.effort && !swapped("effort")))
    warnings.push("The arms ran different models or --effort values.");
  const cli = { control: cliVersions(a.r), variant: cliVersions(b.r) };
  if (new Set([...cli.control, ...cli.variant]).size > 1) warnings.push("The compared runs ran more than one CLI version.");
  if (cost.addOn?.estimator === "add-on" && cost.addOn.missing)
    warnings.push(
      `${cost.addOn.missing} of ${many(cost.addOn.runs, "variant run")} record no pass-2 cost, so the add-on c is not computable.`,
    );
  // The must-finds of the variant arm before the origin rule.
  const counted = b.r.cases.flatMap((c) => mustFind(c, b.r.volume));
  const notes = [
    ...(swaps ? [`Swap arm (C2): declared swaps ${swapText(swaps)}. The profiles differ in no other field.`] : []),
    ...(a.r.scope || b.r.scope
      ? [
          `Must-find scope: control ${scopeText(a.r)}, variant ${scopeText(b.r)}. d counts a scoped must-find only when both arms ran its module.`,
        ]
      : []),
    ...(prTextOther(a.r) || prTextOther(b.r)
      ? [`PR text from another head: control ${prTextOther(a.r)} cases, variant ${prTextOther(b.r)} cases. No score reads it.`]
      : []),
    // A set where no must-find has an origin predates the field, so the rule has nothing to say.
    ...(tested.length && counted.some((x) => x.origin !== undefined)
      ? [
          `Truth origin: ${counted.filter((x) => biased(x, tested)).length} must-finds come from review runs with ${tested.join(", ")}, so d leaves them out on both arms. ${counted.filter((x) => x.origin === undefined).length} counted must-finds have no origin mark, so they count.`,
        ]
      : []),
  ];
  const scope = notes.length ? notes.join("\n") : undefined;
  return {
    cls,
    ids,
    groups: new Set(a.r.cases.map(groupOf)).size,
    arms: { control: side(a.r), variant: side(b.r) },
    d: cls === "addon" ? addOn : whole,
    addOn,
    cost,
    j: judgeFp(a, b, level),
    warnings,
    dropped: paired.length - ids.length,
    ...(cls === "addon" && { whole }),
    ...(scope && { scope }),
    cli,
    ...(level === 0.95 && { level }),
    ...(swaps && { swaps: [...swaps] }),
    ...(mined && { mined }),
    ...(same && { same }),
    ...(cls === "addon" && vb.includes("test-pass") && !va.includes("test-pass") && { testPass: testPassOf(fa, fb) }),
  };
}

// The one-sided 90% point of the projected final d (eval-suite-code-review-2026-12-18.md C5).
const FUTILITY_Z = 1.2816;

export type VerdictOptions = {
  final: boolean;
  design?: ReadonlySet<string>;
  waiver?: string;
  // C0.1: the goal of the arm. Absent: gain.
  goal?: Goal;
  // C3, goal target: the estimates of the cases off the slice. The estimates of verdictOf hold the cases on it.
  off?: Estimates;
  // C1: the control is a stored file, not a run of the same wave.
  stored?: boolean;
  // The arm is an optional switch, so c has no limit. Absent: a change of the default (bug-set.md section 4).
  optional?: boolean;
  // The gain floor of a finished wave (record.ts). Absent: VERDICT_RULE.gain.
  floor?: number;
  // C5: block b of a wave of `blocks` blocks, and the interval level of its final block. Absent: no futility rule. control: the runs
  // per case of a stored control. Absent: the control runs in the wave, one run per block.
  block?: { b: number; blocks: number; finalLevel: Level; control?: number };
};
// futile: the block at which the futility rule stopped the arm (C5). The state is then inconclusive.
export type Verdict = { state: State; why: string; futile?: number };

// The run noise of d at n variant runs, in units of one run squared: 1/control runs + 1/variant runs (bug-set.md section 1).
export const runNoise = (n: number, control = n) => 1 / control + 1 / n;

// C5 (user decision 2026-12-18): the stop text when the final d cannot reach T, else null. The conditional SD of the final d at block b
// is SE_b × sqrt(b × (B − b)) / B, and SE falls as 1 / sqrt(blocks) (docs/eval/grow-set.md 3.1). A stored control gets no more runs, so
// only the B − b runs of the arm stay open. SE_b comes from the interval of d at
// its level. A zero-width range gives no SE, so it never stops (as the no-gain rule, user decision 2026-12-04).
function futility(d: Interval, level: Level, goal: Goal, floor: number, x: NonNullable<VerdictOptions["block"]>): string | null {
  if ((goal !== "gain" && goal !== "cheaper") || x.b >= x.blocks || d.high - d.low <= EPS) return null;
  const se = (d.high - d.low) / (2 * Z[level]);
  const one = se / Math.sqrt(runNoise(x.b, x.control));
  const finalSe = one * Math.sqrt(runNoise(x.blocks, x.control));
  const t = goal === "gain" ? Math.max(floor, Z[x.finalLevel] * finalSe) : -VERDICT_RULE.margin + Z[x.finalLevel] * finalSe;
  const bound = t - (FUTILITY_Z * one * Math.sqrt((x.control === undefined ? 2 : 1) * (x.blocks - x.b))) / x.blocks;
  return d.value < bound - EPS
    ? `Stopped for futility at block ${x.b}: d ${pts(d.value)} pts is below ${pts(bound)} pts, so the final d is not likely to reach ${pts(t)} pts (C5).`
    : null;
}

// measurement.md B3: the first state of the table that holds. A decisive state needs MIN_GROUPS PR groups in the bootstrap of d, no
// dropped case, and no unlabelled shown item (eval-suite-code-review-2026-12-18.md C0, user decision 2026-12-18); else the result is
// inconclusive. A pass also needs the planned final block, no warning, and a design set (--design) with no compared case in it, or a
// written waiver (user decisions 2026-12-01 and 2026-12-18). design: the IDs of the dev cases. The goals cheaper, target, and trade-off
// replace the pass rule with C1, C3, and C4. A swap arm needs no design set (C2).
export function verdictOf(e: Estimates, o: VerdictOptions): Verdict {
  const R = { ...VERDICT_RULE, gain: o.floor ?? VERDICT_RULE.gain };
  const goal = o.goal ?? "gain";
  if (goal === "cheaper" && o.stored)
    throw new Error("Refused: goal cheaper needs a control of the same wave. A stored control is not allowed (C1).");
  if (goal === "cheaper" && !e.swaps)
    throw new Error("Refused: goal cheaper needs a swap arm: no variant, and only declared model, effort, or advisor changes (C1).");
  if (o.optional && (goal === "cheaper" || e.swaps))
    throw new Error("Refused: only a variant can be an optional switch. A swap changes the default, so the limit of c applies.");
  const off = goal === "target" ? o.off : undefined;
  if (goal === "target" && !off) throw new Error("Refused: goal target needs the estimates off its slice (C3).");
  const jLimit = e.cls === "replay" ? R.judgeFp.replay : R.judgeFp.full;
  const { d } = e;
  // C3: c and j of a target arm read the cases off the slice.
  const side = off ?? e;
  const c = side.cost.ratio;
  const j = side.j;
  const groups = d?.groups ?? e.groups;
  const unlabeled = [e, off].reduce((s, x) => s + (x?.j ? x.j.unlabeled[0] + x.j.unlabeled[1] : 0), 0);
  const dropped = (e.dropped ?? 0) + (off?.dropped ?? 0);
  const open = [
    ...(groups < MIN_GROUPS ? [`the bootstrap has ${many(groups, "PR group")}, fewer than ${MIN_GROUPS}`] : []),
    ...(dropped ? [`${many(dropped, "paired case")} with a failed or usage-limit run left out`] : []),
    ...(unlabeled ? [`${many(unlabeled, "shown item")} without a judge label`] : []),
  ];
  const decide = (state: State, why: string) =>
    open.length ? { state: "inconclusive" as const, why: `${why} No decisive state: ${open.join("; ")}.` } : { state, why };
  // C1: an arm with goal cheaper must cost less, so c above 1.00 stops it.
  const [cost, costText] = goal === "cheaper" ? [1, "1.00"] : [R.cost, `${R.cost}`];
  if (!o.optional && c && c.low > cost + EPS) return decide("fail-cost", `The lower bound of c is above ${costText}.`);
  if (!d) return { state: "not-measured", why: "No counted must-find has runs on both arms." };
  // Without a pass-2 item, the add-on estimator counts 0 for each must-find, which would read as no-gain.
  if (e.addOn?.pass2.runs === 0)
    return {
      state: "not-measured",
      why: "No variant run has an item of pass 2. The add-on did not run or found nothing, or the file predates the pass mark.",
    };
  if (!d.grounded || !j || (off?.d && !off.d.grounded))
    return { state: "not-measured", why: "An arm has no eval:label labels. Run eval:label on it." };
  if (j.low > jLimit + EPS) return decide("fail-fp", `The lower bound of j is above +${jLimit}.`);
  const lost = (e.cls === "addon" && e.whole) || d;
  if (lost.high < -EPS) return decide("harm", `The upper bound of ${lost === d ? "d" : "the whole-run d"} is below 0.`);
  if (off?.d && off.d.high < -EPS) return decide("harm", "The upper bound of d off the slice is below 0.");
  // A zero-width range shows no spread, not a small gain, so it never gives no-gain (user decision 2026-12-04). C1: goal cheaper has
  // no no-gain.
  const flat = d.high - d.low <= EPS;
  if (goal !== "cheaper" && !flat && d.high < R.gain - EPS)
    return decide("no-gain", `The upper bound of d is below +${R.gain * 100} points.`);
  const stop = o.block && !open.length ? futility(d, e.level ?? 0.9, goal, R.gain, o.block) : null;
  if (stop && o.block) return { state: "inconclusive", why: stop, futile: o.block.b };
  const inDesign = o.design ? [...e.ids, ...(off?.ids ?? [])].filter((id) => o.design?.has(id)).length : 0;
  const waiver = o.design || e.swaps ? undefined : o.waiver?.trim() || undefined;
  const warned = new Set([...e.warnings, ...(off?.warnings ?? [])]).size;
  const computable = (x: Interval | null): x is Interval => x !== null && Number.isFinite(x.value);
  const { mined } = e;
  const gain = [
    ...(flat && d.high < R.gain - EPS ? ["the range of d has no spread, so it cannot show no-gain"] : []),
    ...(d.value < R.gain - EPS ? [`d is below +${R.gain * 100} points`] : []),
    ...(d.low <= EPS ? ["the lower bound of d is not above 0"] : []),
    ...(mined && mined.d < -EPS ? ["d of the mined bugs is below 0"] : []),
    ...(mined?.without.some((x) => x === null || x <= EPS) ? ["one repository carries the gain"] : []),
    ...(mined?.unknown ? [`${many(mined.unknown, "mined case")} without a repository in the ID`] : []),
  ];
  const costAtMost = !computable(c) ? ["c is not computable"] : !o.optional && c.value > R.cost + EPS ? [`c is above ${R.cost}`] : [];
  const fpAtMost = j.value > jLimit + EPS ? [`j is above +${jLimit}`] : [];
  const rest = {
    gain: [...gain, ...costAtMost, ...fpAtMost],
    // C1.
    cheaper: [
      ...(d.low <= -R.margin + EPS ? [`the lower bound of d is not above -${R.margin * 100} points`] : []),
      ...(!computable(c) ? ["c is not computable"] : c.high >= 1 - EPS ? ["the upper bound of c is not below 1.00"] : []),
      ...fpAtMost,
      ...(j.low > EPS ? ["the lower bound of j is above 0"] : []),
    ],
    // C3. shortcut: the probe form of C3 (75% of the targets in each of 3 repeats on a probe set) is not built, because a wave records
    // no probe targets; build it when a probe set records them.
    target: [
      ...gain.map((x) => `on the slice, ${x}`),
      ...(!off?.d
        ? ["off the slice, d is not computable"]
        : off.d.low <= -R.margin + EPS
          ? [`off the slice, the lower bound of d is not above -${R.margin * 100} points`]
          : []),
      ...costAtMost.map((x) => `off the slice, ${x}`),
      ...fpAtMost.map((x) => `off the slice, ${x}`),
    ],
    // C4.
    "trade-off": [...gain, ...costAtMost, ...(j.value <= jLimit + EPS ? [`j is not above +${jLimit}, so the gain goal fits`] : [])],
  }[goal];
  const no = [
    ...open,
    ...rest,
    ...(e.same ? ["both arms ran the same setup (A/A)"] : []),
    ...(warned ? [`the report has ${many(warned, "warning")}`] : []),
    ...(e.swaps ? [] : inDesign ? [`${inDesign} compared case${inDesign === 1 ? " is" : "s are"} in the design set`] : []),
    ...(e.swaps || o.design || waiver ? [] : ["no design set (--design) and no waiver (--no-design-waiver)"]),
    ...(o.final ? [] : ["this is not the planned final block"]),
  ];
  const note = waiver ? ` The design rule is waived: ${waiver}.` : "";
  const rho =
    goal === "trade-off" && d.value > EPS
      ? ` ρ = ${num((j.value * e.ids.length) / (d.value * d.mustFinds))} extra judge fp per extra must-find (C4).`
      : "";
  const state = ({ gain: "pass", cheaper: "equal-cheaper", target: "target", "trade-off": "trade-off" } as const)[goal];
  if (!no.length) return { state, why: `All ${state} conditions hold at the planned final block.${note}${rho}` };
  return { state: "inconclusive", why: `No ${state}: ${no.join("; ")}.${note}${rho}` };
}

const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const num = (x: number, n = 2) => x.toFixed(n);
const signed = (x: number, n = 3) => `${x >= 0 ? "+" : ""}${x.toFixed(n)}`;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const boot = (groups: number) => `bootstrap over ${many(groups, "PR group")}, seed ${BOOTSTRAP.seed}`;
// The z value of a two-sided normal interval at each level (docs/eval/grow-set.md 3.1: SE = half-width / z).
export const Z = { 0.9: 1.645, 0.95: 1.96 } as const;

// The z sum of a one-sided 5% test at 80% power, as bug-set.md section 1 counts it.
const POWER_Z = 2.49;

// test-pass.md section 5: the counts of the test pass and each rule that they decide. A rule with a gap in its numbers is not decided.
function testPassText(e: Estimates, t: TestPass): string[] {
  const { first, stop, passed } = TEST_PASS_RULE;
  const u = e.cost.addOn?.usd;
  const added = u && u.pass2 !== null && u.check !== null && u.control ? { usd: u.pass2 + u.check, control: u.control } : null;
  const share = added ? added.usd / added.control : 0;
  const usd = (x: number) => `${x < 0 ? "-" : ""}$${num(Math.abs(x))}`;
  const gaps = [
    ...(t.grounded ? [] : ["an arm has no eval:label labels"]),
    ...(t.unlabeled ? [`${many(t.unlabeled, "finding")} of the test pass without a judge label`] : []),
    ...(added ? [] : ["the added cost is not computable"]),
    ...(e.dropped ? [`${many(e.dropped, "paired case")} with a failed or usage-limit run left out`] : []),
  ];
  const rule = (ok: string, bad: [boolean, string][]) => {
    const why = bad.flatMap(([on, text]) => (on ? [text] : []));
    if (gaps.length) return `not decided: ${gaps.join("; ")}.${why.length ? ` So far: ${why.join("; ")}.` : ""}`;
    return why.length ? `stop: ${why.join("; ")}.` : ok;
  };
  return [
    `Test pass (test-pass.md section 5): it ran in ${t.ran} of ${many(t.runs, "variant run")}, and ${t.failed} failed.`,
    `Test bugs: ${t.bugs}. The control shows ${t.found} and misses ${t.bugs - t.found}. New from the test pass: ${t.fresh} in ${many(t.groups, "PR group")}.`,
    `Wrong findings of the test pass: ${t.wrong} in test files, ${t.other} in other files.`,
    ...(added && u
      ? [
          `Added cost per change: ${usd(added.usd)} (test pass ${usd(u.pass2 ?? 0)}, check ${usd(u.check ?? 0)}), ${pct(share)} of the control (${usd(added.control)}).`,
        ]
      : []),
    `First look: ${rule("go on.", [
      [t.fresh < first.fresh, `fewer than ${first.fresh} new test bugs`],
      [t.wrong > first.wrong, `more than ${first.wrong} wrong finding in test files`],
      [added !== null && added.usd > first.added + EPS, `the added cost is above ${usd(first.added)} per change`],
    ])}`,
    `Fair test, stop rules: ${rule("none holds.", [
      [t.found > stop.room * t.bugs + EPS, `the control shows more than ${stop.room * 100}% of the test bugs`],
      [t.fresh === 0, "no new test bug"],
      [t.wrong >= stop.wrong, `${stop.wrong} or more wrong findings in test files`],
      [share > stop.cost + EPS, "the added cost is above half the control cost"],
    ])}`,
    `Fair test, limits beside the verdict pass: ${rule("all hold.", [
      [t.fresh < passed.fresh, `fewer than ${passed.fresh} new test bugs`],
      [t.groups < passed.groups, `new test bugs in fewer than ${passed.groups} PR groups`],
      [share > passed.cost + EPS, "the added cost is above one third of the control cost"],
    ])}`,
  ];
}

// The verdict text. Aggregates only: no case ID, no path, and no finding text. goal: the limits line. off: the cases off the slice of
// goal target. optional: VerdictOptions.
export function reportText(e: Estimates, v: { state: State; why: string }, goal: Goal = "gain", off?: Estimates, optional = false): string {
  const R = VERDICT_RULE;
  const { d, addOn, cost, j } = e;
  const arm = (x: Side) =>
    `${many(x.repeats, "repeat")}, ${many(x.runs, "run")}${x.perCase ? ` (${x.perCase[0]} to ${x.perCase[1]} per case)` : ""}`;
  const level = e.level ?? 0.9;
  const lv = `${level * 100}% interval`;
  const factor = (off ?? e).cost.ratio;
  const out = [
    `Verdict: ${v.state}. ${v.why}`,
    ...(optional
      ? [
          `Optional switch, no cost limit: d ${d ? `${pts(d.value)} pts` : "not computable"} at ${factor ? `${num(factor.value)} times the control cost` : "a cost that is not computable"}.`,
        ]
      : []),
    `Class ${e.cls}${e.derived && e.derived !== e.cls ? ` (it overrides the derived class ${e.derived})` : ""}. Control: ${arm(e.arms.control)}. Variant: ${arm(e.arms.variant)}. Paired: ${many(e.ids.length, "case")} in ${many(e.groups, "PR group")}.`,
    ...(e.dropped
      ? [`Left out: ${many(e.dropped, "paired case")} with a failed or usage-limit run on an arm. No estimate reads them.`]
      : []),
    ...e.warnings.map((w) => `Warning: ${w}`),
    ...(e.cli ? [`CLI versions: control ${e.cli.control.join(", ")}; variant ${e.cli.variant.join(", ")}.`] : []),
    ...(e.scope ? [e.scope] : []),
  ];
  const what = e.cls === "addon" ? "must-finds that a run shows and that no item outside pass 2 raised" : "variant - control hit rate";
  const delta = (x: Delta) =>
    `${pts(x.value)} pts, ${lv} ${pts(x.low)} to ${pts(x.high)} pts (${x.grounded ? "matcher" : "line match, not grounded"}, ${many(x.mustFinds, "counted must-find")}, ${boot(x.groups)}).`;
  out.push(d ? `d (${what}): ${delta(d)}` : "d: not computable. No counted must-find has runs on both arms.");
  if (e.cls === "addon" && e.whole !== undefined)
    out.push(`Whole-run d (variant - control hit rate; harm reads it): ${e.whole ? delta(e.whole) : "not computable."}`);
  if (d) {
    const se = (d.high - d.low) / 2 / Z[level];
    out.push(
      `Information: V = M × SE² = ${num(d.mustFinds * se * se, 3)} (M ${d.mustFinds}, SE ${num(se * 100)} pts from the ${lv}; docs/eval/grow-set.md 3.1).`,
      ...(se > EPS ? [`Provable gain at 80% power: ${POWER_Z} × SE = ${num(POWER_Z * se * 100, 1)} pts.`] : []),
    );
  }
  if (e.mined) {
    const { without, unknown } = e.mined;
    const left = without.map((x) => (x === null ? "no must-find" : `${pts(x)} pts`));
    out.push(
      `Mined bugs: d ${pts(e.mined.d)} pts (${many(e.mined.mustFinds, "counted must-find")}). d without each one of ${many(without.length, "mined repository", "mined repositories")}: ${left.join(", ") || "none"}.${unknown ? ` ${many(unknown, "mined case")} without a repository in the ID.` : ""}`,
    );
  }
  const ci = (x: Interval) => `${num(x.value)}, ${lv} ${num(x.low)} to ${num(x.high)}`;
  const skipped = cost.skipped ? `, ${many(cost.skipped, "case")} without a cost left out` : "";
  if (cost.addOn) {
    const a = cost.addOn;
    out.push(
      `c, estimator ${a.estimator === "whole" ? "whole run (no pass-2 cost recorded), variant over control run cost" : "add-on (control + pass-2 find + check-phase delta, over control)"}: ${cost.ratio ? `${ci(cost.ratio)} (geometric mean over ${many(cost.cases, "case")}${skipped})` : "not computable"}.`,
      `Pass-2 find cost: ${a.pass2 === null ? `not computable (${a.missing} of ${many(a.runs, "variant run")} record no whatElse or secondLook cost)` : `${pct(a.pass2)} of the control cost`}. Check-phase delta: ${a.check === null ? "not computable (a run has no check phase usage)" : `${pct(a.check)} of the control cost`}.`,
      ...(a.estimator === "add-on"
        ? [
            `Whole-run cost ratio (information): ${a.whole ? `${ci(a.whole)} (geometric mean over ${many(cost.cases, "case")}${skipped})` : "not computable"}.`,
          ]
        : []),
    );
  } else
    out.push(
      `c (variant over control run cost): ${cost.ratio ? `${ci(cost.ratio)} (geometric mean over ${many(cost.cases, "case")}${skipped})` : "not computable"}.`,
    );
  const jLimit = e.cls === "replay" ? R.judgeFp.replay : R.judgeFp.full;
  out.push(
    j
      ? `j (judge fp per run, variant - control): ${signed(j.value)}, ${lv} ${signed(j.low)} to ${signed(j.high)}; control ${num(j.a, 3)}, variant ${num(j.b, 3)}; limit +${jLimit}${j.unlabeled[0] || j.unlabeled[1] ? `; unlabelled shown items: control ${j.unlabeled[0]}, variant ${j.unlabeled[1]}` : ""}.`
      : "j: not computable. An arm has no eval:label labels.",
  );
  if (addOn) {
    const of = `of ${addOn.perRepeat}`;
    out.push(
      `Information: add-on must-finds per repeat: ${addOn.credited.join(", ")}. By the shown-only rule (shown, and shown by no item outside pass 2): ${addOn.shownOnly.join(", ")}.`,
      `Information: shown must-finds per repeat: variant ${num(addOn.shown.variant)}, control ${num(addOn.shown.control)} ${of}.`,
      `Information: must-finds shown by an item outside pass 2, per repeat: variant ${num(addOn.pass1)}, control ${num(addOn.shown.control)} ${of}.`,
      `Information: must-finds raised outside pass 2 and shown by no item, per repeat: variant ${num(addOn.loss.variant)}; control (all items) ${num(addOn.loss.control)}.`,
      `Information: variant runs with an item of pass 2: ${addOn.pass2.runs} of ${addOn.pass2.of}.`,
    );
  }
  if (e.testPass) out.push(...testPassText(e, e.testPass));
  if (off) {
    const x = off.d;
    const c = off.cost.ratio;
    out.push(
      `Off the slice: ${many(off.ids.length, "paired case")} in ${many(off.groups, "PR group")}. d ${x ? `${pts(x.value)} pts, ${lv} ${pts(x.low)} to ${pts(x.high)} pts (${many(x.mustFinds, "counted must-find")})` : "not computable"}; c ${c ? ci(c) : "not computable"}; j ${off.j ? `${signed(off.j.value)}, ${lv} ${signed(off.j.low)} to ${signed(off.j.high)}` : "not computable"}.`,
      ...off.warnings.map((w) => `Warning off the slice: ${w}`),
    );
  }
  const g = `+${R.gain * 100} pts`;
  const cl = optional ? "no limit on c (optional switch)" : `c at most ${R.cost}`;
  out.push(
    {
      gain: `Limits (measurement.md B3): d at least ${g} with a lower bound above 0, ${cl}, j at most +${jLimit}.`,
      cheaper: `Limits (goal cheaper, C1): the lower bound of d above -${R.margin * 100} pts, the upper bound of c below 1.00, j at most +${jLimit} with a lower bound at most 0.`,
      target: `Limits (goal target, C3): on the slice, d at least ${g} with a lower bound above 0; off the slice, the lower bound of d above -${R.margin * 100} pts, ${cl}, j at most +${jLimit}.`,
      "trade-off": `Limits (goal trade-off, C4): d at least ${g} with a lower bound above 0, ${cl}, j above +${jLimit}.`,
    }[goal],
  );
  return out.join("\n");
}

// C3: the case IDs of a slice, by the case fields of score.ts slices. A slice by size refuses cases without the large field.
export function sliceIds(cases: readonly EvalResult["cases"][number][], slice: Slice): Set<string> {
  if ((slice === "large" || slice === "small") && cases.every((c) => c.large === undefined))
    throw new Error(`Refused: the cases have no large field, so the slice ${slice} is empty. Build the local set again.`);
  const task = (c: EvalResult["cases"][number]) => c.hasTask === true || c.task !== undefined;
  const on = {
    large: (c: EvalResult["cases"][number]) => c.large === true,
    small: (c: EvalResult["cases"][number]) => c.large === false,
    task,
    "no-task": (c: EvalResult["cases"][number]) => !task(c),
    clean: (c: EvalResult["cases"][number]) => c.clean === true,
  }[slice];
  return new Set(cases.filter(on).map((c) => c.id));
}

export type JudgeOptions = VerdictOptions & { level?: Level; slice?: Slice; swaps?: readonly Swap[] };
// The estimates and the verdict of one arm against its control, for verdict.ts, the wave, and record. Goal target estimates the cases
// on its slice and off it apart (C3). swaps: the declared swaps of a swap arm (C2).
export function judge(control: Arm, variant: Arm, cls: Class, o: JudgeOptions): { e: Estimates; off?: Estimates; v: Verdict } {
  if (((o.goal ?? "gain") === "target") !== (o.slice !== undefined))
    throw new Error("Refused: goal target needs a slice (--slice), and only goal target takes one (C3).");
  const cut = (x: Arm, ids: ReadonlySet<string>) => ({ ...x, r: onlyCases(x.r, ids) });
  const est = (ids?: ReadonlySet<string>) =>
    estimate(ids ? cut(control, ids) : control, ids ? cut(variant, ids) : variant, cls, o.level, o.swaps);
  if (o.slice === undefined) {
    const e = est();
    return { e, v: verdictOf(e, o) };
  }
  const on = sliceIds(control.r.cases, o.slice);
  const e = est(on);
  const off = est(new Set(control.r.cases.flatMap((c) => (on.has(c.id) ? [] : [c.id]))));
  return { e, off, v: verdictOf(e, { ...o, off }) };
}

export type StoredOptions = {
  control: string;
  variant: string;
  cls?: Class;
  casesFrom?: string;
  design?: string;
  waiver?: string;
  final: boolean;
  goal?: Goal;
  slice?: Slice;
  optional?: boolean;
};
// The estimates and the verdict of stored result files: each file is cut to the --cases-from cases before the repeats pool. A file
// "path#k" keeps repeat k (union.ts armOf). variants: the variants that the variant profile has and the control profile lacks. design:
// the IDs of the compared cases in a PR group of the --design file (measurement.md B8). eval:measure record calls it too.
export async function storedVerdict(o: StoredOptions) {
  // label.ts imports compare.ts, so it loads here. union.ts imports label.ts.
  const { loadGrounding, scoped } = await import("./label");
  const { armOf } = await import("./union");
  const only = o.casesFrom === undefined ? undefined : new Set(readResult(o.casesFrom).cases.map((c) => c.id));
  const arm = (list: string) =>
    pool(
      list.split(",").map((spec) => {
        const path = spec.replace(/#\d+$/, "");
        const r = scoped(readResult(path));
        const k = path === spec ? null : armOf(path, spec, r).repeat;
        const one = k === null ? r : { ...r, runs: r.runs.filter((x) => x.repeat === k) };
        return { r: only ? onlyCases(one, only) : one, g: loadGrounding(r) };
      }),
    );
  const [control, variant] = [arm(o.control), arm(o.variant)];
  const derived = storedClass(control.r, variant.r);
  const design = o.design === undefined ? undefined : designIds(readResult(o.design).cases, [...control.r.cases, ...variant.r.cases]);
  const variants = variantsOf(variant.r).filter((v) => !variantsOf(control.r).includes(v));
  const j = judge(control, variant, chosenClass(o.cls, derived), {
    final: o.final,
    design,
    waiver: o.waiver,
    goal: o.goal,
    slice: o.slice,
    optional: o.optional,
    stored: true,
  });
  return { e: { ...j.e, derived } as Estimates, off: j.off, v: j.v, design, variants };
}

// measurement.md B8: the IDs of the cases that share a PR group with a case of the design set. A design case without the group field
// still names its own case by ID. A PR group with a case of split dev (mined.ts) counts as a group of the design set.
export function designIds(
  design: readonly { id: string; group?: string }[],
  cases: readonly { id: string; group?: string; split?: "dev" }[],
) {
  const dev = new Set([...design, ...cases.filter((c) => c.split === "dev")].flatMap((c) => [c.id, groupOf(c)]));
  return new Set(cases.filter((c) => dev.has(c.id) || dev.has(groupOf(c))).map((c) => c.id));
}

// The refusal of a --no-design-waiver option, or null. design: the --design option. With a design set, no rule is left to waive.
export const waiverRefusal = (waiver: string | undefined, design: string | undefined) =>
  waiver !== undefined && (!waiver.trim() || design !== undefined) ? "--no-design-waiver needs a reason and no --design." : null;

// The CLI. eval:measure verdict calls it too. Returns the exit code.
export async function main(argv: string[]): Promise<number> {
  try {
    const { values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        control: { type: "string" },
        variant: { type: "string" },
        class: { type: "string" },
        "cases-from": { type: "string" },
        design: { type: "string" },
        "no-design-waiver": { type: "string" },
        goal: { type: "string" },
        slice: { type: "string" },
        optional: { type: "boolean", default: false },
        final: { type: "boolean" },
      },
    });
    const asked = values.class as Class | undefined;
    const waiver = values["no-design-waiver"];
    const goal = values.goal as Goal | undefined;
    const slice = values.slice as Slice | undefined;
    if (
      !values.control ||
      !values.variant ||
      (asked !== undefined && !CLASSES.includes(asked)) ||
      (goal !== undefined && !GOALS.includes(goal)) ||
      (slice !== undefined && !SLICES.includes(slice))
    )
      throw new Error(USAGE);
    const refused = waiverRefusal(waiver, values.design);
    if (refused) throw new Error(`${refused}\n${USAGE}`);
    const { e, off, v } = await storedVerdict({
      control: values.control,
      variant: values.variant,
      cls: asked,
      casesFrom: values["cases-from"],
      design: values.design,
      waiver,
      final: values.final === true,
      goal,
      slice,
      optional: values.optional,
    });
    console.log(reportText(e, v, goal, off, values.optional));
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
