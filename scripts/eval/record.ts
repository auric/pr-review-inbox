// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B4 and B6: eval:measure record. It recomputes the verdict of a wave or of stored result files and
// writes it to src/shared/verdicts.json, docs/eval/results.md, and the generated block of review-ledger.md. No run, no git call, no
// commit. The written text holds aggregates only: no case ID, no path, and no finding text.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { VARIANTS, type Variant } from "../../src/shared/dto";
import {
  CLASSES,
  type Class,
  entryLine,
  LEDGER_BEGIN,
  LEDGER_END,
  ledgerBlock,
  type State,
  type VerdictEntry,
  type Verdicts,
  verdictsFile,
} from "../../src/shared/verdicts";
import { onlyCases, readResult } from "./compare";
import { casesHash, type Plan, type Saved } from "./measure";
import type { EvalResult } from "./score";
import { EPS, type Estimates, estimate, storedVerdict, verdictOf, waiverRefusal } from "./verdict";

export const RECORD_USAGE = `Usage: bun run eval:measure -- record <wave folder> [--design <d.json> | --no-design-waiver "<reason>"]
       bun run eval:measure -- record <variant> <control.json>[#k][,...] <variant.json>[#k][,...] [--cases-from <c.json>] [--design <d.json> | --no-design-waiver "<reason>"] [--class arms] [--final]
       bun run eval:measure -- record <variant> --not-measured "<reason>"
       bun run eval:measure -- record <variant> --probe "<sentence>"
A wave folder records each arm that is stopped or final. It refuses a state that differs from state.json.
--design: the result file of the design set. A wave with a design set needs it.
--no-design-waiver: the reason to record without a design set. Without --design or this flag, no pass.
A result file can end in #<repeat> to keep one repeat, for example r6.json#2.
The reason is one sentence of at most 12 words, with no digit. It does not replace a measured verdict.
--probe sets only the probe result of the entry. Without an entry, it makes a not-measured one. The sentence has at most 20 words.
An arm with more than one variant is not recorded.`;

const ROOT = resolve(import.meta.dir, "../..");
export type Paths = { verdicts: string; results: string; ledger: string };
export const PATHS: Paths = {
  verdicts: join(ROOT, "src/shared/verdicts.json"),
  results: join(ROOT, "docs/eval/results.md"),
  ledger: join(ROOT, "docs/plans/review-v2/review-ledger.md"),
};
// controlRepeats: null for a not-measured entry.
export type Item = { variant: Variant; entry: VerdictEntry; controlRepeats: number | null };

// Six decimals keep the file stable. The texts show at most three, so no text rounds twice to another value.
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const iv = (x: { value: number; low: number; high: number } | null) =>
  x ? { value: r6(x.value), low: r6(x.low), high: r6(x.high) } : null;

// The entry of a recomputed verdict. Refuses not-measured: it needs --not-measured with a plain reason.
export function entryOf(
  e: Estimates,
  state: State,
  o: { design?: ReadonlySet<string>; source: "wave" | "stored"; date: string },
): VerdictEntry {
  if (state === "not-measured")
    throw new Error("Refused: the recomputed state is not-measured. Record it with --not-measured and a plain reason.");
  const c = e.cost.ratio;
  return {
    state,
    class: e.cls,
    d: iv(e.d),
    c: iv(c),
    j: iv(e.j),
    costKind: c ? (e.cost.addOn?.estimator === "add-on" ? "add-on" : "whole run") : null,
    cases: e.ids.length,
    repeats: e.arms.variant.repeats,
    design: o.design ? e.ids.some((id) => o.design?.has(id)) : false,
    recorded: o.date,
    source: o.source,
    reason: null,
  };
}

export const notMeasured = (reason: string, date: string): VerdictEntry => ({
  state: "not-measured",
  class: null,
  d: null,
  c: null,
  j: null,
  costKind: null,
  cases: null,
  repeats: null,
  design: false,
  recorded: date,
  source: null,
  reason,
});

// Why a not-measured reason is refused, or null.
export function reasonRefusal(reason: string): string | null {
  const t = reason.trim();
  if (!/^[A-Z].*\.$/.test(t) || /[.!?]\s/.test(t)) return "Refused: the reason must be one sentence with a capital and a full stop.";
  if (t.split(/\s+/).length > 12) return "Refused: the reason has more than 12 words.";
  // tests/ui/verdicts.test.ts: a not-measured help text holds no number.
  if (/\d/.test(t)) return "Refused: the reason must hold no digit.";
  return null;
}

const readVerdicts = (paths: Paths): Verdicts =>
  existsSync(paths.verdicts) ? verdictsFile.parse(JSON.parse(readFileSync(paths.verdicts, "utf8"))) : {};

// Why a probe sentence is refused, or null. tests/ui/verdicts.test.ts: a fold help never says pass.
export function probeRefusal(probe: string): string | null {
  if (!/^[A-Z].*\.$/.test(probe) || /[.!?]\s/.test(probe))
    return "Refused: the probe result must be one sentence with a capital and a full stop.";
  if (probe.split(/\s+/).length > 20) return "Refused: the probe result has more than 20 words.";
  if (/\bpass\b/i.test(probe)) return "Refused: the probe result must not say pass.";
  return null;
}

// Writes the items: verdicts.json in VARIANTS order, one appended section of results.md, and the ledger block from verdicts.json only.
// The ledger block must exist, so a missing marker refuses before any write.
export function write(items: Item[], title: string, paths: Paths = PATHS) {
  const ledger = readFileSync(paths.ledger, "utf8");
  const [a, b] = [ledger.indexOf(LEDGER_BEGIN), ledger.indexOf(LEDGER_END)];
  if (a < 0 || b < a) throw new Error(`Refused: review-ledger.md has no ${LEDGER_BEGIN} and ${LEDGER_END} block.`);
  const old = readVerdicts(paths);
  // A probe sentence stays until record --probe sets another.
  const keep = (x: Item): VerdictEntry =>
    x.entry.probe === undefined && old[x.variant]?.probe != null ? { ...x.entry, probe: old[x.variant]?.probe } : x.entry;
  const next: Verdicts = { ...old, ...Object.fromEntries(items.map((x) => [x.variant, keep(x)])) };
  const ordered = Object.fromEntries(VARIANTS.flatMap((v) => (next[v] ? [[v, next[v]]] : [])));
  writeFileSync(paths.verdicts, `${JSON.stringify(ordered, null, 2)}\n`);
  const date = items[0]?.entry.recorded ?? "";
  const lines = items.map(
    (x) => `${entryLine(x.variant, x.entry)}${x.controlRepeats === null ? "" : ` Control repeats: ${x.controlRepeats}.`}`,
  );
  const results = readFileSync(paths.results, "utf8");
  const section = [`### ${date}: ${title} (eval:measure record)`, "", ...lines, ""].join("\n");
  writeFileSync(paths.results, `${results.replace(/\n*$/, "\n")}\n${section}`);
  writeFileSync(paths.ledger, ledger.slice(0, a) + ledgerBlock(ordered) + ledger.slice(b + LEDGER_END.length));
}

const jsonIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const firstJson = (dir: string) => {
  const f = jsonIn(dir)[0];
  if (f === undefined) throw new Error("Refused: a part of the wave has no result file.");
  return join(dir, f);
};
// measure.ts gives each arm the folder <part>-<variants>, and a verdict at block b saw the runs of repeats 1 to b.
const upTo = (r: EvalResult, b: number): EvalResult => ({ ...r, runs: r.runs.filter((x) => x.repeat <= b) });

// The items of a wave folder: each arm of one variant that is stopped or final, recomputed with the pairing of measure.ts.
export async function waveItems(folder: string, designFile: string | undefined, date: string, waiver?: string): Promise<Item[]> {
  const { loadGrounding, scoped } = await import("./label");
  const plan = JSON.parse(readFileSync(join(folder, "plan.json"), "utf8")) as Plan;
  const st = JSON.parse(readFileSync(join(folder, "state.json"), "utf8")) as Saved;
  let design: Set<string> | undefined;
  if (plan.design !== null) {
    if (!designFile) throw new Error("Refused: the wave ran with a design set. Give it with --design.");
    design = new Set(readResult(designFile).cases.map((c) => c.id));
    if (casesHash(design) !== plan.design) throw new Error("Refused: the --design file is not the design set of the wave.");
  } else if (designFile) throw new Error("Refused: the wave ran without a design set. Leave out --design.");
  const control = readResult(firstJson(join(folder, "control")));
  const items: Item[] = [];
  for (const arm of plan.arms) {
    // The verdict of a+b belongs to the pair, not to a or b alone.
    if (arm.variants.length > 1) {
      console.log(`Arm ${arm.name} has more than one variant; not recorded.`);
      continue;
    }
    const s = st.parts[arm.part];
    if (!s || (s.at !== "stopped" && s.at !== "final") || s.state === null)
      throw new Error(`Refused: arm ${arm.name} is not stopped or final. Record the wave when each arm is done.`);
    const r = readResult(firstJson(join(folder, `${arm.part}-${arm.variants.join("+")}`)));
    const ids = new Set(r.cases.map((c) => c.id));
    if (casesHash(ids) !== arm.cases) throw new Error(`Refused: the result file of arm ${arm.name} does not hold the cases of the plan.`);
    const e = estimate(
      { r: upTo(onlyCases(scoped(control), ids), s.b), g: loadGrounding(control) },
      { r: upTo(onlyCases(scoped(r), ids), s.b), g: loadGrounding(r) },
      arm.class,
    );
    const v = verdictOf(e, { final: s.b === plan.blocks, ...(design && { design }), ...(waiver && { waiver }) });
    const guarded = s.state === "no-gain" && v.state === "inconclusive" && e.d !== null && e.d.high - e.d.low <= EPS;
    if (guarded) console.log(`Arm ${arm.name}: the zero-width guard changed the stored verdict no-gain to inconclusive.`);
    else if (v.state !== s.state)
      throw new Error(`Refused: arm ${arm.name} recomputes to ${v.state}, but state.json has ${s.state}. Nothing is written.`);
    const entry = entryOf(e, v.state, { design, source: "wave", date });
    items.push({ variant: arm.variants[0] as Variant, entry, controlRepeats: e.arms.control.repeats });
  }
  return items;
}

export async function main(argv: string[], paths: Paths = PATHS, date = new Date().toISOString().slice(0, 10)): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        "cases-from": { type: "string" },
        design: { type: "string" },
        "no-design-waiver": { type: "string" },
        class: { type: "string" },
        final: { type: "boolean" },
        "not-measured": { type: "string" },
        probe: { type: "string" },
      },
    });
    const [first, control, variantFiles, ...extra] = positionals;
    if (!first || extra.length) throw new Error(RECORD_USAGE);
    const known = (VARIANTS as readonly string[]).includes(first);
    const waiver = values["no-design-waiver"];
    const extraFlags = values["cases-from"] || values.design || waiver !== undefined || values.class || values.final;
    if (values.probe !== undefined) {
      const probe = values.probe.trim();
      if (!known || control || extraFlags || values["not-measured"] !== undefined) throw new Error(RECORD_USAGE);
      const why = probeRefusal(probe);
      if (why) throw new Error(why);
      const now = readVerdicts(paths)[first as Variant];
      const entry = { ...(now ?? notMeasured("No run on real pull requests yet.", date)), probe };
      write([{ variant: first as Variant, entry, controlRepeats: null }], `probe result of ${first}`, paths);
      console.log(`Recorded the probe result of ${first}.`);
      return 0;
    }
    if (values["not-measured"] !== undefined) {
      const reason = values["not-measured"].trim();
      if (!known || control || extraFlags) throw new Error(RECORD_USAGE);
      const why = reasonRefusal(reason);
      if (why) throw new Error(why);
      const now = readVerdicts(paths)[first as Variant];
      if (now && now.state !== "not-measured")
        throw new Error(`Refused: ${first} has the measured state ${now.state}. --not-measured does not replace a measured verdict.`);
      write([{ variant: first as Variant, entry: notMeasured(reason, date), controlRepeats: null }], `${first} not measured`, paths);
      console.log(`Recorded ${first}: not-measured.`);
      return 0;
    }
    const waived = waiverRefusal(waiver, values.design);
    if (waived) throw new Error(`${waived}\n${RECORD_USAGE}`);
    if (!control) {
      if (known || values["cases-from"] || values.class || values.final) throw new Error(RECORD_USAGE);
      const items = await waveItems(resolve(first), values.design, date, waiver);
      if (!items.length) {
        console.log("No arm of the wave is recorded. Nothing is written.");
        return 0;
      }
      write(items, `verdicts of a wave, ${items.map((x) => x.variant).join(", ")}`, paths);
      for (const x of items) console.log(`Recorded ${x.variant}: ${x.entry.state}.`);
      return 0;
    }
    const asked = values.class as Class | undefined;
    if (!known || !variantFiles || (asked !== undefined && !CLASSES.includes(asked))) throw new Error(RECORD_USAGE);
    const { e, v, design, variants } = await storedVerdict({
      control,
      variant: variantFiles,
      cls: asked,
      casesFrom: values["cases-from"],
      design: values.design,
      waiver,
      final: values.final === true,
    });
    if (!variants.includes(first))
      throw new Error(`Refused: the variant files do not add ${first} to the control. They add: ${variants.join(", ") || "nothing"}.`);
    const entry = entryOf(e, v.state, { design, source: "stored", date });
    write([{ variant: first as Variant, entry, controlRepeats: e.arms.control.repeats }], `verdict of ${first}, stored files`, paths);
    console.log(`Recorded ${first}: ${v.state}. ${v.why}`);
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
