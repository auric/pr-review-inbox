// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Mined bugs: real bugs that one change introduced and a later change fixed (docs/plans/review-v2/bug-set.md WP-BS1).
// check: tests the lines of <folder>/<repo>.jsonl and writes the private list <folder>/problems.json. build: copies the base set and adds
// one case per introducing head, from the lines that pass the check. docs/eval/local.md "Mined bugs" gives the steps.
// The people who design review changes read the output, so stdout and stderr get totals only: no bug text, path, title, key, or name.
// Exit codes: 0 done, 1 an error, 2 a usage error or a refused path.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { removePathSync } from "../../src/server/remove";
import { REVIEWER_MIN_FILES, REVIEWER_MIN_LINES } from "../../src/server/review/catalog";
import { type DiffFile, parseDiff } from "../../src/server/review/diffmap";
import { fileKind } from "../../src/server/review/file-kind";
import { GitError, git, gitEnv } from "../../src/server/review/git";
import { diffArgs } from "../../src/server/review/workspace";
import type { Severity } from "../../src/shared/review";
import {
  bundleRepo,
  type EvalBug,
  type EvalCase,
  type EvalExtra,
  LOCAL_RULES,
  loadCases,
  localCaseFile,
  mapSpot,
  setFingerprint,
} from "./cases";
import {
  borrowRepo,
  copyCases,
  copyLabels,
  type Frozen,
  ignored,
  isInside,
  liveFolders,
  type Manifest,
  type MinedCounts,
  readFrozen,
  writeBundle,
} from "./local";
import { LOCAL_TOLERANCE, overlaps } from "./score";

const REPO = resolve(import.meta.dir, "../..");
const USAGE = [
  "Usage: bun run eval:mined check <folder> --clones <map.json> [--need-validated]",
  "       bun run eval:mined build <folder> --clones <map.json> --base <eval set folder> --out <new folder> [--need-validated]",
  '--clones: a JSON file {"<repo>": "<clone folder>"}. <folder>/<repo>.jsonl holds the lines of the repository.',
  "--need-validated: a bug counts only when its line has validated: true.",
].join("\n");
export const PROBLEMS_FILE = "problems.json";
export const ERROR_FILE = "mined-error.txt";

// ---------- The lines ----------

const hash = z.string().regex(/^[0-9a-f]{40}$/);
const prNumber = z.number().int().min(1).nullable();
const text = z.string().trim().min(1);
const minedLine = z
  .object({
    id: text,
    source: z.enum(["A", "B"]),
    introPr: prNumber,
    introBase: hash,
    // The miner read introBase from the pull request activity: the target commit for this introHead. The target branch was rewritten
    // later, so git alone gives an older merge base.
    baseSource: z.literal("pr").optional(),
    introHead: hash,
    introMergedAs: hash.nullable(),
    introFiles: z.number().int().min(0),
    introChangedLines: z.number().int().min(0),
    introDate: text,
    fixCommit: hash,
    fixPr: prNumber,
    fixDate: text,
    file: text,
    line: z.number().int(),
    endLine: z.number().int(),
    alt: z.array(z.object({ file: text, line: z.number().int() })).optional(),
    language: z.string(),
    kind: z.enum([
      "logic",
      "crash",
      "leak",
      "race",
      "security",
      "data-loss",
      "error-handling",
      "api-contract",
      "build-deploy",
      "performance",
      "test",
      "doc",
    ]),
    severity: z.enum(["blocker", "high", "medium", "low"]),
    bug: text,
    bugKey: text,
    evidence: text,
    visibleIn: z.enum(["diff", "repo", "outside"]),
    confidence: z.enum(["high", "medium", "low"]),
    reviewerCaught: z.boolean().nullable(),
    // These three can be unknown: null or absent.
    caughtBy: z.enum(["human", "app", "author", "ci", "later"]).nullish(),
    aiReviewed: z.boolean().nullish(),
    link: z.enum(["revert", "message", "ticket", "reading", "blame"]),
    publicUpstream: z.boolean().nullish(),
    prText: z.string().optional(),
    prTextRisk: z.boolean().optional(),
    validated: z.boolean().nullish(),
    // The old form of alt. The scorer reads alt places only.
    altFile: z.string().nullish(),
  })
  .refine((l) => !l.altFile || l.alt !== undefined, { path: ["alt"] });
type MinedLine = z.infer<typeof minedLine>;

// A low bug never counts, so its severity reaches no case.
const SEVERITY: Record<MinedLine["severity"], Severity> = { blocker: "blocker", high: "major", medium: "minor", low: "nit" };

const counts = (l: MinedLine, needValidated: boolean) =>
  l.confidence !== "low" &&
  l.visibleIn !== "outside" &&
  l.severity !== "low" &&
  (l.validated === undefined ? !needValidated : l.validated === true);
// bug-set.md section 3 rule 5: a bug that an AI review found, or can have found, is no holdout bug. Public code can be in the model.
// An unknown value alone keeps the bug in the holdout, and checkText counts such bugs.
const devOnly = (l: MinedLine) => l.caughtBy === "app" || (l.aiReviewed === true && l.caughtBy == null) || l.publicUpstream === true;

const REASONS = ["json", "missing-field", "invalid-field", "missing-commit", "base", "leak", "range", "place", "alt", "duplicate"] as const;
type Reason = (typeof REASONS)[number];
type Problem = { repo: string; line: number; id?: string; reason: Reason; detail: string };
// base: the base of the case, one for all lines of a head. recorded: it comes from baseSource, not from git.
type Passed = { repo: string; line: number; l: MinedLine; base: string; recorded: boolean; counted: boolean };
type G = (args: string[], stdin?: string) => Promise<string>;
// The change of a range. keys: what shows that two ranges hold the same change: its commits, and the patch ID of the whole range
// (git-patch-id(1)), which a squash commit keeps. added: the added lines with their path, for sameContent.
type Change = { files: DiffFile[]; keys: ReadonlySet<string>; added: ReadonlySet<string> };
type Clone = { g: G; objects: string; change: (base: string, head: string) => Promise<Change> };
type Scan = { passed: Passed[]; problems: Problem[]; lines: number; noInput: number; noClone: number; clones: Map<string, Clone> };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const rows = (s: string) => s.split("\n").filter(Boolean);
const lineCount = (s: string) => s.split("\n").length - (s.endsWith("\n") || !s ? 1 : 0);

// The set runs on a PC that other runs share.
export const GIT_AT_ONCE = 4;
// Runs at most n of the given jobs at once, in call order.
export function limited(n: number) {
  let free = n;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
const slot = limited(GIT_AT_ONCE);
const gitIn =
  (dir: string, env: Record<string, string>): G =>
  (args, stdin) =>
    slot(() => git(["--git-dir", dir, ...args], { env, stdin }));

async function changeOf(g: G, base: string, head: string): Promise<Change> {
  const [commits, patch] = await Promise.all([g(["rev-list", `${base}..${head}`]), g(["diff", ...diffArgs, base, head])]);
  const files = parseDiff(patch);
  const ids = rows(await g(["patch-id", "--stable"], patch)).map((x) => `patch ${x.split(" ")[0]}`);
  // A line without a letter or a digit, such as a lone brace, says nothing about its change.
  const added = files.flatMap((f) =>
    f.rows.filter((x) => x.kind === "add" && /[\p{L}\p{N}]/u.test(x.text)).map((x) => `${f.path}\0${x.text.trim()}`),
  );
  return { files, keys: new Set([...rows(commits), ...ids]), added: new Set(added) };
}

// The share of the smaller diff that two heads of one PR have in common, also when a squash or a rebase changed the commits. Measured on
// 19 heads on 2026-12-22: 40% or more for each pair of one PR, and under 10% for each other pair of one repository.
const SAME_SHARE = 0.4;
// Below this count, the smaller diff must be in the other one as a whole: two short diffs of one file can share common lines.
const SAME_LINES = 5;
export function sameContent(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const n = Math.min(a.size, b.size);
  return n > 0 && a.intersection(b).size >= Math.max(SAME_SHARE * n, Math.min(n, SAME_LINES));
}
const sameCommits = (a: Change, b: Change) => !a.keys.isDisjointFrom(b.keys);

// null: git ended with exit code 1, the "no" of merge-base and rev-parse --verify -q.
const orNull = (p: Promise<string>) =>
  p.then(
    (s) => s.trim(),
    (e: unknown) => {
      if (e instanceof GitError && e.message.includes("(exit 1)")) return null;
      throw e;
    },
  );
async function scanRepo(repo: string, input: string, o: { at: string; clone: Clone; target: string | null; needValidated: boolean }) {
  const { g, change } = o.clone;
  const problems: Problem[] = [];
  const parsed: { line: number; l: MinedLine }[] = [];
  let lines = 0;
  for (const [n, raw] of input.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    lines++;
    const add = (reason: Reason, detail: string, id?: unknown) =>
      problems.push({ repo, line: n + 1, ...(typeof id === "string" && { id }), reason, detail });
    let v: Record<string, unknown>;
    try {
      v = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
    } catch {
      add("json", "The line is no JSON object.");
      continue;
    }
    const r = minedLine.safeParse(v);
    if (r.success) parsed.push({ line: n + 1, l: r.data });
    else for (const f of new Set(r.error.issues.map((i) => String(i.path[0])))) add(f in v ? "invalid-field" : "missing-field", f, v.id);
  }

  // Each git command below reads all its input at once, or runs once per head: a process start is slow on Windows.
  const heads = [...new Set(parsed.map((p) => p.l.introHead))];
  console.error(`Repository ${o.at}: ${lines} lines at ${heads.length} heads.`);
  const hashes = ({ l }: { l: MinedLine }) => [l.introBase, l.introHead, l.fixCommit, ...(l.introMergedAs ? [l.introMergedAs] : [])];
  const placesOf = ({ l }: { l: MinedLine }) => [l.file, ...(l.alt ?? []).map((a) => a.file)].map((f) => `${l.introHead}:${f}`);
  // cat-file reads one name per line. A path with a line break gets no answer, so it counts as missing.
  const names = [...new Set(parsed.flatMap((p) => [...hashes(p).flatMap((c) => [c, `${c}^1`]), ...placesOf(p)]))].filter(
    (x) => !/[\r\n]/.test(x),
  );
  const found = names.length ? rows(await g(["cat-file", "--batch-check=%(objecttype) %(objectname)"], `${names.join("\n")}\n`)) : [];
  const objects = new Map(names.map((x, k) => [x, /^(commit|blob) ([0-9a-f]+)$/.exec(found[k] ?? "")]));
  const idOf = (type: "commit" | "blob", name: string) => {
    const x = objects.get(name);
    return x?.[1] === type ? (x[2] as string) : null;
  };
  const whole = parsed.filter((p) => hashes(p).every((c) => idOf("commit", c)));

  // The line count of each file, by blob. The random mark splits the output, because no size in bytes fits the decoded text.
  const blobs = [...new Set(whole.flatMap(placesOf).flatMap((x) => idOf("blob", x) ?? []))];
  const mark = `mark-${crypto.randomUUID()}`;
  const texts = blobs.length ? await g(["cat-file", `--batch=${mark} %(objectname)`], `${blobs.join("\n")}\n`) : "";
  const parts = texts.split(new RegExp(`(?:^|\n)${mark} [0-9a-f]+\n`)).slice(1);
  // git ends each object with a line break of its own. The split takes each one but the last.
  const totals = new Map(
    blobs.map((x, k) => [x, lineCount(k === blobs.length - 1 ? (parts[k] ?? "").replace(/\n$/, "") : (parts[k] ?? ""))]),
  );
  const linesAt = (head: string, path: string) => totals.get(idOf("blob", `${head}:${path}`) ?? "") ?? null;

  // The fixes that a head does not reach. rev-list gives everything that the fixes reach and the head does not.
  const safe = new Map(
    await Promise.all(
      [...new Set(whole.map((p) => p.l.introHead))].map(async (head) => {
        const fixes = [...new Set(whole.filter((p) => p.l.introHead === head).map((p) => p.l.fixCommit))];
        const out = new Set(rows(await g(["rev-list", "--stdin"], `${[...fixes, `^${head}`].join("\n")}\n`)));
        return [head, new Set(fixes.filter((x) => out.has(x)))] as const;
      }),
    ),
  );
  // The bases that a line can have. merge: the merge base of the head with the target branch before the merge, as the app uses it. The
  // target is the first parent of the merge, or the default branch of the clone for a PR that is not merged. null: no such base.
  const mergeBases = new Map<string, Promise<string | null>>();
  const basesOf = async (l: MinedLine): Promise<{ merge: string | null; parent: string | null }> => {
    const parent = idOf("commit", `${l.introHead}^1`);
    const tip = l.introMergedAs === null ? o.target : l.introMergedAs === l.introHead ? null : idOf("commit", `${l.introMergedAs}^1`);
    if (!tip) return { merge: null, parent };
    const key = `${tip} ${l.introHead}`;
    const found = mergeBases.get(key) ?? orNull(g(["merge-base", tip, l.introHead]));
    mergeBases.set(key, found);
    const merge = await found;
    // A target that already holds the head says nothing about the base.
    return { merge: merge === l.introHead ? null : merge, parent };
  };
  const knownBase = (l: MinedLine, b: { merge: string | null; parent: string | null }) =>
    l.introBase === b.merge || l.introBase === b.parent;
  // The one base of a head. A recorded base goes first: all lines with baseSource must name it, and it is a strict ancestor of the head.
  // Else the merge base of the first line that gives one, else the parent. null: no base.
  const recorded = Map.groupBy(
    parsed.map((p) => p.l).filter((l) => l.baseSource),
    (l) => l.introHead,
  );
  const baseOf = async (head: string): Promise<string | null> => {
    const named = new Set(recorded.get(head)?.map((l) => l.introBase));
    if (named.size) {
      const [base = ""] = named;
      const fits = named.size === 1 && base !== head && idOf("commit", base) !== null;
      return fits && (await orNull(g(["merge-base", "--is-ancestor", base, head]))) !== null ? base : null;
    }
    for (const { l } of whole.filter((p) => p.l.introHead === head)) {
      const b = await basesOf(l);
      if (b.merge && knownBase(l, b)) return b.merge;
    }
    return idOf("commit", `${head}^1`);
  };
  const headBases = new Map<string, Promise<string | null>>();

  const good: Passed[] = [];
  const checkLine = async ({ line, l }: { line: number; l: MinedLine }) => {
    const own: Problem[] = [];
    const add = (reason: Reason, detail: string) => own.push({ repo, line, id: l.id, reason, detail });
    if (!safe.get(l.introHead)?.has(l.fixCommit)) add("leak", "The fix is reachable from introHead.");
    const found = headBases.get(l.introHead) ?? baseOf(l.introHead);
    headBases.set(l.introHead, found);
    const base = await found;
    if (recorded.has(l.introHead)) {
      if (base === null || l.introBase !== base) {
        add(
          "base",
          base ? `The recorded base of this head is ${base}.` : "The recorded bases of this head differ, or one is no strict ancestor.",
        );
        return own;
      }
    } else {
      const bases = await basesOf(l);
      if (base === null || !knownBase(l, bases)) {
        add("base", `Merge base ${bases.merge ?? "unknown"}, parent ${bases.parent ?? "none"}.`);
        return own;
      }
    }
    const total = linesAt(l.introHead, l.file);
    if (total === null) add("place", "introHead has no such file.");
    else if (l.line < 1 || l.endLine < l.line || l.endLine > total) add("range", `The file has ${total} lines.`);
    else {
      const f = (await change(base, l.introHead)).files.find((x) => x.path === l.file);
      const near: [number, number] = [l.line - LOCAL_TOLERANCE, l.endLine + LOCAL_TOLERANCE];
      if (!f?.rows.some((r) => r.kind !== "ctx" && overlaps(near, [r.new, r.new])))
        add("place", `No changed line within ${LOCAL_TOLERANCE} lines.`);
    }
    for (const a of l.alt ?? []) {
      const n = linesAt(l.introHead, a.file);
      if (n === null || a.line < 1 || a.line > n) add("alt", "An alt place does not exist at introHead.");
    }
    if (!own.length) good.push({ repo, line, l, base, recorded: recorded.has(l.introHead), counted: counts(l, o.needValidated) });
    return own;
  };
  for (const p of parsed)
    if (!whole.includes(p)) {
      const missing = hashes(p).filter((c) => !idOf("commit", c));
      problems.push({ repo, line: p.line, id: p.l.id, reason: "missing-commit", detail: missing.join(", ") });
    }
  problems.push(...(await Promise.all(whole.map(checkLine))).flat());
  good.sort((a, b) => a.line - b.line);
  // Two fixes of one bug share a key. The first line that counts stays, else the first line.
  const kept = new Map<string, Passed>();
  for (const p of good.toSorted((a, b) => Number(b.counted) - Number(a.counted)))
    if (kept.has(p.l.bugKey))
      problems.push({ repo, line: p.line, id: p.l.id, reason: "duplicate", detail: "Another line has this bugKey." });
    else kept.set(p.l.bugKey, p);
  return { lines, problems, passed: good.filter((p) => kept.get(p.l.bugKey) === p) };
}

const readClones = (map: string) =>
  Object.entries(z.record(z.string().regex(/^[^\\/:]+$/), text).parse(JSON.parse(readFileSync(map, "utf8")))).map(
    ([repo, path]) => [repo, resolve(dirname(map), path)] as const,
  );

// Against a clone itself, the tool runs only rev-parse. Every other command runs in a temp repository that borrows its objects.
async function scan(folder: string, map: string, tmp: string, env: Record<string, string>, needValidated: boolean): Promise<Scan> {
  const all: Scan = { passed: [], problems: [], lines: 0, noInput: 0, noClone: 0, clones: new Map() };
  const clones = readClones(map);
  const names = new Set(clones.map(([repo]) => `${repo}.jsonl`));
  all.noClone = readdirSync(folder).filter((f) => f.endsWith(".jsonl") && !f.endsWith(".rejected.jsonl") && !names.has(f)).length;
  for (const [k, [repo, path]] of clones.entries()) {
    const input = join(folder, `${repo}.jsonl`);
    if (!existsSync(input)) {
      all.noInput++;
      continue;
    }
    const at = (args: string[]) => git(["-C", path, "rev-parse", ...args], { env });
    const objects = (await at(["--path-format=absolute", "--git-path", "objects"])).trim();
    const target = await orNull(at(["--verify", "-q", "refs/remotes/origin/HEAD^{commit}"]));
    const dir = join(tmp, `clone-${k}.git`);
    await borrowRepo(dir, [objects], env);
    const g = gitIn(dir, env);
    const changes = new Map<string, Promise<Change>>();
    const change = (base: string, head: string) => {
      const key = `${base} ${head}`;
      const c = changes.get(key) ?? changeOf(g, base, head);
      changes.set(key, c);
      return c;
    };
    const clone = { g, objects, change };
    all.clones.set(repo, clone);
    const r = await scanRepo(repo, readFileSync(input, "utf8"), { at: `${k + 1} of ${clones.length}`, clone, target, needValidated });
    all.lines += r.lines;
    all.problems.push(...r.problems);
    all.passed.push(...r.passed);
  }
  return all;
}

const tally = (xs: string[]) =>
  [...Map.groupBy(xs, (x) => x)]
    .map(([x, l]) => `${x} ${l.length}`)
    .sort()
    .join(", ") || "none";

// The cases of the lines that pass, one per introducing head.
type Mined = { id: string; repo: string; base: string; head: string; lines: Passed[]; change: Change; prs: ReadonlySet<number> };
const casesOf = (s: Scan): Promise<Mined[]> =>
  Promise.all(
    [...Map.groupBy(s.passed, (p) => `${p.repo} ${p.l.introHead}`).values()].map(async (lines) => {
      const { repo, base, l } = lines[0] as Passed;
      const head = l.introHead;
      const change = await (s.clones.get(repo) as Clone).change(base, head);
      const id = `mined-${sha(repo).slice(0, 8)}-${head.slice(0, 12)}-${base.slice(0, 8)}`;
      return { id, repo, base, head, lines, change, prs: new Set(lines.flatMap((p) => p.l.introPr ?? [])) };
    }),
  );
// The PR groups: cases of one PR or of one change, directly or through another case.
export function groupsOf(cases: Mined[]): Mined[][] {
  let groups: Mined[][] = [];
  for (const c of cases) {
    const one = (x: Mined) =>
      sameCommits(x.change, c.change) ||
      (x.repo === c.repo && (!x.prs.isDisjointFrom(c.prs) || sameContent(x.change.added, c.change.added)));
    const linked = groups.filter((g) => g.some(one));
    groups = [...groups.filter((g) => !linked.includes(g)), [...linked.flat(), c]];
  }
  return groups;
}
// sizes: the must-finds of each PR group.
function groupText(sizes: number[]): string {
  const all = sizes.reduce((a, b) => a + b, 0);
  const top = Math.max(0, ...sizes);
  return `PR groups with a must-find: ${sizes.filter(Boolean).length}. The largest has ${top} of ${all} must-finds (${all ? Math.round((100 * top) / all) : 0}%).`;
}

async function checkText(s: Scan): Promise<string> {
  // The names of missing and invalid fields come from the schema, so they show nothing of the data.
  const fields = (r: Reason) => tally(s.problems.filter((p) => p.reason === r).map((p) => p.detail));
  const counted = s.passed.filter((p) => p.counted);
  const recorded = s.passed.filter((p) => p.recorded);
  const sizes = groupsOf(await casesOf(s)).map((g) => g.flatMap((c) => c.lines).filter((p) => p.counted).length);
  const unknown = (k: "aiReviewed" | "caughtBy" | "publicUpstream") => counted.filter((p) => p.l[k] == null).length;
  const unsure = counted.filter((p) => !devOnly(p.l) && (p.l.publicUpstream == null || p.l.caughtBy == null)).length;
  return [
    `Mined lines: ${s.lines} in ${s.clones.size} repositories. Passed: ${s.passed.length}. Left out: ${s.lines - s.passed.length}.`,
    `Problems: ${tally(s.problems.map((p) => p.reason))}.`,
    `Missing fields: ${fields("missing-field")}. Invalid fields: ${fields("invalid-field")}.`,
    `Lines with a recorded base: ${recorded.length}, at ${new Set(recorded.map((p) => p.l.introHead)).size} heads.`,
    `Must-finds: ${counted.length}, at ${new Set(counted.map((p) => p.l.introHead)).size} heads. ${counted.filter((p) => devOnly(p.l)).length} of them are for the dev set only. Neutral: ${s.passed.length - counted.length}.`,
    groupText(sizes),
    `Unknown in the must-finds: aiReviewed ${unknown("aiReviewed")}, caughtBy ${unknown("caughtBy")}, publicUpstream ${unknown("publicUpstream")}. Holdout must-finds with an unknown publicUpstream or caughtBy: ${unsure}.`,
    `Must-finds by severity: ${tally(counted.map((p) => SEVERITY[p.l.severity]))}. By kind: ${tally(counted.map((p) => p.l.kind))}. By file: ${tally(counted.map((p) => fileKind(p.l.file)))}.`,
    `Repositories without a .jsonl file: ${s.noInput}. The .jsonl files without a clone in the map: ${s.noClone}.`,
  ].join("\n");
}

// ---------- The build ----------

// The PR text as of the head. A text that names a fix commit goes, also in its short form (7 or more characters).
function prOf(lines: Passed[], message: string): { from: "prText" | "message" | "dropped"; title: string; description: string } {
  const named = (t: string) =>
    (t.toLowerCase().match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((h) => lines.some((p) => p.l.fixCommit.startsWith(h)));
  const own = lines.some((p) => p.l.prTextRisk) ? undefined : lines.find((p) => p.l.prText?.trim())?.l.prText;
  for (const [from, t] of [
    ["prText", own],
    ["message", message],
  ] as const) {
    if (!t?.trim() || named(t)) continue;
    const [title = "", ...rest] = t.trim().split(/\r?\n/);
    return { from, title: title.trim(), description: rest.join("\n").trim() };
  }
  return { from: "dropped", title: "Change", description: "" };
}

const place = (path: string, line: number, end = line) => ({ path, side: "new" as const, lines: [line, end] as [number, number] });
const altOf = (l: MinedLine) => (l.alt ?? []).map((a) => place(a.file, a.line));
const textOf = (l: MinedLine) => ({ note: `Mined bug ${l.id}.`, text: l.bug, category: l.kind, source: "mined" as const });

type Built = {
  manifest: Manifest & { mined: MinedCounts };
  perRepo: number[];
  baseCases: number;
  known: number;
  twoGroups: number;
  noMustFind: number;
  inBase: number;
  joinedDev: number;
  texts: string[];
  sizes: number[];
};

async function build(s: Scan, clones: string[], old: Frozen, out: string, tmp: string, env: Record<string, string>): Promise<Built> {
  mkdirSync(join(out, "cases"), { recursive: true });
  mkdirSync(join(out, "bundles"), { recursive: true });
  copyCases(old, out);
  const written: { id: string; hash: string }[] = [...old.cases];

  // The base cases with their changes. A base bundle can hold commits that the clone lost, so each range is read from its own bundle. The
  // repository of a base case is not known, so only its commits and its content link it to a mined case.
  const baseCases = loadCases("all", join(old.dir, "cases"));
  const groupOf = (c: EvalCase) => c.group ?? c.id;
  const urls = new Map<string, string>();
  for (const c of baseCases) {
    if (!c.local) throw new Error(`Base case ${c.id} has no bundle.`);
    // Each range is read by its hashes, so one fetch of a bundle is enough for all its cases.
    if (!urls.has(c.local.bundle)) await bundleRepo(c.local, tmp, urls);
  }
  const present = await Promise.all(
    baseCases.map(async (c) => {
      const { bundle, base, head } = c.local as NonNullable<EvalCase["local"]>;
      return { group: groupOf(c), change: await changeOf(gitIn(urls.get(bundle) as string, env), base, head) };
    }),
  );
  const groups = groupsOf(await casesOf(s));

  const n = { known: 0, twoGroups: 0, noMustFind: 0, inBase: 0, joinedDev: 0 };
  const m: MinedCounts = {
    cases: 0,
    bugs: 0,
    neutral: 0,
    holdout: { bugs: 0, groups: 0 },
    dev: { bugs: 0, groups: 0 },
    joined: { bugs: 0, groups: 0 },
  };
  const perRepo = new Map(clones.map((r) => [r, 0]));
  const texts: string[] = [];
  const sizes: number[] = [];
  let bundles = 0;
  for (const list of groups) {
    const joined = new Set(
      present
        .filter((b) => list.some((c) => sameCommits(b.change, c.change) || sameContent(b.change.added, c.change.added)))
        .map((b) => b.group),
    );
    // Two groups of the base set can be in two splits, and a base case keeps its group.
    if (joined.size > 1) {
      n.twoGroups += list.length;
      continue;
    }
    const [baseGroup] = joined;
    const siblings = baseCases.filter((c) => groupOf(c) === baseGroup);
    const dev =
      baseGroup === undefined ? list.some((c) => c.lines.some((p) => p.counted && devOnly(p.l))) : siblings.some((c) => c.split === "dev");
    const first = list
      .flatMap((c) => c.lines.map((p) => p.l.introPr ?? Number.POSITIVE_INFINITY))
      .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
    const own = Number.isFinite(first) ? `pr${first}` : (list.map((c) => c.head.slice(0, 12)).sort()[0] as string);
    const group = baseGroup ?? `mined-${sha(list[0]?.repo ?? "").slice(0, 8)}-${own}`;
    let groupBugs = 0;
    for (const c of list) {
      if (old.cases.some((w) => w.id === c.id)) {
        n.inBase++;
        continue;
      }
      const clone = s.clones.get(c.repo) as Clone;
      // The places of the known bugs of the group, as they are and moved to this head.
      const known: { path: string; lines: [number, number] }[] = [];
      for (const b of siblings) {
        const places = [...b.bugs.flatMap((x) => [x, ...(x.alt ?? [])]), ...(b.human ?? [])].filter((x) => x.side === "new");
        if (!b.local || !places.length) continue;
        const both = join(tmp, `both-${bundles++}.git`);
        await borrowRepo(both, [clone.objects, join(urls.get(b.local.bundle) as string, "objects")], env);
        const moved = parseDiff(await git(["--git-dir", both, "diff", ...diffArgs, b.local.head, c.head], { env }));
        known.push(...places.flatMap((x) => [x, mapSpot(moved, x) ?? x]));
      }
      const fresh = c.lines.filter(
        ({ l }) =>
          ![place(l.file, l.line, l.endLine), ...altOf(l)].some((a) =>
            known.some((b) => b.path === a.path && overlaps([a.lines[0] - LOCAL_TOLERANCE, a.lines[1] + LOCAL_TOLERANCE], b.lines)),
          ),
      );
      n.known += c.lines.length - fresh.length;
      const bugs: EvalBug[] = [];
      const extras: EvalExtra[] = [];
      for (const { l, counted } of fresh) {
        // The split of a present group is not this build's choice, so a dev bug there counts only when the group is dev for sure.
        const barred = counted && baseGroup !== undefined && !dev && devOnly(l);
        if (barred) n.joinedDev++;
        const at = place(l.file, l.line, l.endLine);
        const alt = altOf(l);
        // An extra has no alt places, so each place is one extra.
        if (!counted || barred) extras.push(...[at, ...alt].map((p) => ({ ...p, ...textOf(l) })));
        else
          bugs.push({
            id: `mined-${sha(`${c.repo}\n${l.bugKey}`).slice(0, 12)}`,
            ...at,
            ...(alt.length > 0 && { alt }),
            severityMin: SEVERITY[l.severity],
            module: "core",
            ...textOf(l),
            origin: "fix",
          });
      }
      if (!bugs.length) {
        n.noMustFind++;
        continue;
      }
      const { from, ...pr } = prOf(c.lines, await clone.g(["log", "-1", "--format=%B", c.head]));
      texts.push(from);
      const { files } = c.change;
      const changedLines = files.reduce((k, f) => k + f.rows.filter((r) => r.kind !== "ctx").length, 0);
      // One bundle per case. A bundle of the whole repository also holds the later heads, and with them the fix.
      const bundle = `${sha(`mined ${c.id}`).slice(0, 16)}.bundle`;
      if (old.bundles.includes(bundle)) throw new Error(`The base set already has a bundle for ${c.id}.`);
      await writeBundle(join(tmp, `${bundle}.git`), clone.objects, [c.base, c.head], join(out, "bundles", bundle), env);
      const file = localCaseFile.parse({
        id: c.id,
        title: pr.title,
        language: (c.lines.find((p) => p.counted) ?? c.lines[0])?.l.language || "unknown",
        pr,
        tasks: [],
        bugs,
        traps: [],
        extras,
        human: [],
        bundle: { file: bundle, base: c.base, head: c.head },
        changedLines,
        rules: LOCAL_RULES,
        group,
        hasTask: false,
        large: changedLines >= REVIEWER_MIN_LINES || files.length >= REVIEWER_MIN_FILES,
        ...(dev && { split: "dev" }),
      });
      const json = `${JSON.stringify(file, null, 2)}\n`;
      mkdirSync(join(out, "cases", c.id));
      writeFileSync(join(out, "cases", c.id, "case.json"), json);
      written.push({ id: c.id, hash: sha(json) });
      m.cases++;
      m.neutral += extras.length;
      groupBugs += bugs.length;
      perRepo.set(c.repo, (perRepo.get(c.repo) ?? 0) + bugs.length);
    }
    if (!groupBugs) continue;
    sizes.push(groupBugs);
    const to = baseGroup !== undefined ? m.joined : dev ? m.dev : m.holdout;
    to.bugs += groupBugs;
    to.groups++;
    m.bugs += groupBugs;
  }

  const fingerprint = setFingerprint(written);
  const was = JSON.parse(readFileSync(join(old.dir, "MANIFEST.json"), "utf8")) as Manifest;
  const { cases: c, bugs, extras, repositories } = was.counts;
  const manifest = {
    ...was,
    createdAt: new Date().toISOString(),
    fingerprint,
    counts: {
      ...was.counts,
      cases: c + m.cases,
      bugs: bugs + m.bugs,
      extras: extras + m.neutral,
      // A repository of the base set is not known by name, so a repository in both counts twice.
      repositories: repositories + [...perRepo.values()].filter(Boolean).length,
    },
    frozen: {
      cases: old.cases.length,
      rereview: old.rereview.length,
      bundles: old.bundles.length,
      newer: 0,
      ids: old.cases.map((w) => w.id).sort(),
    },
    mined: m,
  };
  copyLabels(old, out, fingerprint);
  writeFileSync(join(out, "MANIFEST.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, perRepo: [...perRepo.values()], baseCases: old.cases.length, texts, sizes, ...n };
}

function buildText(b: Built, s: Scan): string {
  const { mined: m, fingerprint } = b.manifest;
  const part = (x: { bugs: number; groups: number }) => `${x.bugs} must-finds in ${x.groups} PR groups`;
  return [
    `Mined set: ${m.cases} new cases with ${m.bugs} must-finds and ${m.neutral} neutral places. The ${b.baseCases} cases of the base set are byte copies.`,
    `Holdout: ${part(m.holdout)}. Dev: ${part(m.dev)}. In PR groups of the base set, which keep their split: ${part(m.joined)}.`,
    groupText(b.sizes),
    `Must-finds per repository, in the order of the clones map: ${b.perRepo.join(", ") || "none"}.`,
    `Left out: ${s.lines - s.passed.length} lines that fail the check, ${b.known} bugs that the base set has, ${b.noMustFind} cases with no must-find, ${b.twoGroups} cases in two PR groups of the base set, ${b.inBase} cases that the base set has.`,
    `Dev-only bugs in PR groups of the base set, neutral there: ${b.joinedDev}.`,
    `PR text: ${tally(b.texts)}.`,
    `Fingerprint: ${fingerprint.slice(0, 12)}. MANIFEST.json holds the counts.`,
  ].join("\n");
}

// ---------- The CLI ----------

// Why a build cannot write to out, or null.
async function outRefusal(out: string, base: string): Promise<string | null> {
  if (existsSync(out)) return "Refused: the --out folder exists. Pick a new folder.";
  if (isInside(out, base) || isInside(base, out)) return "Refused: one of --out and --base lies inside the other.";
  if (liveFolders().some((d) => isInside(out, d))) return "Refused: --out is inside the live data folder of the app.";
  if (isInside(out, REPO) && !(await ignored(out))) return "Refused: --out is inside this repository, and git does not ignore it.";
  return null;
}

export async function main(argv: string[]): Promise<number> {
  let cmd: string | undefined;
  let folder: string;
  let v: { clones?: string; base?: string; out?: string; "need-validated"?: boolean };
  try {
    const p = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        clones: { type: "string" },
        base: { type: "string" },
        out: { type: "string" },
        "need-validated": { type: "boolean" },
      },
    });
    v = p.values;
    cmd = p.positionals[0];
    folder = resolve(p.positionals[1] ?? "");
    const build = cmd === "build";
    if (p.positionals.length !== 2 || !v.clones || (!build && cmd !== "check") || !!v.base !== build || !!v.out !== build)
      throw new Error("Wrong command or options.");
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const clones = resolve(v.clones);
  if (!existsSync(folder) || !existsSync(clones)) {
    console.error("The input folder or the --clones file does not exist.");
    return 2;
  }
  if (isInside(folder, REPO) && !(await ignored(folder))) {
    console.error("Refused: the input folder is inside this repository, and git does not ignore it.");
    return 2;
  }
  const out = v.out === undefined ? null : resolve(v.out);
  let old: Frozen | null = null;
  if (out !== null) {
    const refused = await outRefusal(out, resolve(v.base as string));
    if (refused) {
      console.error(refused);
      return 2;
    }
    try {
      old = readFrozen(resolve(v.base as string));
    } catch {
      console.error("Refused: --base must name the folder of a whole eval:local or eval:mined build. A seeded set is no base.");
      return 2;
    }
  }
  const tmp = mkdtempSync(join(tmpdir(), "rl-eval-mined-"));
  try {
    const empty = join(tmp, "empty.gitconfig");
    writeFileSync(empty, "");
    const env = gitEnv(empty);
    const s = await scan(folder, clones, tmp, env, v["need-validated"] === true);
    if (out === null || old === null) {
      writeFileSync(join(folder, PROBLEMS_FILE), `${JSON.stringify(s.problems, null, 2)}\n`);
      console.log(`${await checkText(s)}\nThe problem list is ${PROBLEMS_FILE} in the input folder.`);
      return 0;
    }
    const names = readClones(clones).map(([repo]) => repo);
    console.log(buildText(await build(s, names, old, out, tmp, env), s));
    return 0;
  } catch (e) {
    // out did not exist before this run, so it holds only the files of the failed build.
    if (out !== null) removePathSync(out);
    // A git or schema error can hold a path, a name, or a text of the data.
    writeFileSync(join(folder, ERROR_FILE), `${(e as Error).stack ?? e}\n`);
    console.error(`The ${cmd} failed. ${ERROR_FILE} in the input folder holds the error. Do not paste it.`);
    return 1;
  } finally {
    removePathSync(tmp);
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
