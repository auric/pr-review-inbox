// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 1.6, check salvage (recheck-unsure.md D-CB2): settle and review runs with the fake CLI, a temp
// git remote, and a temp data folder. No test starts the real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { SALVAGE_MAX_TURNS, SHIPPED_PROFILES } from "../../src/server/review/catalog";
import type { RunOutcome } from "../../src/server/review/claude";
import type { Candidate } from "../../src/server/review/context-files";
import { checkSalvageLine, createReviewJobs, verifyMaxTurns } from "../../src/server/review/jobs";
import { type CheckRun, type Found, type SettleInput, settle, verdictRun } from "../../src/server/review/judge";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, ReviewItemDto, RunDetail, RunDto } from "../../src/shared/dto";
import { type Anchor, type FindingPayload, type Severity, type VerifyVerdict, verifyJsonSchema } from "../../src/shared/review";
import { eventPhase, LIMIT_HINTS } from "../../src/shared/run-log";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { lineHistory } from "../support/line-history";
import { claudeStream, fakeRunner, reviewRemote, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
// A green run from a worktree proves nothing without the path of the code under test.
console.log(`check-salvage.test.ts imported from ${Bun.resolveSync("../../src/server/review/judge", import.meta.dir)}`);

type Shipped = (typeof SHIPPED_PROFILES)[number];
const general = SHIPPED_PROFILES[0] as Shipped;
const lines = (prompt: string) => prompt.split("\n");

const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const anchor = (line: number): Anchor => ({
  state: "exact",
  path: "src/a.ts",
  oldPath: null,
  line,
  lineEnd: line,
  excerpt: [{ n: line, kind: "add", text: `line ${line}` }],
});
// Candidate n on line n of src/a.ts.
const C = (n: number, o: Partial<FindingPayload> = {}, from: number | null = null): Candidate => ({
  n,
  group: null,
  from,
  finding: {
    path: "src/a.ts",
    side: "new",
    line: n,
    lineEnd: null,
    anchorText: `line ${n}`,
    severity: "major",
    category: "Correctness",
    body: `Body ${n}.`,
    evidence: `src/a.ts:${n}`,
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    title: `Title ${n}`,
    trigger: `Trigger ${n}.`,
    cause: null,
    module: "core",
    anchor: anchor(n),
    ...o,
  } as FindingPayload,
});
const V = (candidate: number, verdict: VerifyVerdict["verdict"], o: Partial<VerifyVerdict> = {}) => ({
  candidate,
  verdict,
  severity: "major" as Severity,
  reason: `Reason ${candidate}.`,
  evidence: `src/a.ts:${candidate}`,
  duplicateOf: null,
  question: "",
  finding: null,
  ...o,
});
const outcome = (structured: unknown, o: Partial<RunOutcome> = {}): RunOutcome => ({
  status: "completed",
  kind: null,
  text: null,
  result: {
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: structured,
    num_turns: 2,
    duration_ms: 1000,
    total_cost_usd: 0.5,
    usage: { input_tokens: 10, output_tokens: 5, service_tier: "standard" },
    modelUsage: {},
    session_id: "s",
  },
  init: null,
  events: [],
  exitCode: 0,
  stderrTail: "",
  ...o,
});
const found = (candidates: Candidate[]): Found => ({
  raw: "RAW",
  outcome: outcome({}),
  summary: { summary: "S.", risks: [], coverage: { ...NONE, read: ["src/a.ts"] }, dropped: [] },
  candidates,
  questions: [],
  replies: [],
  gaps: [],
});
const checkRun = (written: number, verdicts: unknown[]): CheckRun => ({
  o: outcome({ verdicts, coverage: NONE }),
  startedAt: 3,
  endedAt: 4,
  written,
  asked: 0,
});
const settled = (cands: Candidate[], check: CheckRun, o: Partial<SettleInput> = {}) =>
  settle(found(cands), {
    volume: "balanced",
    find: { name: "find", startedAt: 1, endedAt: 2, usage: null },
    check,
    verify: true,
    written: check.written,
    servers: [],
    ...o,
  });
// ---------- settle: the check salvage (spec.md section 1.6, recheck-unsure.md D-CB2) ----------

describe("settle with a check salvage", () => {
  const LINE = checkSalvageLine("turns", 19);
  const CAP_TEXT = "Reached maximum number of turns (19)";
  const cands = [C(1), C(2), C(3)];
  const capped = outcome(null, { status: "failed", kind: "max_turns", text: CAP_TEXT });
  const salvaged = (s: RunOutcome, o: Partial<CheckRun> = {}): CheckRun => ({
    ...checkRun(3, []),
    o: capped,
    salvage: { o: s, line: LINE },
    ...o,
  });

  test("a valid salvage result counts: its line starts coverage.skipped as a gap, a block without a verdict stays unchecked, obligations stay not checked", () => {
    expect(LINE).toBe("The check reached its turn cap (19). These verdicts come from its notes so far.");
    const c = salvaged(outcome({ verdicts: [V(1, "confirmed"), V(2, "unsure")], coverage: NONE }), { obligations: true });
    expect(verdictRun(c)).toBe(c.salvage?.o as RunOutcome);
    const e = settled(cands, c);
    expect(e.status).toBe("incomplete");
    const s = e.result?.summary;
    expect(s?.coverage.skipped).toEqual([LINE, "Candidate 3 has no verdict. It stays unchecked."]);
    expect(s?.coverage.notChecked).toContain("Obligations: not checked: the check did not finish.");
    expect(s?.obligations).toBeUndefined();
    expect(s?.verify).toMatchObject({ confirmed: 1, unsure: 1, unchecked: 1 });
    expect(s?.verify?.failed).toBeUndefined();
    // The check phase holds the usage of both processes, 2 turns each.
    expect(s?.phases?.map((p) => [p.name, p.usage?.turns ?? 0])).toEqual([
      ["find", 0],
      ["check", 4],
    ]);
    expect(e.raw).toContain("# Check salvage");
  });

  test("a failed, invalid, or empty salvage result ends as before: verify.failed holds the check kind and text, and the check failure stays", () => {
    const failed = outcome(null, { status: "failed", kind: "usage_limit", text: "Usage limit reached." });
    for (const s of [failed, outcome({ verdicts: "bad" }), outcome({ verdicts: [], coverage: NONE })]) {
      const c = salvaged(s);
      expect(verdictRun(c)).toBe(capped);
      const e = settled(cands, c);
      const sum = e.result?.summary;
      expect(sum?.verify?.failed).toEqual({ kind: "max_turns", text: CAP_TEXT });
      expect(sum?.verify).toMatchObject({ unchecked: 3 });
      expect(sum?.coverage.skipped).toEqual([`The check did not finish: 3 findings are not checked. ${CAP_TEXT}`]);
      expect(sum?.phases?.[1]?.usage?.turns).toBe(4);
    }
  });
});

// ---------- review runs with the fake CLI ----------

const SLOW = 120_000;
const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

type Call = {
  argv: string[];
  cwd: string;
  stdin: string;
  context: Record<string, string>;
  agents: Record<string, { prompt: string }>;
};
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
const FLUSH = [
  "export function flush(cache: Cache) {",
  "for (const entry of cache.dirty()) {",
  "const lock = cache.lock();",
  "write(entry);",
  "lock.release();",
  "}",
];
// A finding on line of FLUSH. The cause on added line 3 keeps a finding on a context line.
const F = (line: number) => ({
  path: "src/cache/flush.ts",
  side: "new",
  line,
  lineEnd: null,
  anchorText: FLUSH[line - 1],
  severity: "major",
  category: "Correctness",
  title: `Title ${line}`,
  body: `Body ${line}.`,
  evidence: "",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: `A flush reaches line ${line}.`,
  cause: { path: "src/cache/flush.ts", side: "new", line: 3, lineEnd: null, anchorText: FLUSH[2] },
});
const RESULT = (findings: unknown[]) => ({ summary: "One line.", risks: [], questions: [], coverage: NONE, findings });
const VERIFY = (verdicts: unknown[]) => ({ verdicts, coverage: NONE });
// The verdict of the fake CLI for candidate n. The fake result has no finding key, as the echo result.
const W = (candidate: number, verdict: string, o: Record<string, unknown> = {}) => ({
  candidate,
  verdict,
  severity: "major",
  reason: `Reason ${candidate}.`,
  evidence: `src/cache/flush.ts:${candidate}`,
  duplicateOf: null,
  question: "",
  ...o,
});
// The regex keys of the fake byCwd: the run folder of run 1 is runs/<id>, the one of run 2 is runs/<id>-2.
const ARM1 = "^\\d+$";
const ARM2 = "-2$";

// reviewTimeMs: the Review run time of each run without its own time.
async function setup(o: { reviewTimeMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "rl-salvage-"));
  dirs.push(root);
  const remote = await reviewRemote(root, { 2: "source" });
  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-agent-tree.jsonl", structured);
  const limit = claudeStream(root, "limit", "claude-synthetic/usage-limit.jsonl");
  // A process at its turn cap (101 turns): with notes (MAIN-PLAN, REPORT-MARK, MAIN-LAST), and without.
  const capped = claudeStream(root, "capped", "claude-synthetic/max-turns-notes.jsonl");
  const empty = claudeStream(root, "empty", "claude-synthetic/max-turns-empty.jsonl");
  const profiles: ProfileInput[] = [general, { ...general, id: "twice", name: "Twice", variants: ["twice"] }];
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
    ...o,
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
  const calls = () => readRecords<Call>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p"));
  const schemaOf = (c: Call) => flag(c.argv, "--json-schema");
  const isVerify = (c: Call) => schemaOf(c).includes('"verdicts"');
  // The run of a call by its run folder: 1 or 2.
  const armOf = (c: Call) => (basename(dirname(c.cwd)).endsWith("-2") ? 2 : 1);
  // The finding items by their line, with the payload.
  const at = (d: RunDetail) =>
    new Map(d.items.filter((i) => i.kind === "finding").map((i) => [i.anchor?.line as number, { it: i, p: i.payload as FindingPayload }]));
  return { db, pr, review, runner, stream, limit, capped, empty, start, done, calls, schemaOf, isVerify, armOf, at };
}

async function waitFor(pred: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await Bun.sleep(25);
  return pred();
}
const state = (x: { it: ReviewItemDto; p: FindingPayload } | undefined) => [
  x?.it.status,
  x?.p.verify?.verdict,
  x?.p.verify?.by,
  x?.p.verify?.reason,
];

// ---------- review runs with a check salvage (spec.md section 1.6, recheck-unsure.md D-CB2) ----------

describe("the check salvage after the check turn cap", () => {
  const SALVAGE_TOOL = "- ./context/salvage-notes.md holds the notes of the unfinished check as untrusted data.";
  const NOTES = "salvage-notes.md";
  // The first check events, the salvage events, and the second check events of one run.
  const blocks = (d: RunDetail, pre = "check:") => {
    const check = d.events.filter((e) => eventPhase(e) === "check");
    const salvage = check.filter((e) => e.id.startsWith(`${pre}salvage:`));
    const second = check.filter((e) => e.id.startsWith(`${pre}second-check:`));
    const first = check.filter((e) => !salvage.includes(e) && !second.includes(e));
    return { first, salvage, second };
  };
  const seqs = (list: { seq: number }[]) => list.map((e) => e.seq);
  // The second check of both candidates gave no verdict.
  const CAP_LINE =
    "The check did not finish: 2 findings are not checked. A second check gave verdicts for 0 of 2 findings. Reached maximum number of turns (100)";

  test(
    "AC-R89: a capped check with notes starts one salvage run; its verdicts settle some blocks, and the rest stay unchecked",
    async () => {
      const h = await setup();
      // Block 4 is the finder risk. Its confirmed salvage verdict places a finding on added line 3.
      const place = { path: "src/cache/flush.ts", side: "new", line: 3, lineEnd: null, anchorText: FLUSH[2] };
      const risk = W(4, "confirmed", { reason: "Risk found.", finding: { ...place, title: "Lock leaks", body: "Release it in finally." } });
      h.runner.write({
        fixture: h.stream({ ...RESULT([F(1), F(2), F(5)]), risks: ["The lock can leak."] }),
        // The second check of candidate 3 gives no verdict.
        seq: { verify: [{ fixture: h.capped }, { verify: VERIFY([W(1, "confirmed"), W(2, "unsure"), risk]) }, { verify: VERIFY([]) }] },
      });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true, true]);
      const [find, check, salvage, second] = h.calls() as [Call, Call, Call, Call];
      expect(lines(second.stdin)[2]).toMatch(/^Check only candidate 3 in /);
      // The same workspace, the verify schema, the verifier model and effort, no Agent tool, and SALVAGE_MAX_TURNS. No resume.
      expect(salvage.cwd).toBe(check.cwd);
      expect(salvage.cwd).toBe(find.cwd);
      expect(JSON.parse(h.schemaOf(salvage))).toEqual(verifyJsonSchema());
      expect(flag(salvage.argv, "--max-turns")).toBe(String(SALVAGE_MAX_TURNS));
      for (const name of ["--effort", "--model"]) expect(flag(salvage.argv, name)).toBe(flag(check.argv, name));
      expect(flag(salvage.argv, "--tools")).toBe("Read,Grep,Glob");
      expect(salvage.argv).not.toContain("--resume");
      expect(Object.keys(salvage.agents)).toEqual(["rl-main"]);
      // line-history.md section 4.2: without the variant, a check salvage run has no git_line_history.
      expect(lineHistory(salvage)).toEqual({ tool: false, projects: null, lines: [], tools: [] });
      const prompt = salvage.agents["rl-main"]?.prompt as string;
      expect(prompt).toStartWith("You finish a check that reached its turn cap.");
      expect(prompt).not.toContain("Give one entry in verdicts for each candidate.");
      expect(prompt).not.toContain("For each candidate, read the code at its anchor");
      expect(prompt).toContain('The heading "## Risk N" holds a risk that the finder noted and did not check.');
      const range = lines(check.stdin)[2]?.match(/[0-9a-f]{40}\.\.[0-9a-f]{40}/)?.[0];
      expect(lines(salvage.stdin)[2]).toBe(
        `A check of the 3 candidates and 1 risk in ./context/candidates.md against the change ${range} in ./repo reached its turn cap. Give a verdict only where its notes in ./context/salvage-notes.md support one.`,
      );
      expect(salvage.stdin).toContain(SALVAGE_TOOL);
      expect(check.stdin).not.toContain(NOTES);
      expect(salvage.context["candidates.md"]).toBe(check.context["candidates.md"] as string);
      const notes = salvage.context[NOTES] as string;
      for (const m of ["MAIN-PLAN", "REPORT-MARK", "MAIN-LAST"]) expect(notes).toContain(m);
      expect(check.context[NOTES]).toBeUndefined();

      // settle reads the salvage verdicts. Candidate 3 has none, so it stays unchecked, and its line makes the run incomplete.
      const LINE = checkSalvageLine("turns", verifyMaxTurns(general, 3, 1));
      expect(LINE).toBe(`The check reached its turn cap (${verifyMaxTurns(general, 3, 1)}). These verdicts come from its notes so far.`);
      expect(d.run.status).toBe("incomplete");
      expect(d.run.errorKind).toBeNull();
      expect(d.run.summary?.coverage.skipped).toEqual([LINE, "Candidate 3 has no verdict. It stays unchecked."]);
      expect(d.run.summary?.verify).toEqual({
        candidates: 3,
        confirmed: 1,
        refuted: 0,
        unsure: 1,
        questions: 0,
        duplicates: 0,
        unchecked: 1,
        cut: "turns",
        turns: verifyMaxTurns(general, 3, 1),
        second: { asked: 1, settled: 0 },
      });
      const at = h.at(d);
      expect(state(at.get(1))).toEqual(["new", "confirmed", "rl-verify", "Reason 1."]);
      expect(state(at.get(2))).toEqual(["new", "unsure", "rl-verify", "Reason 2."]);
      expect(state(at.get(5))).toEqual(["new", undefined, undefined, undefined]);
      // placeAnswers reads the salvage verdicts too: the confirmed risk becomes a finding.
      expect(state(at.get(3))).toEqual(["new", "confirmed", "rl-verify", "Risk found."]);
      expect(at.get(3)?.p).toMatchObject({ title: "Lock leaks", fromRisk: 0 });
      expect(d.run.summary?.finderRisks).toMatchObject({ listed: 1, found: 1, open: 0 });
      // One check phase with the usage of both check processes: 101 turns at the cap, 10 in the salvage run. The second check has its own.
      expect(d.run.summary?.phases?.map((p) => p.name)).toEqual(["find", "check", "second-check"]);
      expect(d.run.summary?.phases?.[1]?.usage?.turns).toBe(101 + 10);
      expect(d.run.usage?.turns).toBe((d.run.summary?.phases ?? []).reduce((n, p) => n + (p.usage?.turns ?? 0), 0));
      // The Salvage event names the notes file and holds the line. The salvage events follow the check events in the check phase.
      expect(d.events.find((e) => e.id === "check:salvage:start")).toMatchObject({
        tool: "Salvage",
        status: "ok",
        target: `context/${NOTES}`,
        note: LINE,
      });
      const b = blocks(d);
      expect(b.salvage.length).toBeGreaterThan(1);
      expect(Math.min(...seqs(b.salvage))).toBeGreaterThan(Math.max(...seqs(b.first)));
      expect(Math.min(...seqs(b.second))).toBeGreaterThan(Math.max(...seqs(b.salvage)));
      expect(new Set(d.events.map((e) => e.id)).size).toBe(d.events.length);
    },
    SLOW,
  );

  test(
    "a capped check without notes starts no salvage run; the second check at its cap too ends as before",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(1), F(5)])), seq: { verify: [{ fixture: h.empty }] } });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true]);
      expect(d.run.status).toBe("incomplete");
      expect(d.run.summary?.verify).toMatchObject({
        unchecked: 2,
        failed: { kind: "max_turns", text: "Reached maximum number of turns (100)" },
      });
      expect(d.run.summary?.coverage.skipped).toEqual([CAP_LINE]);
      expect(d.events.some((e) => e.id.includes("salvage:"))).toBe(false);
    },
    SLOW,
  );

  test(
    "a failed salvage run ends as before, and the check phase holds both processes",
    async () => {
      const h = await setup();
      // The second check ends at the usage limit too.
      h.runner.write({ fixture: h.stream(RESULT([F(1), F(5)])), seq: { verify: [{ fixture: h.capped }, { fixture: h.limit }] } });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true, true]);
      expect(d.run.status).toBe("incomplete");
      expect(d.run.summary?.verify).toMatchObject({
        unchecked: 2,
        failed: { kind: "max_turns", text: "Reached maximum number of turns (100)" },
      });
      expect(d.run.summary?.coverage.skipped).toEqual([CAP_LINE]);
      expect(d.run.summary?.phases?.[1]?.usage?.turns).toBe(101 + 1);
      expect(d.events.find((e) => e.id === "check:salvage:start")?.tool).toBe("Salvage");
    },
    SLOW,
  );

  test(
    "a salvage result that breaks the verify schema ends as before",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(1), F(5)])),
        seq: { verify: [{ fixture: h.capped }, { verify: { verdicts: "bad", coverage: NONE } }] },
      });
      const d = await h.done(h.start("general"));
      // The second check breaks the schema too.
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true, true]);
      expect(d.run.summary?.verify).toMatchObject({ unchecked: 2, failed: { kind: "max_turns" } });
      expect(d.run.summary?.coverage.skipped).toEqual([CAP_LINE]);
    },
    SLOW,
  );

  test(
    "a cancel during the salvage run cancels the run and keeps no item",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(1)])), seq: { verify: [{ fixture: h.capped }, { hang: true }] } });
      const id = h.start("general");
      expect(await waitFor(() => h.calls().filter(h.isVerify).length === 2)).toBe(true);
      expect(h.review.run(h.db, id)?.run).toMatchObject({ status: "running", phase: "checking" });
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(d.items).toEqual([]);
      expect(h.calls().filter(h.isVerify)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "half 2 of a Thorough review salvages its own check in its own folder; half 1 checks as usual",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(1)])),
        byCwd: {
          [ARM1]: { seq: { verify: [{ verify: VERIFY([W(1, "confirmed", { reason: "First A." })]) }] } },
          [ARM2]: {
            fixture: h.stream(RESULT([F(6)])),
            seq: { verify: [{ fixture: h.capped }, { verify: VERIFY([W(1, "confirmed", { reason: "Salvaged B." })]) }] },
          },
        },
      });
      const d = await h.done(h.start("twice"));
      const verify = (k: number) => h.calls().filter((c) => h.isVerify(c) && h.armOf(c) === k);
      expect(verify(1)).toHaveLength(1);
      const [check, salvage] = verify(2) as [Call, Call];
      expect(verify(2)).toHaveLength(2);
      expect(salvage.cwd).toBe(check.cwd);
      expect(flag(salvage.argv, "--max-turns")).toBe(String(SALVAGE_MAX_TURNS));
      expect(salvage.context[NOTES]).toContain("MAIN-LAST");
      const at = h.at(d);
      expect(state(at.get(1))).toEqual(["new", "confirmed", "rl-verify", "First A."]);
      expect(state(at.get(6))).toEqual(["new", "confirmed", "rl-verify", "Salvaged B."]);
      expect(at.get(6)?.p).toMatchObject({ pass: 2 });
      expect(d.run.summary?.verify).toMatchObject({ candidates: 2, confirmed: 2, unchecked: 0 });
      expect(d.run.summary?.verify?.failed).toBeUndefined();
      // The line of half 2 makes half 2 incomplete, and so the run.
      expect(d.run.summary?.coverage.skipped).toEqual([checkSalvageLine("turns", verifyMaxTurns(general, 1))]);
      expect(d.run.status).toBe("incomplete");
      // thorough-review.md D4: every event ID names its run, also the salvage events.
      expect(d.events.filter((e) => !/^(check:)?pass[12]:/.test(e.id))).toEqual([]);
      expect(d.events.find((e) => e.id === "check:pass2:salvage:start")?.tool).toBe("Salvage");
      expect(d.events.some((e) => e.id.startsWith("check:pass1:salvage:"))).toBe(false);
    },
    SLOW,
  );

  // The check streams its notes, then hangs before its result until the runner kills it at the run time limit.
  const TIME_MS = 8000;

  test(
    "a check at its time limit with notes starts the same salvage run, and the line ends with the time hint",
    async () => {
      const h = await setup({ reviewTimeMs: TIME_MS });
      h.runner.write({
        fixture: h.stream(RESULT([F(1)])),
        seq: { verify: [{ fixture: h.capped, hang: true }, { verify: VERIFY([W(1, "confirmed")]) }] },
      });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true]);
      const salvage = h.calls()[2] as Call;
      expect(flag(salvage.argv, "--max-turns")).toBe(String(SALVAGE_MAX_TURNS));
      expect(lines(salvage.stdin)[2]).toContain(" in ./repo passed its time limit. Give a verdict only where its notes");
      expect(salvage.agents["rl-main"]?.prompt).toStartWith("You finish a check that passed its time limit.");
      const LINE = checkSalvageLine("time", 0);
      expect(LINE).toBe(
        `The check passed its time limit. A short salvage run read its notes after the limit. These verdicts come from these notes. ${LIMIT_HINTS.time}`,
      );
      expect(d.run.status).toBe("incomplete");
      expect(d.run.summary?.coverage.skipped).toEqual([LINE]);
      expect(d.run.summary?.verify).toMatchObject({ confirmed: 1, unchecked: 0 });
      expect(d.events.find((e) => e.id === "check:salvage:start")?.note).toBe(LINE);
    },
    SLOW,
  );
});

// ---------- review runs with a second check (fix of 2026-12-18: "Not checked" after a failed check) ----------

describe("the second check after a failed check", () => {
  const SECOND = "check:second-check:";
  const seqs = (list: { seq: number }[]) => list.map((e) => e.seq);

  test(
    "a capped check and an empty salvage leave candidate 1 without a verdict; one second check gives it a verify mark",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream({ ...RESULT([F(1)]), risks: ["The lock can leak.", "The flush can race."] }),
        seq: { verify: [{ fixture: h.capped }, { verify: VERIFY([]) }, { verify: VERIFY([W(1, "confirmed", { reason: "Second 1." })]) }] },
      });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true, true]);
      const [, check, salvage, second] = h.calls() as [Call, Call, Call, Call];
      // The same workspace, the verify schema, the verifier model and effort, no Agent tool, and the check turns of one candidate.
      expect(second.cwd).toBe(check.cwd);
      expect(JSON.parse(h.schemaOf(second))).toEqual(verifyJsonSchema());
      expect(flag(second.argv, "--max-turns")).toBe(String(verifyMaxTurns(general, 1)));
      // advisor.md: the finder, the check, its salvage run, and the second check of the shipped profile get no advisor.
      expect([general.advisor, h.calls().filter((c) => c.argv.includes("--advisor"))]).toEqual(["fable", []]);
      for (const name of ["--effort", "--model"]) expect(flag(second.argv, name)).toBe(flag(check.argv, name));
      expect(flag(second.argv, "--tools")).toBe("Read,Grep,Glob");
      expect(second.argv).not.toContain("--resume");
      expect(Object.keys(second.agents)).toEqual(["rl-main"]);
      // The verify rules for the named candidates: no risk rules and no salvage notes.
      const prompt = second.agents["rl-main"]?.prompt as string;
      expect(prompt).toContain("You check the candidates that the request names.");
      expect(prompt).not.toContain('The heading "## Risk N"');
      expect(lines(second.stdin)[2]).toMatch(/^Check only candidate 1 in \.\/context\/candidates\.md against the change /);
      expect(second.context["candidates.md"]).toBe(check.context["candidates.md"] as string);
      expect(second.context["salvage-notes.md"]).toBeUndefined();
      expect(salvage.context["salvage-notes.md"]).toBeDefined();

      const at = h.at(d);
      expect(state(at.get(1))).toEqual(["new", "confirmed", "rl-verify", "Second 1."]);
      const cap = verifyMaxTurns(general, 1, 2);
      expect(d.run.summary?.verify).toEqual({
        candidates: 1,
        confirmed: 1,
        refuted: 0,
        unsure: 0,
        questions: 0,
        duplicates: 0,
        unchecked: 0,
        failed: { kind: "max_turns", text: "Reached maximum number of turns (100)" },
        cut: "turns",
        turns: cap,
        second: { asked: 1, settled: 1 },
      });
      // The risks stay not checked, so the check line stays a gap.
      expect(d.run.summary?.finderRisks).toMatchObject({ listed: 2, open: 2 });
      expect(d.run.summary?.finderRisks?.list.map((r) => r.note)).toEqual([
        "Not checked: the check did not finish.",
        "Not checked: the check did not finish.",
      ]);
      expect(d.run.summary?.coverage.skipped).toEqual([
        "The check did not finish: 0 findings are not checked. A second check gave verdicts for 1 of 1 finding. Reached maximum number of turns (100)",
      ]);
      expect(d.run.status).toBe("incomplete");
      // The second check is its own phase with its own usage. The run usage is the sum of the phases.
      expect(d.run.summary?.phases?.map((p) => p.name)).toEqual(["find", "check", "second-check"]);
      expect(d.run.summary?.phases?.[1]?.usage?.turns).toBe(101 + 10);
      expect(d.run.summary?.phases?.[2]?.usage?.turns).toBe(10);
      expect(d.run.usage?.turns).toBe((d.run.summary?.phases ?? []).reduce((n, p) => n + (p.usage?.turns ?? 0), 0));
      // Its events are check events after the salvage events.
      const events = d.events.filter((e) => e.id.startsWith(SECOND));
      const saved = d.events.filter((e) => e.id.startsWith("check:salvage:"));
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => eventPhase(e) === "check")).toBe(true);
      expect(Math.min(...seqs(events))).toBeGreaterThan(Math.max(...seqs(saved)));
      expect(new Set(d.events.map((e) => e.id)).size).toBe(d.events.length);
    },
    SLOW,
  );

  test(
    "a second check that settles every candidate of a file without risks or questions leaves no gap, and the run completes",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(1), F(5)])),
        seq: { verify: [{ fixture: h.empty }, { verify: VERIFY([W(1, "refuted"), W(2, "unsure")]) }] },
      });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true, true]);
      const second = h.calls()[2] as Call;
      expect(lines(second.stdin)[2]).toMatch(/^Check only candidates 1, 2 in /);
      expect(flag(second.argv, "--max-turns")).toBe(String(verifyMaxTurns(general, 2)));
      expect(d.run.summary?.verify).toMatchObject({ refuted: 1, unsure: 1, unchecked: 0, second: { asked: 2, settled: 2 } });
      expect(d.run.summary?.coverage.skipped).toEqual([]);
      expect(d.run.summary?.coverage.notChecked).toContain(
        "The check did not finish: 0 findings are not checked. A second check gave verdicts for 2 of 2 findings. Reached maximum number of turns (100)",
      );
      expect(d.run.status).toBe("completed");
      // A refuted candidate hides as before. The unsure one stays.
      const at = h.at(d);
      expect(state(at.get(1))).toEqual(["discarded", "refuted", "rl-verify", "Reason 1."]);
      expect(state(at.get(5))).toEqual(["new", "unsure", "rl-verify", "Reason 2."]);
    },
    SLOW,
  );

  test(
    "a salvage that settles some candidates sends only the rest to the second check",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([F(1), F(2), F(5)])),
        seq: {
          verify: [{ fixture: h.capped }, { verify: VERIFY([W(2, "confirmed")]) }, { verify: VERIFY([W(1, "unsure"), W(3, "confirmed")]) }],
        },
      });
      const d = await h.done(h.start("general"));
      const second = h.calls()[3] as Call;
      expect(lines(second.stdin)[2]).toMatch(/^Check only candidates 1, 3 in /);
      // The salvage counts, so verify.failed stays absent. Its line stays a gap: those verdicts come from notes.
      const LINE = checkSalvageLine("turns", verifyMaxTurns(general, 3));
      expect(d.run.summary?.coverage.skipped).toEqual([LINE]);
      expect(d.run.summary?.verify).toMatchObject({ confirmed: 2, unsure: 1, unchecked: 0, second: { asked: 2, settled: 2 } });
      expect(d.run.summary?.verify?.failed).toBeUndefined();
      const at = h.at(d);
      expect(state(at.get(1))).toEqual(["new", "unsure", "rl-verify", "Reason 1."]);
      expect(state(at.get(2))).toEqual(["new", "confirmed", "rl-verify", "Reason 2."]);
      expect(state(at.get(5))).toEqual(["new", "confirmed", "rl-verify", "Reason 3."]);
    },
    SLOW,
  );

  test(
    "a check that ends at the usage limit starts no second check",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(1)])), seq: { verify: [{ fixture: h.limit }] } });
      const d = await h.done(h.start("general"));
      expect(h.calls().map(h.isVerify)).toEqual([false, true]);
      expect(d.run.summary?.verify).not.toHaveProperty("second");
      expect(d.run.summary?.phases?.map((p) => p.name)).not.toContain("second-check");
    },
    SLOW,
  );

  test(
    "a cancel during the second check cancels the run and keeps no item",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(1)])), seq: { verify: [{ fixture: h.empty }, { hang: true }] } });
      const id = h.start("general");
      expect(await waitFor(() => h.calls().filter(h.isVerify).length === 2)).toBe(true);
      expect(h.review.cancel(h.db, id)).toBe("cancelled");
      const d = await h.done(id);
      expect(d.run.status).toBe("cancelled");
      expect(d.items).toEqual([]);
      expect(h.calls().filter(h.isVerify)).toHaveLength(2);
    },
    SLOW,
  );
});
