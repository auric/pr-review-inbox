// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The triage of the new must-finds of a local set (docs/plans/review-v2/grow-set-build.md WP-T1).
// sheet: writes <set>/labels/triage-sheet.md with the must-finds that need a mark. apply: merges the marks of the sheet into the root
// scope.json of the set. status: counts the counted must-finds of dev and holdout. Only the sheet holds comment text and code.
// --set has no default: a changed mark on a case of an older set marks its stored verdicts stale.
// Exit codes: 0 done, 1 an error or a refusal, 2 a usage error.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { removePathSync } from "../../src/server/remove";
import { git } from "../../src/server/review/git";
import { MODULE_IDS } from "../../src/shared/dto";
import { bundleRepo, type EvalBug, type EvalCase, loadCases } from "./cases";
import { SCOPE_FILE, scopeFile } from "./label";
import { mustFind, VOID_TRUTH } from "./score";
import { biased, designIds } from "./verdict";

const USAGE = [
  "Usage: bun run eval:triage -- sheet --set <set folder>",
  "       bun run eval:triage -- apply --set <set folder> [--blank void]",
  "       bun run eval:triage -- status --set <set folder> --dev <first set folder>",
].join("\n");

export const SHEET_FILE = "triage-sheet.md";
const KEEP = "keep";
// The values that scopeFile accepts. keep writes no mark.
const MARKS: readonly string[] = [VOID_TRUTH, ...MODULE_IDS];
const CONTEXT = 3;

type Marks = { format: 1; cases: Record<string, Record<string, string>> };
type SetData = { frozen: Set<string>; cases: EvalCase[]; scopePath: string; scope: Marks };

function readSet(set: string): SetData {
  const m = JSON.parse(readFileSync(join(set, "MANIFEST.json"), "utf8")) as { frozen?: { ids?: unknown } };
  if (m.frozen && !Array.isArray(m.frozen.ids))
    throw new Error("MANIFEST.json of the frozen set does not list its copied cases. Build the set again with eval:local --freeze.");
  const frozen = new Set(m.frozen ? (m.frozen.ids as string[]) : []);
  const cases = loadCases("all", join(set, "cases"));
  const scopePath = join(set, "labels", SCOPE_FILE);
  let scope: Marks = { format: 1, cases: {} };
  if (existsSync(scopePath)) {
    const parsed = scopeFile.safeParse(JSON.parse(readFileSync(scopePath, "utf8")));
    if (!parsed.success) throw new Error(`The root ${SCOPE_FILE} of the set is no scope file.`);
    scope = parsed.data;
  }
  return { frozen, cases, scopePath, scope };
}

// The must-finds of a case at the balanced volume that have no root mark. A mark of any value takes the bug out of the count.
const open = (c: EvalCase, scope: Marks) => mustFind(c, "balanced").filter((b) => scope.cases[c.id]?.[`bug:${b.id}`] === undefined);
const isComment = (b: EvalBug) => b.origin === "comment";

// ---------- sheet ----------

function entryText(c: EvalCase, b: EvalBug, code: string[] | null): string {
  const [a, z] = b.lines;
  const origin = Array.isArray(b.origin) ? b.origin.join(", ") : (b.origin ?? "unknown");
  const out = [
    `## ${c.id} bug:${b.id}`,
    "",
    `- source: ${b.source ?? "unknown"}`,
    `- origin: ${origin}`,
    `- place: ${JSON.stringify(b.path)}, ${b.side} side, lines ${a} to ${z}`,
    "",
    // Each text and code line has a prefix, so only the tool writes "## " and "mark:" at the line start.
    ...(b.text ?? b.note).split(/\r?\n/).map((l) => (l ? `> ${l}` : ">")),
    "",
  ];
  if (code === null) out.push("    (No code: the file is not in the bundle at this commit.)");
  else
    for (let n = Math.max(1, a - CONTEXT); n <= Math.min(code.length, z + CONTEXT); n++)
      out.push(`    ${n >= a && n <= z ? ">" : " "} ${String(n).padStart(4)} | ${code[n - 1]}`);
  out.push("", "mark:", "");
  return out.join("\n");
}

async function sheet(set: string): Promise<number> {
  const { frozen, cases, scope } = readSet(set);
  const target = join(set, "labels", SHEET_FILE);
  if (existsSync(target)) throw new Error(`labels/${SHEET_FILE} exists. Apply it, then delete it to make a new sheet.`);
  const fresh = cases.filter((c) => !frozen.has(c.id));
  const skipped = fresh.reduce((n, c) => n + mustFind(c, "balanced").length - open(c, scope).length, 0);
  // Array.prototype.sort is stable, so the case and bug order stays inside each kind.
  const entries = fresh
    .flatMap((c) => open(c, scope).map((b) => ({ c, b })))
    .sort((x, y) => Number(isComment(y.b)) - Number(isComment(x.b)));
  const comments = entries.filter((e) => isComment(e.b)).length;
  const counts = `${entries.length} entries (${comments} comments, ${entries.length - comments} other) in ${new Set(entries.map((e) => e.c.id)).size} cases. Must-finds with a root mark left out: ${skipped}.`;
  if (!entries.length) {
    console.log(`Triage sheet: ${counts} No sheet written.`);
    return 0;
  }
  const tmp = mkdtempSync(join(tmpdir(), "rl-eval-triage-"));
  let missing = 0;
  const parts = [
    "# Triage sheet",
    "",
    `Write one word after each "mark:". keep: a later push fixed a real defect. void: a question, a nit, a style point, or wrong. A module ID: the bug needs the check of this module (${MODULE_IDS.join(", ")}). Leave a mark empty to decide later. Then run "bun run eval:triage -- apply --set <set folder>". Keep this file until no mark is empty.`,
    "",
  ];
  try {
    const shared = new Map<string, string>();
    for (const { c, b } of entries) {
      if (!c.local) throw new Error(`Case ${c.id} has no bundle.`);
      const repo = await bundleRepo(c.local, tmp, shared);
      let code: string[] | null = null;
      try {
        const text = await git(["--git-dir", repo.url, "show", `${b.side === "new" ? repo.head : repo.base}:${b.path}`], { env: repo.env });
        code = text.replace(/\r?\n$/, "").split(/\r?\n/);
      } catch {
        missing++;
      }
      parts.push(entryText(c, b, code));
    }
  } finally {
    removePathSync(tmp);
  }
  mkdirSync(join(set, "labels"), { recursive: true });
  writeFileSync(target, parts.join("\n"), { flag: "wx" });
  console.log(`Triage sheet: ${counts} Entries without code: ${missing}. Written to labels/${SHEET_FILE} of the set.`);
  return 0;
}

// ---------- apply ----------

type Entry = { id: string; key: string; word: string };

function parseSheet(text: string): Entry[] {
  const out: Entry[] = [];
  let cur: Partial<Entry> | undefined;
  const done = () => {
    if (cur && cur.word === undefined) throw new Error(`The sheet entry ${cur.id} ${cur.key} has no "mark:" line.`);
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      const h = /^## (\S+) (bug:.+)$/.exec(line);
      if (!h) throw new Error("The sheet has an entry heading that the tool did not write.");
      done();
      cur = { id: h[1], key: h[2] };
      continue;
    }
    const m = /^mark:(.*)$/.exec(line);
    if (!m) continue;
    if (!cur || cur.word !== undefined) throw new Error('The sheet has a "mark:" line outside an entry.');
    cur.word = (m[1] ?? "").trim().toLowerCase();
    out.push(cur as Entry);
  }
  done();
  return out;
}

function apply(set: string, blank: string | undefined): number {
  const { frozen, cases, scopePath, scope } = readSet(set);
  const sheetPath = join(set, "labels", SHEET_FILE);
  if (!existsSync(sheetPath)) throw new Error(`labels/${SHEET_FILE} is missing. Run "eval:triage -- sheet" first.`);
  const byId = new Map(cases.map((c) => [c.id, c]));
  const next: Marks = { format: 1, cases: Object.fromEntries(Object.entries(scope.cases).map(([id, e]) => [id, { ...e }])) };
  const words = new Map<string, number>();
  let blanks = 0;
  let added = 0;
  // Every entry passes each check before the one write, so a refusal leaves scope.json unchanged.
  for (const e of parseSheet(readFileSync(sheetPath, "utf8"))) {
    const where = `The sheet entry ${e.id} ${e.key}`;
    const c = byId.get(e.id);
    if (!c) throw new Error(`${where} names no case of the set.`);
    // label.ts loadScope throws on a key that its case does not have.
    if (!c.bugs.some((b) => `bug:${b.id}` === e.key)) throw new Error(`${where} names a bug that its case does not have.`);
    const old = next.cases[e.id]?.[e.key];
    let word = e.word;
    if (!word) {
      if (old !== undefined) continue;
      if (blank === undefined) {
        blanks++;
        continue;
      }
      word = blank;
    }
    if (word !== KEEP && !MARKS.includes(word)) throw new Error(`${where} has a mark that is not keep, ${MARKS.join(", ")}.`);
    const value = word === KEEP ? undefined : word;
    if (value !== undefined && frozen.has(e.id)) throw new Error(`${where} marks a frozen case.`);
    if (old !== undefined && old !== value) throw new Error(`${where} changes an existing mark.`);
    words.set(word, (words.get(word) ?? 0) + 1);
    if (value !== undefined && old === undefined) {
      next.cases[e.id] = { ...next.cases[e.id], [e.key]: value };
      added++;
    }
  }
  if (added) {
    const checked = scopeFile.parse(next);
    writeFileSync(`${scopePath}.tmp`, `${JSON.stringify(checked, null, 2)}\n`);
    renameSync(`${scopePath}.tmp`, scopePath);
  }
  const tally = [KEEP, ...MARKS].filter((w) => words.has(w)).map((w) => `${w} ${words.get(w)}`);
  console.log(`Marks in the sheet: ${tally.join(", ") || "none"}. Blanks left: ${blanks}. New marks: ${added}.`);
  return 0;
}

// ---------- status ----------

function status(set: string, devSet: string): number {
  const { cases, scope } = readSet(set);
  const root = join(devSet, "cases");
  const design = readdirSync(root)
    .filter((id) => existsSync(join(root, id, "case.json")))
    .map((id) => {
      const c = JSON.parse(readFileSync(join(root, id, "case.json"), "utf8")) as { id: string; group?: string };
      return { id: c.id, ...(c.group !== undefined && { group: c.group }) };
    });
  const dev = designIds(design, cases);
  const lines: string[] = [];
  for (const [name, part] of [
    ["Dev", cases.filter((c) => dev.has(c.id))],
    ["Holdout", cases.filter((c) => !dev.has(c.id))],
  ] as const) {
    // verdict.ts groupOf: a case without the group field is its own group.
    const groups = new Map<string, number>();
    let none = 0;
    for (const c of part) {
      const n = open(c, scope).length;
      if (!n) none++;
      groups.set(c.group ?? c.id, (groups.get(c.group ?? c.id) ?? 0) + n);
    }
    const sizes = [...groups.values()].filter((n) => n > 0).sort((a, b) => b - a);
    const total = sizes.reduce((a, b) => a + b, 0);
    lines.push(
      `${name}: ${part.length} cases, ${total} counted must-finds in ${sizes.length} PR groups (sizes ${sizes.join(", ") || "none"}), ${groups.size - sizes.length} PR groups and ${none} cases with none.`,
    );
  }
  // measurement.md B9: a must-find whose origin names a compared variant gives that variant no fair verdict.
  const held = cases.filter((c) => !dev.has(c.id)).flatMap((c) => open(c, scope));
  const variants = [...new Set(held.flatMap((b) => (Array.isArray(b.origin) ? b.origin : [])))].sort();
  const comment = held.filter(isComment).length;
  const fix = held.filter((b) => b.origin === "fix").length;
  const unknown = held.filter((b) => b.origin === undefined).length;
  const mined = fix ? `fix ${fix}, ` : "";
  lines.push(`Holdout by origin: comment ${comment}, ${mined}variants ${held.length - comment - fix - unknown}, unknown ${unknown}.`);
  const per = variants.map((v) => {
    const named = held.filter((b) => biased(b, [v])).length;
    return `${v} named ${named}, fair ${held.length - named}`;
  });
  lines.push(`Holdout per variant: ${per.join("; ") || "none"}.`);
  console.log(lines.join("\n"));
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  let cmd: string | undefined;
  let v: { set?: string; dev?: string; blank?: string };
  try {
    const p = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: { set: { type: "string" }, dev: { type: "string" }, blank: { type: "string" } },
    });
    cmd = p.positionals[0];
    v = p.values;
    const ok =
      p.positionals.length === 1 &&
      !!v.set &&
      ((cmd === "sheet" && v.dev === undefined && v.blank === undefined) ||
        (cmd === "apply" && v.dev === undefined && (v.blank === undefined || v.blank === VOID_TRUTH)) ||
        (cmd === "status" && !!v.dev && v.blank === undefined));
    if (!ok) throw new Error("Wrong command or options.");
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  try {
    const set = resolve(v.set as string);
    if (cmd === "sheet") return await sheet(set);
    if (cmd === "apply") return apply(set, v.blank);
    return status(set, resolve(v.dev as string));
  } catch (e) {
    console.error(`Refused: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
