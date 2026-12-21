// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B6: the recorded verdict of each review variant. `bun run eval:measure -- record` writes
// verdicts.json. Never edit it by hand. The file holds no case ID. The only paths are the result files below eval-results/.
import { z } from "zod";
import { VARIANTS, type Variant } from "./dto";
import raw from "./verdicts.json";

// scripts/eval/verdict.ts uses these lists. The web build must not import the eval scripts. equal-cheaper, target, and trade-off are the
// states of the goals cheaper, target, and trade-off (eval-suite-code-review-2026-12-18.md C1, C3, C4).
export const STATES = [
  "fail-cost",
  "fail-fp",
  "harm",
  "no-gain",
  "pass",
  "equal-cheaper",
  "target",
  "trade-off",
  "inconclusive",
  "not-measured",
] as const;
export type State = (typeof STATES)[number];
export const CLASSES = ["arms", "addon", "replay", "rescore"] as const;
export type Class = (typeof CLASSES)[number];
// eval-suite-code-review-2026-12-18.md C0.1 (user decision 2026-12-18): the goal of an arm, fixed before block 1.
export const GOALS = ["gain", "cheaper", "target", "trade-off"] as const;
export type Goal = (typeof GOALS)[number];
// C3: the case slices of a target arm, from the case fields of score.ts EvalCaseInfo.
export const SLICES = ["large", "small", "task", "no-task", "clean"] as const;
export type Slice = (typeof SLICES)[number];

const interval = z.object({ value: z.number(), low: z.number(), high: z.number() }).strict().nullable();
export type Interval = NonNullable<z.infer<typeof interval>>;

// class, cases, repeats, source: null for a not-measured entry. repeats: the repeats of the variant arm. design: a compared case is in the
// design set. reason: the not-measured text, else null. probe: the result on a probe set, one sentence (record --probe); absent or null
// when none is recorded. warnings: the warnings of the verdict, one per line; absent when none. files: the result file lists of the
// record arguments, each path below its eval-results folder. Strings, not arrays: biome keeps the JSON as record writes it. scope: the scope hash of the label store at the record. stale: a later record found another scope hash.
// waiver: the --no-design-waiver reason. An entry without these fields predates them. goal: the goal of the arm; absent: gain. slice: the
// case slice of goal target. futility: the block at which the futility rule stopped the arm (C5). level: the interval level of d, c, and
// j when it is not 0.9 (a stop before the final block). optional: an optional switch, so c had no limit. Absent fields keep the ledger line of an older entry.
export const verdictEntry = z
  .object({
    state: z.enum(STATES),
    class: z.enum(CLASSES).nullable(),
    d: interval,
    c: interval,
    j: interval,
    costKind: z.enum(["add-on", "whole run"]).nullable(),
    cases: z.number().int().positive().nullable(),
    repeats: z.number().int().positive().nullable(),
    design: z.boolean(),
    recorded: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    source: z.enum(["wave", "stored"]).nullable(),
    reason: z.string().min(1).nullable(),
    probe: z.string().min(1).nullable().optional(),
    warnings: z.string().min(1).optional(),
    files: z
      .object({
        control: z.string().min(1),
        variant: z.string().min(1),
        casesFrom: z.string().min(1).optional(),
        design: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    scope: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .optional(),
    waiver: z.string().min(1).optional(),
    stale: z.literal(true).optional(),
    goal: z.enum(GOALS).optional(),
    slice: z.enum(SLICES).optional(),
    futility: z.number().int().positive().optional(),
    level: z.literal(0.95).optional(),
    optional: z.literal(true).optional(),
  })
  .strict();
export type VerdictEntry = z.infer<typeof verdictEntry>;
// record writes the keys in VARIANTS order. A partial file parses, so record can build it one variant at a time.
export const verdictsFile = z.partialRecord(z.enum(VARIANTS), verdictEntry);
export type Verdicts = z.infer<typeof verdictsFile>;

export const VERDICTS: Verdicts = verdictsFile.parse(raw);

const STATE_TEXT: Record<Exclude<State, "not-measured">, string> = {
  pass: "proven gain",
  inconclusive: "gain not proven yet",
  "no-gain": "gain too small",
  harm: "finds fewer problems",
  "fail-cost": "too much usage",
  "fail-fp": "too many false findings",
  "equal-cheaper": "same results for less usage",
  target: "gain on its target cases",
  "trade-off": "more problems found, with more false findings",
};
const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;

// The status and usage sentences of a variant for the help text. Never more than 20 words per sentence (tests/ui/verdicts.test.ts).
// Class addon: d counts only the must-finds that the extra step added (measurement.md B1), so it is no difference to the control.
export function entryText(v: VerdictEntry): string {
  const probe = `${v.stale ? " The known problems changed after this measurement, so the numbers may be out of date." : ""}${v.probe ? ` ${v.probe}` : ""}`;
  if (v.state === "not-measured") return `Not measured. ${v.reason ?? "No result is recorded."}${probe}`;
  const range = (d: Interval) =>
    `known problems found ${pts(d.value)} points${d.high - d.low <= 1e-9 ? ", the same in every run" : ` (${(v.level ?? 0.9) * 100}% range ${pts(d.low)} to ${pts(d.high)})`}`;
  const stopped = v.futility ? ` The measurement stopped after block ${v.futility} because the result could not reach the limit.` : "";
  const times = v.c ? `${v.c.value.toFixed(2)} times` : null;
  let rest: string;
  if (v.class === "addon")
    rest = `${v.d ? ` The extra step added ${range(v.d)}.` : ""}${times ? ` Usage ${times} the review without it.` : ""}`;
  else {
    const parts = [...(v.d ? [range(v.d)] : []), ...(times ? [`usage ${times}`] : [])];
    rest = parts.length ? ` Compared with the review without it: ${parts.join(", ")}.` : "";
  }
  return `Measured on ${v.cases} cases: ${STATE_TEXT[v.state]}.${stopped}${rest}${probe}`;
}

export function verdictText(variant: Variant, from: Verdicts = VERDICTS): string {
  const v = from[variant];
  return v ? entryText(v) : "Not measured. No result is recorded.";
}

// settings-redesign.md 3.6: the short chip next to a profile switch. It has the state words and the usage factor only.
export function verdictChip(variant: Variant, from: Verdicts = VERDICTS): string {
  const v = from[variant];
  if (!v || v.state === "not-measured") return "Not measured.";
  const state = STATE_TEXT[v.state];
  return `${state.charAt(0).toUpperCase()}${state.slice(1)}.${v.c ? ` Usage ${v.c.value.toFixed(2)} times.` : ""}`;
}

const ci = (x: Interval | null, f: (n: number) => string) => (x ? `${f(x.value)} (${f(x.low)} to ${f(x.high)})` : "not computable");
const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(3)}`;

// The generated block of review-ledger.md between LEDGER_BEGIN and LEDGER_END: one line per VARIANTS name, from verdicts.json only.
export const LEDGER_BEGIN = "<!-- verdicts:begin -->";
export const LEDGER_END = "<!-- verdicts:end -->";
// One line of an entry for the ledger block and the results.md section.
export function entryLine(name: Variant, v: VerdictEntry): string {
  const probe = `${v.stale ? " Stale: the must-find scope changed after this record." : ""}${v.probe ? ` Probe: ${v.probe}` : ""}`;
  if (v.state === "not-measured") return `- ${name}: not-measured (${v.recorded}). ${v.reason ?? ""}${probe}`.trimEnd();
  const goal = v.goal && v.goal !== "gain" ? `, goal ${v.goal}${v.slice ? ` on the ${v.slice} slice` : ""}` : "";
  const optional = v.optional ? ", optional switch" : "";
  const level = v.level ? `, ${v.level * 100}% intervals` : "";
  const stopped = v.futility ? ` Stopped for futility at block ${v.futility}.` : "";
  return `- ${name}: ${v.state} (${v.recorded}, ${v.source} files)${goal}${optional}, class ${v.class}, d ${ci(v.d, pts)} points, c ${ci(v.c, (n) => n.toFixed(2))}${v.costKind ? ` ${v.costKind}` : ""}, j ${ci(v.j, signed)}${level}, ${v.cases} cases, ${v.repeats} variant repeat${v.repeats === 1 ? "" : "s"}${v.design ? ", design set" : ""}.${stopped}${probe}`;
}

export function ledgerBlock(from: Verdicts): string {
  const lines = VARIANTS.map((name) => {
    const v = from[name];
    return v ? entryLine(name, v) : `- ${name}: no entry.`;
  });
  return [LEDGER_BEGIN, ...lines, LEDGER_END].join("\n");
}
