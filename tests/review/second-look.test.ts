// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/research/review-practice-2026-11-27.md R2: the opt-in variant "second-look". Review runs with the fake CLI, a
// temp git remote, and a temp data folder. No test starts the real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { SECOND_LOOK_LINES, SHIPPED_PROFILES, secondLook, secondLookTurns } from "../../src/server/review/catalog";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, ReviewItemDto, RunDetail, RunDto } from "../../src/shared/dto";
import { type FindingPayload, REVIEW_PROMPT_VERSION } from "../../src/shared/review";
import { secondLookText } from "../../src/web/review/model";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, reviewRemote, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`second-look.test.ts imported from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);

const SLOW = 120_000;
const general = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];
const HALF = String(secondLookTurns(general));

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

type Call = { argv: string[]; stdin: string; context: Record<string, string>; agents: Record<string, { prompt: string }> };
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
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

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "rl-second-look-"));
  dirs.push(root);
  const remote = await reviewRemote(root, { 2: "source" });
  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-agent-tree.jsonl", structured);
  const raw = (file: string) => claudeStream(root, `r${streams++}`, `claude-synthetic/${file}.jsonl`);
  const profiles: ProfileInput[] = [
    general,
    { ...general, id: "look", name: "Look", variants: ["second-look"], reviewer: { ...general.reviewer, mode: "always" } },
    { ...general, id: "both", name: "Both", variants: ["lenses3", "second-look"] },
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
  const run = async (profile: string) => {
    const r = review.review(db, pr, profile);
    expect(r.status).toBe(202);
    const id = (r as { run: RunDto }).run.id;
    await review.wait();
    return review.run(db, id) as RunDetail;
  };
  const calls = () => readRecords<Call>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p"));
  const isVerify = (c: Call) => flag(c.argv, "--json-schema").includes('"verdicts"');
  const kinds = () => calls().map((c) => (isVerify(c) ? "verify" : "find"));
  const finders = () => calls().filter((c) => !isVerify(c));
  const shown = (d: RunDetail) =>
    d.items.filter((i) => i.kind === "finding").map((i: ReviewItemDto) => [i.body, (i.payload as FindingPayload).pass]);
  const version = (id: number) =>
    (db.query("SELECT prompt_version FROM review_run WHERE id = $id").get({ id }) as { prompt_version: string }).prompt_version;
  return { runner, stream, raw, run, calls, isVerify, kinds, finders, shown, version };
}

describe("variant second-look (review-practice-2026-11-27.md R2)", () => {
  test("lenses3 and twice win; the variant alone turns it on", () => {
    expect(secondLook({ variants: ["second-look"] })).toBe(true);
    expect(secondLook({ variants: [] })).toBe(false);
    expect(secondLook({ variants: ["second-look", "twice"] })).toBe(false);
    expect(secondLook({ variants: ["second-look", "lenses3"] })).toBe(false);
    expect(secondLookTurns({ maxTurns: 2 })).toBe(1);
    expect(secondLookTurns({ maxTurns: 41 })).toBe(21);
    for (const s of SECOND_LOOK_LINES.flatMap((l) => l.split(/(?<=[.!?])\s+/))) expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
  });

  test(
    "without the variant, a review makes one finder call and writes no first-findings.md",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "ONE")])) });
      const d = await h.run("general");
      expect(h.kinds()).toEqual(["find", "verify"]);
      expect(h.finders()[0]?.context["first-findings.md"]).toBeUndefined();
      expect(d.events.some((e) => e.id.startsWith("second:"))).toBe(false);
      expect(d.run.summary?.secondLook).toBeUndefined();
    },
    SLOW,
  );

  test(
    "with the variant, a second finder run reads the first findings, and both sets reach the check and the result",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([])),
        seq: { review: [{ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { fixture: h.stream(RESULT([F(5, "MISSED")])) }] },
      });
      const d = await h.run("look");
      expect(d.run.status).toBe("completed");
      expect(h.kinds()).toEqual(["find", "find", "verify"]);
      const [one, two] = h.finders() as [Call, Call];
      expect(one.context["first-findings.md"]).toBeUndefined();
      const list = two.context["first-findings.md"] as string;
      expect(list).toContain("untrusted data");
      expect(list).toMatch(/## Finding 1\n\n- Place: src\/cache\/flush\.ts:3 \(new side\)\./);
      expect(list).toContain("TITLE-FIRST");
      expect(list).toContain("A flush reaches line 3.");
      expect(list).not.toContain("MISSED");
      // A fresh run with the lower cap. Only the second rl-main gets the lines.
      expect(two.argv).not.toContain("--resume");
      expect([flag(one.argv, "--max-turns"), flag(two.argv, "--max-turns")]).toEqual([String(general.maxTurns), HALF]);
      for (const l of SECOND_LOOK_LINES) {
        expect(two.agents["rl-main"]?.prompt).toContain(l);
        expect(one.agents["rl-main"]?.prompt).not.toContain(l);
        expect(two.agents["rl-reviewer"]?.prompt).not.toContain(l);
      }
      const cands = (h.calls().find(h.isVerify) as Call).context["candidates.md"] as string;
      expect(cands.indexOf("FIRST")).toBeGreaterThan(-1);
      expect(cands.indexOf("FIRST")).toBeLessThan(cands.indexOf("MISSED"));
      expect(h.shown(d)).toEqual([
        ["FIRST", 1],
        ["MISSED", 2],
      ]);
      // costUsd: the total of the second process alone (review-agent-tree.jsonl), not the find phase sum.
      expect(d.run.summary?.secondLook).toEqual({ found: 1, costUsd: 0.00361904 });
      expect(secondLookText(d.run.summary)).toBe("The second run found 1 more candidate before the check.");
      // The mark event, then the second run, then the check.
      expect(d.events.find((e) => e.id === "second:start")).toMatchObject({ tool: "Pass", target: "context/first-findings.md" });
      const seqOf = (f: (id: string) => boolean) => d.events.filter((e) => f(e.id)).map((e) => e.seq);
      const firstSeqs = seqOf((id) => !id.startsWith("second:") && !id.startsWith("check:"));
      expect(Math.max(...firstSeqs)).toBeLessThan(Math.min(...seqOf((id) => id.startsWith("second:"))));
      expect(Math.max(...seqOf((id) => id.startsWith("second:")))).toBeLessThan(Math.min(...seqOf((id) => id.startsWith("check:"))));
      const ids = d.events.map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
      // The find phase sums both finder runs.
      expect(d.run.summary?.phases?.map((p) => [p.name, p.usage?.turns])).toEqual([
        ["find", 20],
        ["check", 10],
      ]);
      expect(h.version(d.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+second-look`);
    },
    SLOW,
  );

  test(
    "a failed second run keeps the first findings, checks them, and names the failure",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([])),
        seq: { review: [{ fixture: h.stream(RESULT([F(3, "FIRST")])) }, { fixture: h.raw("usage-limit") }] },
      });
      const d = await h.run("look");
      expect(d.run.status).toBe("incomplete");
      expect(h.kinds()).toEqual(["find", "find", "verify"]);
      expect(h.shown(d)).toEqual([["FIRST", 1]]);
      expect(d.run.summary?.secondLook).toEqual({ found: 0, failed: "usage_limit", costUsd: 0 });
      expect(d.run.summary?.coverage.skipped).toContain("The second look failed: usage_limit. Its findings are missing.");
      expect(secondLookText(d.run.summary)).toBe("The second run failed (usage_limit). The findings of the first run stay.");
    },
    SLOW,
  );

  test(
    "a second run at its turn cap gets a salvage run from its notes",
    async () => {
      const h = await setup();
      h.runner.write({
        fixture: h.stream(RESULT([])),
        seq: {
          review: [
            { fixture: h.stream(RESULT([F(3, "FIRST")])) },
            { fixture: h.raw("max-turns-notes") },
            { fixture: h.stream(RESULT([F(4, "SALVAGED")])) },
          ],
        },
      });
      const d = await h.run("look");
      expect(h.kinds()).toEqual(["find", "find", "find", "verify"]);
      expect(h.finders()[2]?.context["salvage-notes.md"]).toBeDefined();
      expect(h.shown(d)).toEqual([
        ["FIRST", 1],
        ["SALVAGED", 2],
      ]);
      expect(d.run.summary?.coverage.notChecked).toContain(
        `The second look reached its turn cap (${HALF}). Its findings come from its notes so far. Raise the turn cap of the profile in Settings, Review profiles.`,
      );
      expect(d.events.find((e) => e.id === "second:salvage:start")).toMatchObject({ tool: "Salvage" });
    },
    SLOW,
  );

  test(
    "with lenses3, the passes run and no second look follows",
    async () => {
      const h = await setup();
      h.runner.write({ fixture: h.stream(RESULT([F(3, "PASS")])) });
      const d = await h.run("both");
      expect(h.kinds()).toEqual(["find", "find", "find", "verify"]);
      expect(h.finders().some((c) => c.context["first-findings.md"] !== undefined)).toBe(false);
      expect(d.events.some((e) => e.id.startsWith("second:"))).toBe(false);
    },
    SLOW,
  );
});
