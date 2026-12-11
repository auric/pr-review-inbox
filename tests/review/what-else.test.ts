// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/what-else.md: the opt-in variant "what-else". Runner runs and review runs with the fake CLI, a temp git remote,
// and a temp data folder. No test starts the real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { SHIPPED_PROFILES, VERIFY_GROUP, WHAT_ELSE_PROMPT, whatElse } from "../../src/server/review/catalog";
import { createClaudeRunner, type RunOutcome, type RunSpec, SESSION_GATES } from "../../src/server/review/claude";
import { candidatesFile } from "../../src/server/review/context-files";
import { git, gitEnv } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { type Found, followUpUsage, mergeFound, usageOf } from "../../src/server/review/judge";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, ReviewItemDto, RunDetail, RunDto, Variant } from "../../src/shared/dto";
import { type AnchoredFinding, type FindingPayload, REVIEW_PROMPT_VERSION } from "../../src/shared/review";
import type { RunEvent, SDKResultMessage } from "../../src/shared/run-log";
import { whatElseText } from "../../src/web/review/model";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, reviewRemote, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
for (const m of ["jobs", "claude", "judge"])
  console.log(`what-else.test.ts imported from ${Bun.resolveSync(`../../src/server/review/${m}`, import.meta.dir)}`);

const SLOW = 120_000;
const FAKE = join(import.meta.dir, "../support/fake-claude.ts");
const SYNTHETIC = join(import.meta.dir, "../../fixtures/claude-synthetic");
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
const LIVE = ["--input-format", "stream-json"];
// The run folder differs per run, so a path compares by its file name.
const shape = (argv: string[]) => argv.map((a) => (isAbsolute(a) ? basename(a) : a));
const inputsOf = (record: string) => readRecords<{ input?: string }>(record).flatMap((r) => r.input ?? []);

describe("whatElse and WHAT_ELSE_PROMPT", () => {
  test("twice and twice-small win; the removed name lenses3 does not turn it off; the prompt keeps ASD-STE100 sentence length", () => {
    expect(whatElse({ variants: ["what-else"] })).toBe(true);
    expect(whatElse({ variants: [] })).toBe(false);
    expect(whatElse({ variants: ["what-else", "lenses3"] as Variant[] })).toBe(true);
    expect(whatElse({ variants: ["what-else", "twice"] })).toBe(false);
    expect(whatElse({ variants: ["what-else", "twice-small"] })).toBe(false);
    for (const s of WHAT_ELSE_PROMPT.split("\n").flatMap((l) => l.split(/(?<=[.!?:])\s+/)))
      expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
  });

  test("followUpUsage takes the cost from the running total and the tokens and turns of the second turn only", () => {
    const result = (cost: number, turns: number, input: number, subtype = "success") =>
      ({
        type: "result",
        subtype,
        is_error: false,
        num_turns: turns,
        duration_ms: 100 * turns,
        total_cost_usd: cost,
        usage: { input_tokens: input, output_tokens: 1 },
      }) as unknown as SDKResultMessage;
    const o = (second: SDKResultMessage | null) =>
      ({
        status: "completed",
        kind: null,
        text: null,
        result: result(0.25, 10, 100),
        init: null,
        events: [],
        exitCode: 0,
        stderrTail: "",
        ...(second && { followUp: { status: "completed", kind: null, text: null, result: second, cut: null } }),
      }) as RunOutcome;
    expect(followUpUsage(o(result(0.75, 4, 30)))).toEqual({
      costUsd: 0.5,
      turns: 4,
      durationMs: 400,
      tokens: { input_tokens: 30, output_tokens: 1 },
    });
    expect(usageOf(o(result(0.75, 4, 30)))?.costUsd).toBe(0.25);
    // A crash result can carry zeroed totals (agent-sdk/cost-tracking), and no follow-up has no usage.
    expect(followUpUsage(o(result(0, 0, 0, "error_during_execution")))).toBeNull();
    expect(followUpUsage(o(null))).toBeNull();
  });
});

const SCHEMA = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false };

// The flat synthetic review stream with structured output, so a schema run completes.
function flat(base: string) {
  const out = readFileSync(join(SYNTHETIC, "review-flat.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const e = JSON.parse(l);
      return JSON.stringify(e.type === "result" ? { ...e, structured_output: { summary: "one" } } : e);
    });
  const f = join(base, "flat.jsonl");
  writeFileSync(f, `${out.join("\n")}\n`);
  return f;
}

function runnerSetup(scenario: Partial<FakeScenario>, timeoutMs?: number) {
  const base = mkdtempSync(join(tmpdir(), "rl-what-else-runner-"));
  dirs.push(base);
  const work = join(base, "work");
  mkdirSync(work);
  const record = join(base, "record.jsonl");
  const s: FakeScenario = {
    record,
    auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(base, "projects") },
    fixture: flat(base),
    ...scenario,
  };
  const file = join(base, "scenario.json");
  writeFileSync(file, JSON.stringify(s));
  const runner = createClaudeRunner({ command: [process.execPath, FAKE, file], ...(timeoutMs && { timeoutMs }) });
  const spec: RunSpec = {
    cwd: work,
    appDir: join(base, "app"),
    prompt: "Review the change from the merge base to the head.",
    schema: SCHEMA,
    maxTurns: 40,
    main: { description: "Main thread.", prompt: "You coordinate review agents." },
    agents: { "rl-reviewer": { description: "Read-only reviewer.", prompt: "You are a read-only reviewer." } },
    // review-flat.jsonl lists this server tool in init.
    mcpServers: { "rl-stub": { command: "bun", args: ["stub.ts"], tools: ["get_fact"] } },
  };
  const calls = () => readRecords<Call>(record).filter((c) => c.argv?.includes("-p"));
  return { runner, spec, calls, inputs: () => inputsOf(record) };
}

describe("runner followUp (claude.ts)", () => {
  test("the follow-up goes as a second message after the first result; without it the argv and agents.json stay the same", async () => {
    const h = runnerSetup({ later: [{ structured_output: { summary: "two" } }] });
    const plain = await h.runner.run(h.spec);
    expect(plain.followUp).toBeUndefined();
    expect(h.inputs()).toEqual([]);
    const o = await h.runner.run({ ...h.spec, followUp: "Look again." });
    const [one, two] = h.calls() as [Call, Call];
    expect(one.argv).not.toContain("--input-format");
    expect(two.argv.slice(0, 3)).toEqual(["-p", ...LIVE]);
    expect([two.argv[0], ...two.argv.slice(3)]).toEqual(one.argv);
    expect(JSON.stringify(two.agents)).toBe(JSON.stringify(one.agents));
    expect(two.stdin).toBe(one.stdin);
    expect(h.inputs()).toEqual(["Look again."]);
    expect(o.status).toBe("completed");
    expect(o.result?.structured_output).toEqual({ summary: "one" });
    expect(o.followUp?.status).toBe("completed");
    expect(o.followUp?.result?.structured_output).toEqual({ summary: "two" });
  });

  test("no follow-up goes after a first result without structured output", async () => {
    const h = runnerSetup({ fixture: join(SYNTHETIC, "review-flat.jsonl") });
    const o = await h.runner.run({ ...h.spec, followUp: "Look again." });
    expect(o.status).toBe("failed");
    expect(o.followUp).toBeUndefined();
    expect(h.inputs()).toEqual([]);
  });

  test("a loop warning of a review run writes no message, so the follow-up is the only later message", async () => {
    const same = { command: "make test", output: "1 test failed" };
    const h = runnerSetup({ bash: [same, same, same], later: [{ structured_output: { summary: "two" } }] });
    const o = await h.runner.run({ ...h.spec, followUp: "Look again." });
    expect(o.loop?.count).toBe(3);
    expect(h.inputs()).toEqual(["Look again."]);
    expect(o.followUp?.result?.structured_output).toEqual({ summary: "two" });
  });

  test("a time limit in the second turn keeps the first turn completed and fails the second turn", async () => {
    const h = runnerSetup({ later: [{ waitMs: 20_000, structured_output: { summary: "two" } }] }, 2_000);
    const o = await h.runner.run({ ...h.spec, followUp: "Look again." });
    expect(o.status).toBe("completed");
    expect(o.result?.structured_output).toEqual({ summary: "one" });
    expect(o.followUp).toMatchObject({ status: "failed", kind: "process", cut: "time" });
  });
});

const FLUSH = [
  "export function flush(cache: Cache) {",
  "for (const entry of cache.dirty()) {",
  "const lock = cache.lock();",
  "write(entry);",
  "lock.release();",
  "}",
];
const F = (line: number, body: string) => ({
  path: "src/cache/flush.ts",
  side: "new",
  line,
  lineEnd: null,
  anchorText: FLUSH[line - 1],
  severity: "major",
  category: "Correctness",
  title: `TITLE-${body}`,
  body,
  evidence: "",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: `A flush reaches line ${line}.`,
  cause: { path: "src/cache/flush.ts", side: "new", line: 3, lineEnd: null, anchorText: FLUSH[2] },
});
const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const RESULT = (findings: unknown[]) => ({ summary: "One line.", risks: [], questions: [], coverage: NONE, findings });

async function setup(sessionGates?: typeof SESSION_GATES) {
  const root = mkdtempSync(join(tmpdir(), "rl-what-else-"));
  dirs.push(root);
  const remote = await reviewRemote(root, { 2: "source" });
  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-agent-tree.jsonl", structured);
  const raw = (file: string) => claudeStream(root, `r${streams++}`, `claude-synthetic/${file}.jsonl`);
  const profiles: ProfileInput[] = [
    general,
    // The name of the general profile, so the prompt line "- Profile:" is the same.
    { ...general, id: "what", variants: ["what-else"] },
    // A stored profile with the removed variant second-look (experimental-switches.md ES1).
    { ...general, id: "both", name: "Both", variants: ["second-look", "what-else"] as Variant[] },
    // A stored profile with the removed variant lenses3 (experimental-switches.md ES2).
    { ...general, id: "lenses", name: "Lenses", variants: ["lenses3", "what-else"] as Variant[] },
    { ...general, id: "twice", name: "Twice", variants: ["twice", "what-else"] },
    { ...explain, id: "xp", name: "Explain what", variants: ["what-else"] },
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
    sessionGates,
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
  const record = join(root, "calls.jsonl");
  const calls = () => readRecords<Call>(record).filter((c) => c.argv?.includes("-p"));
  const isVerify = (c: Call) => flag(c.argv, "--json-schema").includes('"verdicts"');
  const kinds = () => calls().map((c) => (isVerify(c) ? "verify" : "find"));
  const finders = () => calls().filter((c) => !isVerify(c));
  const live = () => calls().filter((c) => c.argv.includes("--input-format"));
  const inputs = () => inputsOf(record);
  const shown = (d: RunDetail) =>
    d.items.filter((i) => i.kind === "finding").map((i: ReviewItemDto) => [i.body, (i.payload as FindingPayload).pass]);
  const version = (id: number) =>
    (db.query("SELECT prompt_version FROM review_run WHERE id = $id").get({ id }) as { prompt_version: string }).prompt_version;
  return { db, pr, review, runner, stream, raw, start, done, run, push, calls, isVerify, kinds, finders, live, inputs, shown, version };
}

describe("variant what-else (what-else.md)", () => {
  test(
    "the finder gets the same prompt, agents, and argv with and without the variant, except the stream-json input flag",
    async () => {
      // Two data folders, so the second run gets no history.md of the first one.
      const off = await setup();
      off.runner.write({ fixture: off.stream(RESULT([F(3, "ONE")])) });
      const plain = await off.run("general");
      expect(off.kinds()).toEqual(["find", "verify"]);
      expect(off.live()).toEqual([]);
      expect(off.inputs()).toEqual([]);
      expect(plain.run.summary?.whatElse).toBeUndefined();
      expect(whatElseText(plain.run.summary)).toBeNull();
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "ONE")])) });
      const on = await h.run("what");
      expect(on.run.status).toBe("completed");
      const one = off.finders()[0] as Call;
      const two = h.finders()[0] as Call;
      expect(two.argv.slice(0, 3)).toEqual(["-p", ...LIVE]);
      expect(shape([two.argv[0] as string, ...two.argv.slice(3)])).toEqual(shape(one.argv));
      expect(JSON.stringify(two.agents)).toBe(JSON.stringify(one.agents));
      // Each temp remote has its own commit IDs.
      const sha = (t: string) => t.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
      expect(sha(two.stdin)).toBe(sha(one.stdin));
      expect(two.stdin).not.toContain("Look again");
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
    },
    SLOW,
  );

  test(
    "the second turn of the same process adds its findings after the first ones, and both reach the check and the result",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(3, "FIRST")])),
        later: [{ structured_output: RESULT([F(5, "MISSED")]), num_turns: 4, duration_ms: 400, total_cost_usd: 0.01 }],
      });
      const d = await h.run("what");
      expect(d.run.status).toBe("completed");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
      expect(h.finders()[0]?.context["first-findings.md"]).toBeUndefined();
      const cands = (h.calls().find(h.isVerify) as Call).context["candidates.md"] as string;
      expect(cands.indexOf("FIRST")).toBeGreaterThan(-1);
      expect(cands.indexOf("FIRST")).toBeLessThan(cands.indexOf("MISSED"));
      expect(h.shown(d)).toEqual([
        ["FIRST", 1],
        ["MISSED", 2],
      ]);
      // costUsd: the running total after turn 2 minus the total of turn 1 (review-agent-tree.jsonl, 0.00361904).
      expect(d.run.summary?.whatElse).toEqual({ found: 1, costUsd: expect.any(Number) });
      expect(d.run.summary?.whatElse?.costUsd).toBeCloseTo(0.01 - 0.00361904, 10);
      expect(whatElseText(d.run.summary)).toBe("The second turn found 1 more candidate before the check.");
      expect(d.run.summary?.secondLook).toBeUndefined();
      expect(d.events.some((e) => e.id.startsWith("second:"))).toBe(false);
      // The find phase: the turns of both turns and the running cost total of the process.
      const find = d.run.summary?.phases?.find((p) => p.name === "find");
      expect(find?.usage?.turns).toBe(10 + 4);
      expect(find?.usage?.costUsd).toBeCloseTo(0.01, 10);
      expect(h.version(d.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+what-else`);
    },
    SLOW,
  );

  test(
    "above 12 candidates in the union of both turns, the check gets the group line",
    async () => {
      const h = await setup();
      const six = (tag: string) => FLUSH.map((_, i) => F(i + 1, `${tag}${i + 1}`));
      h.runner.write({ fixture: h.stream(RESULT([...six("A"), F(3, "A7")])), later: [{ structured_output: RESULT(six("B")) }] });
      await h.run("what");
      expect(h.kinds()).toEqual(["find", "verify"]);
      const v = h.calls().find(h.isVerify) as Call;
      expect(v.context["candidates.md"]?.match(/^## Candidate \d+$/gm)).toHaveLength(13);
      expect((v.agents["rl-main"]?.prompt ?? "").split("\n")).toContain(VERIFY_GROUP);
    },
    SLOW,
  );

  test(
    "the second turn gives only its findings: its questions and its answered list do not reach the run",
    async () => {
      const h = await setup();
      const repeat = {
        ...RESULT([F(5, "MISSED")]),
        questions: [{ text: "QUESTION-AGAIN", why: "Why." }],
        answered: [{ thread: 9, question: null, outcome: "issue", reply: "R.", finding: 3 }],
      };
      h.runner.write({ fixture: h.stream(RESULT([F(3, "FIRST")])), later: [{ structured_output: repeat }] });
      const d = await h.run("what");
      expect(d.run.status).toBe("completed");
      expect(h.shown(d)).toEqual([
        ["FIRST", 1],
        ["MISSED", 2],
      ]);
      expect(d.items.some((i) => i.body.includes("QUESTION-AGAIN"))).toBe(false);
      expect(d.run.summary?.coverage.skipped.some((l) => l.includes("thread 9"))).toBe(false);
    },
    SLOW,
  );

  test(
    "a failed second turn keeps the first findings, checks them, and names the failure",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(3, "FIRST")])),
        later: [{ structured_output: null, is_error: true, api_error_status: 429, result: "Usage limit reached." }],
      });
      const d = await h.run("what");
      expect(d.run.status).toBe("incomplete");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(h.shown(d)).toEqual([["FIRST", 1]]);
      expect(d.run.summary?.whatElse).toEqual({ found: 0, failed: "usage_limit", costUsd: 0 });
      expect(whatElseText(d.run.summary)).toBe("The second turn failed (usage_limit). The findings of the first turn stay.");
      expect(d.run.summary?.coverage.skipped).toContain("The what-else turn failed: usage_limit. Its findings are missing.");
    },
    SLOW,
  );

  test(
    "a first turn at its turn cap sends no follow-up and gets the salvage run",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([])),
        seq: { review: [{ fixture: h.raw("max-turns-notes") }, { fixture: h.stream(RESULT([F(4, "SALVAGED")])) }] },
      });
      const d = await h.run("what");
      expect(h.kinds()).toEqual(["find", "find", "verify"]);
      expect(h.inputs()).toEqual([]);
      expect(h.finders()[1]?.context["salvage-notes.md"]).toBeDefined();
      expect(h.finders()[1]?.argv).not.toContain("--input-format");
      expect(h.shown(d).map(([body]) => body)).toEqual(["SALVAGED"]);
      expect(d.run.summary?.whatElse).toEqual({ found: 0, failed: "not sent" });
    },
    SLOW,
  );

  test(
    "a cancel between the two turns ends the run cancelled with no check",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(3, "FIRST")])),
        later: [{ waitMs: 10_000, structured_output: RESULT([F(5, "MISSED")]) }],
      });
      const id = h.start("what");
      const end = Date.now() + 30_000;
      while (h.inputs().length < 1 && Date.now() < end) await Bun.sleep(25);
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(h.kinds()).toEqual(["find"]);
      expect(d.items).toEqual([]);
    },
    SLOW,
  );

  test(
    "a stored profile with the removed second-look runs what-else alone: one finder process and no first-findings.md",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(3, "FIRST")])),
        later: [{ structured_output: RESULT([F(5, "MISSED")]) }],
      });
      const d = await h.run("both");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
      expect(h.finders().some((c) => c.context["first-findings.md"] !== undefined)).toBe(false);
      expect(d.run.summary?.secondLook).toBeUndefined();
      expect(d.run.summary?.whatElse).toEqual({ found: 1, costUsd: 0 });
    },
    SLOW,
  );

  test(
    "a stored lenses3 name drops, so what-else asks its second turn; twice wins: its finders get no stream-json input",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "PASS")])), later: [{ structured_output: RESULT([]) }] });
      const lenses = await h.run("lenses");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(lenses.run.summary?.whatElse).toEqual({ found: 0, costUsd: expect.any(Number) });
      expect(h.version(lenses.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+what-else`);
      const twice = await h.run("twice");
      expect(twice.run.summary?.whatElse).toBeUndefined();
      expect(h.finders()).toHaveLength(1 + 2);
      expect(h.live()).toHaveLength(1);
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
    },
    SLOW,
  );

  test(
    "with the live gate off, the variant sends no second turn",
    async () => {
      const h = await setup({ ...SESSION_GATES, live: false });
      h.runner.write({ fixture: h.stream(RESULT([F(3, "FIRST")])), later: [{ structured_output: RESULT([F(5, "MISSED")]) }] });
      const d = await h.run("what");
      expect(d.run.status).toBe("completed");
      expect(h.live()).toEqual([]);
      expect(h.inputs()).toEqual([]);
      expect(h.shown(d).map(([body]) => body)).toEqual(["FIRST"]);
      expect(d.run.summary?.whatElse).toBeUndefined();
    },
    SLOW,
  );

  test(
    "an Explain run and a re-review get no second turn",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "ONE")])), later: [{ structured_output: RESULT([F(5, "MORE")]) }] });
      const xp = await h.run("xp");
      expect(xp.run.kind).toBe("explain");
      expect(h.live()).toEqual([]);
      const first = await h.run("what");
      expect(first.run.summary?.whatElse).toEqual({ found: 1, costUsd: 0 });
      expect(h.live()).toHaveLength(1);
      expect(h.review.saveBrief(h.db, h.pr, { note: "", profile: "what" })).not.toBeNull();
      await h.push();
      const r = h.review.rereview(h.db, h.pr);
      expect(r.status).toBe(202);
      const re = await h.done((r as { run: RunDto }).run.id);
      expect(re.run.since).not.toBeNull();
      expect(re.run.summary?.whatElse).toBeUndefined();
      expect(h.live()).toHaveLength(1);
      expect(h.inputs()).toEqual([WHAT_ELSE_PROMPT]);
    },
    SLOW,
  );
});

// focused-passes.md section 4.4: mergeFound joins the turns of what-else. These cases came from the removed passes.test.ts.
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
    const gap = "The what-else turn failed: schema. Its findings are missing.";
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
