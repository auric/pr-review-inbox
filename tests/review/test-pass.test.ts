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
} from "../../src/server/review/catalog";
import { parseDiff } from "../../src/server/review/diffmap";
import { git, gitEnv } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, RunDetail, RunDto } from "../../src/shared/dto";
import { type FindingPayload, REVIEW_PROMPT_VERSION, testPassJsonSchema } from "../../src/shared/review";
import { testPassText } from "../../src/web/review/model";
import { EXPERIMENTAL, OPT_INS } from "../../src/web/settings/profiles";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { type FakeScenario, readRecords } from "../support/fake-claude";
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
    { ...general, id: "more", variants: ["test-pass", "what-else"] },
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
  test("the shipped Review has it, twice and what-else win over it, and it is no opt-in or Experimental switch", () => {
    expect(testPass({ variants: ["test-pass"] })).toBe(true);
    expect(testPass({ variants: [] })).toBe(false);
    expect(testPass({ variants: ["test-pass", "twice"] })).toBe(false);
    expect(testPass({ variants: ["test-pass", "what-else"] })).toBe(false);
    expect(SHIPPED_PROFILES.map(testPass)).toEqual([true, false]);
    for (const v of ["twice", "what-else"] as const) expect(testPass({ variants: [...general.variants, v] })).toBe(false);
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

  // Row "Re-review, Explain, or twice or what-else is on".
  test(
    "Explain, a re-review, twice, and what-else get no test pass, and the summary names the switch that blocks it",
    async () => {
      const h = await setup();
      h.reviews({ fixture: h.stream(RESULT([F(3, "ONE")])) });
      expect((await h.run("xp")).run.kind).toBe("explain");
      for (const [id, off, name] of [
        ["twice", "twice", "Thorough review"],
        ["more", "what-else", "What else?"],
      ] as const) {
        const { summary } = (await h.run(id)).run;
        expect(summary?.testPass).toBeUndefined();
        expect(summary?.testPassOff).toEqual([off]);
        expect(testPassText(summary)).toBe(`No test pass ran. It does not run while ${name} is on.`);
      }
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
