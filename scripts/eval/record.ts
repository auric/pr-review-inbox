// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B4 and B6: eval:measure record. It recomputes the verdict of a wave or of stored result files and
// writes it to src/shared/verdicts.json, docs/eval/results.md, and the generated block of review-ledger.md. No run, no git call, no
// commit. The written text holds aggregates only: no case ID and no finding text. verdicts.json also holds the result file paths below
// their eval-results folder.
import { createHash } from "node:crypto";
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
import { readResult } from "./compare";
import { labelsRoot, SCOPE_FILE, scoped } from "./label";
import { armJudge, casesHash, controlRuns, filesHash, type Plan, pairsRecording, type Saved, verdictArms } from "./measure";
import { designIds, EPS, type Estimates, GOALS, type Goal, judge, pool, SLICES, type Slice, storedVerdict, waiverRefusal } from "./verdict";

export const RECORD_USAGE = `Usage: bun run eval:measure -- record <wave folder> [--control <c.json>[,<more.json>]] [--design <d.json> | --no-design-waiver "<reason>"]
       bun run eval:measure -- record <variant> <control.json>[#k][,...] <variant.json>[#k][,...] [--cases-from <c.json>] [--design <d.json> | --no-design-waiver "<reason>"] [--class arms] [--goal <goal>] [--slice <slice>] [--optional] [--final]
       bun run eval:measure -- record <variant> --not-measured "<reason>"
       bun run eval:measure -- record <variant> --probe "<sentence>"
A wave folder records each arm that is stopped or final, with the goal, the slice, and the interval level of the wave. It refuses a state that differs from state.json. A swap arm (no variant) is not recorded.
The goal, the slice, the optional switch, and the gain floor come from plan.json. A plan.json without a floor reads as +4 points.
--control: the stored control files of a wave that ran with --control, in the same order. plan.json holds only their hash.
--optional: the variant of stored files is an optional switch, so c has no limit.
--design: the result file of the design set. A wave with a design set needs it.
--no-design-waiver: the reason to record without a design set. Without --design or this flag, no pass.
A result file can end in #<repeat> to keep one repeat, for example r6.json#2.
The reason is one sentence of at most 12 words, with no digit. It does not replace a measured verdict.
--probe sets only the probe result of the entry. Without an entry, it makes a not-measured one. The sentence has at most 20 words.
An arm with more than one variant is not recorded. The variant files must add exactly <variant>, and the control files must have no variant
that the variant files lack. Each result file must be in an eval-results folder: verdicts.json stores its path below that folder.`;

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

// The path of a result file below its last eval-results folder, with "/" and its "#k" suffix. measure.ts and ab.ts write results there.
export function resultPath(spec: string): string {
  const k = spec.match(/#\d+$/)?.[0] ?? "";
  const parts = resolve(spec.slice(0, spec.length - k.length)).split(/[\\/]/);
  const at = parts.lastIndexOf("eval-results");
  if (at < 0 || at === parts.length - 1)
    throw new Error("Refused: a result file is not in an eval-results folder, so record cannot store its path.");
  return `${parts.slice(at + 1).join("/")}${k}`;
}

// The scope hash of the label store: the parsed scope.json at its root and in each label folder, in path order.
export function storeScope(): string {
  const root = labelsRoot();
  const dirs = existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => `${d.name}/`)
    : [];
  const h = createHash("sha256");
  for (const f of ["", ...dirs].map((d) => `${d}${SCOPE_FILE}`).sort()) {
    const file = join(root, f);
    if (existsSync(file)) h.update(`${f}\0${JSON.stringify(JSON.parse(readFileSync(file, "utf8")))}\0`);
  }
  return h.digest("hex").slice(0, 16);
}

type Files = NonNullable<VerdictEntry["files"]>;
// The entry of a recomputed verdict. Refuses not-measured: it needs --not-measured with a plain reason.
export function entryOf(
  e: Estimates,
  state: State,
  o: {
    design?: ReadonlySet<string>;
    source: "wave" | "stored";
    date: string;
    files?: Files;
    scope?: string;
    waiver?: string;
    goal?: Goal;
    slice?: Slice;
    futility?: number;
    optional?: boolean;
  },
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
    ...(e.warnings.length && { warnings: e.warnings.join("\n") }),
    ...(o.files && { files: o.files }),
    ...(o.scope && { scope: o.scope }),
    ...(o.waiver && { waiver: o.waiver }),
    // An entry with goal gain keeps the fields of an older entry.
    ...(o.goal && o.goal !== "gain" && { goal: o.goal }),
    ...(o.slice && { slice: o.slice }),
    ...(o.futility && { futility: o.futility }),
    ...(e.level && { level: e.level }),
    ...(o.optional && { optional: true }),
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
  // Without a label store, no scope hash is current, so each stale mark stays.
  const current = existsSync(labelsRoot()) ? storeScope() : null;
  const mark = (x: VerdictEntry): VerdictEntry => {
    if (current === null || x.scope === undefined) return x;
    const { stale: _, ...rest } = x;
    return x.scope === current ? rest : { ...rest, stale: true };
  };
  const ordered = Object.fromEntries(VARIANTS.flatMap((v) => (next[v] ? [[v, mark(next[v])]] : [])));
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
// The gain floor of a wave whose plan.json holds none: B3 before 2026-12-22 (bug-set.md section 4).
const OLD_FLOOR = 0.04;

// The items of a wave folder: each arm of one variant that is stopped or final, recomputed with the pairing and the rules of its wave.
// stored: the --control files.
export function waveItems(
  folder: string,
  designFile: string | undefined,
  date: string,
  waiver?: string,
  stored: readonly string[] = [],
): Item[] {
  const plan = JSON.parse(readFileSync(join(folder, "plan.json"), "utf8")) as Plan;
  const st = JSON.parse(readFileSync(join(folder, "state.json"), "utf8")) as Saved;
  let designCases: ReturnType<typeof readResult>["cases"] | undefined;
  if (plan.design !== null) {
    if (!designFile) throw new Error("Refused: the wave ran with a design set. Give it with --design.");
    designCases = readResult(designFile).cases;
    if (casesHash(designCases.map((c) => c.id)) !== plan.design)
      throw new Error("Refused: the --design file is not the design set of the wave.");
  } else if (designFile) throw new Error("Refused: the wave ran without a design set. Leave out --design.");
  if (plan.stored === undefined && stored.length) throw new Error("Refused: the control ran in the wave. Leave out --control.");
  if (plan.stored !== undefined && !stored.length)
    throw new Error("Refused: the wave ran with a stored control. Give its files with --control.");
  if (plan.stored !== undefined && filesHash(stored) !== plan.stored)
    throw new Error("Refused: the --control files are not the stored control of the wave. Give the same files in the same order.");
  const controls = stored.length ? stored : [firstJson(join(folder, "control"))];
  const control = pool(controls.map((f) => ({ r: scoped(readResult(f)) }))).r;
  const scope = storeScope();
  const items: Item[] = [];
  for (const [k, arm] of plan.arms.entries()) {
    // verdicts.json holds the variants. A swap arm changes no variant (C2).
    if (arm.variants.length === 0) {
      console.log(`Arm ${arm.name} is a swap arm without a variant; not recorded.`);
      continue;
    }
    // The verdict of a+b belongs to the pair, not to a or b alone.
    if (arm.variants.length > 1) {
      console.log(`Arm ${arm.name} has more than one variant; not recorded.`);
      continue;
    }
    const s = st.parts[arm.part];
    if (!s || (s.at !== "stopped" && s.at !== "final") || s.state === null)
      throw new Error(`Refused: arm ${arm.name} is not stopped or final. Record the wave when each arm is done.`);
    const armFile = firstJson(join(folder, `${arm.part}-${arm.variants.join("+")}`));
    const r = readResult(armFile);
    const ids = new Set(r.cases.map((c) => c.id));
    if (casesHash(ids) !== arm.cases) throw new Error(`Refused: the result file of arm ${arm.name} does not hold the cases of the plan.`);
    const design = designCases && designIds(designCases, [...control.cases, ...r.cases]);
    const fixed = stored.length && !pairsRecording(arm.class) ? controlRuns(control, [...ids]) : undefined;
    const o = armJudge(plan.arms, k, s.b, plan.blocks, fixed);
    const { e, v } = judge(...verdictArms(controls, armFile, { ids, cls: arm.class, stored: stored.length > 0 }, s.b), arm.class, {
      ...o,
      floor: plan.rule?.gain ?? OLD_FLOOR,
      ...(design && { design }),
      ...(waiver && { waiver }),
    });
    // C5: an arm that stopped with the state inconclusive stopped for futility.
    const futile = s.at === "stopped" && s.state === "inconclusive";
    const guarded = s.state === "no-gain" && v.state === "inconclusive" && e.d !== null && e.d.high - e.d.low <= EPS;
    if (guarded) console.log(`Arm ${arm.name}: the zero-width guard changed the stored verdict no-gain to inconclusive.`);
    else if (v.state !== s.state || futile !== (v.futile !== undefined))
      throw new Error(
        `Refused: arm ${arm.name} recomputes to ${v.state}${v.futile ? " with a futility stop" : ""}, but state.json has ${s.state}${futile ? " with a futility stop" : ""}. Nothing is written.`,
      );
    const files = {
      control: controls.map(resultPath).join(","),
      variant: resultPath(armFile),
      ...(designFile && { design: resultPath(designFile) }),
    };
    const entry = entryOf(e, v.state, {
      design,
      source: "wave",
      date,
      files,
      scope,
      waiver,
      goal: o.goal,
      slice: o.slice,
      futility: v.futile,
      optional: o.optional,
    });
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
        goal: { type: "string" },
        slice: { type: "string" },
        optional: { type: "boolean" },
        control: { type: "string" },
        "not-measured": { type: "string" },
        probe: { type: "string" },
      },
    });
    const [first, control, variantFiles, ...extra] = positionals;
    if (!first || extra.length) throw new Error(RECORD_USAGE);
    const known = (VARIANTS as readonly string[]).includes(first);
    const waiver = values["no-design-waiver"];
    const extraFlags =
      values["cases-from"] ||
      values.design ||
      waiver !== undefined ||
      values.class ||
      values.final ||
      values.goal ||
      values.slice ||
      values.optional ||
      values.control;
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
      if (known || values["cases-from"] || values.class || values.final || values.goal || values.slice || values.optional)
        throw new Error(RECORD_USAGE);
      const items = waveItems(resolve(first), values.design, date, waiver, values.control?.split(","));
      if (!items.length) {
        console.log("No arm of the wave is recorded. Nothing is written.");
        return 0;
      }
      write(items, `verdicts of a wave, ${items.map((x) => x.variant).join(", ")}`, paths);
      for (const x of items) console.log(`Recorded ${x.variant}: ${x.entry.state}.`);
      return 0;
    }
    const asked = values.class as Class | undefined;
    const goal = values.goal as Goal | undefined;
    const slice = values.slice as Slice | undefined;
    if (
      !known ||
      !variantFiles ||
      values.control ||
      (asked !== undefined && !CLASSES.includes(asked)) ||
      (goal !== undefined && !GOALS.includes(goal)) ||
      (slice !== undefined && !SLICES.includes(slice))
    )
      throw new Error(RECORD_USAGE);
    const list = (specs: string) => specs.split(",");
    const files: Files = {
      control: list(control).map(resultPath).join(","),
      variant: list(variantFiles).map(resultPath).join(","),
      ...(values["cases-from"] && { casesFrom: resultPath(values["cases-from"]) }),
      ...(values.design && { design: resultPath(values.design) }),
    };
    const { e, v, design, variants } = await storedVerdict({
      control,
      variant: variantFiles,
      cls: asked,
      casesFrom: values["cases-from"],
      design: values.design,
      waiver,
      final: values.final === true,
      goal,
      slice,
      optional: values.optional,
    });
    if (variants.length !== 1 || variants[0] !== first)
      throw new Error(`Refused: the variant files must add only ${first} to the control. They add: ${variants.join(", ") || "nothing"}.`);
    // verdict.ts variantsOf: eval:rescore --show-unsure marks a result with unsureShown.
    const has = (specs: string) =>
      list(specs).flatMap((spec) => {
        const r = readResult(spec.replace(/#\d+$/, ""));
        return [...((r.profile.variants as string[] | undefined) ?? []), ...(r.unsureShown ? ["show-unsure"] : [])];
      });
    const added = has(variantFiles);
    const lacking = [...new Set(has(control))].filter((x) => !added.includes(x));
    if (lacking.length) throw new Error(`Refused: the control files have variants that the variant files lack: ${lacking.join(", ")}.`);
    const entry = entryOf(e, v.state, {
      design,
      source: "stored",
      date,
      files,
      scope: storeScope(),
      waiver,
      goal,
      slice,
      optional: values.optional,
    });
    write([{ variant: first as Variant, entry, controlRepeats: e.arms.control.repeats }], `verdict of ${first}, stored files`, paths);
    console.log(`Recorded ${first}: ${v.state}. ${v.why}`);
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
