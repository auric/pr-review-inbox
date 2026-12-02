// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B6: the recorded verdict of each review variant. `bun run eval:measure -- record` writes
// verdicts.json. Never edit it by hand. The file holds no case ID and no path.
import { z } from "zod";
import { VARIANTS, type Variant } from "./dto";
import raw from "./verdicts.json";

// scripts/eval/verdict.ts uses these lists. The web build must not import the eval scripts.
export const STATES = ["fail-cost", "fail-fp", "harm", "no-gain", "pass", "inconclusive", "not-measured"] as const;
export type State = (typeof STATES)[number];
export const CLASSES = ["arms", "addon", "replay", "rescore"] as const;
export type Class = (typeof CLASSES)[number];

const interval = z.object({ value: z.number(), low: z.number(), high: z.number() }).strict().nullable();
export type Interval = NonNullable<z.infer<typeof interval>>;

// class, cases, repeats, source: null for a not-measured entry. repeats: the repeats of the variant arm. design: a compared case is in the
// design set. reason: the not-measured text, else null.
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
  })
  .strict();
export type VerdictEntry = z.infer<typeof verdictEntry>;
// record writes the keys in VARIANTS order. A partial file parses, so record can build it one variant at a time.
export const verdictsFile = z.partialRecord(z.enum(VARIANTS), verdictEntry);
export type Verdicts = z.infer<typeof verdictsFile>;

export const VERDICTS: Verdicts = verdictsFile.parse(raw);

const STATE_TEXT: Record<Exclude<State, "not-measured">, string> = {
  pass: "proven gain",
  inconclusive: "no proven gain",
  "no-gain": "gain too small",
  harm: "finds fewer problems",
  "fail-cost": "too much usage",
  "fail-fp": "too many false findings",
};
const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;

// The status and usage sentences of a variant for the help text. Never more than 20 words per sentence (tests/ui/verdicts.test.ts).
export function entryText(v: VerdictEntry): string {
  if (v.state === "not-measured") return `Not measured. ${v.reason ?? "No result is recorded."}`;
  const parts = [
    ...(v.d ? [`known problems found ${pts(v.d.value)} points (90% range ${pts(v.d.low)} to ${pts(v.d.high)})`] : []),
    ...(v.c ? [`usage ${v.c.value.toFixed(2)} times`] : []),
  ];
  const vs = parts.length ? ` Compared with the review without it: ${parts.join(", ")}.` : "";
  return `Measured on ${v.cases} cases: ${STATE_TEXT[v.state]}.${vs}`;
}

export function verdictText(variant: Variant, from: Verdicts = VERDICTS): string {
  const v = from[variant];
  return v ? entryText(v) : "Not measured. No result is recorded.";
}

const ci = (x: Interval | null, f: (n: number) => string) => (x ? `${f(x.value)} (${f(x.low)} to ${f(x.high)})` : "not computable");
const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(3)}`;

// The generated block of review-ledger.md between LEDGER_BEGIN and LEDGER_END: one line per VARIANTS name, from verdicts.json only.
export const LEDGER_BEGIN = "<!-- verdicts:begin -->";
export const LEDGER_END = "<!-- verdicts:end -->";
// One line of an entry for the ledger block and the results.md section.
export function entryLine(name: Variant, v: VerdictEntry): string {
  if (v.state === "not-measured") return `- ${name}: not-measured (${v.recorded}). ${v.reason ?? ""}`.trimEnd();
  return `- ${name}: ${v.state} (${v.recorded}, ${v.source} files), class ${v.class}, d ${ci(v.d, pts)} points, c ${ci(v.c, (n) => n.toFixed(2))}${v.costKind ? ` ${v.costKind}` : ""}, j ${ci(v.j, signed)}, ${v.cases} cases, ${v.repeats} variant repeat${v.repeats === 1 ? "" : "s"}${v.design ? ", design set" : ""}.`;
}

export function ledgerBlock(from: Verdicts): string {
  const lines = VARIANTS.map((name) => {
    const v = from[name];
    return v ? entryLine(name, v) : `- ${name}: no entry.`;
  });
  return [LEDGER_BEGIN, ...lines, LEDGER_END].join("\n");
}
