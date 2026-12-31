// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.26: several Claude runs at once, with the fake CLI, a temp git remote, and a fake Bitbucket.
// No test starts the real CLI or reaches a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import {
  type ApiError,
  ASK_WAITS,
  type AskDto,
  type DescribeDto,
  type ExplainDto,
  type RunConflict,
  type RunDetail,
  type RunDto,
  type RunSlotsDto,
} from "../../src/shared/dto";
import type { RunLimits } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, key, startFakeBitbucket } from "../support/fake-bitbucket";
import { type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, REVIEW_RESULT, reviewRemote, stubListTools } from "../support/review-fixture";
import { DASHBOARD_PATH } from "../support/scenarios";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`slots.test.ts imported from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);
const SLOW = 120_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const ON_PR = "A run is working on this pull request. Start yours when it ends.";

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

type Call = { argv?: string[]; pid?: number; childPid?: number };
type Start = RunDto & RunConflict;

async function waitFor(pred: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (!(await pred()) && Date.now() < end) await Bun.sleep(25);
  return pred();
}

// Four PRs of one repository. Each run of the fake CLI hangs until a cancel.
async function setup(runLimits?: Partial<RunLimits>) {
  const root = mkdtempSync(join(tmpdir(), "rl-slots-"));
  dirs.push(root);
  const remote = await reviewRemote(root, { 2: "source", 3: "source", 4: "source", 5: "source" });
  const runner = fakeRunner(root);
  const stream = claudeStream(root, "b6", "claude-synthetic/review-flat.jsonl", REVIEW_RESULT);
  const limited = claudeStream(mkdtempSync(join(root, "limit-")), "b6", "claude-synthetic/usage-limit.jsonl");
  const scenario = (s: Partial<FakeScenario> & { authMethod?: string }) => runner.write({ fixture: stream, ...s });
  scenario({ hang: true });
  // The settings check reads the token owner from the dashboard.
  const fake = startFakeBitbucket({ routes: { [key("GET", DASHBOARD_PATH)]: { status: 200, body: { values: [], isLastPage: true } } } });
  cleanup.push(() => fake.stop());

  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, ...(runLimits && { runLimits }) });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const live = createLive();
  const review = createReviewJobs({
    settings,
    live,
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: remote.gitRemote,
    listTools: stubListTools,
  });
  const app = createApp({ port: PORT, token: SESSION, live, settings, review });
  cleanup.unshift(async () => {
    await review.stop();
    db.close();
  });
  const prs = [2, 3, 4, 5].map(
    (n) =>
      (
        db
          .query(
            `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head,
              target_head, source_branch, target_branch, updated_date, on_dashboard, followed)
            VALUES ('PROJ', 'repo', $n, 'Lock', '', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target, 'feature', 'main', 1000,
              1, 1) RETURNING id`,
          )
          .get({ n, source: remote.source, target: remote.target }) as { id: number }
      ).id,
  );

  const json = async <T>(path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: HEADERS,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const start = (pr: number) => json<Start>(`/api/prs/${pr}/review`, { method: "POST" });
  const ask = (pr: number, question: string, parent?: number) =>
    json<Start & ApiError>(`/api/prs/${pr}/ask`, { body: { question, ...(parent !== undefined && { parent }) } });
  const explain = (pr: number) => json<Start>(`/api/prs/${pr}/explain`, { method: "POST" });
  const describe = (pr: number) => json<Start>(`/api/prs/${pr}/describe`, { method: "POST" });
  // Write description takes only an own PR.
  const own = (...list: number[]) => {
    for (const id of list)
      db.query("UPDATE pull_request SET my_role = 'AUTHOR', author_slug = $me WHERE id = $id").run({ id, me: FAKE_USER });
  };
  const go = (file: string) => writeFileSync(join(root, file), "");
  const cancel = async (run: number) => expect((await json(`/api/runs/${run}/cancel`, { method: "POST" })).status).toBe(202);
  const status = async (run: number) => (await json<RunDetail>(`/api/runs/${run}`)).body.run.status;
  const slots = async () => (await json<RunSlotsDto>("/api/runs/slots")).body;
  const limit = (runsAtOnce: number) => json("/api/settings", { method: "PUT", body: { baseUrl: fake.url, runLimits: { runsAtOnce } } });
  const calls = () => readRecords<Call>(join(root, "calls.jsonl"));
  // The CLI processes of the runs, by the run calls that reached their hang.
  const processes = () => calls().filter((c) => c.childPid !== undefined).length;
  const runCalls = () => calls().filter((c) => c.argv?.includes("-p"));
  // Starts a run on each PR, one after another, and waits until each CLI process hangs.
  const fill = async (list: number[]) => {
    const runs: number[] = [];
    for (const pr of list) {
      const r = await start(pr);
      expect(r.status).toBe(202);
      runs.push(r.body.id);
    }
    expect(await waitFor(() => processes() === list.length)).toBe(true);
    return runs;
  };
  return {
    ...{ db, prs, review, fake, limited, scenario, json, start, ask, explain, describe, own, go, cancel },
    ...{ status, slots, limit, calls, runCalls, processes, fill },
  };
}

describe("several runs at once (spec.md section 6.26)", () => {
  test(
    "AC-B188, AC-B195: three runs on three PRs run at once, each as its own process; an Explain of a fourth PR gets 409 with full, and its review waits until one ends",
    async () => {
      const h = await setup();
      const [a, b, c, d] = h.prs as [number, number, number, number];
      const runs = await h.fill([a, b, c]);
      const [ra, rb, rc] = runs as [number, number, number];
      for (const r of runs) expect(await h.status(r)).toBe("running");
      expect(new Set(h.runCalls().map((x) => x.pid)).size).toBe(3);
      // AC-B195: the pool runs, oldest first. The run detail route still works.
      expect(await h.slots()).toEqual({
        limit: 3,
        running: [
          { run: ra, pr: a, kind: "review" },
          { run: rb, pr: b, kind: "review" },
          { run: rc, pr: c, kind: "review" },
        ],
        questions: { limit: 3, running: [] },
        // Settings shows this count before a save of a new Bitbucket URL or user.
        stops: 3,
      });
      expect((await h.json(`/api/runs/${ra}`)).status).toBe(200);

      const full = await h.explain(d);
      expect(full.status).toBe(409);
      expect(full.body).toEqual({
        error: "Claude runs 3 runs at once, your limit. Start yours when one ends.",
        running: { run: ra, pr: a, kind: "review" },
        full: 3,
      } as never);
      expect(h.review.busy()).toEqual(full.body as RunConflict);
      // docs/plans/review-v2/review-queue.md: a review waits instead (tests/review/queue.test.ts).
      expect(await h.start(d)).toMatchObject({ status: 202, body: { waiting: { place: 1, of: 1 } } });

      expect((await h.json(`/api/runs/${rb}/cancel`, { method: "POST" })).status).toBe(202);
      expect(await waitFor(async () => (await h.status(rb)) === "cancelled")).toBe(true);
      expect(await waitFor(async () => (await h.slots()).running.length === 3)).toBe(true);
      expect((await h.slots()).running.map((r) => r.pr)).toEqual([a, c, d]);
    },
    SLOW,
  );

  test(
    "AC-B189: another key on a PR with a running run gets 409 without full, also with free slots; the same key gets the running run",
    async () => {
      const h = await setup();
      const [a] = h.prs as [number];
      const [ra] = (await h.fill([a])) as [number];
      const other = h.review.review(h.db, a, undefined, { volume: "thorough" });
      expect(other).toEqual({ status: 409, conflict: { error: ON_PR, running: { run: ra, pr: a, kind: "review" } } });
      // The route puts a review in the list instead (tests/review/queue.test.ts).
      const waits = await h.json<Start>(`/api/prs/${a}/review`, { body: { volume: "thorough" } });
      expect(waits).toMatchObject({ status: 202, body: { waiting: { place: 1, of: 1 } } });
      expect(h.review.busy()).toBeNull();
      const same = await h.start(a);
      expect([same.status, same.body.id]).toEqual([200, ra]);
      expect(h.db.query("SELECT COUNT(*) AS n FROM review_run").get()).toEqual({ n: 1 });
    },
    SLOW,
  );

  test(
    "AC-B190: a cancel ends only its run; a connection change and the app stop end every run",
    async () => {
      const h = await setup();
      const [a, b, c] = h.prs as [number, number, number];
      const [ra, rb, rc] = (await h.fill([a, b, c])) as [number, number, number];
      expect((await h.json(`/api/runs/${rb}/cancel`, { method: "POST" })).status).toBe(202);
      expect(await waitFor(async () => (await h.status(rb)) === "cancelled")).toBe(true);
      expect([await h.status(ra), await h.status(rc)]).toEqual(["running", "running"]);

      // A save that signs in another user is a connection change. A new token of the same user keeps the runs.
      h.fake.user = "other.user";
      expect((await h.json("/api/settings", { method: "PUT", body: { baseUrl: h.fake.url, token: FAKE_TOKEN } })).status).toBe(200);
      await h.review.wait();
      expect([await h.status(ra), await h.status(rc)]).toEqual(["cancelled", "cancelled"]);
      expect(h.review.idle()).toBe(true);

      const [rd, re] = (await Promise.all([h.start(a), h.start(b)])).map((r) => r.body.id) as [number, number];
      expect(await waitFor(async () => (await h.status(rd)) === "running" && (await h.status(re)) === "running")).toBe(true);
      await h.review.stop();
      expect([await h.status(rd), await h.status(re)]).toEqual(["cancelled", "cancelled"]);
    },
    SLOW,
  );

  test(
    "AC-B191: a lower limit applies at the next start and cancels no run; a higher limit lets the next start go at once",
    async () => {
      const h = await setup();
      const [a, b, c, d] = h.prs as [number, number, number, number];
      const runs = await h.fill([a, b, c]);
      expect((await h.limit(2)).status).toBe(200);
      for (const r of runs) expect(await h.status(r)).toBe("running");
      const low = await h.explain(d);
      expect([low.status, low.body.full]).toEqual([409, 2]);
      expect((await h.slots()).limit).toBe(2);
      expect((await h.limit(4)).status).toBe(200);
      expect((await h.start(d)).status).toBe(202);
      expect((await h.slots()).running).toHaveLength(4);
    },
    SLOW,
  );

  test(
    "AC-B197: with the limit 1, an Explain of another PR gets 409 with full 1 and the running run",
    async () => {
      const h = await setup({ runsAtOnce: 1 });
      const [a, b] = h.prs as [number, number];
      const [ra] = (await h.fill([a])) as [number];
      const other = await h.explain(b);
      expect(other.status).toBe(409);
      expect(other.body).toEqual({
        error: "Claude runs 1 run at once, your limit. Start yours when one ends.",
        running: { run: ra, pr: a, kind: "review" },
        full: 1,
      } as never);
      expect(await h.slots()).toEqual({
        limit: 1,
        running: [{ run: ra, pr: a, kind: "review" }],
        questions: { limit: 3, running: [] },
        stops: 1,
      });
    },
    SLOW,
  );
});

describe("asks and talks share a pull request (spec.md section 6.26.1)", () => {
  test(
    "AC-B450: two asks on one PR run at once, each as its own process and to its own answer; a follow-up of a running ask gets 409",
    async () => {
      const h = await setup();
      const [a] = h.prs as [number];
      h.scenario({ waitFile: "go" });
      const q1 = await h.ask(a, "Why does the lock move?");
      const q2 = await h.ask(a, "Who calls flush()?");
      expect([q1.status, q2.status]).toEqual([202, 202]);
      expect(await waitFor(() => h.runCalls().length === 2)).toBe(true);
      expect(new Set(h.runCalls().map((x) => x.pid)).size).toBe(2);
      const { running, questions } = await h.slots();
      expect([running, questions.running]).toEqual([
        [],
        [
          { run: q1.body.id, pr: a, kind: "ask" },
          { run: q2.body.id, pr: a, kind: "ask" },
        ],
      ]);
      // spec.md section 2.16: a follow-up needs the answer of its parent.
      const early = await h.ask(a, "And its callers?", q1.body.id);
      expect([early.status, early.body]).toEqual([409, { error: ASK_WAITS }] as never);

      h.go("go");
      await h.review.wait();
      const asks = (await h.json<AskDto[]>(`/api/prs/${a}/asks`)).body;
      expect(asks.map((x) => [x.run.id, x.run.status, x.answer])).toEqual([
        [q2.body.id, "completed", "Echo: Who calls flush()?"],
        [q1.body.id, "completed", "Echo: Why does the lock move?"],
      ]);
      const follow = await h.ask(a, "And its callers?", q1.body.id);
      expect(follow.status).toBe(202);
      await h.review.wait();
      expect(h.db.query("SELECT parent_run FROM review_run WHERE id = $id").get({ id: follow.body.id })).toEqual({
        parent_run: q1.body.id,
      });
    },
    SLOW,
  );

  test(
    'AC-B451, AC-B558, AC-B559: three questions run beside a full "Runs at once", the fourth gets 409, and a review starts beside them',
    async () => {
      const h = await setup({ runsAtOnce: 1 });
      const [a, b] = h.prs as [number, number];
      const asks: number[] = [];
      for (const [pr, q] of [
        [a, "First?"],
        [a, "Second?"],
        [b, "Third?"],
      ] as const) {
        const r = await h.ask(pr, q);
        expect(r.status).toBe(202);
        asks.push(r.body.id);
      }
      expect(h.review.busy()).toBeNull();
      const review = await h.start(a);
      expect([review.status, review.body.status]).toEqual([202, "running"]);
      expect(await waitFor(() => h.processes() === 4)).toBe(true);
      const q4 = await h.ask(b, "Fourth?");
      expect(q4).toEqual({
        status: 409,
        body: {
          error: "Claude answers 3 questions at once. Start yours when one ends.",
          running: { run: asks[0], pr: a, kind: "ask" },
          full: 3,
        },
      } as never);
      expect(await h.slots()).toEqual({
        limit: 1,
        running: [{ run: review.body.id, pr: a, kind: "review" }],
        questions: { limit: 3, running: asks.map((run, i) => ({ run, pr: i === 2 ? b : a, kind: "ask" })) },
        stops: 4,
      });
      // The end of a question frees a question slot and no other.
      await h.cancel(asks[1] as number);
      expect(await waitFor(async () => (await h.slots()).questions.running.length === 2)).toBe(true);
      expect((await h.explain(b)).body.full).toBe(1);
      expect((await h.ask(b, "Fourth?")).status).toBe(202);
    },
    SLOW,
  );

  test(
    "a usage limit and a lost login end a question with their error and free its slot; the review beside it goes on",
    async () => {
      const h = await setup();
      const [a] = h.prs as [number];
      const [ra] = (await h.fill([a])) as [number];
      const cases = [
        [{ fixture: h.limited, exitCode: 1 }, "usage_limit"],
        [{ authMethod: "console" }, "auth"],
      ] as const;
      for (const [s, code] of cases) {
        h.scenario(s);
        const q = await h.ask(a, `Why ${code}?`);
        expect(q.status).toBe(202);
        expect(await waitFor(async () => (await h.status(q.body.id)) === "failed")).toBe(true);
        expect((await h.json<RunDetail>(`/api/runs/${q.body.id}`)).body.run.errorKind).toBe(code);
        expect((await h.slots()).questions.running).toEqual([]);
      }
      expect(await h.status(ra)).toBe("running");
    },
    SLOW,
  );

  test("each end of a run calls onRunEnd, also while the slots stay full, and before a task step that waits", async () => {
    const h = await setup({ runsAtOnce: 1 });
    const [a, b] = h.prs as [number, number];
    const [ra] = (await h.fill([a])) as [number];
    const q = await h.ask(b, "Why does the lock move?");
    const seen: string[] = [];
    const drop = h.review.onRunEnd(() => seen.push("end"));
    h.review.onFree(() => seen.push("free"));
    await h.cancel(q.body.id);
    expect(await waitFor(() => seen.length > 0)).toBe(true);
    expect(seen).toEqual(["end"]);
    await h.cancel(ra);
    expect(await waitFor(() => seen.length === 3)).toBe(true);
    expect(seen).toEqual(["end", "end", "free"]);
    drop();
  });
});

// wait-for-slot.md section 3.
describe("an Ask, an Explain, and a description beside a review of the same PR", () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const WAITS: Partial<FakeScenario> = {
    waitFile: "beside",
    bySchema: {
      review: { waitFile: "review" },
      verify: { waitFile: "review" },
      explain: { waitFile: "beside" },
      describe: { waitFile: "beside" },
    },
  };
  const itemsOf = async (h: Setup, run: number) =>
    (await h.json<RunDetail>(`/api/runs/${run}`)).body.items.map((i) => [i.kind, i.status, i.body, i.anchor, i.payload]);
  // Starts the four runs on one PR and waits until each has its CLI process.
  const all = async (h: Setup, pr: number) => {
    const started = [await h.start(pr), await h.ask(pr, "Why does the lock move?"), await h.explain(pr), await h.describe(pr)];
    expect(started.map((r) => [r.status, r.body.kind])).toEqual([
      [202, "review"],
      [202, "ask"],
      [202, "explain"],
      [202, "describe"],
    ]);
    expect(await waitFor(() => new Set(h.runCalls().map((c) => c.pid)).size === 4)).toBe(true);
    return started.map((r) => r.body.id) as [number, number, number, number];
  };
  const results = async (h: Setup, pr: number) => ({
    ask: (await h.json<AskDto[]>(`/api/prs/${pr}/asks`)).body.map((x) => [x.run.id, x.answer]),
    explain: (await h.json<ExplainDto | null>(`/api/prs/${pr}/explain`)).body,
    describe: (await h.json<DescribeDto | null>(`/api/prs/${pr}/describe`)).body,
  });

  test.each([
    ["at the same moment", ["review", "beside"], false],
    ["the review first", ["review", "beside"], true],
    ["the review last", ["beside", "review"], true],
  ] as const)(
    "AC-B556: they end %s; each gets its own result, and the review writes the same items as alone",
    async (_, files, apart) => {
      const h = await setup();
      const [a, b] = h.prs as [number, number];
      h.own(a, b);
      h.scenario(WAITS);
      const [review, ask, explain, describe] = await all(h, a);
      for (const f of files) {
        h.go(f);
        const ended = f === "review" ? [review] : [ask, explain, describe];
        const over = async () => (await Promise.all(ended.map(h.status))).every((s) => s !== "running");
        if (apart) expect(await waitFor(over)).toBe(true);
      }
      await h.review.wait();
      const alone = await h.start(b);
      await h.review.wait();
      const items = await itemsOf(h, review);
      expect(items.length).toBeGreaterThan(0);
      expect(items).toEqual(await itemsOf(h, alone.body.id));
      expect(await h.status(review)).toBe(await h.status(alone.body.id));
      const r = await results(h, a);
      expect(r.ask).toEqual([[ask, "Echo: Why does the lock move?"]]);
      expect([r.explain?.run.id, r.explain?.result === null]).toEqual([explain, false]);
      expect([r.describe?.run.id, r.describe?.result?.title.startsWith("Echo title")]).toEqual([describe, true]);
      expect(await itemsOf(h, ask)).toEqual([]);
      expect(await itemsOf(h, describe)).toEqual([]);
      // Each run stores its own usage.
      expect(h.db.query("SELECT COUNT(*) AS n FROM review_run WHERE pr = $a AND usage_json IS NOT NULL").get({ a })).toEqual({ n: 4 });
    },
    SLOW,
  );

  test.each([["review"], ["beside"]] as const)(
    "a cancel of one run (%s) ends only that run, and the others keep their results",
    async (which) => {
      const h = await setup();
      const [a] = h.prs as [number];
      h.own(a);
      h.scenario(WAITS);
      const [review, ask, explain, describe] = await all(h, a);
      const gone = which === "review" ? review : explain;
      await h.cancel(gone);
      expect(await waitFor(async () => (await h.status(gone)) === "cancelled")).toBe(true);
      const rest = [review, ask, explain, describe].filter((r) => r !== gone);
      expect(await Promise.all(rest.map(h.status))).toEqual(["running", "running", "running"]);
      h.go("review");
      h.go("beside");
      await h.review.wait();
      for (const r of rest) expect(["completed", "incomplete"]).toContain(await h.status(r));
      expect((await itemsOf(h, review)).length > 0).toBe(which === "beside");
      const r = await results(h, a);
      expect(r.ask).toEqual([[ask, "Echo: Why does the lock move?"]]);
      expect(r.describe?.result).not.toBeNull();
      expect(r.explain?.result ?? null).toEqual(which === "review" ? expect.any(Object) : null);
    },
    SLOW,
  );
});
