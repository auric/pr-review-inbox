// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B1 and B3: the verdict of a variant against its control, from stored result files. No run, no write.
// Usage: see USAGE. Exit codes: 0 done, 2 a usage error, an unreadable file, or a refusal. The report holds aggregates only: no case
// ID, no path, and no finding text.
import { parseArgs } from "node:util";
import type { Variant } from "../../src/shared/dto";
import { CLASSES, type Class, type State } from "../../src/shared/verdicts";
import { baseRevision, onlyCases, readResult, refusal } from "./compare";
import { VERIFY_ONLY } from "./run";
import {
  BOOTSTRAP,
  type CaseRun,
  type EvalItem,
  type EvalResult,
  type Grounding,
  groupBootstrap,
  judgeFpDeltas,
  mustFind,
  NOISE_RULE,
  noiseRule,
  pairedDelta,
  prTextOther,
  type ScoredBug,
  scopeText,
  tallies,
} from "./score";

export const USAGE = `Usage: bun scripts/eval/verdict.ts --control <a.json>[,<a2.json>] --variant <b.json>[,<b2.json>] [--class arms|addon|replay|rescore] [--cases-from <c.json>] [--design <subset.json>] [--final]
--control, --variant: the result files of each arm. The repeats of several files pool, paired by case ID.
--class: the estimator. Default: the class of the variants that the variant profile has and the control profile lacks. arms is allowed on any variant. Another class must be the derived one.
--cases-from: keep only the cases of this result file on both arms.
--design: the result file of the design set. A compared case in it refuses a pass.
--final: this is the planned final block. Without it, no pass.`;

export { CLASSES, type Class, STATES, type State } from "../../src/shared/verdicts";

// measurement.md B1: the variants whose extra pass marks its items with pass 2. The removed variant "second-look" stays in the list, so
// a stored result with it keeps its class.
export const ADD_ON: readonly string[] = [...(["what-else", "twice-small", "twice"] satisfies Variant[]), "second-look"];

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

// measurement.md B3, decided by the user on 2026-12-01. gain: d in recall share (0.04 is 4 points). cost: c. judgeFp: j, the limits of
// the noise rule.
export const VERDICT_RULE = {
  gain: 0.04,
  cost: 1.4,
  judgeFp: { replay: NOISE_RULE.replay.judgeFp, full: NOISE_RULE.full.judgeFp },
} as const;
// The float error of a mean, so a value exactly at a limit counts as at the limit (as noiseRule does).
export const EPS = 1e-9;

// One result of an arm with its eval:label labels.
export type Arm = { r: EvalResult; g?: Grounding };
// value: the estimate. low, high: the 90% interval of the PR-group bootstrap (BOOTSTRAP).
export type Interval = { value: number; low: number; high: number };

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const groupOf = (c: { id: string; group?: string }) => c.group ?? c.id;
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);

// Why two result files cannot pool as one arm, or null.
function poolRefusal(a: EvalResult, b: EvalResult): string | null {
  if (a.profile.revision !== b.profile.revision || a.promptVersion !== b.promptVersion) return "A and B ran different profiles.";
  if ((a.requested?.model ?? null) !== (b.requested?.model ?? null) || (a.requested?.effort ?? null) !== (b.requested?.effort ?? null))
    return "A and B ran different --model or --effort values.";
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
// the variant runs of their case that credit them. Both arms hold the same cases (estimate).
export function addOnDelta(control: Arm, variant: Arm): AddOn | null {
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
  tv.runs.forEach((x, n) => {
    const shown = tv.hits(x).shown;
    const outside = t1.hits(t1.runs[n] as (typeof t1.runs)[number]);
    const credited = count(x.c.id, shown, outside.raised);
    const mine = credits.get(x.c.id) ?? new Map<string, number>();
    credits.set(x.c.id, mine);
    for (const k of credited) mine.set(k, (mine.get(k) ?? 0) + 1);
    add(sums.credited, x.repeat, credited.length);
    add(sums.shownOnly, x.repeat, count(x.c.id, shown, outside.shown).length);
    shownV += count(x.c.id, shown).length;
    pass1 += count(x.c.id, outside.shown).length;
    lossV += count(x.c.id, outside.raised, shown).length;
  });
  let [shownC, lossC] = [0, 0];
  for (const z of tc.runs) {
    const h = tc.hits(z);
    shownC += count(z.c.id, h.shown).length;
    lossC += count(z.c.id, h.raised, h.shown).length;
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
  const repeats = (rs: { repeat: number }[]) => new Set(rs.map((x) => x.repeat)).size;
  const [rv, rc] = [repeats(tv.runs), repeats(tc.runs)];
  const order = [...sums.credited.keys()].sort((p, q) => p - q);
  return {
    value: mean(all),
    ...groupBootstrap(groups),
    mustFinds: all.length,
    groups: groups.length,
    grounded,
    credited: order.map((k) => sums.credited.get(k) ?? 0),
    shownOnly: order.map((k) => sums.shownOnly.get(k) ?? 0),
    shown: { variant: shownV / rv, control: shownC / rc },
    pass1: pass1 / rv,
    loss: { variant: lossV / rv, control: lossC / rc },
    perRepeat: [...keys.values()].reduce((s, x) => s + x.size, 0),
    pass2: { runs: variant.r.runs.filter((x) => x.items.some((i) => i.pass === 2)).length, of: variant.r.runs.length },
  };
}

const runCost = (x: CaseRun) => x.usage?.costUsd ?? null;
// null: a run without phases (prompt version 1), or a check phase without usage. A run without a check phase spent nothing on it.
const checkCost = (x: CaseRun) => {
  const check = (x.phases ?? []).filter((p) => p.name === "check");
  return !x.phases || check.some((p) => !p.usage) ? null : check.reduce((s, p) => s + (p.usage?.costUsd ?? 0), 0);
};
// The cost of the add-on find of a run (dto.ts RunSummary). A what-else turn that was not sent cost nothing, and a twice-small run whose
// arm 2 did not start has no add-on. null: the run records no add-on cost, as in files made before 2026-12-01 and in "twice".
const pass2Cost = (x: CaseRun) => {
  if (x.whatElse) return x.whatElse.costUsd ?? (x.whatElse.failed === "not sent" ? 0 : null);
  if (x.secondLook) return x.secondLook.costUsd ?? null;
  if (x.twiceSmall && !x.twiceSmall.ran) return 0;
  return null;
};
// The mean over the runs of a case that have a value. null: no run has one.
const caseMean = (runs: CaseRun[], f: (x: CaseRun) => number | null) => {
  const v = runs.map(f).filter((x): x is number => x !== null);
  return v.length ? mean(v) : null;
};

// The geometric mean of positive ratios, with the bootstrap interval of the mean of their logs. null: no ratio.
function geoMean(xs: { group: string; ratio: number }[]): Interval | null {
  if (!xs.length) return null;
  const byGroup = new Map<string, number[]>();
  for (const x of xs) push(byGroup, x.group, Math.log(x.ratio));
  const { low, high } = groupBootstrap([...byGroup.values()]);
  return { value: Math.exp(mean(xs.map((x) => Math.log(x.ratio)))), low: Math.exp(low), high: Math.exp(high) };
}

// ratio: c of the verdict, null when it cannot be computed. cases: the paired cases with a cost on both arms. skipped: the others.
// addOn: pass2 and check are the means over the cases of the pass-2 find cost and of the paired check-phase delta, each over the control
// cost of the case; null when not computable. missing: the variant runs without a pass-2 cost. whole: the whole-run ratio. estimator:
// "whole" when a variant run records no pass-2 cost, so c is the whole-run ratio (measurement.md B1, decided 2026-12-02).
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
  };
};

// measurement.md B1 and question 3 (user decision 2026-12-01): the geometric mean of the per-case paired ratios of the mean run cost,
// variant over control. addOn: each case ratio is (control + pass-2 find + check-phase delta) over control instead.
export function costRatio(control: EvalResult, variant: EvalResult, addOn = false): Cost {
  const per = control.cases.flatMap((c) => {
    const ra = control.runs.filter((x) => x.case === c.id);
    const rb = variant.runs.filter((x) => x.case === c.id);
    if (!ra.length || !rb.length) return [];
    const [ca, cb] = [caseMean(ra, runCost), caseMean(rb, runCost)];
    const [ka, kb] = [caseMean(ra, checkCost), caseMean(rb, checkCost)];
    const p2 = rb.some((x) => pass2Cost(x) === null) ? null : caseMean(rb, pass2Cost);
    return [{ group: groupOf(c), ca, cb, p2, check: ka === null || kb === null ? null : kb - ka, runs: rb }];
  });
  const costed = per.flatMap((x) => (x.ca !== null && x.ca > 0 && x.cb !== null && x.cb > 0 ? [{ ...x, ca: x.ca, cb: x.cb }] : []));
  const whole = geoMean(costed.map((x) => ({ group: x.group, ratio: x.cb / x.ca })));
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
  const estimator = pass2 === null ? "whole" : "add-on";
  const ratio =
    pass2 === null
      ? whole
      : check === null
        ? null
        : geoMean(costed.map((x) => ({ group: x.group, ratio: (x.ca + (x.p2 as number) + (x.check as number)) / x.ca })));
  return { ratio, ...out, addOn: { pass2, missing, runs: runs.length, check, whole, estimator } };
}

// j: the paired judge fp delta per run, variant - control (score.ts judgeFpDeltas). a, b: the judge fp per run of each arm. unlabeled:
// the unmatched shown items without a judge label on each arm.
export type JudgeFp = Interval & { a: number; b: number; unlabeled: [number, number] };

function judgeFp(control: Arm, variant: Arm): JudgeFp | null {
  const rule = noiseRule(control.r, variant.r, control.g, variant.g);
  const ds = judgeFpDeltas(control.r, variant.r, control.g, variant.g);
  if (!rule || !ds?.length) return null;
  const byGroup = new Map<string, number[]>();
  for (const x of ds) push(byGroup, x.group, x.delta);
  return {
    value: mean(ds.map((x) => x.delta)),
    ...groupBootstrap([...byGroup.values()]),
    a: rule.judgeFp.a,
    b: rule.judgeFp.b,
    unlabeled: rule.unlabeled,
  };
}

// ids: the paired case IDs, for the design set only and never printed. arms: the repeats and runs of each arm after the pairing.
// warnings: the arms differ in more than their variants. derived: the class of the variants, when --class arms overrides it.
export type Estimates = {
  cls: Class;
  derived?: Class;
  ids: string[];
  groups: number;
  arms: { control: { repeats: number; runs: number }; variant: { repeats: number; runs: number } };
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
};

// The out-of-scope value of the origin rule. It is no module ID and not VOID_TRUTH, and it stays on the copies that d reads.
const ORIGIN = "origin";
// measurement.md B9 (user decision 2026-12-10): a must-find that a review run with a compared variant found gives that variant no fair
// verdict. tested: the variants that only one arm runs. Such a must-find leaves d, and it stays gold. A must-find without origin (a
// case built before the field) and a comment of a reviewer count.
const biased = (b: ScoredBug, tested: readonly string[]) => Array.isArray(b.origin) && b.origin.some((v) => tested.includes(v));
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

// measurement.md B2: both arms keep only the cases that have runs on both, so every estimator and every row pairs the same cases.
export function estimate(control: Arm, variant: Arm, cls: Class): Estimates {
  const refused = refusal(control.r, variant.r, true);
  if (refused) throw new Error(`Refused: ${refused}`);
  const has = (r: EvalResult, id: string) => r.cases.some((c) => c.id === id) && r.runs.some((x) => x.case === id);
  const ids = control.r.cases.map((c) => c.id).filter((id) => has(control.r, id) && has(variant.r, id));
  const keep = new Set(ids);
  const a = { ...control, r: onlyCases(control.r, keep) };
  const b = { ...variant, r: onlyCases(variant.r, keep) };
  const [va, vb] = [variantsOf(a.r), variantsOf(b.r)];
  const tested = [...vb.filter((v) => !va.includes(v)), ...va.filter((v) => !vb.includes(v))];
  // Both arms get the mark, so the pair stays paired. The other rows read a and b.
  const [fa, fb] = [fair(a, tested), fair(b, tested)];
  const addOn = cls === "addon" ? addOnDelta(fa, fb) : null;
  const pd = cls === "addon" ? null : pairedDelta(fa.r, fb.r, fa.g, fb.g);
  const d =
    addOn ?? (pd && { value: pd.delta, low: pd.low, high: pd.high, mustFinds: pd.mustFinds, groups: pd.groups, grounded: pd.grounded });
  const side = (r: EvalResult) => ({ repeats: new Set(r.runs.map((x) => x.repeat)).size, runs: r.runs.length });
  const warnings: string[] = [];
  if (baseRevision(a.r, b.r) !== a.r.profile.revision) warnings.push("The arms differ in more than their variants (profile revision).");
  const [qa, qb] = [a.r.requested, b.r.requested];
  if (qa && qb && (qa.model !== qb.model || qa.effort !== qb.effort)) warnings.push("The arms ran different --model or --effort values.");
  const cli = { control: cliVersions(a.r), variant: cliVersions(b.r) };
  if (new Set([...cli.control, ...cli.variant]).size > 1) warnings.push("The compared runs ran more than one CLI version.");
  // The must-finds of the variant arm before the origin rule.
  const counted = b.r.cases.flatMap((c) => mustFind(c, b.r.volume));
  const notes = [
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
    d,
    addOn,
    cost: costRatio(a.r, b.r, cls === "addon"),
    j: judgeFp(a, b),
    warnings,
    ...(scope && { scope }),
    cli,
  };
}

// measurement.md B3: the first state of the table that holds. A pass needs the planned final block and no compared case in the design
// set (user decision 2026-12-01); else the result is inconclusive.
export function verdictOf(e: Estimates, o: { final: boolean; design?: ReadonlySet<string> }): { state: State; why: string } {
  const R = VERDICT_RULE;
  const jLimit = e.cls === "replay" ? R.judgeFp.replay : R.judgeFp.full;
  const { d, j } = e;
  const c = e.cost.ratio;
  if (c && c.low > R.cost + EPS) return { state: "fail-cost", why: `The lower bound of c is above ${R.cost}.` };
  if (!d) return { state: "not-measured", why: "No counted must-find has runs on both arms." };
  // Without a pass-2 item, the add-on estimator counts 0 for each must-find, which would read as no-gain.
  if (e.addOn?.pass2.runs === 0)
    return {
      state: "not-measured",
      why: "No variant run has an item of pass 2. The add-on did not run or found nothing, or the file predates the pass mark.",
    };
  if (!d.grounded || !j) return { state: "not-measured", why: "An arm has no eval:label labels. Run eval:label on it." };
  if (j.low > jLimit + EPS) return { state: "fail-fp", why: `The lower bound of j is above +${jLimit}.` };
  if (d.high < -EPS) return { state: "harm", why: "The upper bound of d is below 0." };
  // A zero-width range shows no spread, not a small gain, so it never gives no-gain (user decision 2026-12-04).
  const flat = d.high - d.low <= EPS;
  if (!flat && d.high < R.gain - EPS) return { state: "no-gain", why: `The upper bound of d is below +${R.gain * 100} points.` };
  const inDesign = o.design ? e.ids.filter((id) => o.design?.has(id)).length : 0;
  const no = [
    ...(flat && d.high < R.gain - EPS ? ["the range of d has no spread, so it cannot show no-gain"] : []),
    ...(d.value < R.gain - EPS ? [`d is below +${R.gain * 100} points`] : []),
    ...(d.low <= EPS ? ["the lower bound of d is not above 0"] : []),
    ...(c === null ? ["c is not computable"] : c.value > R.cost + EPS ? [`c is above ${R.cost}`] : []),
    ...(j.value > jLimit + EPS ? [`j is above +${jLimit}`] : []),
    ...(inDesign ? [`${inDesign} compared case${inDesign === 1 ? " is" : "s are"} in the design set`] : []),
    ...(o.final ? [] : ["this is not the planned final block"]),
  ];
  if (!no.length) return { state: "pass", why: "All pass conditions hold at the planned final block." };
  return { state: "inconclusive", why: `No pass: ${no.join("; ")}.` };
}

const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const num = (x: number, n = 2) => x.toFixed(n);
const signed = (x: number, n = 3) => `${x >= 0 ? "+" : ""}${x.toFixed(n)}`;
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const boot = (groups: number) => `bootstrap over ${many(groups, "PR group")}, seed ${BOOTSTRAP.seed}`;
// The z value of a two-sided 90% normal interval (docs/eval/grow-set.md 3.1: SE = half-width / 1.645).
const Z90 = 1.645;

// The verdict text. Aggregates only: no case ID, no path, and no finding text.
export function reportText(e: Estimates, v: { state: State; why: string }): string {
  const R = VERDICT_RULE;
  const { d, addOn, cost, j } = e;
  const arm = (x: { repeats: number; runs: number }) => `${many(x.repeats, "repeat")}, ${many(x.runs, "run")}`;
  const out = [
    `Verdict: ${v.state}. ${v.why}`,
    `Class ${e.cls}${e.derived && e.derived !== e.cls ? ` (it overrides the derived class ${e.derived})` : ""}. Control: ${arm(e.arms.control)}. Variant: ${arm(e.arms.variant)}. Paired: ${many(e.ids.length, "case")} in ${many(e.groups, "PR group")}.`,
    ...e.warnings.map((w) => `Warning: ${w}`),
    ...(e.cli ? [`CLI versions: control ${e.cli.control.join(", ")}; variant ${e.cli.variant.join(", ")}.`] : []),
    ...(e.scope ? [e.scope] : []),
  ];
  const what = e.cls === "addon" ? "must-finds that a run shows and that no item outside pass 2 raised" : "variant - control hit rate";
  out.push(
    d
      ? `d (${what}): ${pts(d.value)} pts, 90% interval ${pts(d.low)} to ${pts(d.high)} pts (${d.grounded ? "matcher" : "line match, not grounded"}, ${many(d.mustFinds, "counted must-find")}, ${boot(d.groups)}).`
      : "d: not computable. No counted must-find has runs on both arms.",
  );
  if (d) {
    const se = (d.high - d.low) / 2 / Z90;
    out.push(
      `Information: V = M × SE² = ${num(d.mustFinds * se * se, 3)} (M ${d.mustFinds}, SE ${num(se * 100)} pts from the 90% interval; docs/eval/grow-set.md 3.1).`,
    );
  }
  const ci = (x: Interval) => `${num(x.value)}, 90% interval ${num(x.low)} to ${num(x.high)}`;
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
      ? `j (judge fp per run, variant - control): ${signed(j.value)}, 90% interval ${signed(j.low)} to ${signed(j.high)}; control ${num(j.a, 3)}, variant ${num(j.b, 3)}; limit +${jLimit}${j.unlabeled[0] || j.unlabeled[1] ? `; unlabelled shown items: control ${j.unlabeled[0]}, variant ${j.unlabeled[1]}` : ""}.`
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
  out.push(
    `Limits (measurement.md B3): d at least +${R.gain * 100} pts with a lower bound above 0, c at most ${R.cost}, j at most +${jLimit}.`,
  );
  return out.join("\n");
}

export type StoredOptions = { control: string; variant: string; cls?: Class; casesFrom?: string; design?: string; final: boolean };
// The estimates and the verdict of stored result files: each file is cut to the --cases-from cases before the repeats pool. variants: the
// variants that the variant profile has and the control profile lacks. eval:measure record calls it too.
export async function storedVerdict(o: StoredOptions) {
  // label.ts imports compare.ts, so it loads here.
  const { loadGrounding, scoped } = await import("./label");
  const idsOf = (p: string | undefined) => (p === undefined ? undefined : new Set(readResult(p).cases.map((c) => c.id)));
  const only = idsOf(o.casesFrom);
  const arm = (list: string) =>
    pool(
      list.split(",").map((p) => {
        const r = scoped(readResult(p));
        return { r: only ? onlyCases(r, only) : r, g: loadGrounding(r) };
      }),
    );
  const [control, variant] = [arm(o.control), arm(o.variant)];
  const derived = storedClass(control.r, variant.r);
  const e: Estimates = { ...estimate(control, variant, chosenClass(o.cls, derived)), derived };
  const design = idsOf(o.design);
  const variants = variantsOf(variant.r).filter((v) => !variantsOf(control.r).includes(v));
  return { e, v: verdictOf(e, { final: o.final, design }), design, variants };
}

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
        final: { type: "boolean" },
      },
    });
    const asked = values.class as Class | undefined;
    if (!values.control || !values.variant || (asked !== undefined && !CLASSES.includes(asked))) throw new Error(USAGE);
    const { e, v } = await storedVerdict({
      control: values.control,
      variant: values.variant,
      cls: asked,
      casesFrom: values["cases-from"],
      design: values.design,
      final: values.final === true,
    });
    console.log(reportText(e, v));
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
