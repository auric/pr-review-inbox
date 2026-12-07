// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The F1 script of docs/plans/review-v2/remeasure.md: the offline union of two review runs (arms), as Thorough review merges them.
// Aggregates only, no finding text. Exit codes: 0 done, 2 a usage error or an unreadable file.
import { copyPairs, severities } from "../../src/shared/review";
import { readResult, truth } from "./compare";
import { loadGrounding, scoped } from "./label";
import { type CaseRun, type EvalItem, type EvalResult, finished, type Grounding, noiseRule, score } from "./score";

export const USAGE = [
  "Usage: bun run eval:union -- <a.json> <b.json> [--against <c.json> <d.json>] [--cases id,id]",
  "Each file can end in #<repeat> to pick one repeat, for example r6.json#2. A file with more than one repeat needs it.",
  "The union of A and B: per case, a must-find counts when either arm shows it. Copies follow thorough-review.md D2.",
  "--against: the reference union of C and D, and the R1 verdict of remeasure.md M5 reading 2: the A+B union shows at most",
  "2 fewer must-finds than the C+D union, and B costs at most 0.75x D. --cases: only these case IDs.",
].join("\n");

// remeasure.md M5, reading 2 (twice-lite, R1).
export const R1 = { fewerMax: 2, costRatioMax: 0.75 } as const;

export type Arm = { name: string; file: string; r: EvalResult; repeat: number; g?: Grounding };

export type UnionArgs = { pair: [string, string]; against: [string, string] | null; cases: string[] | null };

export function parseArgs(argv: string[]): UnionArgs | null {
  const files: string[] = [];
  let against: [string, string] | null = null;
  let cases: string[] | null = null;
  for (let n = 0; n < argv.length; n++) {
    const a = argv[n] as string;
    if (a === "--against") {
      const [c, d] = [argv[n + 1], argv[n + 2]];
      if (!c || !d || c.startsWith("--") || d.startsWith("--") || against) return null;
      against = [c, d];
      n += 2;
    } else if (a === "--cases") {
      const v = argv[++n];
      if (!v || v.startsWith("--") || cases) return null;
      cases = v.split(",").filter(Boolean);
    } else if (a.startsWith("--")) return null;
    else files.push(a);
  }
  return files.length === 2 ? { pair: [files[0] as string, files[1] as string], against, cases } : null;
}

// "path#k" picks repeat k. Without #k, the file must hold one repeat.
export function armOf(name: string, spec: string, r: EvalResult): Omit<Arm, "g"> {
  const m = /^(.*)#(\d+)$/.exec(spec);
  const file = m ? (m[1] as string) : spec;
  const reps = [...new Set(r.runs.map((x) => x.repeat))].sort((x, y) => x - y);
  const repeat = m ? Number(m[2]) : reps.length === 1 ? (reps[0] as number) : null;
  if (repeat === null) throw new Error(`${file} holds ${reps.length} repeats (${reps.join(", ")}). Pick one with ${file}#<repeat>.`);
  if (!reps.includes(repeat)) throw new Error(`${file} has no repeat ${repeat}.`);
  return { name, file, r, repeat };
}

const runOf = (a: Arm, id: string) => a.r.runs.find((x) => x.case === id && x.repeat === a.repeat);

// The cases that every arm ran with the same truth. skipped: one line per other case, with the reason.
export function commonCases(arms: Arm[], only: string[] | null): { ids: string[]; skipped: string[] } {
  const ids = only ?? [...new Set(arms.flatMap((a) => a.r.cases.map((c) => c.id)))].sort();
  const truths = arms.map((a) => truth(a.r));
  const out: string[] = [];
  const skipped: string[] = [];
  for (const id of ids) {
    const missing = arms.filter((a) => !a.r.cases.some((c) => c.id === id) || !runOf(a, id)).map((a) => a.name);
    if (missing.length) skipped.push(`${id} (no run in ${missing.join(", ")})`);
    else if (truths.some((t) => t.get(id) !== truths[0]?.get(id))) skipped.push(`${id} (case truth differs)`);
    else out.push(id);
  }
  return { ids: out, skipped };
}

// thorough-review.md D2, survivor rule 3: checked, then unsure, then unchecked. judge.ts CHECK_ORDER is not exported.
const CHECK_ORDER = ["checked", "unsure", "unchecked"] as const;
// D2: only shown items take part. A demoted refuted finding has status new, but it takes no part (judge.ts mergeRuns).
const takesPart = (i: EvalItem) => i.status === "new" && i.group !== "hidden" && i.verdict !== "refuted";
const rank = (i: EvalItem) => [i.group === "main" ? 0 : 1, severities.indexOf(i.severity), CHECK_ORDER.indexOf(i.check ?? "unchecked")];
const better = (x: EvalItem, y: EvalItem) => {
  const a = rank(x);
  const b = rank(y);
  for (let n = 0; n < a.length; n++) if (a[n] !== b[n]) return (a[n] as number) < (b[n] as number);
  return true;
};
const spot = (i: EvalItem) => ({
  path: i.path,
  side: i.side,
  line: i.line,
  lineEnd: i.lineEnd,
  preexisting: i.group === "preexisting",
  polish: i.polish,
});

// One case: the items of A, then of B. The losing copy of each D2 pair becomes a hidden verifier duplicate. arm: the arm of each item.
export function unionRun(x: CaseRun, y: CaseRun) {
  const items = [...x.items, ...y.items];
  const arm = [...x.items.map(() => 0), ...y.items.map(() => 1)];
  const first = x.items.flatMap((i, n) => (takesPart(i) ? [n] : []));
  const second = y.items.flatMap((i, n) => (takesPart(i) ? [x.items.length + n] : []));
  const pairs = copyPairs(
    first.map((n) => spot(items[n] as EvalItem)),
    second.map((n) => spot(items[n] as EvalItem)),
  );
  for (const [i, j] of pairs) {
    const [p, q] = [first[i] as number, second[j] as number];
    const hide = better(items[p] as EvalItem, items[q] as EvalItem) ? q : p;
    items[hide] = { ...(items[hide] as EvalItem), group: "hidden", status: "discarded", verdict: "duplicate" };
  }
  const bad = [x, y].find((r) => !finished(r));
  const minutes = x.minutes === null || y.minutes === null ? null : Math.max(x.minutes, y.minutes);
  const usage =
    x.usage && y.usage
      ? {
          costUsd: x.usage.costUsd + y.usage.costUsd,
          turns: x.usage.turns + y.usage.turns,
          durationMs: x.usage.durationMs + y.usage.durationMs,
          tokens: {},
        }
      : null;
  const run: CaseRun = {
    ...x,
    repeat: 1,
    status: bad ? bad.status : [x, y].some((r) => r.status === "incomplete") ? "incomplete" : "completed",
    errorKind: bad?.errorKind ?? null,
    error: bad?.error ?? null,
    // D1: both finders start together, so the wall time is the longer arm.
    minutes,
    usage,
    items,
    dropped: [...x.dropped, ...y.dropped],
    questions: x.questions + y.questions,
  };
  return { run, arm, copies: pairs.length };
}

type Sum = {
  grounded: boolean;
  found: number;
  total: number;
  // The grounded recall by same-file matches only (score.ts groundedRecallSameFile). null: no labels.
  strict: number | null;
  noise: number | null;
  judgeFp: number | null;
  cost: number | null;
  costSecond: number | null;
  minutes: number | null;
  copies: number;
};

const costOf = (runs: (CaseRun | undefined)[]) =>
  runs.every((x) => x?.usage) ? runs.reduce((s, x) => s + (x?.usage?.costUsd ?? 0), 0) : null;

// The union of two arms over ids, scored with the labels of each arm. Without labels on both arms, the line match counts.
export function unionSum(a: Arm, b: Arm, ids: string[]): Sum {
  const owner = new Map<EvalItem, Grounding | undefined>();
  let copies = 0;
  const runs = ids.map((id) => {
    const u = unionRun(runOf(a, id) as CaseRun, runOf(b, id) as CaseRun);
    copies += u.copies;
    u.run.items.forEach((i, n) => {
      owner.set(i, u.arm[n] === 0 ? a.g : b.g);
    });
    return u.run;
  });
  const g: Grounding | undefined =
    a.g && b.g
      ? {
          matches: (c, i) => owner.get(i)?.matches(c, i),
          judge: (c, i) => owner.get(i)?.judge(c, i),
          // score.ts reads an absent cross as no cross-file match.
          cross: (c, i) => {
            const o = owner.get(i);
            return o?.cross ? o.cross(c, i) : [];
          },
        }
      : undefined;
  const r: EvalResult = { ...a.r, repeat: 1, cases: a.r.cases.filter((c) => ids.includes(c.id)), runs };
  const s = score(r, g);
  const bugs = s.recallBugs[0];
  const mins = runs.map((x) => x.minutes);
  return {
    grounded: s.grounded,
    found: bugs?.found ?? 0,
    total: bugs?.mustFinds ?? 0,
    strict: s.suite.groundedRecallSameFile?.mean ?? null,
    noise: s.suite.groundedNoise?.mean ?? null,
    // noiseRule gives the judge fp per case run of each side. Both sides are the union here.
    judgeFp: noiseRule(r, r, g, g)?.judgeFp.a ?? null,
    cost: costOf(runs),
    costSecond: costOf(ids.map((id) => runOf(b, id))),
    minutes: mins.every((x) => x !== null) && mins.length ? (mins as number[]).reduce((t, x) => t + x, 0) / mins.length : null,
    copies,
  };
}

const usd = (x: number | null) => (x === null ? "-" : `$${x.toFixed(2)}`);
const fix = (x: number | null, d = 2) => (x === null ? "-" : x.toFixed(d));
const sign = (x: number, d = 2) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

function table(rows: string[][]) {
  const w = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ?? [];
  return rows
    .map((r) =>
      r
        .map((c, i) => c.padEnd(w[i] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

// The R1 verdict lines. Both unions need labels and the same must-find total.
export function verdictText(p: Sum, q: Sum): string[] {
  const title = "R1 verdict (remeasure.md M5 reading 2)";
  if (!p.grounded || !q.grounded) return [`${title}: no verdict. Both unions need eval:label labels on all four arms.`];
  if (p.total !== q.total) return [`${title}: no verdict. The must-find totals differ: ${p.total} and ${q.total}.`];
  const fewer = q.found - p.found;
  const recallPass = fewer <= R1.fewerMax;
  const out = [
    `${title}:`,
    `- must-finds: A+B ${p.found}/${p.total}, C+D ${q.found}/${q.total}, ${fewer} fewer (limit ${R1.fewerMax}): ${recallPass ? "pass" : "fail"}`,
  ];
  if (p.costSecond === null || q.costSecond === null || q.costSecond === 0) {
    out.push("- cost: no verdict. B or D has a run without cost.", "- R1: no verdict");
    return out;
  }
  const ratio = p.costSecond / q.costSecond;
  // 1e-9 absorbs the float error, so a ratio exactly at the limit passes.
  const costPass = ratio <= R1.costRatioMax + 1e-9;
  out.push(
    `- cost: B ${usd(p.costSecond)}, D ${usd(q.costSecond)}, ratio ${ratio.toFixed(2)}x (limit ${R1.costRatioMax}x): ${costPass ? "pass" : "fail"}`,
    `- R1: ${recallPass && costPass ? "pass" : "fail"}`,
  );
  return out;
}

export function unionText(pair: [Arm, Arm], against: [Arm, Arm] | null, only: string[] | null): string {
  const arms = [...pair, ...(against ?? [])];
  const { ids, skipped } = commonCases(arms, only);
  const out = [
    "Union of two runs (remeasure.md F1): a must-find counts when either arm shows it. Copies follow thorough-review.md D2.",
    ...arms.map(
      (a) =>
        `${a.name}: ${a.file}, repeat ${a.repeat}, prompt version ${a.r.promptVersion}, profile revision ${a.r.profile.revision.slice(0, 8)}${a.g ? "" : ", no labels"}`,
    ),
    `Cases: ${ids.length}${against ? " in all four arms" : " in both arms"}.`,
  ];
  if (skipped.length) out.push(`Skipped cases: ${skipped.join(", ")}.`);
  // A failed, cancelled, or error run adds no findings and only part of its cost.
  const unfinished = arms.flatMap((a) => {
    const n = ids.filter((id) => !finished(runOf(a, id) as CaseRun)).length;
    return n ? [`${a.name} ${n}`] : [];
  });
  if (unfinished.length) out.push(`Runs that did not finish: ${unfinished.join(", ")}. Their findings and cost are partial.`);
  if (arms.some((a) => !a.g))
    out.push("Labels: an arm has none. Recall uses the line match and grounded rows show -. Run bun run eval:label.");
  if (!ids.length) return out.join("\n");
  const p = unionSum(pair[0], pair[1], ids);
  const q = against ? unionSum(against[0], against[1], ids) : null;
  const ratio = (x: number | null, y: number | null) => (x === null || y === null || y === 0 ? "-" : `${(x / y).toFixed(2)}x`);
  const pct = (s: Sum) => (s.total ? `${((s.found / s.total) * 100).toFixed(1)}%` : "-");
  const rows: [string, (s: Sum) => string, string][] = [
    [`must-finds shown${p.grounded ? "" : " (line match)"}`, (s) => `${s.found}/${s.total}`, q ? sign(p.found - q.found, 0) : ""],
    [
      p.grounded ? "grounded recall" : "recall (line match)",
      pct,
      q && p.total && q.total ? `${sign((p.found / p.total - q.found / q.total) * 100, 1)} pts` : "",
    ],
    [
      "grounded recall (same file)",
      (s) => (s.strict === null ? "-" : `${(s.strict * 100).toFixed(1)}%`),
      q && p.strict !== null && q.strict !== null ? `${sign((p.strict - q.strict) * 100, 1)} pts` : "",
    ],
    ["grounded noise per case", (s) => fix(s.noise), q && p.noise !== null && q.noise !== null ? sign(p.noise - q.noise) : ""],
    ["judge fp per case", (s) => fix(s.judgeFp), q && p.judgeFp !== null && q.judgeFp !== null ? sign(p.judgeFp - q.judgeFp) : ""],
    ["hidden copies (D2), all cases", (s) => String(s.copies), q ? sign(p.copies - q.copies, 0) : ""],
    ["cost, both arms, all cases", (s) => usd(s.cost), q ? ratio(p.cost, q.cost) : ""],
    ["cost, second arm, all cases", (s) => usd(s.costSecond), q ? ratio(p.costSecond, q.costSecond) : ""],
    [
      "minutes per case (longer arm)",
      (s) => fix(s.minutes, 1),
      q && p.minutes !== null && q.minutes !== null ? sign(p.minutes - q.minutes, 1) : "",
    ],
  ];
  out.push(
    "",
    table([["metric", "A+B", ...(q ? ["C+D", "delta"] : [])], ...rows.map(([label, f, d]) => [label, f(p), ...(q ? [f(q), d] : [])])]),
  );
  if (q) out.push("", ...verdictText(p, q));
  // remeasure.md M5 states the limit of 2 on the full set of 60 must-finds.
  if (q && (only || skipped.length))
    out.push("Note: the R1 limit of 2 must-finds is set for the full case set. This run uses a subset or skipped cases.");
  return out.join("\n");
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const names = ["A", "B", "C", "D"];
    const arms = [...args.pair, ...(args.against ?? [])].map((spec, n) => {
      const a = armOf(names[n] as string, spec, readResult(spec.replace(/#\d+$/, "")));
      return { ...a, r: scoped(a.r), g: loadGrounding(a.r) } as Arm;
    });
    const base = arms[0] as Arm;
    for (const a of arms) {
      if (!!a.r.rereview !== !!base.r.rereview) throw new Error(`${base.name} and ${a.name} ran different modes (--rereview).`);
      if ((a.r.tolerance ?? 0) !== (base.r.tolerance ?? 0))
        throw new Error(`${base.name} and ${a.name} use different tolerances. Re-score one with bun run eval:rescore --tolerance.`);
      if ((a.r.volume ?? null) !== (base.r.volume ?? null)) throw new Error(`${base.name} and ${a.name} ran different volumes.`);
    }
    const [a, b, c, d] = arms as [Arm, Arm, Arm?, Arm?];
    console.log(unionText([a, b], c && d ? [c, d] : null, args.cases));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}
