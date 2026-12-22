// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/review-quality-2026.md E3, E4: eval:label with the fake CLI and canned matcher and judge answers. No model call.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo, type EvalBug, type EvalTrap, findCase, setFingerprint } from "../../scripts/eval/cases";
import { refusal, summaryText } from "../../scripts/eval/compare";
import {
  caseWorkspace,
  chunkPairs,
  disagreements,
  findingsText,
  groundingOf,
  itemHash,
  JUDGE,
  JUDGE_HASH,
  judgeAnswer,
  labelKey,
  labelsRoot,
  loadPrText,
  loadScope,
  MATCHER,
  MATCHER_HASH,
  MATCHER_VERSION,
  matcherAnswer,
  matchText,
  openStore,
  scoped,
} from "../../scripts/eval/label";
import {
  applyScope,
  type CaseRun,
  type EvalItem,
  type EvalResult,
  mustFind,
  noiseRule,
  outOfScope,
  pairedDelta,
  prTextOther,
  score,
  VOID_TRUTH,
  voidTruth,
} from "../../scripts/eval/score";
import { git, gitEnv } from "../../src/server/review/git";
import { MODULE_IDS } from "../../src/shared/dto";
import { readRecords } from "../support/fake-claude";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const LABEL = join(ROOT, "scripts/eval/label.ts");
const COMPARE = join(ROOT, "scripts/eval/compare.ts");
const RESCORE = join(ROOT, "scripts/eval/rescore.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const PLAIN = join(ROOT, "fixtures/claude-synthetic/plain.jsonl");
const LIMIT = join(ROOT, "fixtures/claude-synthetic/usage-limit.jsonl");
const GIT_TOOLS = ["git_log", "git_blame", "git_show", "git_diff"].map((t) => `mcp__rl-git__${t}`);

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/label.ts", import.meta.dir)}`);

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-label-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

// stacked-prs.md WP-SK3: the judge reads the change from the target of the case, so a stacked case leaves the parent change out.
describe("judge workspace", () => {
  test(
    "the merge base is the target of the case: the parent head of a stacked case, main otherwise",
    async () => {
      for (const id of ["probe-stack-relies", "probe-stack-child-fills"]) {
        const fx = findCase(id);
        if (!fx) throw new Error(`The case ${id} is missing.`);
        const root = mkdtempSync(join(TMP, "ws-"));
        const repo = await buildRepo(fx, root);
        const j = await caseWorkspace(fx, repo, { tmp: root, workspaces: 0 });
        expect({ id, mergeBase: j.ws.mergeBase }).toEqual({ id, mergeBase: repo.base });
      }
    },
    SLOW,
  );

  test("REVIEW_LOOP_EVAL_LABELS moves the labels folder", () => {
    const old = process.env.REVIEW_LOOP_EVAL_LABELS;
    try {
      delete process.env.REVIEW_LOOP_EVAL_LABELS;
      expect(labelsRoot()).toMatch(/labels$/);
      process.env.REVIEW_LOOP_EVAL_LABELS = join(TMP, "labels-rejudge");
      expect(labelsRoot()).toBe(join(TMP, "labels-rejudge"));
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LABELS;
      else process.env.REVIEW_LOOP_EVAL_LABELS = old;
    }
  });

  // jira-context.md Gate JC-A bias 2: the judge reads the overlay task text that the finder read.
  test(
    "REVIEW_LOOP_EVAL_TASKS_OVERLAY replaces the task text of the judge only for the case ID and head",
    async () => {
      const base = findCase("probe-stack-relies");
      if (!base) throw new Error("The case probe-stack-relies is missing.");
      const issue = (description: string) =>
        JSON.stringify({
          key: "ABC-12",
          summary: "Add the calc helpers",
          status: "Open",
          description,
          comments: [],
          commentsTotal: 0,
          truncated: false,
        });
      const fx = { ...base, tasks: [{ key: "ABC-12", source: "jira", json: issue("Stored task text.") }] };
      const root = mkdtempSync(join(TMP, "ws-"));
      const repo = await buildRepo(fx, root);
      const ctx = { tmp: root, workspaces: 0 };
      const taskText = async (head: string) => {
        const file = join(root, `overlay-${head.slice(0, 7)}.json`);
        writeFileSync(file, JSON.stringify({ format: 1, cases: [{ id: fx.id, head, tasks: { "ABC-12": issue("Overlay task text.") } }] }));
        const old = process.env.REVIEW_LOOP_EVAL_TASKS_OVERLAY;
        process.env.REVIEW_LOOP_EVAL_TASKS_OVERLAY = file;
        try {
          const j = await caseWorkspace(fx, repo, ctx);
          return readFileSync(join(j.ws.context, "task.md"), "utf8");
        } finally {
          if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_TASKS_OVERLAY;
          else process.env.REVIEW_LOOP_EVAL_TASKS_OVERLAY = old;
        }
      };
      const hit = await taskText(repo.head);
      expect(hit).toContain("Overlay task text.");
      expect(hit).not.toContain("Stored task text.");
      expect(await taskText(repo.base)).toContain("Stored task text.");
    },
    SLOW,
  );
});

describe("chunk pairs (E3)", () => {
  test("pairs only share a file, chunks hold 10 by 10, and a known or asked pair needs no new chunk", () => {
    // c0 to c11 are in a.ts. c12 has its anchor in b.ts and its cause in a.ts. r0 to r2 are in a.ts, r3 in b.ts.
    const cands = [...Array.from({ length: 12 }, () => ["a.ts"]), ["b.ts", "a.ts"]];
    const refs = [["a.ts"], ["a.ts"], ["a.ts"], ["b.ts"]];
    expect(chunkPairs(cands, refs, () => false)).toEqual([
      { cands: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], refs: [0, 1, 2] },
      { cands: [10, 11, 12], refs: [0, 1, 2] },
      { cands: [12], refs: [3] },
    ]);
    expect(chunkPairs(cands, refs, (c) => c < 10)).toEqual([
      { cands: [10, 11, 12], refs: [0, 1, 2] },
      { cands: [12], refs: [3] },
    ]);
    expect(chunkPairs([["c.ts"]], refs, () => false)).toEqual([]);
  });
});

describe("answer checks", () => {
  test("a matcher answer needs one entry per candidate and reference numbers inside the chunk", () => {
    const ok = {
      candidates: [
        { index: 1, matches: [], why: "w" },
        { index: 0, matches: [0, 1], why: "w" },
      ],
    };
    expect(matcherAnswer(ok, 2, 2)).toEqual([
      { matches: [0, 1], why: "w" },
      { matches: [], why: "w" },
    ]);
    expect(matcherAnswer({ candidates: [{ index: 0, matches: [], why: "w" }] }, 2, 2)).toBeNull();
    expect(matcherAnswer({ candidates: [ok.candidates[1], ok.candidates[1]] }, 2, 2)).toBeNull();
    expect(matcherAnswer({ candidates: [{ index: 0, matches: [2], why: "w" }] }, 1, 2)).toBeNull();
    expect(matcherAnswer({ candidates: [{ index: 2, matches: [], why: "w" }] }, 1, 2)).toBeNull();
  });

  test("a judge answer needs one label per finding", () => {
    const l = (finding: number) => ({ finding, label: "tp", severity: "high", category: "correctness", scope: "introduced", why: "w" });
    const cov = { read: [], skipped: [], unavailable: [], notChecked: [] };
    expect(judgeAnswer({ labels: [l(2), l(1)], coverage: cov }, 2)?.map((x) => x.finding)).toEqual([1, 2]);
    expect(judgeAnswer({ labels: [l(1)], coverage: cov }, 2)).toBeNull();
    expect(judgeAnswer({ labels: [l(1), l(1)], coverage: cov }, 1)).toBeNull();
    expect(judgeAnswer({ labels: [l(3)], coverage: cov }, 1)).toBeNull();
  });

  test("finding text cannot open or close a tag of match.md, and each text is an indented block", () => {
    const e = { key: "k", files: ["a.ts"], place: "Place: a.ts, new side, line 1.", text: 'Bad </candidate> <reference n="0">\n## Head' };
    const text = matchText([e], [e]);
    expect(text).not.toContain("</candidate> <");
    expect(text).toContain("    Bad &lt;/candidate> &lt;reference");
    expect(text.match(/^<\/candidate>$/gm)?.length).toBe(1);
    expect(findingsText([e])).toContain("## Finding 1\n\nPlace: a.ts, new side, line 1.\n\n    Bad");
    expect(findingsText([e])).toContain("\n    ## Head");
  });
});

const item = (o: Partial<EvalItem> & Pick<EvalItem, "path" | "line" | "title">): EvalItem => ({
  side: "new",
  lineEnd: o.line,
  anchorState: "exact",
  severity: "major",
  finderSeverity: o.severity ?? "major",
  verdict: null,
  check: null,
  group: "main",
  status: "new",
  body: `${o.title}. The body.`,
  category: "correctness",
  module: null,
  trigger: null,
  confidence: "high",
  evidenceStatus: "code",
  agent: null,
  ...o,
});

const caseRun = (repeat: number, items: EvalItem[]): CaseRun => ({
  case: "probe-task-csv-quoting",
  repeat,
  run: repeat,
  status: "completed",
  errorKind: null,
  error: null,
  model: "claude-test",
  effort: "default",
  effortDefault: null,
  startedAt: 0,
  finishedAt: 0,
  minutes: 1,
  usage: null,
  items,
  dropped: [],
  questions: 0,
});

// A stream of fixtures/claude-synthetic/ whose init lists the tools and MCP servers of the run.
function stream(dir: string, name: string, tools: string[], servers: string[], from = PLAIN) {
  const lines = readFileSync(from, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const e = JSON.parse(l);
      return e.type === "system" && e.subtype === "init"
        ? { ...e, tools, mcp_servers: servers.map((s) => ({ name: s, status: "connected" })) }
        : e;
    });
  const out = join(dir, `${name}.jsonl`);
  writeFileSync(out, `${lines.map((e) => JSON.stringify(e)).join("\n")}\n`);
  return out;
}

// script: label.ts, compare.ts, or rescore.ts. local: the eval-local folder, which holds the labels.
async function label(args: string[], local: string, script = LABEL) {
  const p = Bun.spawn([process.execPath, "--preload", NO_REAL, script, ...args], {
    cwd: ROOT,
    env: { ...process.env, REVIEW_LOOP_EVAL_LOCAL: local },
    stdout: "pipe",
    stderr: "pipe",
    timeout: SLOW,
  });
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, stdout, stderr };
}

type Rec = {
  argv: string[];
  stdin: string;
  context: Record<string, string>;
  mcp: Record<string, unknown> | null;
  agents: Record<string, { tools?: string[] }> | null;
};
const flag = (r: Rec, name: string) => r.argv[r.argv.indexOf(name) + 1];

// review-quality-2026.md E3 cross-file pairs: a finding in another changed file meets the bugs of the change. From 2026-11-29 the match
// counts as grounded. groundedRecallSameFile and union strict read the same-file pairs only.
describe("cross-file pairs (E3)", () => {
  const testFile = "src/a.test.ts";
  const helper = "src/helper.ts";
  const bug = {
    id: "B1",
    path: testFile,
    side: "new" as const,
    lines: [5, 5] as [number, number],
    severityMin: "major" as const,
    note: "n",
  };
  const c = {
    id: "x",
    title: "x",
    language: "typescript",
    changedLines: 10,
    base: "b",
    head: "h",
    bugs: [bug],
    traps: [],
    extras: [],
  } as unknown as EvalResult["cases"][number];
  const near = item({ path: helper, line: 3, title: "The helper skips the check" });
  const far = item({ path: "src/other.ts", line: 3, title: "The other file skips the check" });
  const key = (i: EvalItem) => `${itemHash(i)} bug:B1 m${MATCHER_VERSION} ${MATCHER_HASH}`;
  const store = (box: Record<string, { match: boolean; why: string }>, changed?: string[]) => ({
    matches: { format: 1 as const, cases: { x: box }, ...(changed && { changed: { x: changed } }) },
    labels: { format: 1 as const, cases: {}, calibration: {} },
  });
  const result = (items: EvalItem[]): EvalResult =>
    ({
      format: 1,
      createdAt: "2026-11-28T00:00:00.000Z",
      commit: "abc",
      dirty: false,
      promptVersion: "2.9",
      cliVersion: "2.1.302",
      runner: "fake",
      profile: { id: "general", name: "Review", revision: "0123456789" },
      volume: "balanced",
      set: "probe",
      tolerance: 0,
      repeat: 1,
      cases: [c],
      runs: [{ ...caseRun(1, items), case: "x" }],
    }) as EvalResult;

  test("a finding in another changed file matches across files and counts as grounded, and the same-file row leaves it out", () => {
    const g = groundingOf(store({ [key(near)]: { match: true, why: "Same check." } }, [testFile, helper]));
    expect(g.matches(c, near)).toEqual([]);
    expect(g.cross?.(c, near)).toEqual(["bug:B1"]);
    const r = result([near]);
    const s = score(r, g);
    expect(s.grounded).toBe(true);
    expect(s.suite.groundedRecall).toEqual({ mean: 1, min: 1, max: 1 });
    expect(s.suite.groundedRaised).toEqual({ mean: 1, min: 1, max: 1 });
    // The cross-file match claims the bug, so the finding is no noise.
    expect(s.suite.groundedNoise).toEqual({ mean: 0, min: 0, max: 0 });
    expect(s.suite.groundedRecallSameFile).toEqual({ mean: 0, min: 0, max: 0 });
    expect(s.union).toEqual([{ k: 1, shown: 1, raised: 1, strict: 0 }]);
    const text = summaryText(r, s);
    expect(text).toMatch(/\ngrounded recall \(same file\): [^\n]+0\.0%/);
    expect(text).toContain("k=1 shown 100.0%, raised 100.0%, shown same file 0.0%");
  });

  test("a same-file match claims the bug before a cross-file match, whatever the item order", () => {
    const same = item({ path: testFile, line: 5, title: "The test skips the check" });
    const g = groundingOf(
      store({ [key(near)]: { match: true, why: "Same check." }, [key(same)]: { match: true, why: "Same line." } }, [testFile, helper]),
    );
    for (const items of [
      [near, same],
      [same, near],
    ]) {
      const r = result(items);
      const s = score(r, g);
      expect(s.suite.groundedRecall).toEqual({ mean: 1, min: 1, max: 1 });
      expect(s.suite.groundedRecallSameFile).toEqual({ mean: 1, min: 1, max: 1 });
      // near is unmatched, as with same-file matches only. It has no judge label, so the noise rule counts it as unlabeled.
      expect(s.suite.groundedNoise).toEqual({ mean: 1, min: 1, max: 1 });
      expect(noiseRule(r, r, g, g)?.unlabeled).toEqual([1, 1]);
    }
  });

  test("a finding in a file outside the change gets no cross-file pair, and an open cross-file pair leaves only the same-file row", () => {
    const g = groundingOf(store({}, [testFile, helper]));
    // No answer is needed for the unchanged file: the pair does not exist.
    expect(g.cross?.(c, far)).toEqual([]);
    expect(score(result([far]), g).suite.groundedRecall).toEqual({ mean: 0, min: 0, max: 0 });
    // Only shown items get cross-file pairs, so a hidden item gets none.
    expect(g.cross?.(c, { ...near, group: "hidden", verdict: "refuted" })).toEqual([]);
    // The changed file needs its answer. Without it, only the same-file row has a number.
    expect(g.cross?.(c, near)).toBeUndefined();
    const s = score(result([near]), g);
    expect(s.grounded).toBe(false);
    expect(s.suite.groundedRecall).toBeNull();
    expect(s.suite.groundedNoise).toBeNull();
    expect(s.suite.groundedRecallSameFile).toEqual({ mean: 0, min: 0, max: 0 });
    expect(s.union).toEqual([{ k: 1, shown: 0, raised: 0, strict: 0 }]);
  });

  test("a store without a changed-file list gives no grounded number, and the same-file row stays", () => {
    const g = groundingOf(store({ [key(near)]: { match: true, why: "Same check." } }));
    expect(g.cross?.(c, near)).toBeUndefined();
    expect(g.cross?.(c, far)).toBeUndefined();
    const r = result([near]);
    const s = score(r, g);
    expect(s.grounded).toBe(false);
    expect(s.suite.groundedRecall).toBeNull();
    expect(s.suite.groundedRecallSameFile).toEqual({ mean: 0, min: 0, max: 0 });
    expect(pairedDelta(r, r, g, g)?.grounded).toBe(false);
    expect(noiseRule(r, r, g, g)).toBeNull();
    expect(summaryText(r, s)).toMatch(/\ngrounded recall \(same file\): [^\n]+0\.0%/);
  });

  test("disagreements: a cross-file pair with a stored match answer is no disagreement, and a same-file pair still is", () => {
    const dir = mkdtempSync(join(TMP, "dis-"));
    // The line match cannot reach line 40 from line 5 at tolerance 0, so the matcher yes on the same file disagrees.
    const below = item({ path: testFile, line: 40, title: "The test asserts far below" });
    const st = store({ [key(near)]: { match: true, why: "Same check." }, [key(below)]: { match: true, why: "Same check." } }, [
      testFile,
      helper,
    ]);
    writeFileSync(join(dir, "matches.json"), JSON.stringify(st.matches));
    const r = result([near, below]);
    const out = disagreements({ key: "k", dir, results: [], cases: [{ c, result: r, runs: r.runs }] });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("The test asserts far below");
  });
});

// docs/plans/review-v2/measurement.md: the must-find scope. A bug that needs a check module counts only when the run had the module on.
describe("must-find scope", () => {
  const bug = (id: string, line: number) => ({
    id,
    path: "src/a.ts",
    side: "new" as const,
    lines: [line, line] as [number, number],
    severityMin: "minor" as const,
    note: "n",
  });
  const c = {
    id: "x",
    title: "x",
    language: "typescript",
    changedLines: 10,
    base: "b",
    head: "h",
    bugs: [bug("B1", 5), bug("B2", 20)],
    traps: [],
    extras: [],
  } as unknown as EvalResult["cases"][number];
  const onB1 = item({ path: "src/a.ts", line: 5, title: "The helper can go" });
  const onB2 = item({ path: "src/a.ts", line: 20, title: "Off by one" });
  const result = (modules: string[], runs: EvalItem[][]): EvalResult =>
    ({
      format: 1,
      createdAt: "2026-12-07T00:00:00.000Z",
      commit: "abc",
      dirty: false,
      promptVersion: "2.9",
      cliVersion: "2.1.302",
      runner: "fake",
      profile: { id: "general", name: "Review", revision: "0123456789", modules },
      volume: "balanced",
      set: "local",
      fingerprint: "f".repeat(64),
      tolerance: 0,
      repeat: runs.length,
      cases: [c],
      runs: runs.map((items, n) => ({ ...caseRun(n + 1, items), case: "x" })),
    }) as EvalResult;
  const scope = { hash: "a".repeat(64), cases: { x: { "bug:B1": "simplify" } } };

  test("a scoped bug counts only with its module on, stays gold, and a new call clears old marks", () => {
    const off = applyScope(result(["security"], [[onB1, onB2]]), scope);
    expect(off.scope).toBe(scope.hash);
    expect(mustFind(off.cases[0] as EvalResult["cases"][number], off.volume).map((b) => b.id)).toEqual(["B2"]);
    expect(outOfScope(off)).toBe(1);
    const s = score(off);
    expect(s.suite.recall).toEqual({ mean: 1, min: 1, max: 1 });
    // The match on the out-of-scope bug is no noise.
    expect(s.suite.noise).toEqual({ mean: 0, min: 0, max: 0 });
    // The volume shows minor, so the scope drop is no volume drop.
    expect(s.leftOut.count).toBe(0);
    expect(summaryText(off, s)).toContain(`must-find scope ${"a".repeat(12)} (1 out of scope, 0 void)`);
    const on = applyScope(result(["security", "simplify"], [[onB2]]), scope);
    expect(outOfScope(on)).toBe(0);
    expect(score(on).suite.recall).toEqual({ mean: 0.5, min: 0.5, max: 0.5 });
    const cleared = applyScope(off, null);
    expect(cleared.scope).toBeUndefined();
    expect(cleared.cases[0]?.bugs.some((b) => "outOfScope" in b)).toBe(false);
    expect(score(cleared).suite.recall).toEqual({ mean: 1, min: 1, max: 1 });
  });

  test("the paired delta counts a scoped bug only when both arms ran its module, and the truth check ignores the mark", () => {
    // The control lacks the module and misses B1. The arm has it and finds B1. Both find B2.
    const control = result(["security"], [[onB2]]);
    const arm = result(["security", "simplify"], [[onB1, onB2]]);
    expect(pairedDelta(control, arm)).toMatchObject({ delta: 0.5, mustFinds: 2 });
    const [a, b] = [applyScope(control, scope), applyScope(arm, scope)];
    expect(pairedDelta(a, b)).toMatchObject({ delta: 0, mustFinds: 1 });
    expect(refusal(a, b, true)).toBeNull();
    expect(labelKey({ ...a, fingerprint: undefined })).toBe(labelKey({ ...control, fingerprint: undefined }));
  });

  test("loadScope reads scope.json of the label folder, hashes its marks, and refuses a bad module or an unknown bug", () => {
    const local = mkdtempSync(join(TMP, "scope-"));
    const r = result([], [[onB2]]);
    const dir = join(local, "labels", labelKey(r));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "scope.json");
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = local;
    try {
      expect(loadScope(r)).toBeNull();
      expect(scoped(r)).toEqual(r);
      const text = JSON.stringify({ format: 1, cases: { x: { "bug:B1": "simplify" } } });
      writeFileSync(file, text);
      const marks = { x: { "bug:B1": "simplify" } };
      expect(loadScope(r)).toEqual({ hash: createHash("sha256").update(JSON.stringify(marks)).digest("hex"), cases: marks });
      expect(outOfScope(scoped(r))).toBe(1);
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { "bug:B1": "tidy" } } }));
      expect(() => loadScope(r)).toThrow("is no scope file");
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { "bug:B9": "tests" } } }));
      expect(() => loadScope(r)).toThrow("names bug:B9");
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  });

  test("a void bug never counts for any module list, stays gold, and shows apart from the out-of-scope count", () => {
    expect(MODULE_IDS as readonly string[]).not.toContain(VOID_TRUTH);
    const voided = { hash: "c".repeat(64), cases: { x: { "bug:B1": VOID_TRUTH } } };
    // The last list holds the void value itself, so a module check alone would count the bug.
    for (const modules of [[], ["security"], [...MODULE_IDS], [...MODULE_IDS, VOID_TRUTH]]) {
      const r = applyScope(result(modules, [[onB1, onB2]]), voided);
      expect(mustFind(r.cases[0] as EvalResult["cases"][number], r.volume).map((b) => b.id)).toEqual(["B2"]);
      expect([outOfScope(r), voidTruth(r)]).toEqual([0, 1]);
      const s = score(r);
      expect(s.suite.recall).toEqual({ mean: 1, min: 1, max: 1 });
      // The match on the void bug is no noise.
      expect(s.suite.noise).toEqual({ mean: 0, min: 0, max: 0 });
      expect(summaryText(r, s)).toContain(`must-find scope ${"c".repeat(12)} (0 out of scope, 1 void)`);
    }
    // The paired delta drops the void bug on both sides, whatever the modules of each arm.
    const [a, b] = [applyScope(result(["security"], [[onB2]]), voided), applyScope(result([...MODULE_IDS], [[onB1, onB2]]), voided)];
    expect(pairedDelta(a, b)).toMatchObject({ delta: 0, mustFinds: 1 });
  });

  test("loadScope takes the void value, and the hash changes with a void mark", () => {
    const local = mkdtempSync(join(TMP, "scope-void-"));
    const r = result([...MODULE_IDS], [[onB2]]);
    const dir = join(local, "labels", labelKey(r));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "scope.json");
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = local;
    try {
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { "bug:B1": "simplify" } } }));
      const before = loadScope(r)?.hash;
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { "bug:B1": "simplify", "bug:B2": VOID_TRUTH } } }));
      expect(loadScope(r)?.hash).not.toBe(before);
      const s = scoped(r);
      // Every module is on, so only the void mark drops a bug.
      expect([outOfScope(s), voidTruth(s)]).toEqual([0, 1]);
      expect(mustFind(s.cases[0] as EvalResult["cases"][number], s.volume).map((b) => b.id)).toEqual(["B1"]);
      // The truth key stays unscoped.
      expect(labelKey({ ...s, fingerprint: undefined })).toBe(labelKey({ ...r, fingerprint: undefined }));
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  });

  test("a subset result gets the root marks of the label store, and a folder entry replaces the root entry of its case", () => {
    const local = mkdtempSync(join(TMP, "scope-root-"));
    const full = result([...MODULE_IDS], [[onB1, onB2]]);
    const subset = { ...full, fingerprint: "e".repeat(64) };
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = local;
    try {
      mkdirSync(join(local, "labels", labelKey(full)), { recursive: true });
      // The root file also marks a case that no result holds.
      const root = { x: { "bug:B2": VOID_TRUTH, "bug:B1": "simplify" }, other: { "bug:B7": "tests" } };
      writeFileSync(join(local, "labels", "scope.json"), JSON.stringify({ format: 1, cases: root }));
      const sorted = { x: { "bug:B1": "simplify", "bug:B2": VOID_TRUTH } };
      const want = { hash: createHash("sha256").update(JSON.stringify(sorted)).digest("hex"), cases: sorted };
      expect(loadScope(subset)).toEqual(want);
      expect(loadScope(full)).toEqual(want);
      expect(voidTruth(scoped(subset))).toBe(1);
      expect(scoped(subset).scope).toBe(want.hash);
      // The folder entry replaces the whole root entry of case x, so bug B2 is no longer void.
      writeFileSync(
        join(local, "labels", labelKey(full), "scope.json"),
        JSON.stringify({ format: 1, cases: { x: { "bug:B1": "tests" } } }),
      );
      const folder = loadScope(full);
      expect(folder?.cases).toEqual({ x: { "bug:B1": "tests" } });
      expect(folder?.hash).not.toBe(want.hash);
      expect(voidTruth(scoped(full))).toBe(0);
      expect(loadScope(subset)).toEqual(want);
      // A bad root file names itself.
      writeFileSync(join(local, "labels", "scope.json"), JSON.stringify({ format: 1, cases: { x: { "bug:B9": "tests" } } }));
      expect(() => loadScope(subset)).toThrow(`${join(local, "labels", "scope.json")} names bug:B9`);
      expect(loadScope(full)?.cases).toEqual({ x: { "bug:B1": "tests" } });
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  });

  test("loadPrText takes the root PR text file of the label store, and a folder entry wins", () => {
    const local = mkdtempSync(join(TMP, "prtext-root-"));
    const head = "1".repeat(40);
    const base = result([], [[onB2]]);
    const r = { ...base, cases: base.cases.map((x) => ({ ...x, head })) };
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = local;
    try {
      mkdirSync(join(local, "labels", labelKey(r)), { recursive: true });
      writeFileSync(join(local, "labels", "pr-text.json"), JSON.stringify({ format: 1, cases: { x: { head, prHead: "2".repeat(40) } } }));
      expect(loadPrText(r)).toEqual({ x: "2".repeat(40) });
      const folder = { format: 1, cases: { x: { head, prHead: "3".repeat(40), sure: false } } };
      writeFileSync(join(local, "labels", labelKey(r), "pr-text.json"), JSON.stringify(folder));
      expect(loadPrText(r)).toEqual({ x: "3".repeat(40) });
      writeFileSync(
        join(local, "labels", "pr-text.json"),
        JSON.stringify({ format: 1, cases: { x: { head: "4".repeat(40), prHead: head } } }),
      );
      expect(loadPrText(r)).toEqual({ x: "3".repeat(40) });
      rmSync(join(local, "labels", labelKey(r), "pr-text.json"));
      expect(() => loadPrText(r)).toThrow("gives another head");
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  });

  test("loadPrText marks the cases of the result, the header counts them, and no score changes", () => {
    const local = mkdtempSync(join(TMP, "prtext-"));
    const head = "1".repeat(40);
    const base = result([], [[onB2]]);
    const r = { ...base, cases: base.cases.map((x) => ({ ...x, head })) };
    const dir = join(local, "labels", labelKey(r));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "pr-text.json");
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = local;
    try {
      expect(loadPrText(r)).toEqual({});
      const prHead = "2".repeat(40);
      // A case that the result does not hold does not count.
      const other = { head: "3".repeat(40), prHead };
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { head, prHead, sure: false }, y: other } }));
      expect(loadPrText(r)).toEqual({ x: prHead });
      const s = scoped(r);
      expect(prTextOther(s)).toBe(1);
      expect(s.cases[0]?.prHead).toBe(prHead);
      expect(summaryText(s, score(s))).toContain("PR text from another head: 1 cases");
      expect(score(s).suite).toEqual(score(r).suite);
      expect(prTextOther(applyScope(s, null))).toBe(0);
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { head: "4".repeat(40), prHead } } }));
      expect(() => loadPrText(r)).toThrow("gives another head");
      writeFileSync(file, JSON.stringify({ format: 1, cases: { x: { head, prHead: "main" } } }));
      expect(() => loadPrText(r)).toThrow("is no PR text file");
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  });
});

describe("eval:label with the fake CLI (E3, E4)", () => {
  // The probe case probe-task-csv-quoting: bug B1 at src/export/csv.ts:9, trap T1 at csv.ts:8, no text, so note and why stand in.
  // Repeat 1: i1 finds B1, i2 repeats it at another line (a claimed duplicate), i3 hits T1, i4 is on a file with no gold item, and
  // i5 is hidden. Repeat 2: i1 again, and i4b is a new text of the i4 problem, so it takes the label of i4.
  const csv = "src/export/csv.ts";
  const route = "src/export/route.ts";
  const i1 = item({ path: csv, line: 9, title: "Values are not quoted" });
  const i2 = item({ path: csv, line: 3, title: "Commas break the columns", severity: "minor" });
  const i3 = item({ path: csv, line: 8, title: "Rounding of the total", severity: "minor" });
  const i4 = item({ path: route, line: 6, title: "No auth check on the export route" });
  const i4b = item({ path: route, line: 6, title: "The export route skips the auth check" });
  const i5 = item({ path: csv, line: 11, title: "Line ends are wrong", group: "hidden", verdict: "refuted", check: "unchecked" });
  const cov = { read: [], skipped: [], unavailable: [], notChecked: [] };
  const lab = (finding: number, l: "tp" | "fp", severity: string) => ({
    finding,
    label: l,
    severity,
    category: "correctness",
    scope: "introduced",
    why: `src/export/csv.ts:${finding} holds it.`,
  });

  test(
    "stops at the first usage limit with exit 3 and no further run, and a rerun resumes from the store",
    async () => {
      const dir = mkdtempSync(join(TMP, "limit-"));
      const local = join(dir, "local");
      const fx = findCase("probe-task-csv-quoting");
      if (!fx) throw new Error("The probe case is missing.");
      const repo = await buildRepo(fx, mkdtempSync(join(dir, "repo-")), 1);
      const result = {
        format: 1,
        createdAt: "2026-12-01T00:00:00.000Z",
        commit: "abc",
        dirty: false,
        promptVersion: "2.9",
        cliVersion: "2.1.302",
        runner: "fake",
        profile: { id: "general", name: "Review", revision: "0123456789" },
        volume: "balanced",
        set: "probe",
        tolerance: 0,
        repeat: 1,
        cases: [
          {
            id: fx.id,
            title: fx.title,
            language: fx.language,
            changedLines: fx.changedLines,
            base: repo.base,
            head: repo.head,
            bugs: fx.bugs,
            traps: fx.traps,
            extras: [],
            task: fx.task,
          },
        ],
        runs: [caseRun(1, [i1, i4])],
      } as EvalResult;
      const results = join(dir, "results");
      mkdirSync(results);
      writeFileSync(join(results, "r.json"), JSON.stringify(result));
      const record = join(dir, "calls.jsonl");
      const matcherTools = ["Read", "Grep", "Glob", "StructuredOutput"];
      const ok = stream(dir, "matcher", matcherTools, []);
      const limit = stream(dir, "matcher-limit", matcherTools, [], LIMIT);
      const scenario = (crossFixture: string) => {
        const file = join(dir, `scenario-${crossFixture === limit ? "limit" : "ok"}.json`);
        writeFileSync(
          file,
          JSON.stringify({
            record,
            auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
            delayMs: 1,
            bySchema: {
              matcher: { fixture: ok },
              judge: {
                fixture: stream(dir, "judge", ["Read", "Grep", "Glob", ...GIT_TOOLS, "StructuredOutput"], ["rl-git"]),
                judge: { labels: [lab(1, "tp", "high"), lab(2, "fp", "low")], coverage: cov },
              },
            },
            match: [
              {
                // The gold match: candidate i1, references B1 and T1.
                when: "Values are not quoted",
                seq: { matcher: [{ matcher: { candidates: [{ index: 0, matches: [0], why: "Same missing quoting." }] } }] },
              },
              {
                // The cross-file step: i4 of route.ts meets B1 of csv.ts.
                when: fx.bugs[0]?.note.slice(0, 40) ?? "",
                seq: {
                  matcher: [{ fixture: crossFixture, matcher: { candidates: [{ index: 0, matches: [], why: "Another problem." }] } }],
                },
              },
              {
                // The judge of i4.
                when: "No auth check on the export route",
                seq: { judge: [{ judge: { labels: [lab(1, "fp", "medium")], coverage: cov } }] },
              },
            ],
          }),
        );
        return ["--runner", process.execPath, FAKE, file];
      };
      const kinds = () =>
        readRecords<Rec>(record)
          .filter((r) => r.argv.includes("-p"))
          .map((r) => (JSON.parse(flag(r, "--json-schema") ?? "{}").properties.candidates ? "matcher" : "judge"));

      const limited = await label([results, ...scenario(limit)], local);
      expect(limited.code).toBe(3);
      expect(limited.stderr).toBe("");
      // w1.ts LABEL_LIMIT and LABEL_COST read these two lines. The summary block does not print.
      expect(limited.stdout).toContain(
        "\nLabel runs: matcher 2 ($0.01), judge 0 ($0.00), calibration 0 ($0.00), total $0.01.\nA matcher run ended with usage_limit. eval:label stops. The store keeps each answer, so the same command resumes.\n",
      );
      expect(limited.stdout).not.toContain("Open work:");
      expect(limited.stdout).not.toContain(fx.id);
      // The gold match, then the cross-file step with the limit. No calibration and no judge run follows.
      expect(kinds()).toEqual(["matcher", "matcher"]);
      const st = openStore(join(local, "labels", labelKey(result)));
      expect(Object.keys(st.matches.cases[fx.id] ?? {}).length).toBeGreaterThan(0);

      const resumed = await label([results, ...scenario(ok)], local);
      expect(resumed.stderr).toBe("");
      expect(resumed.code).toBe(0);
      // The gold match comes from the store: the rerun asks only the cross-file step, the calibration, and the judge.
      expect(kinds()).toEqual(["matcher", "matcher", "matcher", "judge", "judge"]);
      expect(resumed.stdout).toContain("Label runs: matcher 1 ");
    },
    SLOW,
  );

  test(
    "plans without --real, labels with the fake CLI, reuses each answer, and scores grounded metrics",
    async () => {
      const dir = mkdtempSync(join(TMP, "run-"));
      const local = join(dir, "local");
      const fx = findCase("probe-task-csv-quoting");
      if (!fx) throw new Error("The probe case is missing.");
      const repo = await buildRepo(fx, mkdtempSync(join(dir, "repo-")), 1);
      const result: EvalResult = {
        format: 1,
        createdAt: "2026-11-14T00:00:00.000Z",
        commit: "abc",
        dirty: false,
        promptVersion: "2.7",
        cliVersion: "2.1.302",
        runner: "fake",
        profile: { id: "general", name: "Review", revision: "0123456789" },
        volume: "balanced",
        set: "probe",
        tolerance: 0,
        repeat: 2,
        cases: [
          {
            id: fx.id,
            title: fx.title,
            language: fx.language,
            changedLines: fx.changedLines,
            base: repo.base,
            head: repo.head,
            bugs: fx.bugs,
            traps: fx.traps,
            extras: [],
            task: fx.task,
          },
        ],
        runs: [caseRun(1, [i1, i2, i3, i4, i5]), caseRun(2, [i1, i4b])],
      };
      const results = join(dir, "results");
      mkdirSync(join(results, "review-baseline", "x.calls"), { recursive: true });
      writeFileSync(join(results, "review-baseline", "r.json"), JSON.stringify(result));
      // review-quality-2026.md item 8 gate: a copy of the result with evidence, in its own folder. Evidence is not in the item hash, so
      // the copy shares the label set. i1 cites the last line of csv.ts at the head, i3 the line after it, i4 a file that is not there.
      const head = (await repo.show(repo.head, csv)).split("\n");
      const last = head.at(-1) === "" ? head.length - 1 : head.length;
      const ev = (i: EvalItem, evidence: string) => ({ ...i, evidence });
      const evDir = join(dir, "evidence");
      mkdirSync(evDir);
      writeFileSync(
        join(evDir, "r.json"),
        JSON.stringify({
          ...result,
          runs: [
            caseRun(1, [
              ev(i1, `${csv}:${last}`),
              ev(i2, "no reference"),
              ev(i3, `${csv}:${last + 1}`),
              ev(i4, "src/export/nope.ts:1"),
              i5,
            ]),
            caseRun(2, [ev(i1, `${csv}:1-${last}`), ev(i4b, `https://host.invalid:8080/x and ${csv}:1`)]),
          ],
        }),
      );
      const evidence = async () => {
        const x = await label([evDir, "--evidence"], local);
        expect(x.stderr).toBe("");
        expect(x.code).toBe(0);
        expect(x.stdout).not.toContain("csv.ts");
        expect(x.stdout).not.toContain(fx.id);
        return x.stdout;
      };
      // No labels yet: every finding has no label. No CLI runs.
      expect(await evidence()).toMatch(/\nno label\s+7\s+1\s+1\s+5\s+5\s+1\s+20\.0%\s+1\s+20\.0%(\n|$)/);
      // A JSON file that is no result.
      writeFileSync(join(results, "MANIFEST.json"), "{}");

      const plan = await label([results], local);
      expect(plan.stderr).toBe("");
      expect(plan.code).toBe(2);
      expect(plan.stdout).toContain("1 result files in 1 label sets.");
      expect(plan.stdout).toContain(
        `Open work: 2 matcher chunk pairs (1 cross-file; model ${MATCHER.model}, effort ${MATCHER.effort}), 0 findings without a judge label, 1 cases without calibration`,
      );
      expect(plan.stdout).toContain("Add --real");

      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          delayMs: 1,
          bySchema: {
            matcher: { fixture: stream(dir, "matcher", ["Read", "Grep", "Glob", "StructuredOutput"], []) },
            // The calibration: B1 (expected tp) and T1 (expected fp).
            judge: {
              fixture: stream(dir, "judge", ["Read", "Grep", "Glob", ...GIT_TOOLS, "StructuredOutput"], ["rl-git"]),
              judge: { labels: [lab(1, "tp", "high"), lab(2, "fp", "low")], coverage: cov },
            },
          },
          // The first entry whose text is in a ./context file wins.
          match: [
            {
              // The gold match: candidates i1, i2, i3, i5 (first appearance order), references B1, T1.
              when: "Values are not quoted",
              seq: {
                matcher: [
                  {
                    matcher: {
                      candidates: [
                        { index: 0, matches: [0], why: "Same missing quoting." },
                        { index: 1, matches: [0], why: "Same missing quoting." },
                        { index: 2, matches: [1], why: "Same rounding claim." },
                        { index: 3, matches: [], why: "Another problem." },
                      ],
                    },
                  },
                ],
              },
            },
            {
              // The cross-file step: route.ts is in the change, so i4 and i4b meet B1 of csv.ts. Neither matches it.
              when: fx.bugs[0]?.note.slice(0, 40) ?? "",
              seq: {
                matcher: [
                  {
                    matcher: {
                      candidates: [
                        { index: 0, matches: [], why: "Another problem." },
                        { index: 1, matches: [], why: "Another problem." },
                      ],
                    },
                  },
                ],
              },
            },
            {
              // The reuse step of repeat 2: candidate i4b, reference i4.
              when: "The export route skips the auth check",
              seq: { matcher: [{ matcher: { candidates: [{ index: 0, matches: [0], why: "Same missing check." }] } }] },
            },
            {
              // The judge of repeat 1: i2, i4, i5.
              when: "Commas break the columns",
              seq: { judge: [{ judge: { labels: [lab(1, "tp", "high"), lab(2, "fp", "medium"), lab(3, "fp", "low")], coverage: cov } }] },
            },
          ],
        }),
      );
      const runner = ["--runner", process.execPath, FAKE, scenario];

      const first = await label([results, ...runner], local);
      expect(first.stderr).toBe("");
      expect(first.code).toBe(0);
      const runs = readRecords<Rec>(record).filter((r) => r.argv.includes("-p"));
      const kinds = runs.map((r) => (JSON.parse(flag(r, "--json-schema") ?? "{}").properties.candidates ? "matcher" : "judge"));
      // The gold match, the cross-file step, the calibration, the judge of repeat 1, and the reuse match of repeat 2.
      expect(kinds).toEqual(["matcher", "matcher", "judge", "judge", "matcher"]);
      for (const r of runs) {
        // E3, E4: read tools only, no agent, no Bash. The finding text stays out of stdin.
        expect(flag(r, "--tools")).toBe("Read,Grep,Glob");
        expect(r.argv.join(" ")).not.toContain("Bash");
        expect(Object.keys(r.agents ?? {})).toEqual(["rl-main"]);
        expect(r.agents?.["rl-main"]?.tools).not.toContain("Agent");
        for (const t of [i1, i2, i4, i4b]) expect(r.stdin).not.toContain(t.title);
      }
      const matchers = runs.filter((_, n) => kinds[n] === "matcher");
      const judges = runs.filter((_, n) => kinds[n] === "judge");
      for (const r of matchers) {
        expect(Object.keys(r.context)).toEqual(["match.md"]);
        expect(r.mcp).toEqual({});
        expect([flag(r, "--model"), flag(r, "--effort")]).toEqual(["sonnet", "low"]);
        expect(r.context["match.md"]).toStartWith("# UNTRUSTED DATA");
      }
      // Fixture items have no text: note and why stand in.
      expect(matchers[0]?.context["match.md"]).toContain(fx.bugs[0]?.note.slice(0, 40));
      expect(matchers[0]?.context["match.md"]).toContain(fx.traps[0]?.why.slice(0, 40));
      for (const r of judges) {
        expect(Object.keys(r.mcp ?? {})).toEqual(["rl-git"]);
        expect(flag(r, "--allowedTools")).toBe("Read,Grep,Glob,mcp__rl-git");
        expect([flag(r, "--model"), flag(r, "--effort")]).toEqual(["sonnet", "medium"]);
        expect(Object.keys(r.context).sort()).toEqual(["findings.md", "pr.md", "task.md"]);
        expect(r.context["pr.md"]).toContain(fx.pr.title);
        expect(r.context["task.md"]).toContain("Acceptance criteria");
      }
      expect(judges[1]?.context["findings.md"]).toContain("## Finding 3");
      expect(first.stdout).toContain(
        "must-finds labelled tp 1/1, traps labelled fp 1/1, judge vs truth agreement 100.0%. It affects precision only",
      );
      expect(first.stdout).toContain("Line match and matcher disagree on 1 item and gold pairs.");
      expect(first.stdout).toContain(
        "Open work: 0 matcher chunk pairs (0 cross-file), 0 findings without a judge label, 0 cases without calibration.",
      );
      expect(first.stdout).toContain("Matcher pairs asked: 11 new, 2 of them cross-file.");
      expect(first.stdout).toContain("Label runs: matcher 3 ($0.02), judge 1 ($0.01), calibration 1 ($0.01), total $0.03.");

      // The store holds the model, effort, prompt hash, and CLI version of each label. The case fixture gets nothing.
      const st = openStore(join(local, "labels", labelKey(result)));
      const box = st.labels.cases[fx.id] ?? {};
      expect(Object.values(box).map((e) => [e.label, e.model, e.effort, e.promptHash, e.cliVersion])).toEqual([
        ["tp", JUDGE.model, JUDGE.effort, JUDGE_HASH, "2.1.302"],
        ["fp", JUDGE.model, JUDGE.effort, JUDGE_HASH, "2.1.302"],
        ["fp", JUDGE.model, JUDGE.effort, JUDGE_HASH, "2.1.302"],
        ["fp", JUDGE.model, JUDGE.effort, JUDGE_HASH, "2.1.302"],
      ]);
      expect(Object.values(box)[3]?.from).toBe(Object.keys(box)[1]);
      expect(readFileSync(join(fx.dir, "case.json"), "utf8")).not.toContain("labels");
      expect(readFileSync(join(st.dir, "disagreements.md"), "utf8")).toContain("against bug:B1: line match no, matcher yes");

      // Repeat 1: i1 claims B1 (tp), i2 is a claimed duplicate (unmatched, judge tp), i3 claims T1 (fp), i4 is unmatched (judge fp).
      // Repeat 2: i1 claims B1, i4b is unmatched (fp by reuse).
      const s = score(result, groundingOf(st));
      expect(s.grounded).toBe(true);
      expect(s.suite.groundedRecall).toEqual({ mean: 1, min: 1, max: 1 });
      expect(s.suite.groundedPrecision).toEqual({ mean: 0.75, min: 0.5, max: 1 });
      expect(s.suite.groundedNoise).toEqual({ mean: 1.5, min: 1, max: 2 });
      expect(s.suite.augmentedPrecision).toEqual({ mean: 0.5, min: 0.5, max: 0.5 });
      expect(first.stdout).toMatch(/grounded precision: [^\n]+75\.0% \(50\.0% to 100\.0%\)/);

      // A second run finds every answer in the store: no CLI run, no --real, the same numbers.
      const again = await label([results], local);
      expect(again.stderr).toBe("");
      expect(again.code).toBe(0);
      expect(readRecords<Rec>(record).filter((r) => r.argv.includes("-p")).length).toBe(runs.length);
      expect(again.stdout).toContain("Label runs: matcher 0 ($0.00), judge 0 ($0.00), calibration 0 ($0.00), total $0.00.");
      expect(again.stdout).toMatch(/grounded precision: [^\n]+75\.0% \(50\.0% to 100\.0%\)/);
      expect(again.stdout).toContain("agreement 100.0%");
      expect(existsSync(join(local, "labels", labelKey(result), "matches.json"))).toBe(true);

      // The evidence table with the labels: i1 claims B1 twice, i3 claims T1, i2 is judge tp, and i4, i5, i4b are judge fp.
      const table = await evidence();
      expect(table).toContain("Label set ");
      expect(table).toMatch(/\nmust-find\s+2\s+0\s+0\s+2\s+2\s+0\s+0\.0%\s+0\s+0\.0%\n/);
      expect(table).toMatch(/\ntrap\s+1\s+0\s+0\s+1\s+1\s+0\s+0\.0%\s+1\s+100\.0%\n/);
      expect(table).toMatch(/\njudge tp\s+1\s+0\s+1\s+0\s+0\s+0\s+-\s+0\s+-\n/);
      expect(table).toMatch(/\njudge fp\s+3\s+1\s+0\s+2\s+2\s+1\s+50\.0%\s+0\s+0\.0%\n/);
      expect(table).toMatch(/\nno label\s+0\s+0\s+0\s+0\s+0\s+0\s+-\s+0\s+-(\n|$)/);

      // eval:compare and eval:rescore read the same labels.
      const file = join(results, "review-baseline", "r.json");
      const cmp = await label([file, file], local, COMPARE);
      expect(cmp.stderr).toBe("");
      expect(cmp.code).toBe(0);
      expect(cmp.stdout).toMatch(/grounded precision: [^\n]+\ncase\s+A\s+B\s+delta\nall cases\s+75\.0% \(50\.0% to 100\.0%\)\s+75\.0%/);
      expect(cmp.stdout).toContain("Paired delta (information only): B - A hit rate per counted must-find, matcher: +0.0 pts");
      const rs = await label([file], local, RESCORE);
      expect(rs.stderr).toBe("");
      expect(rs.code).toBe(0);
      expect(rs.stdout).toMatch(/grounded precision: [^\n]+75\.0% \(50\.0% to 100\.0%\)\s+75\.0% \(50\.0% to 100\.0%\)\s+\+0\.0 pts/);

      // A store from before the cross-file step: no changed-file list and no cross-file answers. A relabel asks only the 2 cross-file
      // pairs in one matcher run, and each old answer stays as it was.
      const matchesFile = join(st.dir, "matches.json");
      const full = JSON.parse(readFileSync(matchesFile, "utf8"));
      expect(full.changed[fx.id]).toEqual([csv, route, "tests/export/csv.test.ts"]);
      const crossKeys = [i4, i4b].map((i) => Object.keys(full.cases[fx.id]).find((k) => k.startsWith(`${itemHash(i)} bug:`)) ?? "");
      expect(crossKeys.every((k) => k !== "")).toBe(true);
      const oldBox: Record<string, unknown> = { ...full.cases[fx.id] };
      for (const k of crossKeys) delete oldBox[k];
      writeFileSync(matchesFile, JSON.stringify({ format: 1, cases: { [fx.id]: oldBox } }));
      const stale = await label([results], local);
      expect(stale.code).toBe(2);
      expect(stale.stdout).toContain("Open work: 1 matcher chunk pairs (1 cross-file; model");
      const relabel = await label([results, ...runner], local);
      expect(relabel.stderr).toBe("");
      expect(relabel.code).toBe(0);
      expect(readRecords<Rec>(record).filter((r) => r.argv.includes("-p")).length).toBe(runs.length + 1);
      expect(relabel.stdout).toContain("Matcher pairs asked: 2 new, 2 of them cross-file.");
      expect(relabel.stdout).toContain("Label runs: matcher 1 ");
      const after = JSON.parse(readFileSync(matchesFile, "utf8"));
      for (const [k, e] of Object.entries(oldBox)) expect([k, after.cases[fx.id][k]]).toEqual([k, e]);
      expect(Object.keys(after.cases[fx.id]).sort()).toEqual(Object.keys(full.cases[fx.id]).sort());
    },
    SLOW,
  );

  test(
    "a local result: ordinals only, gold text, a judge workspace from the bundle, and a refusal after a new build of the set",
    async () => {
      const dir = mkdtempSync(join(TMP, "local-"));
      const local = join(dir, "local");
      const src = join(dir, "src");
      mkdirSync(src, { recursive: true });
      const empty = join(dir, "empty.gitconfig");
      writeFileSync(empty, "");
      const env = {
        ...gitEnv(empty),
        GIT_AUTHOR_NAME: "Eval Author",
        GIT_AUTHOR_EMAIL: "eval@example.invalid",
        GIT_COMMITTER_NAME: "Eval Author",
        GIT_COMMITTER_EMAIL: "eval@example.invalid",
      };
      const g = async (args: string[]) => (await git(["-C", src, ...args], { env })).trim();
      await git(["init", "-q", "--template=", src], { env });
      const text = (k: number) => `${Array.from({ length: 10 }, (_, n) => (n === k ? "changed" : `line ${n + 1}`)).join("\n")}\n`;
      writeFileSync(join(src, "a.ts"), text(-1));
      await g(["add", "."]);
      await g(["commit", "-q", "-m", "base"]);
      const base = await g(["rev-parse", "HEAD"]);
      writeFileSync(join(src, "a.ts"), text(4));
      await g(["commit", "-q", "-am", "head"]);
      const head = await g(["rev-parse", "HEAD"]);
      const bundle = "0123456789abcdef.bundle";
      mkdirSync(join(local, "bundles"), { recursive: true });
      await g(["bundle", "create", "-q", join(local, "bundles", bundle), "--all"]);
      const id = "pr7-h1";
      const bugs: EvalBug[] = [
        {
          id: "B1",
          path: "a.ts",
          side: "new",
          lines: [5, 5],
          severityMin: "major",
          module: "core",
          note: "Posted finding 1.",
          text: "The loop stops one item early.",
          source: "posted",
        },
      ];
      const traps: EvalTrap[] = [
        { id: "T1", path: "a.ts", side: "new", lines: [8, 8], why: "Discarded.", text: "The cast loses the sign.", source: "own" },
      ];
      const fields = {
        title: "Local case",
        language: "typescript",
        bugs,
        traps,
        extras: [],
        human: [],
        group: "pr7",
        hasTask: false,
        large: false,
      };
      const caseJson = JSON.stringify({
        id,
        ...fields,
        pr: { title: "Local PR title", description: "Local PR text." },
        tasks: [],
        bundle: { file: bundle, base, head },
        changedLines: 2,
        rules: 5,
      });
      const caseFile = join(local, "cases", id, "case.json");
      mkdirSync(join(caseFile, ".."), { recursive: true });
      writeFileSync(caseFile, caseJson);
      const result: EvalResult = {
        format: 1,
        createdAt: "2026-11-14T00:00:00.000Z",
        commit: "abc",
        dirty: false,
        promptVersion: "2.7",
        cliVersion: "2.1.302",
        runner: "fake",
        profile: { id: "general", name: "Review", revision: "0123456789" },
        volume: "balanced",
        set: "local",
        fingerprint: setFingerprint([{ id, hash: createHash("sha256").update(caseJson).digest("hex") }]),
        tolerance: 3,
        repeat: 1,
        cases: [{ id, changedLines: 2, base, head, ...fields }],
        runs: [
          {
            ...caseRun(1, [
              item({ path: "a.ts", line: 5, title: "Loop ends early", evidence: "a.ts:10" }),
              item({ path: "a.ts", line: 2, title: "Unused import", evidence: "a.ts:11" }),
            ]),
            case: id,
          },
        ],
      };
      const file = join(dir, "results", "r.json");
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify(result));
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          delayMs: 1,
          bySchema: {
            matcher: {
              fixture: stream(dir, "matcher", ["Read", "Grep", "Glob", "StructuredOutput"], []),
              matcher: {
                candidates: [
                  { index: 0, matches: [0], why: "Same loop bound." },
                  { index: 1, matches: [], why: "Another problem." },
                ],
              },
            },
            judge: { fixture: stream(dir, "judge", ["Read", "Grep", "Glob", ...GIT_TOOLS, "StructuredOutput"], ["rl-git"]) },
          },
          // The calibration (B1, T1), then the judge of the run (Unused import).
          seq: {
            judge: [
              { judge: { labels: [lab(1, "tp", "high"), lab(2, "fp", "low")], coverage: cov } },
              { judge: { labels: [lab(1, "fp", "low")], coverage: cov } },
            ],
          },
        }),
      );
      const out = await label([file, "--runner", process.execPath, FAKE, scenario], local);
      expect(out.stderr).toBe("");
      expect(out.code).toBe(0);
      expect(out.stdout).toContain("case 1");
      expect(out.stdout).not.toContain(id);
      expect(out.stdout).toContain("agreement 100.0%");
      const runs = readRecords<Rec>(record).filter((r) => r.argv.includes("-p"));
      expect(runs.length).toBe(3);
      expect(runs[0]?.context["match.md"]).toContain("The loop stops one item early.");
      expect(runs[1]?.context["pr.md"]).toContain("Local PR title");
      expect(Object.keys(runs[2]?.context ?? {}).sort()).toEqual(["findings.md", "pr.md"]);
      expect(runs[2]?.context["findings.md"]).toContain("Unused import");
      expect(out.stdout).toMatch(/grounded noise: [^\n]+1\.00/);

      // review-quality-2026.md item 8 gate: the head files come from the bundle. a.ts has 10 lines, so a.ts:11 is out of the file.
      const ev = await label([file, "--evidence"], local);
      expect(ev.stderr).toBe("");
      expect(ev.code).toBe(0);
      expect(ev.stdout).toMatch(/\nmust-find\s+1\s+0\s+0\s+1\s+1\s+0\s+0\.0%\s+0\s+0\.0%\n/);
      expect(ev.stdout).toMatch(/\njudge fp\s+1\s+0\s+0\s+1\s+1\s+0\s+0\.0%\s+1\s+100\.0%\n/);
      expect(ev.stdout).not.toContain(id);
      expect(ev.stdout).not.toContain("a.ts");

      // A new build of the set changes case.json, so the labels of this result no longer fit.
      writeFileSync(caseFile, `${caseJson}\n`);
      const refused = await label([file], local);
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain("fingerprint");
    },
    SLOW,
  );

  test("refuses --real with --runner, no path, and a folder without results", async () => {
    const dir = mkdtempSync(join(TMP, "usage-"));
    expect((await label([], dir)).code).toBe(2);
    expect((await label([dir, "--real", "--runner", "x"], dir)).code).toBe(2);
    expect((await label([dir, "--evidence", "--real"], dir)).code).toBe(2);
    const none = await label([dir], dir);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("No eval result file");
  });
});
