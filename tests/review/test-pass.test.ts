// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/test-pass.md section 4: the variant "test-pass". Review runs with the fake CLI, a temp git remote, and a
// temp data folder. No test starts the real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import {
  SHIPPED_PROFILES,
  TEST_PASS_LINES,
  TEST_PASS_MIN_LINES,
  testLines,
  testPass,
  testPassAgent,
  VERIFY_GROUP,
} from "../../src/server/review/catalog";
import type { RunOutcome } from "../../src/server/review/claude";
import { candidatesFile } from "../../src/server/review/context-files";
import { parseDiff } from "../../src/server/review/diffmap";
import { git, gitEnv } from "../../src/server/review/git";
import { saveInstructionSettings } from "../../src/server/review/instructions";
import { createReviewJobs } from "../../src/server/review/jobs";
import { type Found, mergeFound } from "../../src/server/review/judge";
import { dismissCheck } from "../../src/server/review/repo-checks";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, RunDetail, RunDto, Variant } from "../../src/shared/dto";
import { type AnchoredFinding, type FindingPayload, REVIEW_PROMPT_VERSION, testPassJsonSchema } from "../../src/shared/review";
import type { RunEvent } from "../../src/shared/run-log";
import { testPassText, whatElseText } from "../../src/web/review/model";
import { EXPERIMENTAL, OPT_INS } from "../../src/web/settings/profiles";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { type FakeScenario, readRecords } from "../support/fake-claude";
import { CHECKS_SECTION, NOT_IN_USE, seedChecks } from "../support/kept-checks";
import { claudeStream, fakeRunner, reviewRemote, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`test-pass.test.ts imported from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);

const SLOW = 120_000;
const general = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];
const explain = SHIPPED_PROFILES.find((p) => p.id === "explain") as (typeof SHIPPED_PROFILES)[number];

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

type Call = { argv: string[]; stdin: string; context: Record<string, string>; agents: Record<string, { prompt: string }> };
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
const TEST_FILE = "tests/flush.test.ts";
const line = (n: number) => `check(${n}, flush(cache${n}));`;
const F = (at: number, body: string, o: Record<string, unknown> = {}) => ({
  path: TEST_FILE,
  side: "new",
  line: at,
  lineEnd: null,
  anchorText: line(at),
  severity: "minor",
  category: "test",
  title: `TITLE-${body}`,
  body,
  evidence: "",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: `The product returns a wrong value ${at}.`,
  cause: null,
  module: "core",
  ...o,
});
const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const RESULT = (findings: unknown[]) => ({ summary: "One line.", risks: [], questions: [], coverage: NONE, findings });

async function setup(lines = TEST_PASS_MIN_LINES) {
  const root = mkdtempSync(join(tmpdir(), "rl-test-pass-"));
  dirs.push(root);
  const text = `${Array.from({ length: lines }, (_, i) => line(i + 1)).join("\n")}\n`;
  const remote = await reviewRemote(root, { 2: "source" }, { [TEST_FILE]: text });
  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-agent-tree.jsonl", structured);
  const raw = (file: string) => claudeStream(root, `r${streams++}`, `claude-synthetic/${file}.jsonl`);
  // The runs of the schema key "review": the finder, its salvage, and the test pass.
  const reviews = (...review: Partial<FakeScenario>[]) => runner.write({ fixture: stream(RESULT([])), seq: { review } });
  // One name, so the prompt line "- Profile:" is the same.
  const profiles: ProfileInput[] = [
    { ...general, id: "off", variants: [] },
    { ...general, id: "on", variants: ["test-pass"] },
    { ...general, id: "twice", variants: ["test-pass", "twice"] },
    // A stored profile with the removed variant what-else (experimental-switches.md section 11).
    { ...general, id: "more", variants: ["test-pass", "what-else"] as Variant[] },
    { ...explain, id: "xp", variants: ["test-pass"] },
  ];
  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: "http://127.0.0.1:9", userSlug: FAKE_USER, notifications: false, markAi: false, profiles });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const review = createReviewJobs({
    settings,
    live: createLive(),
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: remote.gitRemote,
    listTools: stubListTools,
  });
  cleanup.unshift(async () => {
    await review.stop();
    settings.close();
  });
  const { id: pr } = db
    .query(
      `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', 'repo', 2, 'Synthetic change', NULL, 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target,
        'feature', 'main', 1000, 1, 1) RETURNING id`,
    )
    .get({ source: remote.source, target: remote.target }) as { id: number };
  const start = (profile: string) => {
    const r = review.review(db, pr, profile);
    expect(r.status).toBe(202);
    return (r as { run: RunDto }).run.id;
  };
  const done = async (id: number) => {
    await review.wait();
    return review.run(db, id) as RunDetail;
  };
  const run = async (profile: string) => done(start(profile));
  // The source head moves to the next commit of reviewRemote, as after a push and a sync.
  const push = async () => {
    const env = gitEnv(join(root, "empty.gitconfig"));
    for (const ref of ["refs/heads/feature", "refs/pull-requests/2/from"])
      await git(["--git-dir", remote.remote, "update-ref", ref, remote.next], { env });
    db.query("UPDATE pull_request SET source_head = $head WHERE id = $pr").run({ head: remote.next, pr });
  };
  const calls = () => readRecords<Call>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p"));
  const kindOf = (c: Call) => {
    const props = JSON.parse(flag(c.argv, "--json-schema")).properties;
    return props.verdicts ? "verify" : props.findings && !props.summary ? "tests" : "find";
  };
  const kinds = () => calls().map(kindOf);
  const call = (kind: string) => calls().find((c) => kindOf(c) === kind) as Call;
  const shown = (d: RunDetail) => d.items.filter((i) => i.kind === "finding").map((i) => [i.body, (i.payload as FindingPayload).pass]);
  const version = (id: number) =>
    (db.query("SELECT prompt_version FROM review_run WHERE id = $id").get({ id }) as { prompt_version: string }).prompt_version;
  return { db, pr, review, runner, stream, raw, reviews, start, done, run, push, calls, kinds, call, shown, version };
}

describe("variant test-pass (test-pass.md)", () => {
  test("the shipped Review has it, twice wins over it, and it is no opt-in or Experimental switch", () => {
    expect(testPass({ variants: ["test-pass"] })).toBe(true);
    expect(testPass({ variants: [] })).toBe(false);
    expect(testPass({ variants: ["test-pass", "twice"] })).toBe(false);
    expect(SHIPPED_PROFILES.map(testPass)).toEqual([true, false]);
    expect(testPass({ variants: [...general.variants, "twice"] })).toBe(false);
    expect([...EXPERIMENTAL, ...OPT_INS].map(([v]) => v as string)).not.toContain("test-pass");
  });

  test("the agent has the lines of section 3 and no profile prompt, check section, or question rule", () => {
    const p = { ...general, prompt: "PROFILE-LENS", modules: ["security", "tests"] as (typeof general)["modules"] };
    const text = testPassAgent(p).prompt;
    expect(text.startsWith(`${TEST_PASS_LINES.join("\n")}\n`)).toBe(true);
    expect(text).toContain("Do not report the points below.");
    expect(text).toContain("Set severity by what the merge must wait for.");
    for (const no of ["PROFILE-LENS", "write a question", "questions.md", "Check section"]) expect(text).not.toContain(no);
    expect(text).toBe(testPassAgent({ ...p, modules: [] }).prompt);
    for (const s of TEST_PASS_LINES.flatMap((l) => l.split(/(?<=[.!?])\s+/))) expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
    expect(Object.keys(testPassJsonSchema().properties as object)).toEqual(["findings", "coverage"]);
  });

  test("the size rule counts the added and removed lines of test files, also of a deleted one", () => {
    const file = (from: string, to: string, body: string[]) =>
      `diff --git a/x b/x\n--- ${from}\n+++ ${to}\n@@ -1,${body.filter((l) => l[0] !== "+").length} +${to === "/dev/null" ? 0 : 1},${body.filter((l) => l[0] !== "-").length} @@\n${body.join("\n")}\n`;
    const diff =
      file("a/tests/a.test.ts", "b/tests/a.test.ts", [" keep", "-old", "+new", "+more"]) +
      file("a/tests/gone.test.ts", "/dev/null", ["-one", "-two"]) +
      file("a/src/a.ts", "b/src/a.ts", ["-old", "+new"]) +
      file("a/tests/README.md", "b/tests/README.md", ["-old", "+new"]);
    expect(testLines(parseDiff(diff))).toBe(5);
  });

  // Row "Re-review, Explain, or twice is on".
  test(
    "Explain, a re-review, and twice get no test pass, and the summary names the switch that blocks it",
    async () => {
      const h = await setup();
      h.reviews({ fixture: h.stream(RESULT([F(3, "ONE")])) });
      expect((await h.run("xp")).run.kind).toBe("explain");
      const { summary } = (await h.run("twice")).run;
      expect(summary?.testPass).toBeUndefined();
      expect(summary?.testPassOff).toEqual(["twice"]);
      expect(testPassText(summary)).toBe("No test pass ran. It does not run while Thorough review is on.");
      expect(h.kinds()).not.toContain("tests");
      const on = (await h.run("on")).run.summary;
      expect(on?.testPass?.found).toBe(1);
      expect(on?.testPassOff).toBeUndefined();
      expect(h.kinds().filter((k) => k === "tests")).toHaveLength(1);
      expect(h.review.saveBrief(h.db, h.pr, { note: "", profile: "on" })).not.toBeNull();
      await h.push();
      const r = h.review.rereview(h.db, h.pr);
      expect(r.status).toBe(202);
      const re = await h.done((r as { run: RunDto }).run.id);
      expect(re.run.since).not.toBeNull();
      expect(re.run.status).not.toBe("failed");
      expect(re.run.summary?.testPass).toBeUndefined();
      expect(re.run.summary?.testPassOff).toBeUndefined();
      expect(h.kinds().filter((k) => k === "tests")).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "a stored profile with the removed what-else gets the test pass, and an old run of what-else still opens",
    async () => {
      const h = await setup();
      h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { fixture: h.stream(RESULT([F(5, "TESTS")])) });
      const d = await h.run("more");
      expect(d.run.status).toBe("completed");
      expect(h.kinds()).toEqual(["find", "tests", "verify"]);
      expect(h.calls().some((c) => c.argv.includes("--input-format"))).toBe(false);
      expect(d.run.summary?.testPass?.found).toBe(1);
      expect(d.run.summary?.testPassOff).toBeUndefined();
      expect(h.version(d.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+test-pass`);
      // The summary and the prompt version that a run of what-else stored.
      const { testPass: _, ...rest } = d.run.summary as NonNullable<typeof d.run.summary>;
      const summary = { ...rest, whatElse: { found: 1, costUsd: 0.1 }, testPassOff: ["what-else"] };
      h.db
        .query("UPDATE review_run SET summary_json = $s, prompt_version = $v WHERE id = $id")
        .run({ s: JSON.stringify(summary), v: `${REVIEW_PROMPT_VERSION}+test-pass+what-else`, id: d.run.id });
      const old = h.review.run(h.db, d.run.id) as RunDetail;
      expect(old.run.summary as unknown).toEqual(summary);
      expect(h.shown(old)).toEqual(h.shown(d));
      expect(whatElseText(old.run.summary)).toBe("The second turn found 1 more candidate before the check.");
      expect(testPassText(old.run.summary)).toBe("No test pass ran. It does not run while What else? is on.");
    },
    SLOW,
  );

  test(
    "above 12 candidates in the union of both runs, the check gets the group line",
    async () => {
      const h = await setup();
      const some = (tag: string, n: number) => Array.from({ length: n }, (_, i) => F(i + 1, `${tag}${i + 1}`));
      h.reviews({ fixture: h.stream(RESULT(some("A", 7))) }, { fixture: h.stream(RESULT(some("B", 6))) });
      await h.run("on");
      expect(h.kinds()).toEqual(["find", "tests", "verify"]);
      const v = h.call("verify");
      expect(v.context["candidates.md"]?.match(/^## Candidate \d+$/gm)).toHaveLength(13);
      expect((v.agents["rl-main"]?.prompt ?? "").split("\n")).toContain(VERIFY_GROUP);
    },
    SLOW,
  );

  // Row "Finder failed or was cancelled".
  test(
    "a failed finder gets no test pass",
    async () => {
      const h = await setup();
      h.reviews({ fixture: h.raw("usage-limit") });
      const d = await h.run("on");
      expect(d.run.status).toBe("failed");
      expect(h.kinds()).toEqual(["find"]);
    },
    SLOW,
  );
  test(
    "a cancelled finder gets no test pass",
    async () => {
      const h = await setup();
      h.reviews({ hang: true });
      const id = h.start("on");
      const end = Date.now() + 30_000;
      while (h.calls().length < 1 && Date.now() < end) await Bun.sleep(25);
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(h.kinds()).toEqual(["find"]);
    },
    SLOW,
  );

  // Row "Too few changed test lines".
  test(
    "one changed test line below the limit: no test pass, and the summary records the count and the limit",
    async () => {
      const h = await setup(TEST_PASS_MIN_LINES - 1);
      h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) });
      const d = await h.run("on");
      expect(d.run.status).toBe("completed");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(d.run.summary?.testPass).toEqual({ lines: 199, min: 200 });
      expect(testPassText(d.run.summary)).toBe("No test pass ran. The change has 199 changed test lines, and the limit is 200.");
      expect(d.events.some((e) => e.id.startsWith("test:"))).toBe(false);
    },
    SLOW,
  );

  test(
    "without the variant, the same change gets no test pass, and the finder call is the same as with it",
    async () => {
      const off = await setup();
      off.reviews({ fixture: off.stream(RESULT([F(3, "FIRST")])) });
      const d = await off.run("off");
      expect(off.kinds()).toEqual(["find", "verify"]);
      expect(d.run.summary?.testPass).toBeUndefined();
      expect(testPassText(d.run.summary)).toBeNull();
      const h = await setup();
      h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) });
      await h.run("on");
      const [one, two] = [off.call("find"), h.call("find")];
      const sha = (t: string) => t.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
      expect(sha(two.stdin)).toBe(sha(one.stdin));
      expect(two.agents).toEqual(one.agents);
      for (const f of ["--json-schema", "--max-turns"]) expect(flag(two.argv, f)).toBe(flag(one.argv, f));
    },
    SLOW,
  );

  // Row "Test pass ends".
  test(
    "the findings of the test pass join the one check as pass 2, and the app drops everything else",
    async () => {
      const h = await setup();
      const extra = {
        ...RESULT([F(5, "TESTS")]),
        summary: "SUMMARY-2",
        risks: ["RISK-2"],
        questions: [{ text: "QUESTION-2", why: "Why." }],
        coverage: { read: ["READ-2"], skipped: ["SKIPPED-2"], unavailable: ["UNAVAILABLE-2"], notChecked: ["NOT-CHECKED-2"] },
        answered: [{ thread: 9, question: null, outcome: "issue", evidence: "", reply: "R.", finding: 0 }],
      };
      h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { fixture: h.stream(extra) });
      const d = await h.run("on");
      expect(d.run.status).toBe("completed");
      expect(h.kinds()).toEqual(["find", "tests", "verify"]);
      const t = h.call("tests");
      expect(t.argv).not.toContain("--resume");
      expect(flag(t.argv, "--max-turns")).toBe("40");
      expect(Object.keys(t.agents)).toEqual(["rl-main"]);
      expect(t.agents["rl-main"]?.prompt.startsWith(TEST_PASS_LINES.join("\n"))).toBe(true);
      expect(t.stdin).toContain("Review the changed tests of the change ");
      // It does not see the first findings.
      expect(JSON.stringify([t.stdin, t.context, t.agents])).not.toContain("FIRST");
      const cands = h.call("verify").context["candidates.md"] as string;
      expect(cands.indexOf("FIRST")).toBeGreaterThan(-1);
      expect(cands.indexOf("FIRST")).toBeLessThan(cands.indexOf("TESTS"));
      expect(h.shown(d)).toEqual([
        ["FIRST", 1],
        ["TESTS", 2],
      ]);
      expect(JSON.stringify([d.run.summary, d.items])).not.toMatch(
        /(SUMMARY|RISK|QUESTION|READ|SKIPPED|UNAVAILABLE|NOT-CHECKED)-2|thread 9/,
      );
      expect(d.run.summary?.testPass).toEqual({ lines: 200, min: 200, found: 1, costUsd: expect.any(Number) });
      expect(testPassText(d.run.summary)).toBe("The test pass found 1 more candidate before the check.");
      // The finder events, then the test pass, then the check. The find phase holds the usage of both runs.
      const seqs = (f: (id: string) => boolean) => d.events.filter((e) => f(e.id)).map((e) => e.seq);
      const tests = seqs((id) => id.startsWith("test:"));
      expect(d.events.find((e) => e.id === "test:start")).toMatchObject({ tool: "Pass" });
      expect(tests.length).toBeGreaterThan(1);
      expect(Math.max(...seqs((id) => !/^(test|check):/.test(id)))).toBeLessThan(Math.min(...tests));
      expect(Math.max(...tests)).toBeLessThan(Math.min(...seqs((id) => id.startsWith("check:"))));
      expect(d.run.summary?.phases?.map((p) => [p.name, p.usage?.turns])).toEqual([
        ["find", 20],
        ["check", 10],
      ]);
      expect(h.version(d.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+test-pass`);
    },
    SLOW,
  );

  test(
    "the test pass runs after the finder salvage and does not get its notes",
    async () => {
      const h = await setup();
      h.reviews(
        { fixture: h.raw("max-turns-notes") },
        { fixture: h.stream(RESULT([F(4, "SALVAGED")])) },
        { fixture: h.stream(RESULT([F(5, "TESTS")])) },
      );
      const d = await h.run("on");
      expect(h.kinds()).toEqual(["find", "find", "tests", "verify"]);
      expect(h.calls()[1]?.context["salvage-notes.md"]).toBeDefined();
      expect(h.call("tests").context["salvage-notes.md"]).toBeUndefined();
      expect(h.shown(d)).toEqual([
        ["SALVAGED", 1],
        ["TESTS", 2],
      ]);
    },
    SLOW,
  );

  // Row "Test pass fails or hits a cap".
  for (const [name, file, kind] of [
    ["fails", "usage-limit", "usage_limit"],
    ["reaches its turn cap", "max-turns-notes", "max_turns"],
  ] as const)
    test(
      `a test pass that ${name} keeps the first findings, names the failure in one coverage line, and gets no salvage`,
      async () => {
        const h = await setup();
        h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { fixture: h.raw(file) });
        const d = await h.run("on");
        expect(d.run.status).toBe("incomplete");
        expect(h.kinds()).toEqual(["find", "tests", "verify"]);
        expect(h.shown(d)).toEqual([["FIRST", 1]]);
        expect(d.run.summary?.testPass).toMatchObject({ lines: 200, min: 200, found: 0, failed: kind });
        const c = d.run.summary?.coverage;
        expect([...(c?.skipped ?? []), ...(c?.unavailable ?? []), ...(c?.notChecked ?? [])].filter((l) => l.includes("test pass"))).toEqual(
          [`The test pass failed: ${kind}. Its findings are missing.`],
        );
        expect(testPassText(d.run.summary)).toBe(`The test pass failed (${kind}). The findings of the review stay.`);
      },
      SLOW,
    );

  // Row "Cancel".
  test(
    "a cancel in the test pass ends the run cancelled with no check, and the usage of the finder counts",
    async () => {
      const h = await setup();
      h.reviews({ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { hang: true });
      const id = h.start("on");
      const end = Date.now() + 30_000;
      while (h.calls().length < 2 && Date.now() < end) await Bun.sleep(25);
      expect(h.kinds()).toEqual(["find", "tests"]);
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(h.kinds()).toEqual(["find", "tests"]);
      expect(d.items).toEqual([]);
      expect(d.run.usage?.turns).toBe(10);
      expect(d.events.some((e) => e.id === "test:start")).toBe(true);
    },
    SLOW,
  );
  test(
    "a cancel in the check counts the usage of the finder and of the test pass",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "FIRST")])), seq: { verify: [{ hang: true }] } });
      const id = h.start("on");
      const end = Date.now() + 30_000;
      while (h.calls().length < 3 && Date.now() < end) await Bun.sleep(25);
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(h.kinds()).toEqual(["find", "tests", "verify"]);
      expect(d.run.usage?.turns).toBe(20);
    },
    SLOW,
  );
});

// focused-passes.md section 4.4: mergeFound joins the findings of the finder and of the test pass.
const anchor = (line: number) => ({
  path: "src/a.ts",
  line,
  lineEnd: line,
  state: "exact" as const,
  excerpt: [{ n: line, kind: "add" as const, text: `const x${line} = ${line};` }],
});
const finding = (line: number, o: Partial<AnchoredFinding> = {}): AnchoredFinding =>
  ({
    path: "src/a.ts",
    side: "new",
    line,
    lineEnd: null,
    anchorText: `const x${line} = ${line};`,
    severity: "major",
    category: "Correctness",
    body: `Body ${line}.`,
    evidence: `src/a.ts:${line}`,
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    title: `Title ${line}`,
    trigger: `Trigger ${line}.`,
    cause: null,
    rule: "",
    module: "core",
    anchor: anchor(line),
    ...o,
  }) as AnchoredFinding;
// A Found of one pass. raw names the pass.
const found = (k: number, findings: AnchoredFinding[], o: Partial<Found> = {}): Found => ({
  raw: `RAW-${k}`,
  outcome: { status: "completed", events: [] } as unknown as RunOutcome,
  summary: {
    summary: `Summary ${k}.`,
    risks: [`Risk ${k}.`, "Shared risk."],
    coverage: { read: ["src/a.ts", `src/${k}.ts`], skipped: [`Skip ${k}.`], unavailable: [], notChecked: ["Shared note."] },
    dropped: [],
  },
  candidates: findings.map((f, i) => ({ n: i + 1, finding: f, group: null, from: null })),
  questions: [{ text: `Q${k}?`, why: "W." }],
  replies: [],
  gaps: [`Gap ${k}.`],
  ...o,
});

describe("mergeFound (focused-passes.md section 4.4)", () => {
  test("the union in pass order: renumbered, with pass, overlap groups over both passes, and the merge rules of each field", () => {
    const reply = { status: "new", payload: { thread: 1 } } as unknown as Found["replies"][number];
    const later = { status: "new", payload: { thread: 2 } } as unknown as Found["replies"][number];
    const events = [{ id: "e1" }, { id: "e2" }] as RunEvent[];
    const gap = "The test pass failed: schema. Its findings are missing.";
    const m = mergeFound(
      [
        { k: 1, found: found(1, [finding(1), finding(5)], { replies: [reply] }) },
        { k: 2, found: found(2, [finding(1), finding(9)], { replies: [later] }) },
      ],
      2,
      { gaps: [gap], events },
    );
    expect(m.candidates.map((c) => [c.n, c.finding.anchor.line, c.finding.pass, c.group, c.from])).toEqual([
      [1, 1, 1, 1, null],
      [2, 5, 1, null, null],
      [3, 1, 2, 1, null],
      [4, 9, 2, null, null],
    ]);
    expect(m.questions.map((q) => q.text)).toEqual(["Q1?", "Q2?"]);
    expect(m.replies).toEqual([reply]);
    expect(m.summary.summary).toBe("Summary 1.");
    expect(m.summary.risks).toEqual(["Risk 1.", "Shared risk.", "Risk 2."]);
    expect(m.summary.coverage).toEqual({
      read: ["src/a.ts", "src/1.ts", "src/2.ts"],
      skipped: ["Skip 1.", "Skip 2.", gap],
      unavailable: [],
      notChecked: ["Shared note."],
    });
    expect(m.gaps).toEqual(["Gap 1.", "Gap 2.", gap]);
    expect(m.raw).toBe("# Pass 1 of 2\n\nRAW-1\n# Pass 2 of 2\n\nRAW-2");
    expect(m.outcome.events).toBe(events);
    expect(m.checked).toBeUndefined();
  });

  test("candidates.md does not show the pass", () => {
    const a = candidatesFile([{ n: 1, finding: finding(1), group: null, from: null }]).file.text;
    expect(candidatesFile([{ n: 1, finding: finding(1, { pass: 2 }), group: null, from: null }]).file.text).toBe(a);
  });
});

// docs/plans/review-v2/suggested-checks.md section 10, criteria 4, 5, and 8. recheck.test.ts has the other runs of a PR, and
// own-test-pass.test.ts has the runs of a task part.
describe("the kept checks of the repository in a review", () => {
  const sent = (c: Call) => JSON.stringify([c.stdin, c.agents]).replace(/\b[0-9a-f]{40}\b/g, "<sha>");
  const inJson = JSON.stringify(`\n${CHECKS_SECTION}\n`).slice(1, -1);

  for (const profile of ["on", "twice"])
    test(
      `${profile}: each CLI call gets the section once per project instructions, and the prompts differ in nothing else`,
      async () => {
        const prompts = async (checks: boolean) => {
          const h = await setup();
          saveInstructionSettings(h.db, { project: "PROJ", repo: "repo" }, { target: true, local: [], extra: "EXTRA-CANARY" });
          const ids = checks ? seedChecks(h.db) : [];
          h.reviews({ fixture: h.stream(RESULT([F(3, "ONE")])) });
          const d = await h.run(profile);
          expect(d.run.status).toBe("completed");
          expect(d.run.instructions?.checks).toEqual(checks ? ids : undefined);
          expect(d.run.instructions?.files.map((f) => f.source)).toEqual(["target", "settings", ...(checks ? ["checks" as const] : [])]);
          return { kinds: h.kinds().sort(), sent: h.calls().map(sent).sort() };
        };
        const off = await prompts(false);
        const on = await prompts(true);
        expect(on.kinds).toEqual(off.kinds);
        expect(new Set<string>(on.kinds)).toEqual(new Set(profile === "on" ? ["find", "tests", "verify"] : ["find", "verify"]));
        for (const s of on.sent) {
          expect(s).toContain(inJson);
          expect(s.split(inJson).length).toBe(s.split("# Project instructions\\n").length);
          expect(s).not.toMatch(NOT_IN_USE);
        }
        expect(on.sent.map((s) => s.replaceAll(inJson, "")).sort()).toEqual(off.sent);
      },
      SLOW,
    );

  test(
    "a check that the user removes during a review stays in the later calls of that review, and the next review runs without it",
    async () => {
      const h = await setup();
      const ids = seedChecks(h.db);
      h.reviews({ fixture: h.stream(RESULT([F(3, "ONE")])) });
      const id = h.start("on");
      const end = Date.now() + 30_000;
      while (h.calls().length < 1 && Date.now() < end) await Bun.sleep(5);
      for (const c of ids) expect(dismissCheck(h.db, c).status).toBe(200);
      const d = await h.done(id);
      expect(h.kinds()).toEqual(["find", "tests", "verify"]);
      for (const c of h.calls()) expect(c.stdin + JSON.stringify(c.agents)).toContain("KEPT-TWO");
      expect(d.run.instructions?.checks).toEqual(ids);
      const next = await h.run("on");
      expect(next.run.instructions?.checks).toBeUndefined();
      for (const c of h.calls().slice(3)) expect(sent(c)).not.toContain("KEPT-");
    },
    SLOW,
  );
});
