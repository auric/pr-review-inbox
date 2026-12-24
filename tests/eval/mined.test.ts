// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/bug-set.md WP-BS1: eval:mined checks mined lines and builds cases from them. A synthetic temp repository, a base
// set made here, the fake CLI, no network.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { caseNames, type LocalCaseFile, loadCases, localCaseFile, NAMING, setFingerprint } from "../../scripts/eval/cases";
import { type Manifest, readFrozen, writeBundle } from "../../scripts/eval/local";
import { ERROR_FILE, GIT_AT_ONCE, groupsOf, limited, main, PROBLEMS_FILE, sameContent } from "../../scripts/eval/mined";
import { type EvalResult, mustFind, score } from "../../scripts/eval/score";
import { git, gitEnv } from "../../src/server/review/git";
import { claudeStream } from "../support/review-fixture";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/mined.ts", import.meta.dir)}`);

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const TMP = mkdtempSync(join(tmpdir(), "rl-eval-mined-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

// The output may show none of these: the repository name, the path, the PR title, the bug text, and the bug key.
const REPO = "quokkarepo";
const PATH = "src/zebra.ts";
const SECRETS = [REPO, "zebra", "SECRETTITLE", "SECRETBUG", "secretkey", "extra-file", "grown-file", "side-file", "late-file"];

let env: Record<string, string>;
let clone = "";
let base = "";
let clones = "";
const h: Record<string, string> = {};
const at = (name: string) => h[name] as string;
let runs = 0;

const g = (args: string[], stdin?: string) => git(["-C", clone, ...args], { env, stdin });
const grown = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `export const g${from + k} = 1;\n`).join("");
const fileOf = (changed: Record<number, string>) =>
  `${Array.from({ length: 60 }, (_, k) => `export const v${k + 1} = ${changed[k + 1] ?? k + 1};`).join("\n")}\n`;

// The history of main, oldest first: c0, t1, mergeA (a1, a2), fixA, mergeB (b1, b2), fixB, squash, fixS, copied, fixC, grown, fixG.
// a1 changes line 10, a2 line 20, b1 lines 30 and 31, b2 line 50, and squash line 40. copied adds a file with the change of the commit
// other, which main does not hold. grown is a squash commit of a PR whose earlier head is the commit early, which main does not hold: it
// keeps 5 of the 10 lines that early adds. The PR P (p1, p2) started at the commit side of a side branch. The branch was then rewritten:
// rewritten starts at c0 again, and mergeP merges the PR into it. So git gives c0 as the merge base, and only a line can name side.
async function makeClone() {
  clone = join(TMP, "clone");
  mkdirSync(clone);
  const empty = join(TMP, "empty.gitconfig");
  writeFileSync(empty, "");
  env = gitEnv(empty);
  await g(["init", "-q", "--template=", "-b", "main"]);
  // One fast-import (git-fast-import(1)) makes all commits: a process start is slow on Windows. A commit has the tree of its first
  // parent, then its lines of PATH and its files. Each commit has a branch of its name, so git log finds it.
  const made = new Map<string, { mark: number; lines: Record<number, string> }>();
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const who = "Eval Author <eval@example.invalid> 1767225600 +0000";
  let stream = "";
  const commit = (
    name: string,
    parents: string[],
    change: Record<number, string> = {},
    files: Record<string, string> = {},
    message = `Commit ${name} SECRETTITLE\n\nBody of ${name}.\n`,
  ) => {
    const [first, second] = parents.map((x) => made.get(x) as { mark: number; lines: Record<number, string> });
    const lines = { ...first?.lines, ...change };
    const mark = made.size + 1;
    made.set(name, { mark, lines });
    stream += `commit refs/heads/${name}\nmark :${mark}\nauthor ${who}\ncommitter ${who}\n${data(message)}`;
    if (first) stream += `from :${first.mark}\n`;
    if (second) stream += `merge :${second.mark}\n`;
    for (const [f, text] of Object.entries({ [PATH]: fileOf(lines), ...files })) stream += `M 100644 inline ${f}\n${data(text)}`;
  };
  const merge = (name: string, parents: [string, string], files: Record<string, string> = {}) =>
    commit(name, parents, made.get(parents[1])?.lines, files, `Merge ${name}\n`);
  const extra = { "extra-file.ts": "export const extra = 1;\nexport const more = 2;\n" };
  commit("c0", []);
  commit("other", ["c0"], {}, extra);
  commit("early", ["c0"], {}, { "grown-file.ts": grown(1, 10) });
  commit("side", ["c0"], {}, { "side-file.ts": "export const side = 1;\n" });
  commit("p1", ["side"], {}, { "late-file.ts": grown(1, 3) });
  commit("p2", ["p1"], {}, { "late-file.ts": grown(1, 6) });
  commit("rewritten", ["c0"], {}, { "side-file.ts": "export const side = 2;\n" });
  merge("mergeP", ["rewritten", "p2"], { "late-file.ts": grown(1, 6) });
  commit("fixP", ["mergeP"], {}, { "late-file.ts": grown(1, 4) });
  commit("a1", ["c0"], { 10: "bad10" });
  commit("a2", ["a1"], { 20: "bad20" });
  commit("t1", ["c0"], {}, { "other.ts": "export const t = 1;\n" });
  merge("mergeA", ["t1", "a2"]);
  commit("fixA", ["mergeA"], { 10: "good10", 20: "good20" });
  commit("b1", ["fixA"], { 30: "bad30", 31: "bad31" });
  commit("b2", ["b1"], { 50: "bad50" });
  merge("mergeB", ["fixA", "b2"]);
  commit("fixB", ["mergeB"], { 30: "good30", 50: "good50" });
  commit("squash", ["fixB"], { 40: "bad40" });
  commit("fixS", ["squash"], { 40: "good40" });
  commit("copied", ["fixS"], {}, extra);
  commit("fixC", ["copied"], {}, { "extra-file.ts": "export const extra = 3;\n" });
  commit("grown", ["fixC"], {}, { "grown-file.ts": grown(6, 24) });
  commit("fixG", ["grown"], {}, { "grown-file.ts": grown(7, 24) });
  await g(["fast-import", "--quiet"], stream);
  for (const x of (await g(["log", "--all", "--format=%H %s"])).trim().split("\n")) h[x.split(" ")[2] as string] = x.slice(0, 40);
}

const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

// The base set: pr7 at a1 with the bug on line 10, pr8 at the commit "other", which main holds only as the commit "copied", and pr9 at the
// commit "early".
async function makeBase(split?: "dev") {
  const set = mkdtempSync(join(TMP, "base-"));
  mkdirSync(join(set, "bundles"));
  const file = "0123456789abcdef.bundle";
  await writeBundle(
    join(set, "work.git"),
    join(clone, ".git", "objects"),
    [at("c0"), at("a1"), at("other"), at("early")],
    join(set, "bundles", file),
    env,
  );
  rmSync(join(set, "work.git"), { recursive: true });
  const written: { id: string; hash: string }[] = [];
  const add = (id: string, group: string, head: string, bugs: LocalCaseFile["bugs"]) => {
    const c = localCaseFile.parse({
      id,
      title: "Base case",
      language: "unknown",
      pr: { title: "Base case", description: "" },
      bugs,
      traps: [],
      extras: [],
      human: [],
      tasks: [],
      bundle: { file, base: at("c0"), head },
      changedLines: 2,
      group,
      ...(split && { split }),
    });
    // The space at the end shows a case that a build writes again.
    const text = `${JSON.stringify(c)} \n`;
    mkdirSync(join(set, "cases", id), { recursive: true });
    writeFileSync(join(set, "cases", id, "case.json"), text);
    written.push({ id, hash: sha(text) });
  };
  add("pr7-a", "pr7", at("a1"), [
    { id: "item-1", path: PATH, side: "new", lines: [10, 10], severityMin: "major", module: "core", note: "Known.", origin: [] },
  ]);
  add("pr8-a", "pr8", at("other"), []);
  add("pr9-a", "pr9", at("early"), []);
  mkdirSync(join(set, "labels"));
  writeFileSync(join(set, "labels", "scope.json"), JSON.stringify({ format: 1, cases: {} }));
  const counts = { cases: 3, runs: 3, repositories: 1, bugs: 1, traps: 0, extras: 0, human: 0 };
  writeFileSync(join(set, "MANIFEST.json"), JSON.stringify({ format: 1, fingerprint: setFingerprint(written), counts }));
  return set;
}

type Line = Record<string, unknown>;
// A line on line 30 of the PR B, found later by a person.
const mined = (key: string, over: Line = {}): Line => ({
  id: `${REPO}-${key}`,
  repo: REPO,
  source: "A",
  introPr: 12,
  introBase: at("fixA"),
  introHead: at("b2"),
  introMergedAs: at("mergeB"),
  introFiles: 1,
  introChangedLines: 6,
  introDate: "2026-01-01",
  fixCommit: at("fixB"),
  fixPr: null,
  fixDate: "2026-01-02",
  file: PATH,
  line: 30,
  endLine: 31,
  language: "typescript",
  kind: "logic",
  severity: "high",
  bug: `SECRETBUG ${key}.`,
  bugKey: `secretkey-${key}`,
  evidence: "Read both diffs.",
  visibleIn: "diff",
  confidence: "high",
  reviewerCaught: false,
  caughtBy: "later",
  aiReviewed: false,
  link: "reading",
  publicUpstream: false,
  ...over,
});
const prA = (over: Line = {}): Line => ({
  introPr: 11,
  introBase: at("c0"),
  introHead: at("a2"),
  introMergedAs: at("mergeA"),
  fixCommit: at("fixA"),
  line: 20,
  endLine: 20,
  ...over,
});
const squash = (over: Line = {}): Line => ({
  introPr: 13,
  introBase: at("fixB"),
  introHead: at("squash"),
  introMergedAs: at("squash"),
  fixCommit: at("fixS"),
  line: 40,
  endLine: 40,
  ...over,
});
// A line on line 5 of the PR P, with the base from the pull request activity.
const late = (over: Line = {}): Line => ({
  introPr: 15,
  introBase: at("side"),
  introHead: at("p2"),
  introMergedAs: at("mergeP"),
  fixCommit: at("fixP"),
  file: "late-file.ts",
  line: 5,
  endLine: 5,
  baseSource: "pr",
  ...over,
});

const inputs = (lines: (Line | string)[]) => {
  const folder = join(TMP, `in-${runs++}`);
  mkdirSync(folder);
  writeFileSync(join(folder, `${REPO}.jsonl`), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  return folder;
};
async function run(argv: string[]) {
  const out: string[] = [];
  const spies = (["log", "error"] as const).map((k) =>
    spyOn(console, k).mockImplementation((...a: unknown[]) => {
      out.push(a.join(" "));
    }),
  );
  let code: number;
  try {
    code = await main(argv);
  } finally {
    for (const s of spies) s.mockRestore();
  }
  const text = out.join("\n");
  for (const s of [...SECRETS, ...Object.values(h)]) expect(text).not.toContain(s);
  return { code, text };
}
const check = async (lines: (Line | string)[], ...flags: string[]) => {
  const folder = inputs(lines);
  const r = await run(["check", folder, "--clones", clones, ...flags]);
  const problems = JSON.parse(readFileSync(join(folder, PROBLEMS_FILE), "utf8")) as { line: number; reason: string; detail: string }[];
  return { ...r, problems: problems.map((p) => `${p.line} ${p.reason}`).sort() };
};
const build = async (lines: Line[], o: { set?: string; flags?: string[] } = {}) => {
  const folder = inputs(lines);
  const out = join(TMP, `out-${runs++}`);
  const r = await run(["build", folder, "--clones", clones, "--base", o.set ?? base, "--out", out, ...(o.flags ?? [])]);
  const cases = existsSync(out) ? loadCases("all", join(out, "cases")).filter((c) => c.id.startsWith("mined-")) : [];
  return { ...r, folder, out, cases };
};
const commitsIn = async (bundle: string) => {
  const bare = join(TMP, `bare-${runs++}.git`);
  await git(["init", "-q", "--bare", "--template=", bare], { env });
  await git(["--git-dir", bare, "fetch", "-q", bundle, "+refs/*:refs/*"], { env });
  return (await git(["--git-dir", bare, "rev-list", "--all"], { env })).trim().split("\n").sort();
};
const files = (root: string, dir = root): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory() ? files(root, join(dir, f.name)) : [relative(root, join(dir, f.name)).replaceAll("\\", "/")],
  );
const snapshot = (root: string) => Object.fromEntries(files(root).map((f) => [f, sha(readFileSync(join(root, f)))]));

beforeAll(async () => {
  await makeClone();
  base = await makeBase();
  clones = join(TMP, "clones.json");
  // A relative clone folder starts at the map file.
  writeFileSync(clones, JSON.stringify({ [REPO]: "clone", unmined: "clone" }));
}, SLOW);

describe("check", () => {
  test(
    "each rule refuses its line, and the output holds totals only",
    async () => {
      const { bugKey: _, ...noKey } = mined("nokey");
      const r = await check([
        mined("good"),
        "not json",
        noKey,
        mined("kind", { kind: "style" }),
        mined("old-alt", { altFile: PATH }),
        mined("commit", { fixCommit: "f".repeat(40) }),
        mined("base", { introBase: at("c0") }),
        mined("range", { endLine: 999 }),
        mined("far", { line: 5, endLine: 6 }),
        mined("file", { file: "src/none.ts" }),
        mined("alt", { alt: [{ file: PATH, line: 999 }] }),
        mined("good"),
      ]);
      console.log(`Sample check stdout:\n${r.text}`);
      expect(r.code).toBe(0);
      expect(r.problems).toEqual(
        [
          "2 json",
          "3 missing-field",
          "4 invalid-field",
          "5 missing-field",
          "6 missing-commit",
          "7 base",
          "8 range",
          "9 place",
          "10 place",
          "11 alt",
          "12 duplicate",
        ].sort(),
      );
      expect(r.text).toContain("Mined lines: 12 in 1 repositories. Passed: 1. Left out: 11.");
      expect(r.text).toContain("Missing fields: alt 1, bugKey 1. Invalid fields: kind 1.");
      expect(r.text).toContain("Must-finds: 1, at 1 heads.");
      expect(r.text).toContain("Repositories without a .jsonl file: 1.");
    },
    SLOW,
  );

  test(
    "leak: a fix that the introducing head reaches is refused",
    async () => {
      // fixA is under the PR B, and a head reaches itself.
      const r = await check([mined("leak", { fixCommit: at("fixA") }), mined("self", { fixCommit: at("b2") }), mined("good")]);
      expect(r.problems).toEqual(["1 leak", "2 leak"]);
      expect(r.text).toContain("Problems: leak 2.");
    },
    SLOW,
  );

  test(
    "base: the merge base before the merge, or the parent of the head",
    async () => {
      const r = await check([
        mined("merge-base"),
        mined("parent", { introBase: at("b1"), line: 50, endLine: 50 }),
        mined("squash", squash()),
        // Without the merge commit, main already holds the head, so only the parent is known.
        mined("no-merge", { introMergedAs: null }),
        mined("target-tip", prA({ introBase: at("t1") })),
      ]);
      expect(r.problems).toEqual(["4 base", "5 base"]);
    },
    SLOW,
  );

  test(
    "recorded base: a strict ancestor of the head passes with baseSource, and all lines of the head must agree with it",
    async () => {
      const git = { baseSource: undefined };
      const alone = await check([mined("git-only", late(git))]);
      expect(alone.problems).toEqual(["1 base"]);
      expect(alone.text).toContain("Lines with a recorded base: 0, at 0 heads.");
      const r = await check([
        mined("recorded", late()),
        mined("same", late(git)),
        // Without the field, git accepts the parent. This head has a recorded base.
        mined("parent", late({ ...git, introBase: at("p1") })),
        // The diff starts at the recorded base, so a change of the side branch is no change of the case.
        mined("side", late({ file: "side-file.ts", line: 1, endLine: 1 })),
        mined("one", late({ introHead: at("p1"), line: 2, endLine: 2 })),
        mined("two", late({ introHead: at("p1"), line: 2, endLine: 2, introBase: at("c0") })),
        mined("later", { baseSource: "pr", introBase: at("squash") }),
        mined("self", squash({ baseSource: "pr", introBase: at("squash") })),
        mined("source", late({ baseSource: "guess" })),
      ]);
      expect(r.problems).toEqual(["3 base", "4 place", "5 base", "6 base", "7 base", "8 base", "9 invalid-field"]);
      expect(r.text).toContain("Lines with a recorded base: 2, at 1 heads.");
    },
    SLOW,
  );

  test(
    "one head has one base: a line that knows only the parent is checked at the merge base of the other lines",
    async () => {
      // b1 changed line 30, so the diff from the parent of b2 does not hold it.
      const parent = mined("parent", { introMergedAs: null, introBase: at("b1") });
      expect((await check([parent])).problems).toEqual(["1 place"]);
      expect((await check([parent, mined("merge")])).problems).toEqual([]);
    },
    SLOW,
  );

  // docs/plans/review-v2/tests-and-docs.md WP-TD2.
  test(
    "the kind doc passes, and the must-finds count by kind of file",
    async () => {
      const r = await check([mined("code"), mined("doc", { kind: "doc" }), mined("low", { severity: "low" })]);
      expect(r.problems).toEqual([]);
      expect(r.text).toContain("Must-finds: 2, at 1 heads.");
      expect(r.text).toContain("By kind: doc 1, logic 1. By file: product 2.");
    },
    SLOW,
  );

  test(
    "a neighbor of the diff passes up to 3 lines away",
    async () => {
      const r = await check([mined("near", { line: 34, endLine: 34 }), mined("far", { line: 35, endLine: 35 })]);
      expect(r.problems).toEqual(["2 place"]);
    },
    SLOW,
  );

  test(
    "--need-validated and a validated field that is not true take a bug out of the must-finds",
    async () => {
      const lines = [mined("none"), mined("yes", { validated: true }), mined("no", { validated: false })];
      expect((await check(lines)).text).toContain("Must-finds: 2, at 1 heads. 0 of them are for the dev set only. Neutral: 1.");
      expect((await check(lines, "--need-validated")).text).toContain("Must-finds: 1, at 1 heads.");
    },
    SLOW,
  );
});

describe("totals, groups, and the git limit", () => {
  test(
    "an unknown publicUpstream, caughtBy, or aiReviewed keeps the bug in the holdout, and the totals count it",
    async () => {
      const { publicUpstream: _, caughtBy: __, ...bare } = mined("bare");
      const lines = [bare, mined("nulls", { publicUpstream: null, caughtBy: null, aiReviewed: null }), mined("known")];
      const r = await check([...lines, mined("ai", { caughtBy: null, aiReviewed: true })]);
      expect(r.problems).toEqual([]);
      expect(r.text).toContain("Must-finds: 4, at 1 heads. 1 of them are for the dev set only.");
      expect(r.text).toContain("Unknown in the must-finds: aiReviewed 1, caughtBy 3, publicUpstream 2.");
      expect(r.text).toContain("Holdout must-finds with an unknown publicUpstream or caughtBy: 2.");
    },
    SLOW,
  );

  test(
    "the share of the largest PR group, and a progress line per repository",
    async () => {
      const lines = [mined("a"), mined("b"), mined("early", { introHead: at("b1"), introPr: null }), mined("s", squash())];
      const r = await check(lines);
      expect(r.text).toContain("Repository 1 of 2: 4 lines at 3 heads.");
      expect(r.text).toContain("PR groups with a must-find: 2. The largest has 3 of 4 must-finds (75%).");
    },
    SLOW,
  );

  test("at most 4 git processes run at once, and a failed one frees its place", async () => {
    let now = 0;
    let top = 0;
    const run = limited(GIT_AT_ONCE);
    const jobs = Array.from({ length: 20 }, (_, k) =>
      run(async () => {
        top = Math.max(top, ++now);
        await Bun.sleep(1);
        now--;
        if (k % 3 === 0) throw new Error("no");
        return k;
      }),
    );
    expect((await Promise.allSettled(jobs)).filter((x) => x.status === "fulfilled")).toHaveLength(13);
    expect([GIT_AT_ONCE, top]).toEqual([4, 4]);
  });

  test("sameContent: 40% of the lines of the smaller diff, and at least 5 lines or all of them", () => {
    const lines = (from: number, n: number) => new Set(Array.from({ length: n }, (_, k) => `${from + k}`));
    expect(sameContent(lines(0, 20), lines(12, 60))).toBe(true);
    expect(sameContent(lines(0, 20), lines(13, 60))).toBe(false);
    expect(sameContent(lines(12, 60), lines(0, 20))).toBe(true);
    // 4 of 6 lines is over 40%, but short diffs of one file can share common lines.
    expect(sameContent(lines(0, 6), lines(2, 40))).toBe(false);
    expect(sameContent(lines(0, 3), lines(0, 40))).toBe(true);
    expect(sameContent(lines(0, 3), lines(1, 40))).toBe(false);
    expect(sameContent(new Set(), lines(0, 40))).toBe(false);
  });

  test("mined cases of two repositories are two PR groups, also with the same PR number and the same lines", () => {
    const kase = (id: string, repo: string, pr: number, key: string) => ({
      id,
      repo,
      base: "",
      head: id,
      lines: [],
      change: { files: [], keys: new Set([key]), added: new Set(["a", "b"]) },
      prs: new Set([pr]),
    });
    const ids = (list: ReturnType<typeof kase>[]) => groupsOf(list).map((x) => x.map((c) => c.id));
    expect(ids([kase("1", "x", 7, "k1"), kase("2", "y", 7, "k2")])).toEqual([["1"], ["2"]]);
    expect(ids([kase("1", "x", 7, "k1"), kase("2", "x", 8, "k2")])).toEqual([["1", "2"]]);
    // A fork shares the commits.
    expect(ids([kase("1", "x", 7, "k1"), kase("2", "y", 8, "k1")])).toEqual([["1", "2"]]);
  });
});

describe("build", () => {
  test(
    "one case per head with its must-finds, its neutral bugs, and a bundle without the fix; the base set keeps its bytes",
    async () => {
      const before = snapshot(base);
      const r = await build([
        mined("one", { prText: "SECRETTITLE PR B\n\nWhat it does.", alt: [{ file: PATH, line: 1 }] }),
        mined("two", { severity: "medium", line: 50, endLine: 50 }),
        mined("low", { severity: "low", alt: [{ file: PATH, line: 3 }] }),
        mined("outside", { visibleIn: "outside" }),
        mined("unsure", { confidence: "low" }),
        mined("two", { fixCommit: at("fixS") }),
      ]);
      console.log(`Sample build stdout:\n${r.text}`);
      expect(r.code).toBe(0);
      const [c, ...rest] = r.cases;
      expect(rest).toEqual([]);
      expect(c).toMatchObject({
        pr: { title: "SECRETTITLE PR B", description: "What it does." },
        language: "typescript",
        tasks: [],
        hasTask: false,
        changedLines: 6,
        local: { base: at("fixA"), head: at("b2") },
      });
      expect(c?.threads).toBeUndefined();
      expect(c?.split).toBeUndefined();
      expect(c?.group).toMatch(/^mined-[0-9a-f]{8}-pr12$/);
      expect(c?.bugs.map((b) => [b.severityMin, b.lines, b.source, b.origin, b.alt?.length])).toEqual([
        ["major", [30, 31], "mined", "fix", 1],
        ["minor", [50, 50], "mined", "fix", undefined],
      ]);
      expect(mustFind(c as NonNullable<typeof c>, "balanced")).toHaveLength(2);
      // low has two places. A neutral place has the source of the bug.
      expect(c?.extras?.map((x) => [x.lines[0], x.source])).toEqual([
        [30, "mined"],
        [3, "mined"],
        [30, "mined"],
        [30, "mined"],
      ]);

      // The bundle holds the head and its history. The merge, the fix, and the later commits are not in it.
      const all = await commitsIn(c?.local?.bundle as string);
      expect(all).toEqual((await g(["rev-list", at("b2")])).trim().split("\n").sort());
      expect(all).not.toContain(at("fixB"));

      // The base set and its copy keep their bytes.
      expect(snapshot(base)).toEqual(before);
      const copy = snapshot(r.out);
      for (const [f, hash] of Object.entries(before)) if (f !== "MANIFEST.json") expect([f, copy[f]]).toEqual([f, hash]);
      // The result is a whole set: a later build can freeze it, and the counts and the fingerprint fit.
      expect(readFrozen(r.out).cases).toHaveLength(4);
      const m = JSON.parse(readFileSync(join(r.out, "MANIFEST.json"), "utf8")) as Manifest;
      expect(m.frozen?.ids).toEqual(["pr7-a", "pr8-a", "pr9-a"]);
      expect(m.counts).toMatchObject({ cases: 4, bugs: 3, extras: 4, runs: 3 });
      expect(m.mined).toMatchObject({ cases: 1, bugs: 2, neutral: 4, holdout: { bugs: 2, groups: 1 }, dev: { bugs: 0, groups: 0 } });
    },
    SLOW,
  );

  test(
    "a recorded base is the base of the case, and the bundle holds it",
    async () => {
      const r = await build([mined("recorded", late()), mined("same", late({ baseSource: undefined, line: 2, endLine: 2 }))]);
      expect(r.cases).toMatchObject([{ local: { base: at("side"), head: at("p2") }, changedLines: 6 }]);
      expect(r.cases[0]?.bugs.map((b) => b.lines[0])).toEqual([5, 2]);
      expect(await commitsIn(r.cases[0]?.local?.bundle as string)).toEqual(["c0", "side", "p1", "p2"].map(at).sort());
    },
    SLOW,
  );

  test(
    "a line that fails the check, such as a leak, and a head with no must-find give no case",
    async () => {
      const r = await build([mined("leak", { fixCommit: at("fixA") }), mined("low", late({ severity: "low" })), mined("squash", squash())]);
      expect(r.cases.map((c) => c.local?.head)).toEqual([at("squash")]);
      expect(r.text).toContain("Left out: 1 lines that fail the check");
      expect(r.text).toContain("1 cases with no must-find");
    },
    SLOW,
  );

  test(
    "the PR text: the commit message without a safe prText, and never a text that names the fix",
    async () => {
      const r = await build([
        mined("none", squash()),
        mined("risk", { prText: "Edited later.", prTextRisk: true }),
        mined("fix", late({ prText: `Fixed in ${at("fixP").slice(0, 8)}.` })),
      ]);
      const pr = (name: string) => [at(name), { title: `Commit ${name} SECRETTITLE`, description: `Body of ${name}.` }];
      expect(Object.fromEntries(r.cases.map((c) => [c.local?.head, c.pr]))).toEqual(Object.fromEntries(["squash", "b2", "p2"].map(pr)));
      expect(r.text).toContain("PR text: message 3.");
    },
    SLOW,
  );

  test(
    "overlap: a case joins the group of a base case with a shared commit or the same change, and the same bug drops out",
    async () => {
      const r = await build([
        // Line 12 is within 3 lines of the known bug on line 10 of pr7.
        mined("known", prA({ line: 12, endLine: 12 })),
        mined("fresh", prA()),
        mined("app", prA({ line: 20, endLine: 21, caughtBy: "app" })),
        // copied and the head of pr8 share no commit after the base. Their patch IDs are equal.
        mined("copied", {
          introPr: null,
          introBase: at("fixS"),
          introHead: at("copied"),
          introMergedAs: null,
          fixCommit: at("fixC"),
          file: "extra-file.ts",
          line: 1,
          endLine: 1,
        }),
      ]);
      expect(r.code).toBe(0);
      const of = (head: string) => r.cases.find((c) => c.local?.head === head);
      expect(of(at("a2"))).toMatchObject({ group: "pr7", bugs: [{ text: "SECRETBUG fresh." }], extras: [{ text: "SECRETBUG app." }] });
      expect(of(at("a2"))?.split).toBeUndefined();
      expect(of(at("copied"))?.group).toBe("pr8");
      expect(r.text).toContain("Holdout: 0 must-finds in 0 PR groups. Dev: 0 must-finds in 0 PR groups.");
      expect(r.text).toContain("which keep their split: 2 must-finds in 2 PR groups.");
      expect(r.text).toContain("1 bugs that the base set has");
      expect(r.text).toContain("neutral there: 1.");

      // A base group of split dev gives its split, and an app-found bug counts there.
      const dev = await build([mined("app", prA({ caughtBy: "app" }))], { set: await makeBase("dev") });
      expect(dev.cases).toMatchObject([{ group: "pr7", split: "dev", bugs: [{ text: "SECRETBUG app." }] }]);
    },
    SLOW,
  );

  test(
    "overlap by content: a squash commit joins the group of an earlier head of its PR; the case base is the merge base",
    async () => {
      const line = {
        introPr: 14,
        introBase: at("fixC"),
        introHead: at("grown"),
        introMergedAs: at("grown"),
        fixCommit: at("fixG"),
        file: "grown-file.ts",
        line: 1,
        endLine: 1,
      };
      // The base of the case b2 is the merge base, also when the line gives the parent.
      const r = await build([mined("grown", line), mined("b", { introBase: at("b1"), line: 50, endLine: 50 })]);
      expect(r.cases.find((c) => c.local?.head === at("grown"))?.group).toBe("pr9");
      const b = r.cases.find((c) => c.local?.head === at("b2"));
      expect(b?.group).toMatch(/^mined-/);
      expect(b?.local?.base).toBe(at("fixA"));
    },
    SLOW,
  );

  test(
    "a case that shares the ranges of two base groups stays out",
    async () => {
      // One PR number links a2 (pr7) and copied (pr8).
      const r = await build([
        mined("a", prA({ introPr: 5 })),
        mined("c", {
          introPr: 5,
          introBase: at("fixS"),
          introHead: at("copied"),
          introMergedAs: at("copied"),
          fixCommit: at("fixC"),
          file: "extra-file.ts",
          line: 1,
          endLine: 1,
        }),
      ]);
      expect(r.cases).toEqual([]);
      expect(r.text).toContain("2 cases in two PR groups of the base set");
    },
    SLOW,
  );

  test(
    "split: an AI-found or public bug makes its whole PR group dev, and every other bug is holdout",
    async () => {
      const {
        publicUpstream: _,
        caughtBy: __,
        ...bare
      } = mined("bare", {
        introPr: 21,
        introBase: at("squash"),
        introHead: at("fixS"),
        introMergedAs: at("fixS"),
        fixCommit: at("fixG"),
        line: 40,
        endLine: 40,
      });
      const r = await build([
        // An AI review ran, and a person found the bug after the merge: the AI missed it.
        mined("missed", squash({ aiReviewed: true })),
        bare,
        mined("ai", late({ aiReviewed: true, caughtBy: null })),
        mined("public", {
          introPr: 22,
          introBase: at("mergeA"),
          introHead: at("fixA"),
          introMergedAs: at("fixA"),
          line: 10,
          endLine: 10,
          publicUpstream: true,
        }),
        // Two heads of one PR. The app found a bug at one of them.
        mined("late"),
        mined("early", { introHead: at("b1"), source: "B", fixCommit: at("b2"), introPr: null, caughtBy: "app" }),
      ]);
      const of = (head: string) => r.cases.find((c) => c.local?.head === at(head));
      expect(["squash", "fixS", "p2", "fixA", "b2", "b1"].map((x) => [x, of(x)?.split])).toEqual([
        ["squash", undefined],
        ["fixS", undefined],
        ["p2", "dev"],
        ["fixA", "dev"],
        ["b2", "dev"],
        ["b1", "dev"],
      ]);
      expect(r.cases).toHaveLength(6);
      expect(new Set(r.cases.map((c) => c.group)).size).toBe(5);
      expect(of("b1")?.group).toBe(of("b2")?.group);
      expect(r.text).toContain("Holdout: 2 must-finds in 2 PR groups. Dev: 4 must-finds in 3 PR groups.");
      expect(r.text).toContain("PR groups with a must-find: 5. The largest has 2 of 6 must-finds (33%).");
    },
    SLOW,
  );

  test(
    "refusals write nothing: an --out that exists, inside --base, or a --base that is no whole set",
    async () => {
      const folder = inputs([mined("good")]);
      const before = snapshot(base);
      const argv = (set: string, out: string) => ["build", folder, "--clones", clones, "--base", set, "--out", out];
      for (const [set, out] of [
        [base, folder],
        [base, base],
        [base, join(base, "new")],
        [folder, join(TMP, "never")],
      ] as const)
        expect((await run(argv(set, out))).code).toBe(2);
      expect((await run(["build", folder, "--clones", clones])).code).toBe(2);
      expect(snapshot(base)).toEqual(before);
      expect(existsSync(join(TMP, "never"))).toBe(false);
      expect(readdirSync(folder)).toEqual([`${REPO}.jsonl`]);
    },
    SLOW,
  );

  test(
    "an error names no path on the console, and it leaves no half set",
    async () => {
      const folder = inputs([mined("good")]);
      const bad = join(TMP, "bad-clones.json");
      writeFileSync(bad, JSON.stringify({ [REPO]: "missing-SECRETBUG" }));
      const out = join(TMP, "half");
      const r = await run(["build", folder, "--clones", bad, "--base", base, "--out", out]);
      expect(r.code).toBe(1);
      expect(r.text).toContain(ERROR_FILE);
      expect(readFileSync(join(folder, ERROR_FILE), "utf8")).toContain("missing-SECRETBUG");
      expect(existsSync(out)).toBe(false);
    },
    SLOW,
  );

  test(
    "the fake CLI reviews a built case: the must-find counts, and a finding on a neutral bug is no noise",
    async () => {
      const r = await build([mined("one"), mined("low", { severity: "low", line: 50, endLine: 50 })]);
      const id = r.cases[0]?.id as string;
      const dir = join(TMP, `fake-${runs++}`);
      mkdirSync(dir);
      const text = (await g(["show", `${at("b2")}:${PATH}`])).split("\n");
      const finding = (l: number) => ({
        title: `Finding at ${l}`,
        path: PATH,
        side: "new",
        line: l,
        lineEnd: l,
        anchorText: text[l - 1] ?? "",
        severity: "major",
        category: "logic",
        body: "A finding of the fake CLI.",
        evidence: `${PATH}:${l}`,
        evidenceStatus: "code",
        confidence: "high",
        agent: null,
      });
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record: join(dir, "calls.jsonl"),
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", {
            summary: "Fake review.",
            risks: [],
            questions: [],
            coverage: { read: [PATH], skipped: [], unavailable: [], notChecked: [] },
            findings: [finding(30), finding(50)],
          }),
          delayMs: 1,
        }),
      );
      const live = join(dir, "live");
      mkdirSync(live);
      const args = [RUN, "--set", "local", "--cases", id, "--out", join(dir, "out"), "--runner", process.execPath, FAKE, scenario];
      const p = Bun.spawn([process.execPath, "--preload", NO_REAL, ...args], {
        cwd: ROOT,
        env: { ...process.env, REVIEW_LOOP_DATA_DIR: live, LOCALAPPDATA: live, XDG_DATA_HOME: live, REVIEW_LOOP_EVAL_LOCAL: r.out },
        stdout: "pipe",
        stderr: "pipe",
        timeout: SLOW,
      });
      const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      expect([await p.exited, stderr]).toEqual([0, ""]);
      expect(stdout).toContain(`[1/1] ${id} #1: completed`);
      const [file] = readdirSync(join(dir, "out")).filter((f) => f.endsWith(".json"));
      const result = JSON.parse(readFileSync(join(dir, "out", file as string), "utf8")) as EvalResult;
      // The result file keeps the case ID. Nothing that the reviewer gets holds it, or a word that names the kind of the set.
      expect(id).toStartWith("mined-");
      expect([result.naming, result.runs[0]?.case]).toEqual([NAMING, id]);
      type Call = {
        argv: string[];
        env: Record<string, string>;
        cwd: string;
        stdin: string;
        context: Record<string, string>;
        mcp: unknown;
      };
      const calls = readFileSync(join(dir, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Call)
        .filter((x) => x.argv.includes("-p"));
      expect(calls.length).toBeGreaterThan(1);
      const { repo } = caseNames(id, NAMING);
      for (const x of calls) {
        const at = (path: string) => relative(realpathSync.native(tmpdir()), path);
        const got = [at(x.cwd), at(realpathSync.native(dirname(x.env.REVIEW_LOOP_DATA_DIR as string))), x.stdin, JSON.stringify(x.context)];
        for (const text of got) expect(text).not.toMatch(/mined|eval|seed/i);
        expect(JSON.stringify([x.stdin, x.context, x.mcp, x.env, x.cwd])).not.toContain(id);
        expect(Object.keys(x.env).filter((k) => /^(REVIEW_LOOP_EVAL_|npm_lifecycle_)/i.test(k))).toEqual([]);
        expect(x.cwd).toContain(repo);
      }
      const s = score(result).suite;
      expect(result.runs[0]?.items.map((i) => i.line)).toEqual([30, 50]);
      expect([s.recall?.mean, s.precision?.mean, s.noise?.mean, s.extras?.mean]).toEqual([1, 1, 0, 1]);
    },
    SLOW,
  );
});
