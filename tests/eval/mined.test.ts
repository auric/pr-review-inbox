// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/bug-set.md WP-BS1: eval:mined checks mined lines and builds cases from them. A synthetic temp repository, a base
// set made here, the fake CLI, no network.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { type LocalCaseFile, loadCases, localCaseFile, setFingerprint } from "../../scripts/eval/cases";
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
const SECRETS = [REPO, "zebra", "SECRETTITLE", "SECRETBUG", "secretkey", "extra-file", "grown-file"];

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

// The history, oldest first. main: c0, t1, mergeA (a1, a2), fixA, mergeB (b1, b2), fixB, squash, fixS, copied, fixC, grown, fixG.
// a1 changes line 10, a2 line 20, b1 lines 30 and 31, b2 line 50, and squash line 40. copied adds a file with the change of the commit
// other, which is on no branch of main. grown is a squash commit of a PR whose earlier head is the commit early, on no branch of main: it
// keeps 5 of the 10 lines that early adds.
async function makeClone() {
  clone = join(TMP, "clone");
  mkdirSync(join(clone, "src"), { recursive: true });
  const empty = join(TMP, "empty.gitconfig");
  writeFileSync(empty, "");
  const who = { NAME: "Eval Author", EMAIL: "eval@example.invalid", DATE: "2026-01-01T00:00:00Z" };
  env = gitEnv(empty);
  for (const [k, v] of Object.entries(who)) Object.assign(env, { [`GIT_AUTHOR_${k}`]: v, [`GIT_COMMITTER_${k}`]: v });
  await g(["init", "-q", "--template=", "-b", "main"]);
  const lines: Record<number, string> = {};
  const commit = async (name: string, change: Record<number, string>, files: Record<string, string> = {}) => {
    Object.assign(lines, change);
    writeFileSync(join(clone, PATH), fileOf(lines));
    for (const [f, text] of Object.entries(files)) writeFileSync(join(clone, f), text);
    await g(["add", "."]);
    await g(["commit", "-q", "-m", `Commit ${name} SECRETTITLE\n\nBody of ${name}.`]);
    h[name] = (await g(["rev-parse", "HEAD"])).trim();
  };
  const merge = async (name: string, branch: string) => {
    await g(["merge", "-q", "--no-ff", "-m", `Merge ${name}`, branch]);
    h[name] = (await g(["rev-parse", "HEAD"])).trim();
  };
  await commit("c0", {});
  await g(["checkout", "-q", "-b", "other"]);
  await commit("other", {}, { "extra-file.ts": "export const extra = 1;\nexport const more = 2;\n" });
  await g(["checkout", "-q", "-b", "earlier", at("c0")]);
  await commit("early", {}, { "grown-file.ts": grown(1, 10) });
  await g(["checkout", "-q", "main"]);
  await g(["checkout", "-q", "-b", "prA"]);
  await commit("a1", { 10: "bad10" });
  await commit("a2", { 20: "bad20" });
  await g(["checkout", "-q", "main"]);
  // The other branch keeps its own text of the file, so the shared lines start again from c0.
  delete lines[10];
  delete lines[20];
  await commit("t1", {}, { "other.ts": "export const t = 1;\n" });
  await merge("mergeA", "prA");
  await commit("fixA", { 10: "good10", 20: "good20" });
  await g(["checkout", "-q", "-b", "prB"]);
  await commit("b1", { 30: "bad30", 31: "bad31" });
  await commit("b2", { 50: "bad50" });
  await g(["checkout", "-q", "main"]);
  await merge("mergeB", "prB");
  await commit("fixB", { 30: "good30", 50: "good50" });
  await commit("squash", { 40: "bad40" });
  await commit("fixS", { 40: "good40" });
  await commit("copied", {}, { "extra-file.ts": "export const extra = 1;\nexport const more = 2;\n" });
  await commit("fixC", {}, { "extra-file.ts": "export const extra = 3;\n" });
  await commit("grown", {}, { "grown-file.ts": grown(6, 24) });
  await commit("fixG", {}, { "grown-file.ts": grown(7, 24) });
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
      expect((await build([bare])).cases.map((c) => c.split)).toEqual([undefined]);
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
      expect((await build(lines)).text).toContain("PR groups with a must-find: 2. The largest has 3 of 4 must-finds (75%).");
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
      const bare = join(TMP, `bare-${runs++}.git`);
      await git(["init", "-q", "--bare", "--template=", bare], { env });
      await git(["--git-dir", bare, "fetch", "-q", c?.local?.bundle as string, "+refs/*:refs/*"], { env });
      const all = (await git(["--git-dir", bare, "rev-list", "--all"], { env })).trim().split("\n");
      expect(all.sort()).toEqual((await g(["rev-list", at("b2")])).trim().split("\n").sort());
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
    "a line that fails the check, such as a leak, gives no case",
    async () => {
      const r = await build([mined("leak", { fixCommit: at("fixA") }), mined("squash", squash())]);
      expect(r.cases.map((c) => c.local?.head)).toEqual([at("squash")]);
      expect(r.text).toContain("Left out: 1 lines that fail the check");
    },
    SLOW,
  );

  test(
    "the PR text: the commit message without a safe prText, and never a text that names the fix",
    async () => {
      const message = { title: "Commit squash SECRETTITLE", description: "Body of squash." };
      for (const over of [{}, { prText: "Edited later.", prTextRisk: true }, { prText: `Fixed in ${at("fixS").slice(0, 8)}.` }]) {
        const r = await build([mined("s", squash(over))]);
        expect(r.cases[0]?.pr).toEqual(message);
        expect(r.text).toContain("PR text: message 1.");
      }
    },
    SLOW,
  );

  test(
    "the base of the case is the merge base, also when the line gives the parent",
    async () => {
      const r = await build([mined("p", { introBase: at("b1"), line: 50, endLine: 50 })]);
      expect(r.cases[0]?.local?.base).toBe(at("fixA"));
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
    "overlap by content: a squash commit joins the group of an earlier head of its PR",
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
      const r = await build([mined("grown", line), mined("b")]);
      expect(r.cases.find((c) => c.local?.head === at("grown"))?.group).toBe("pr9");
      expect(r.cases.find((c) => c.local?.head === at("b2"))?.group).toMatch(/^mined-/);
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
      const devLines: Line[] = [{ caughtBy: "app" }, { aiReviewed: true, caughtBy: null }, { publicUpstream: true }];
      for (const over of devLines) {
        const r = await build([mined("s", squash(over)), mined("b")]);
        expect(r.cases.map((c) => [c.local?.head, c.split]).sort()).toEqual(
          [
            [at("squash"), "dev"],
            [at("b2"), undefined],
          ].sort(),
        );
        expect(r.text).toContain("Holdout: 1 must-finds in 1 PR groups. Dev: 1 must-finds in 1 PR groups.");
      }
      // An AI review ran, and a person found the bug after the merge: the AI missed it.
      expect((await build([mined("s", squash({ aiReviewed: true }))])).cases[0]?.split).toBeUndefined();
      // Two heads of one PR. The app found a bug at one of them.
      const two = await build([
        mined("late"),
        mined("early", { introHead: at("b1"), source: "B", fixCommit: at("b2"), introPr: null, caughtBy: "app" }),
      ]);
      expect(two.cases.map((c) => c.split)).toEqual(["dev", "dev"]);
      expect(new Set(two.cases.map((c) => c.group)).size).toBe(1);
    },
    SLOW,
  );

  test(
    "a case with no must-find is not built",
    async () => {
      const r = await build([mined("low", { severity: "low" })]);
      expect(r.cases).toEqual([]);
      expect(r.text).toContain("1 cases with no must-find");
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
      const s = score(result).suite;
      expect(result.runs[0]?.items.map((i) => i.line)).toEqual([30, 50]);
      expect([s.recall?.mean, s.precision?.mean, s.noise?.mean, s.extras?.mean]).toEqual([1, 1, 0, 1]);
    },
    SLOW,
  );
});
