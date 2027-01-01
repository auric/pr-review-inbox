// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/review-queue.md: the reviews that wait for a run slot, with the fake CLI, a temp git remote, and a fake Bitbucket.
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
import { createReviewQueue } from "../../src/server/review/queue";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ApiError, ProfileInput, RunConflict, RunDto, RunSlotsDto, RunWaitDto } from "../../src/shared/dto";
import { FAKE_TOKEN, FAKE_USER, key, startFakeBitbucket } from "../support/fake-bitbucket";
import { type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, REVIEW_RESULT, reviewRemote, stubListTools } from "../support/review-fixture";
import { DASHBOARD_PATH } from "../support/scenarios";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`queue.test.ts imported from ${Bun.resolveSync("../../src/server/review/queue", import.meta.dir)}`);
const SLOW = 120_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const TICK = 40;
const STEP = 1500;
// Long enough for many ticks.
const settle = () => Bun.sleep(TICK * 10);

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
});

type Start = RunDto & RunConflict & RunWaitDto;

async function waitFor(pred: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (!(await pred()) && Date.now() < end) await Bun.sleep(25);
  return pred();
}

const FINDING = {
  ...{ path: "src/lock.ts", side: "new", line: 1, lineEnd: null, anchorText: "lock", severity: "minor", category: "Correctness" },
  ...{ evidence: "", evidenceStatus: "code", confidence: "high", agent: null, title: "", trigger: "", rule: "", module: "core" },
};

// count PRs of one repository. The remote has the refs of the first four, so only they can start. A run of the fake CLI hangs until a cancel.
async function setup(runsAtOnce: number, count = 4) {
  const root = mkdtempSync(join(tmpdir(), "rl-queue-"));
  const remote = await reviewRemote(root, { 2: "source", 3: "source", 4: "source", 5: "source" });
  const runner = fakeRunner(root);
  const flat = claudeStream(root, "b6", "claude-synthetic/review-flat.jsonl", REVIEW_RESULT);
  const limited = claudeStream(mkdtempSync(join(root, "limit-")), "b6", "claude-synthetic/usage-limit.jsonl");
  const scenario = (s: Partial<FakeScenario> & { authMethod?: string }) => runner.write({ fixture: flat, ...s });
  scenario({ hang: true });
  const fake = startFakeBitbucket({ routes: { [key("GET", DASHBOARD_PATH)]: { status: 200, body: { values: [], isLastPage: true } } } });

  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, runLimits: { runsAtOnce } });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const live = createLive();
  const sent: unknown[] = [];
  const broadcast = live.broadcast;
  live.broadcast = (event, data) => {
    sent.push(data);
    broadcast(event, data);
  };
  const review = createReviewJobs({
    settings,
    live,
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: remote.gitRemote,
    listTools: stubListTools,
  });
  const queue = createReviewQueue({ review, settings, live, tickMs: TICK, stepMs: STEP });
  const app = createApp({ port: PORT, token: SESSION, live, settings, review, queue });
  cleanup.push(async () => {
    await review.stop();
    db.close();
    fake.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const prs = Array.from({ length: count }, (_, i) => i + 2).map(
    (n) =>
      (
        db
          .query(
            `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, my_status, state,
              source_head, target_head, source_branch, target_branch, updated_date, on_dashboard, followed)
            VALUES ('PROJ', 'repo', $n, 'Lock', '', 'asmith', 'Alex Smith', 'REVIEWER', 'UNAPPROVED', 'OPEN', $source, $target, 'feature',
              'main', 1000, 1, 1) RETURNING id`,
          )
          .get({ n, source: remote.source, target: remote.target }) as { id: number }
      ).id,
  ) as [number, number, number, number, ...number[]];

  const json = async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const start = (pr: number, profile?: string) => json<Start>(`/api/prs/${pr}/review${profile ? `?profile=${profile}` : ""}`, {});
  const ask = (pr: number) => json<Start>(`/api/prs/${pr}/ask`, { question: "Why does the lock move?" });
  // A running talk about a finding of an older review. It holds the PR against a review.
  const talk = async (pr: number) => {
    const { id: run } = db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, merge_base, status, started_at, finished_at)
        VALUES ($pr, 'review', 'general', '', 'old', $head, $head, $head, 'completed', 1, 2) RETURNING id`,
      )
      .get({ pr, head: remote.target }) as { id: number };
    const { id } = db
      .query("INSERT INTO review_item (run, kind, payload_json, body, status) VALUES ($run, 'question', $p, 'Why?', 'new') RETURNING id")
      .get({ run, p: JSON.stringify({ text: "Why?", why: "" }) }) as { id: number };
    const r = await json<Start>(`/api/items/${id}/discuss`, { message: "Is it still open?", revision: 0 });
    expect(r.status).toBe(202);
    return r.body.id;
  };
  const confirm = (list: number[], profile = "general") =>
    json<RunSlotsDto & ApiError>("/api/runs/queue", { profile, prs: list.map((pr) => ({ pr, rereview: false })) });
  const cancel = (body: unknown) => json<RunSlotsDto & ApiError>("/api/runs/queue/cancel", body);
  const slots = async () => (await json<RunSlotsDto>("/api/runs/slots")).body;
  const waiting = async () => (await slots()).queue?.waiting.map((w) => w.pr) ?? [];
  const left = async () => (await slots()).queue?.left ?? [];
  const running = async () => (await slots()).running.map((r) => r.pr);
  // Ends the running run of a PR.
  const end = async (pr: number) => {
    const run = (await slots()).running.find((r) => r.pr === pr)?.run;
    expect((await json(`/api/runs/${run}/cancel`, {})).status).toBe(202);
  };
  const runs = (pr?: number) =>
    (db.query("SELECT COUNT(*) AS n FROM review_run WHERE $pr IS NULL OR pr = $pr").get({ pr: pr ?? null }) as { n: number }).n;
  const set = (pr: number, sql: string) => db.run(`UPDATE pull_request SET ${sql} WHERE id = ${pr}`);
  const saveProfiles = (profiles: ProfileInput[]) => json("/api/settings", { baseUrl: fake.url, profiles }, "PUT");
  // An own PR with n open findings of an older review, for Fix.
  const own = (pr: number, n = 1) => {
    set(pr, "my_role = 'AUTHOR'");
    const { id: run } = db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, merge_base, status, started_at, finished_at)
        VALUES ($pr, 'review', 'general', '', 'old', $head, $head, $head, 'completed', 1, 2) RETURNING id`,
      )
      .get({ pr, head: remote.source }) as { id: number };
    return Array.from({ length: n }, (_, i) => item(run, `Finding ${i}.`));
  };
  const item = (run: number, body: string) =>
    (
      db
        .query(
          `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, anchor_state, excerpt_json, status)
          VALUES ($run, 'finding', $p, $body, 'src/lock.ts', 'new', 1, 'valid', '[]', 'new') RETURNING id`,
        )
        .get({ run, body, p: JSON.stringify({ ...FINDING, body }) }) as { id: number }
    ).id;
  const comment = (pr: number, id: number) =>
    db
      .query(
        `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at,
          anchor_json)
        VALUES ($pr, $id, 0, NULL, $id, 'asmith', 'Alex Smith', 'Why?', 0, $id, $id, $anchor)`,
      )
      .run({ pr, id, anchor: JSON.stringify({ path: "src/lock.ts", line: id, lineType: "ADDED", fileType: "TO" }) });
  const post = (path: string, body: object = {}) => json<Start & ApiError>(path, body);
  const entries = async () => (await slots()).queue?.waiting ?? [];
  // The runs of a PR after its old ones, oldest first.
  const started = (pr: number) =>
    db
      .query("SELECT id, kind, status, idem_key AS key, item, question FROM review_run WHERE pr = $pr AND idem_key <> 'old' ORDER BY id")
      .all({
        pr,
      }) as { id: number; kind: string; status: string; key: string; item: number | null; question: string | null }[];
  // Each fake CLI reads its scenario at its start.
  const hung = (n: number) =>
    waitFor(() => readRecords<{ childPid?: number }>(join(root, "calls.jsonl")).filter((x) => x.childPid !== undefined).length >= n);
  return {
    ...{ own, item, comment, post, entries, started, hung },
    ...{ db, root, remote, prs, review, settings, fake, scenario, limited, sent, json, start, ask, talk, confirm, cancel, slots },
    ...{ waiting, left, running, end, runs, set, saveProfiles },
  };
}

describe("a Start with every slot in use (review-queue.md section 4)", () => {
  test(
    "it waits with its place, first in, first out, and each review starts once when a run ends; an Explain start still gets 409",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      expect((await h.start(a)).status).toBe(202);
      expect(await h.slots()).not.toHaveProperty("queue");
      h.sent.length = 0;
      const waits = await h.start(b);
      expect(waits).toEqual({
        status: 202,
        body: { waiting: { id: expect.any(Number), place: 1, of: 1, at: expect.any(Number) } },
      } as never);
      expect(h.sent).toContainEqual({ queue: true });
      expect((await h.start(c)).body.waiting).toMatchObject({ place: 2, of: 2 });
      // A second click keeps the place and the id.
      expect((await h.start(b)).body.waiting).toMatchObject({ id: waits.body.waiting?.id, place: 1, of: 2 });
      expect((await h.slots()).queue).toMatchObject({
        waiting: [
          { id: waits.body.waiting?.id, pr: b, kind: "review", rereview: false, profile: "general" },
          { pr: c, kind: "review", rereview: false, profile: "general" },
        ],
        left: [],
      });
      const explained = await h.start(d, "explain");
      expect([explained.status, explained.body.full]).toEqual([409, 1]);
      // A review with other choices waits for the running review of its PR. Cancel takes it off again.
      expect((await h.json<Start>(`/api/prs/${a}/review`, { volume: "thorough" })).body.waiting).toMatchObject({ place: 3, of: 3 });
      expect((await h.slots()).queue?.waiting[2]).toMatchObject({ pr: a, holds: "review" });
      await h.cancel({ pr: a });
      await settle();
      expect([h.runs(), await h.waiting()]).toEqual([1, [b, c]]);

      await h.end(a);
      expect(await waitFor(async () => (await h.running())[0] === b)).toBe(true);
      expect(await h.waiting()).toEqual([c]);
      await h.end(b);
      expect(await waitFor(async () => (await h.running())[0] === c)).toBe(true);
      expect(await h.slots()).not.toHaveProperty("queue");
      await settle();
      expect([h.runs(a), h.runs(b), h.runs(c), h.runs(d)]).toEqual([1, 1, 1, 0]);
    },
    SLOW,
  );

  test(
    "a re-review waits too, and its refusal at the start is the reason",
    async () => {
      const h = await setup(1);
      const [a, b] = h.prs;
      h.scenario({});
      await h.start(b);
      await h.review.wait();
      h.set(b, `source_head = '${h.remote.next}'`);
      h.scenario({ hang: true });
      await h.start(a);
      expect((await h.json<Start>(`/api/prs/${b}/rereview`, {})).body.waiting).toMatchObject({ place: 1, of: 1 });
      expect((await h.slots()).queue?.waiting).toMatchObject([{ pr: b, rereview: true, profile: "general" }]);
      // The push goes away again, so nothing is new.
      h.set(b, `source_head = '${h.remote.source}'`);
      await h.end(a);
      expect(await waitFor(async () => (await h.left()).length === 1)).toBe(true);
      expect((await h.left())[0]?.why).toBe("The last review already covers the newest commit. No new commits.");
      expect(h.runs(b)).toBe(1);
    },
    SLOW,
  );

  test(
    "D8: the run reads the head, the note, and the profile of its start, and it keeps the profile and the choices of the click",
    async () => {
      const h = await setup(1);
      const [a, b] = h.prs;
      const [stored] = h.settings.profiles().filter((p) => p.id === "general") as [ProfileInput];
      const other = { ...stored, id: "other", name: "Other" };
      expect((await h.saveProfiles([...h.settings.profiles(), other])).status).toBe(200);
      await h.start(a);
      const volume = stored.volume === "quiet" ? "thorough" : "quiet";
      expect((await h.json<Start>(`/api/prs/${b}/review?profile=other`, { volume })).body.waiting).toMatchObject({ place: 1, of: 1 });
      const revisions = () =>
        h.db.query("SELECT profile, profile_revision AS rev, note, source_head FROM review_run WHERE pr = $b").get({ b });
      expect((await h.json(`/api/prs/${b}/brief`, { note: "Look at the lock.", profile: "general" }, "PUT")).status).toBe(200);
      h.set(b, `source_head = '${h.remote.next}'`);
      const edited = { ...other, note: "Edited while the review waits." };
      expect((await h.saveProfiles([...h.settings.profiles().filter((p) => p.id !== "other"), edited])).status).toBe(200);
      const { profileRevision } = await import("../../src/server/review/catalog");
      const now = h.settings.profiles().find((p) => p.id === "other") as Parameters<typeof profileRevision>[0];
      await h.end(a);
      expect(await waitFor(() => h.runs(b) === 1)).toBe(true);
      expect(revisions()).toEqual({
        profile: "other",
        rev: profileRevision({ ...now, volume }),
        note: "Look at the lock.",
        source_head: h.remote.next,
      });
    },
    SLOW,
  );
});

describe("the confirm (review-queue.md D3 to D7)", () => {
  test(
    "D4: with the limit 3, two of four reviews run and an Explain gets the free slot; the review of a PR with a talk waits, the next one starts",
    async () => {
      const h = await setup(3);
      const [a, b, c, d] = h.prs;
      const r = await h.confirm([a, b, c, d]);
      expect(r.status).toBe(202);
      expect(r.body.running.map((x) => x.pr)).toEqual([a, b]);
      expect(r.body.queue?.waiting.map((x) => x.pr)).toEqual([c, d]);
      await settle();
      expect(await h.running()).toEqual([a, b]);
      const talk = await h.talk(c);
      // Control mutation: without D4, d holds the third slot and this start gets 409.
      expect((await h.start(d, "explain")).status).toBe(202);
      // The entry of a held PR takes the new choice in its place.
      expect((await h.start(c, "general")).body.waiting).toMatchObject({ place: 1, of: 2 });
      await h.end(a);
      expect(await waitFor(async () => (await h.waiting()).length === 1)).toBe(true);
      expect(await h.waiting()).toEqual([c]);
      expect(await h.running()).toEqual([b, d, d]);
      const before = h.runs(c);
      await h.end(b);
      await settle();
      expect(await h.waiting()).toEqual([c]);
      expect((await h.json(`/api/runs/${talk}/cancel`, {})).status).toBe(202);
      expect(await waitFor(() => h.runs(c) === before + 1)).toBe(true);
      expect(await h.waiting()).toEqual([]);
    },
    SLOW,
  );

  test(
    "two confirms and one Start of the same PR give one run; an old page never repeats a finished review, a Start does",
    async () => {
      const h = await setup(2);
      const [a, b] = h.prs;
      h.scenario({ waitFile: "go" });
      const [one, two] = await Promise.all([h.confirm([a, b]), h.confirm([a, b])]);
      expect([one.status, two.status]).toEqual([202, 202]);
      expect((await h.slots()).queue).toMatchObject({
        waiting: [{ pr: b, rereview: false, profile: "general" }],
        left: [{ pr: a, why: "Claude reviews it now." }],
      });
      // Limit 2 keeps one slot free, and a direct click takes it. The entry goes in the same step.
      expect((await h.start(b)).body.status).toBe("running");
      expect(await h.waiting()).toEqual([]);
      writeFileSync(join(h.root, "go"), "");
      await h.review.wait();
      await settle();
      expect([h.runs(a), h.runs(b)]).toEqual([1, 1]);

      expect((await h.confirm([a, b])).body.queue).toMatchObject({
        waiting: [],
        left: [
          { pr: a, why: "Claude already reviewed its newest commit." },
          { pr: b, why: "Claude already reviewed its newest commit." },
        ],
      });
      expect((await h.start(a)).status).toBe(202);
      // A Start removes the line of its PR.
      expect((await h.left()).map((l) => l.pr)).toEqual([b]);
      expect(h.runs()).toBe(3);
    },
    SLOW,
  );

  test(
    "Cancel takes one or every waiting review off the list, clears the lines, and never ends a running review",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      await h.confirm([a, b, c, d]);
      const { waiting } = (await h.slots()).queue as { waiting: { id: number; pr: number }[] };
      const one = await h.cancel({ id: waiting.find((w) => w.pr === c)?.id });
      expect([one.status, one.body.queue?.waiting.map((w) => w.pr)]).toEqual([200, [b, d]]);
      // A cancel of a PR that does not wait changes nothing.
      expect((await h.cancel({ pr: a })).body.queue?.waiting).toHaveLength(2);
      h.set(b, "state = 'MERGED'");
      expect(await waitFor(async () => (await h.left()).length === 1)).toBe(true);
      expect((await h.cancel({})).body.queue).toMatchObject({ waiting: [], left: [{ pr: b, why: "it merged." }] });
      expect((await h.cancel({ left: true })).body).not.toHaveProperty("queue");
      await h.end(a);
      await h.review.wait();
      await settle();
      expect([h.runs(), await h.running()]).toEqual([1, []]);
    },
    SLOW,
  );

  test(
    "a bad request gives 400: no PR, 51 PRs, a PR twice, an unknown or an Explain profile, and a bad cancel; at most 50 wait",
    async () => {
      const h = await setup(1, 53);
      const [a, ...rest] = h.prs;
      const PICK = { status: 400, body: { error: "Pick 1 to 50 different pull requests." } } as never;
      const PROFILE = { status: 400, body: { error: "Unknown review profile." } } as never;
      expect(await h.confirm([])).toEqual(PICK);
      expect(await h.confirm(h.prs.slice(0, 51))).toEqual(PICK);
      expect(await h.confirm([a, a])).toEqual(PICK);
      expect(await h.confirm([a], "explain")).toEqual(PROFILE);
      expect(await h.confirm([a], "nope")).toEqual(PROFILE);
      expect((await h.cancel({ pr: "all" })).status).toBe(400);
      expect((await h.cancel({ prs: [a] })).status).toBe(400);
      expect([h.runs(), await h.waiting()]).toEqual([0, []]);
      expect((await h.confirm([9999])).body.queue).toMatchObject({ waiting: [], left: [{ pr: 9999, why: "Pull request not found." }] });

      await h.start(a);
      const [x, y] = rest.slice(50) as [number, number];
      expect((await h.confirm(rest.slice(0, 50))).body.queue?.waiting).toHaveLength(50);
      const TEXT = "50 runs wait already. Start this one later.";
      expect(await h.start(x)).toEqual({ status: 409, body: { error: TEXT } } as never);
      // D2: a single click goes before the reviews of the confirm.
      expect((await h.start(rest[7] as number)).body.waiting).toMatchObject({ place: 1, of: 50 });
      // D16: the limit counts every kind.
      expect(await h.post(`/api/prs/${x}/explain?wait=true`)).toEqual({ status: 409, body: { error: TEXT } } as never);
      const over = (await h.confirm([y, rest[0] as number])).body.queue;
      expect([over?.waiting.length, over?.left]).toMatchObject([50, [{ pr: y, why: TEXT }]]);
    },
    SLOW,
  );
});

describe("the end of a wait (review-queue.md D9, D10)", () => {
  test(
    "a changed PR or profile leaves the list with its reason; an approval that a push removes does not",
    async () => {
      const h = await setup(1, 12);
      const [a, merged, declined, archived, approved, needsWork, again, removed, gone, explain, old] = h.prs as number[] as [
        ...[number, number, number, number, number, number],
        ...[number, number, number, number, number],
      ];
      const [stored] = h.settings.profiles().filter((p) => p.id === "general") as [ProfileInput];
      const own = (id: string, name: string) => ({ ...stored, id, name });
      const shipped = h.settings.profiles();
      await h.saveProfiles([...shipped, own("one", "One"), own("two", "Two")]);
      for (const pr of [again, removed]) h.set(pr, "my_status = 'APPROVED', last_reviewed_commit = 'old'");
      // The page of the confirm can be old: this PR merged before the click.
      h.set(old, "state = 'MERGED'");
      await h.start(a);
      const list = [merged, declined, archived, approved, needsWork, again, removed, old];
      expect((await h.confirm(list)).body.queue).toMatchObject({ left: [{ pr: old, why: "it merged." }] });
      await h.start(gone, "one");
      await h.start(explain, "two");
      await settle();
      expect(await h.waiting()).toEqual([gone, explain, ...list.slice(0, -1)]);

      h.set(merged, "state = 'MERGED'");
      h.set(declined, "state = 'DECLINED'");
      h.set(archived, "archived_at = 5");
      h.set(approved, "my_status = 'APPROVED'");
      h.set(needsWork, "my_status = 'NEEDS_WORK'");
      h.set(again, "last_reviewed_commit = source_head");
      h.set(removed, "my_status = 'UNAPPROVED'");
      await h.saveProfiles([...shipped, { ...own("two", "Two"), explain: true }]);
      expect(await waitFor(async () => (await h.waiting()).length === 1)).toBe(true);
      expect(await h.waiting()).toEqual([removed]);
      expect(Object.fromEntries((await h.left()).map((l) => [l.pr, l.why]))).toEqual({
        [old]: "it merged.",
        [merged]: "it merged.",
        [declined]: "it was declined.",
        [archived]: "you archived it.",
        [approved]: "you approved it.",
        [needsWork]: "you marked it Needs work.",
        [again]: "you approved it.",
        [gone]: "the profile One no longer exists.",
        [explain]: "the profile Two is now an Explain profile.",
      });
      expect(h.runs()).toBe(1);
    },
    SLOW,
  );

  test(
    "a usage limit, a lost login, and a missing CLI end the whole list after one failed run; the next click starts again",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      const cases = [
        [{ fixture: h.limited, exitCode: 1 }, "your Claude usage limit is reached."],
        [{ authMethod: "console" }, "Claude is not signed in."],
        [{ version: "1.0.0" }, "Claude is not available."],
      ] as const;
      for (const [i, [s, why]] of cases.entries()) {
        h.scenario(s);
        await h.confirm([a, b, c, d]);
        expect(await waitFor(async () => (await h.waiting()).length === 0)).toBe(true);
        expect((await h.slots()).queue?.left).toMatchObject([b, c, d].map((pr) => ({ pr, why })));
        await settle();
        expect(h.runs()).toBe(i + 1);
      }
      // The failed run is older than this click, so the review starts.
      h.scenario({ hang: true });
      expect((await h.confirm([b, c])).body.running.map((r) => r.pr)).toEqual([b]);
      await settle();
      expect([await h.waiting(), await h.left()]).toEqual([[c], []]);
      // A question has its own slot, and its limit ends the list too. The review of b read its scenario before the change.
      expect(
        await waitFor(() => readRecords<{ childPid?: number }>(join(h.root, "calls.jsonl")).some((x) => x.childPid !== undefined)),
      ).toBe(true);
      h.scenario({ fixture: h.limited, exitCode: 1 });
      expect((await h.ask(d)).status).toBe(202);
      expect(await waitFor(async () => (await h.waiting()).length === 0)).toBe(true);
      expect(await h.left()).toMatchObject([{ pr: c, why: "your Claude usage limit is reached." }]);
      expect(await h.running()).toEqual([b]);
    },
    SLOW,
  );

  test(
    "nothing starts after a change of the account, and nothing starts after the stop of the app",
    async () => {
      const h = await setup(1);
      const [a, b, c] = h.prs;
      await h.confirm([a, b, c]);
      // A new token of the same user keeps the list.
      expect((await h.json("/api/settings", { baseUrl: h.fake.url, token: FAKE_TOKEN }, "PUT")).status).toBe(200);
      expect(await h.waiting()).toEqual([b, c]);
      h.fake.user = "other.user";
      expect((await h.json("/api/settings", { baseUrl: h.fake.url, token: FAKE_TOKEN }, "PUT")).status).toBe(200);
      await h.review.wait();
      await settle();
      expect([h.runs(), await h.waiting()]).toEqual([1, []]);

      await h.confirm([a, b, c]);
      const end = h.review.stop();
      // A click during the stop does not wait either.
      const late = await h.start(b);
      expect(late.body).not.toHaveProperty("waiting");
      await end;
      await settle();
      expect([h.runs(b), h.runs(c), await h.waiting()]).toEqual([0, 0, []]);
    },
    SLOW,
  );
});

test(
  "a start that throws leaves the list, and the next review starts",
  async () => {
    const h = await setup(1);
    const [a, b, c] = h.prs;
    await h.confirm([a, b, c]);
    const start = h.review.review;
    h.review.review = (db, id, ...rest) => {
      if (id === b) throw new Error("disk");
      return start(db, id, ...rest);
    };
    await h.end(a);
    expect(await waitFor(async () => (await h.running())[0] === c)).toBe(true);
    expect(await h.left()).toMatchObject([{ pr: b, why: "The start failed. Start it again." }]);
  },
  SLOW,
);

describe("a task step goes first (review-queue.md D5)", () => {
  test(
    "a step that waited for the slot gets time to take it; then the list goes on, also when the step never starts",
    async () => {
      const h = await setup(1);
      const [a, b, c] = h.prs;
      // The first use of the database ends the open steps, so the confirm comes before the task.
      await h.confirm([a, b, c]);
      const { id: task } = h.db
        .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', 'repo', 'ABC-1', 'Add a flag', 'implementing', 'main', 'specs/ABC-1/', 1, 1) RETURNING id`)
        .get() as { id: number };
      const { id: step } = h.db
        .query("INSERT INTO task_step (task, ord, kind, state, started_at) VALUES ($task, 1, 'implement', 'waiting', 1) RETURNING id")
        .get({ task }) as { id: number };
      // loop.ts waitSlot: the reason names the step. The wake clears the reason, and the step stays "waiting" until its run starts.
      const blocked = (on: boolean) =>
        h.db.query("UPDATE task SET blocked_json = $b WHERE id = $task").run({
          task,
          b: on ? JSON.stringify({ kind: "slot", step, text: "Waiting for a free run slot." }) : null,
        });
      const free = async (pr: number) => {
        blocked(true);
        await settle();
        await h.end(pr);
        await h.review.wait();
        blocked(false);
      };
      await free(a);
      await settle();
      expect([await h.running(), await h.waiting()]).toEqual([[], [b, c]]);
      h.db.query("UPDATE task_step SET state = 'ok' WHERE id = $step").run({ step });
      expect(await waitFor(async () => (await h.running())[0] === b, STEP / 2)).toBe(true);

      h.db.query("UPDATE task_step SET state = 'waiting' WHERE id = $step").run({ step });
      await free(b);
      const freed = Date.now();
      expect(await waitFor(async () => (await h.running())[0] === c)).toBe(true);
      expect(Date.now() - freed).toBeGreaterThan(STEP / 2);
    },
    SLOW,
  );
});

describe("each kind of start waits (wait-for-slot.md)", () => {
  test(
    "AC-B560, AC-B561: a Fix during a review waits once, also after a double click, and it starts once in the tick of the review end",
    async () => {
      const h = await setup(3);
      const [a] = h.prs;
      const [f] = h.own(a) as [number];
      const fix = (o: object = {}) => h.post(`/api/prs/${a}/fix-run`, { findings: [f], ...o });
      await h.start(a);
      // The page of today does not know the answer.
      const old = await fix();
      expect([old.status, old.body.running?.kind]).toEqual([409, "review"]);
      expect(await h.entries()).toEqual([]);

      const [one, two] = await Promise.all([fix({ wait: true }), fix({ wait: true })]);
      expect([one.status, one.body.waiting]).toMatchObject([202, { place: 1, of: 1 }]);
      expect(two).toEqual(one);
      expect(await h.entries()).toEqual([{ id: one.body.waiting.id, pr: a, kind: "fix", at: one.body.waiting.at, holds: "review" }]);
      await settle();
      expect(h.started(a).map((r) => r.kind)).toEqual(["review"]);

      // This runs after the list in the same tick. Control mutation: without onRunEnd in queue.ts, it sees no fix run.
      const seen: string[][] = [];
      h.review.onRunEnd(() => seen.push(h.started(a).map((r) => r.kind)));
      await h.end(a);
      expect(await waitFor(() => seen.length > 0)).toBe(true);
      expect(seen[0]).toEqual(["review", "fix"]);
      // The run started between two clicks.
      const late = await fix({ wait: true });
      expect([late.status, late.body.id]).toEqual([200, h.started(a)[1]?.id as number]);
      await settle();
      expect(h.started(a)).toHaveLength(2);
      expect(await h.slots()).not.toHaveProperty("queue");
    },
    SLOW,
  );

  test(
    "AC-B570: a fourth question waits for a question slot with its text; another text gets 409; Cancel by id ends it, and the next slot starts it once",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      for (const pr of [a, b, c]) expect((await h.ask(pr)).status).toBe(202);
      const ask = (question: string, o: object = {}) => h.post(`/api/prs/${d}/ask`, { question, wait: true, ...o });
      expect((await h.ask(d)).status).toBe(409);
      const first = await ask("Why?");
      expect(first).toMatchObject({ status: 202, body: { waiting: { place: 1, of: 1 } } });
      expect(await ask("Why?")).toEqual(first);
      const other = await ask("How?");
      expect([other.status, other.body.error]).toEqual([
        409,
        "Another question about this pull request waits already. Cancel it first, or send this one after it starts.",
      ]);
      expect(await h.entries()).toEqual([{ id: first.body.waiting.id, pr: d, kind: "ask", text: "Why?", at: first.body.waiting.at }]);
      // The review slots are free, so a question that waits stops no review.
      expect((await h.start(d)).body.status).toBe("running");
      expect((await h.cancel({ pr: d })).body.queue?.waiting).toHaveLength(1);
      expect((await h.cancel({ id: first.body.waiting.id })).body).not.toHaveProperty("queue");

      await ask("How?");
      const { questions } = await h.slots();
      expect((await h.json(`/api/runs/${questions.running[0]?.run}/cancel`, {})).status).toBe(202);
      expect(await waitFor(() => h.started(d).length === 2)).toBe(true);
      await settle();
      expect(h.started(d)).toMatchObject([{ kind: "review" }, { kind: "ask", question: "How?" }]);
      expect(await h.entries()).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-B565: a waiting talk gives its text back when its item was discarded or posted meanwhile; else it starts with the revision of now",
    async () => {
      const h = await setup(3);
      const [a, b, c] = h.prs;
      const items = [a, b, c].map((pr) => (h.own(pr) as [number])[0]);
      for (const pr of [a, b, c]) await h.start(pr);
      const say = (item: number | undefined, message: string) => h.post(`/api/items/${item}/discuss`, { message, revision: 0, wait: true });
      for (const [i, item] of items.entries()) expect((await say(item, `Message ${i}`)).body.waiting).toMatchObject({ place: i + 1 });
      expect((await say(items[0], "Another one")).body.error).toStartWith("Another message in this talk waits already.");
      expect((await h.entries())[0]).toMatchObject({ pr: a, kind: "discuss", item: items[0], text: "Message 0", holds: "review" });

      h.db.run(`UPDATE review_item SET status = 'discarded', revision = 1 WHERE id = ${items[0]}`);
      h.db.run(`UPDATE review_item SET body = 'Edited.', revision = 5 WHERE id = ${items[1]}`);
      h.db.run(`UPDATE review_item SET kind = 'question', status = 'posted' WHERE id = ${items[2]}`);
      for (const pr of [a, b, c]) await h.end(pr);
      expect(await waitFor(async () => (await h.entries()).length === 0)).toBe(true);
      // The reviews can end in any order.
      const left = async () => (await h.left()).sort((x, y) => (x.pr ?? 0) - (y.pr ?? 0));
      expect(await left()).toMatchObject([
        { pr: a, kind: "discuss", item: items[0], text: "Message 0", why: "it is discarded." },
        { pr: c, kind: "discuss", item: items[2], text: "Message 2", why: "A posted question cannot change. Reply in its thread." },
      ]);
      expect(h.started(a).map((r) => r.kind)).toEqual(["review"]);
      expect(h.started(b)[1]).toMatchObject({ kind: "discuss", status: "running", item: items[1] as number, question: "Message 1" });
      // OK of one line keeps the text of the other. The buttons of the review notes touch no line of another kind.
      expect((await h.cancel({ left: true })).body.queue?.left).toHaveLength(2);
      const [line] = await left();
      expect((await h.cancel({ id: line?.id })).body.queue?.left.map((l) => l.pr)).toEqual([c]);
    },
    SLOW,
  );

  test(
    "AC-B565: a merge ends the wait of a Fix, Judge comments, and a description only; an approval and an archive end only a review; a gone profile ends its start",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      const [f] = h.own(b) as [number];
      h.own(c);
      for (const id of [101, 102]) h.comment(b, id);
      const [stored] = h.settings.profiles().filter((p) => p.id === "general") as [ProfileInput];
      const shipped = h.settings.profiles();
      await h.saveProfiles([...shipped, { ...stored, id: "one", name: "One" }]);
      await h.start(a);
      const waits = async (path: string, body: object = {}) => expect((await h.post(path, body)).body).toHaveProperty("waiting");
      await waits(`/api/prs/${b}/fix-run`, { findings: [f], wait: true });
      await waits(`/api/prs/${b}/describe?wait=true`);
      await waits(`/api/prs/${b}/reply-run`, { threads: [101], judge: { fix: false }, wait: true });
      await waits(`/api/prs/${b}/reply-run`, { threads: [102], wait: true });
      await waits(`/api/prs/${b}/explain?wait=true`);
      await waits(`/api/prs/${b}/review`);
      await waits(`/api/prs/${c}/describe?profile=one&wait=true`);
      await waits(`/api/prs/${d}/review`);
      expect((await h.entries())[2]).toMatchObject({ kind: "reply", judge: true });
      // Only a review tells the page to wait without the field.
      expect((await h.post(`/api/prs/${b}/explain`)).status).toBe(409);

      h.set(b, "state = 'MERGED'");
      h.set(d, "archived_at = 5, my_status = 'APPROVED'");
      await h.saveProfiles(shipped);
      expect(await waitFor(async () => (await h.entries()).length === 2)).toBe(true);
      expect((await h.entries()).map((e) => [e.pr, e.kind, e.judge])).toEqual([
        [b, "reply", undefined],
        [b, "explain", undefined],
      ]);
      expect((await h.left()).map((l) => [l.pr, l.kind, l.why])).toEqual([
        [b, "fix", "it merged."],
        [b, "describe", "it merged."],
        [b, "reply", "it merged."],
        [b, "review", "it merged."],
        [c, "describe", "the profile One no longer exists."],
        [d, "review", "you archived it."],
      ]);
      // The OK of the review banner clears the lines of the reviews only.
      expect((await h.cancel({ left: true })).body.queue?.left.map((l) => l.kind)).toEqual(["fix", "describe", "reply", "describe"]);
      // "Cancel" of the review banner keeps the others too.
      expect((await h.cancel({})).body.queue?.waiting).toHaveLength(2);
      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      expect(h.started(b)).toMatchObject([{ kind: "reply", status: "running" }]);
    },
    SLOW,
  );

  test(
    "AC-B566: a usage limit ends the wait of every kind, and each line keeps its text",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      const [f] = h.own(a) as [number];
      const [g] = h.own(b) as [number];
      for (const pr of [b, c, d]) await h.ask(pr);
      expect(await h.hung(3)).toBe(true);
      h.scenario({ fixture: h.limited, exitCode: 1, waitFile: "go" });
      await h.start(a);
      await h.post(`/api/prs/${b}/fix-run`, { findings: [g], wait: true });
      await h.post(`/api/prs/${a}/ask`, { question: "Why?", wait: true });
      await h.post(`/api/items/${f}/discuss`, { message: "Is it so?", revision: 0, wait: true });
      await h.start(c);
      expect(await h.entries()).toHaveLength(4);
      writeFileSync(join(h.root, "go"), "");
      expect(await waitFor(async () => (await h.entries()).length === 0)).toBe(true);
      const why = "your Claude usage limit is reached.";
      expect(await h.left()).toMatchObject([
        { pr: b, kind: "fix", why },
        { pr: a, kind: "ask", text: "Why?", why },
        { pr: a, kind: "discuss", item: f, text: "Is it so?", why },
        { pr: c, kind: "review", why },
      ]);
      await settle();
      expect([h.started(a).length, h.started(b).length, h.started(c).length]).toEqual([1, 1, 1]);
    },
    SLOW,
  );

  test(
    "AC-B565: a thread that somebody resolved and a finding that was posted leave their start with a reason; with no target left, nothing starts",
    async () => {
      const h = await setup(3);
      const [a, b, c] = h.prs;
      const [f, posted, fixed] = h.own(a, 3) as [number, number, number];
      for (const id of [201, 202, 203]) h.comment(b, id);
      h.comment(c, 301);
      // A resolved thread that you picked yourself keeps its reply run.
      h.db.run("UPDATE comment SET thread_resolved = 1 WHERE comment_id = 203");
      for (const pr of [a, b, c]) await h.start(pr);
      await h.post(`/api/prs/${a}/fix-run`, { findings: [f, posted, fixed], wait: true });
      await h.post(`/api/prs/${b}/reply-run`, { threads: [201, 202, 203], wait: true });
      await h.post(`/api/prs/${c}/reply-run`, { threads: [301], wait: true });
      h.db.run("UPDATE comment SET thread_resolved = 1 WHERE comment_id IN (202, 301)");
      h.db.run(`UPDATE review_item SET status = 'posted' WHERE id = ${posted}`);
      const mark = { fixed: { id: 1, commit: "ab".repeat(20), short: "abababab", was: "new" } };
      h.db
        .query("UPDATE review_item SET status = 'discarded', payload_json = $p WHERE id = $id")
        .run({ p: JSON.stringify(mark), id: fixed });
      for (const pr of [a, b, c]) await h.end(pr);
      expect(await waitFor(async () => (await h.entries()).length === 0)).toBe(true);
      const [fix, reply] = [h.started(a)[1], h.started(b)[1]];
      expect([fix?.kind, fix?.key.endsWith(`:finding${f}`)]).toEqual(["fix", true]);
      expect(reply?.key).toContain(":201@201:203@203");
      expect(h.started(c).map((r) => r.kind)).toEqual(["review"]);
      expect((await h.left()).sort((x, y) => (x.pr ?? 0) - (y.pr ?? 0))).toMatchObject([
        {
          ...{ pr: a, kind: "fix", run: fix?.id },
          why: 'the finding "Finding 1." is posted. Fix its thread instead. The finding "Finding 2." is closed: it is fixed in abababab.',
        },
        { pr: b, kind: "reply", run: reply?.id, why: "the comment by Alex Smith on src/lock.ts:202 is resolved." },
        { pr: c, kind: "reply", why: "the comment by Alex Smith on src/lock.ts:301 is resolved." },
      ]);
      expect((await h.left()).find((l) => l.pr === c)).not.toHaveProperty("run");
    },
    SLOW,
  );

  test(
    "two different picks wait as two starts, and the same pick takes the new choices in its place; a PR that is gone gives the text back",
    async () => {
      const h = await setup(1);
      const [a, b, c, d] = h.prs;
      const [f, g, k] = h.own(b, 3) as [number, number, number];
      for (const pr of [a, c, d]) await h.ask(pr);
      await h.start(a);
      const fix = (o: object) => h.post(`/api/prs/${b}/fix-run`, { wait: true, ...o });
      const one = await fix({ findings: [g, f] });
      expect((await fix({ findings: [k] })).body.waiting).toMatchObject({ place: 2, of: 2 });
      expect((await fix({ findings: [f, g], anyway: true })).body.waiting).toEqual({ ...one.body.waiting, of: 2 });
      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      expect(h.started(b)[0]?.key).toEndWith(`:finding${f}:finding${g}:anyway`);

      const { id: gone } = h.db.query("SELECT MAX(id) + 1 AS id FROM pull_request").get() as { id: number };
      h.db.run(`INSERT INTO pull_request (id, project, repo, pr_id, title, state, source_head, target_head, updated_date, on_dashboard, followed)
        SELECT ${gone}, project, repo, 99, title, state, source_head, target_head, updated_date, 1, 1 FROM pull_request WHERE id = ${a}`);
      await h.post(`/api/prs/${gone}/ask`, { question: "Still there?", wait: true });
      h.db.run(`DELETE FROM pull_request WHERE id = ${gone}`);
      expect(await waitFor(async () => (await h.left()).length === 1)).toBe(true);
      expect(await h.left()).toMatchObject([{ pr: gone, kind: "ask", text: "Still there?", why: "Pull request not found." }]);
    },
    SLOW,
  );
});

test(
  "a waiting message to Claude about a fix keeps its text and the pasted output, also when its start gives an error",
  async () => {
    const h = await setup(1);
    const [a, b] = h.prs;
    const [f] = h.own(b) as [number];
    await h.start(a);
    // fix() of jobs.ts checks an earlier fix result of the finding first (tests/review/fix.test.ts).
    const running = { run: 1, pr: a, kind: "review" as const };
    h.review.fix = () => ({ status: 409, conflict: { error: "Full.", running, full: 1 } });
    const tell = (text: string) =>
      h.post(`/api/prs/${b}/fix-run`, { findings: [f], tell: { text, output: "error: 1 test failed" }, wait: true });
    const first = await tell("Keep the lock.");
    expect(first.body.waiting).toMatchObject({ place: 1, of: 1 });
    expect((await tell("Drop the lock.")).body.error).toStartWith("Another message for this fix waits already.");
    const typed = { pr: b, kind: "fix", text: "Keep the lock.", output: "error: 1 test failed" } as const;
    expect(await h.entries()).toMatchObject([typed]);
    h.review.fix = () => ({ status: 409, error: "Undo the staged fix first." });
    await h.end(a);
    expect(await waitFor(async () => (await h.entries()).length === 0)).toBe(true);
    expect(await h.left()).toMatchObject([{ ...typed, why: "Undo the staged fix first." }]);
  },
  SLOW,
);

describe("one start of a kind works on a finding or a thread", () => {
  test(
    "AC-B571, AC-B573: a second Fix waits without what the first one has, and gets 409 with nothing left; a message to Claude gets 409",
    async () => {
      const h = await setup(1);
      const [a, b] = h.prs;
      const [f, g, k] = h.own(b, 3) as [number, number, number];
      h.comment(b, 101);
      await h.start(a);
      const fix = (o: object) => h.post(`/api/prs/${b}/fix-run`, { wait: true, ...o });
      expect((await fix({ findings: [f, g] })).body.waiting).not.toHaveProperty("without");
      // The second tab.
      const why = 'The finding "Finding 1." is already in the fix that waits.';
      const second = await fix({ findings: [g, k], threads: [101] });
      expect([second.status, second.body.waiting]).toMatchObject([202, { place: 2, of: 2, without: why }]);
      // The same click again is no third start, and its own findings do not hold it.
      expect((await fix({ findings: [g, k], threads: [101] })).body.waiting).toEqual(second.body.waiting);
      const before = await h.entries();
      const none = await fix({ findings: [g] });
      expect([none.status, none.body.error]).toEqual([409, why]);
      const all =
        'The comment by Alex Smith on src/lock.ts:101, the finding "Finding 0.", and the finding "Finding 2." are already in the fix that waits.';
      expect((await fix({ findings: [f, k], threads: [101], anyway: true })).body.error).toBe(all);
      const tell = await fix({ findings: [g], tell: { text: "Keep the lock.", output: "" } });
      expect([tell.status, tell.body.error]).toEqual([409, why]);
      // A page that does not know waiting starts nothing twice.
      expect((await h.post(`/api/prs/${b}/fix-run`, { findings: [g] })).body.error).toBe(why);
      expect(await h.entries()).toEqual(before);

      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      await h.end(b);
      expect(await waitFor(() => h.started(b).length === 2)).toBe(true);
      const [one, two] = h.started(b);
      expect(one?.key).toEndWith(`:finding${f}:finding${g}`);
      expect(two?.key).toEndWith(`:101@101:finding${k}`);
      expect(await h.left()).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-B572, AC-B573: a running Fix has its findings until it ends; after its end a second click leaves nothing out",
    async () => {
      const h = await setup(1);
      const [, b] = h.prs;
      const [f, g, k] = h.own(b, 3) as [number, number, number];
      const fix = (findings: number[], o: object = {}) => h.post(`/api/prs/${b}/fix-run`, { findings, wait: true, ...o });
      const first = await fix([f, g]);
      expect(first.body).toMatchObject({ kind: "fix", status: "running" });
      // The same pick is the same run.
      expect(await fix([f, g])).toMatchObject({ status: 200, body: { id: first.body.id } });
      const why = 'The finding "Finding 1." is already in the fix that runs.';
      const none = await fix([g]);
      expect([none.status, none.body.error]).toEqual([409, why]);
      const real = h.review.fix;
      // fix() of jobs.ts checks an earlier fix result of the finding first (tests/review/fix.test.ts).
      const running = { run: first.body.id, pr: b, kind: "fix" as const };
      h.review.fix = () => ({ status: 409, conflict: { error: "Busy.", running } });
      const tell = await fix([g], { tell: { text: "Keep the lock.", output: "" } });
      expect([tell.status, tell.body.error]).toEqual([409, why]);
      h.review.fix = real;
      expect(await h.entries()).toEqual([]);
      const rest = await fix([g, k]);
      expect(rest.body.waiting).toMatchObject({ place: 1, without: why });
      await h.cancel({ id: rest.body.waiting.id });

      await h.end(b);
      expect(await waitFor(async () => (await h.running()).length === 0)).toBe(true);
      const second = await fix([g, k]);
      expect([second.status, second.body.status]).toEqual([202, "running"]);
      expect(h.started(b)[1]?.key).toEndWith(`:finding${g}:finding${k}`);
    },
    SLOW,
  );

  test(
    "AC-B574: reply drafts and Judge comments share their threads, and a start for all threads takes the rest; a Fix has its own threads",
    async () => {
      const h = await setup(1);
      const [a, b] = h.prs;
      h.own(b);
      for (const id of [101, 102, 103]) h.comment(b, id);
      await h.start(a);
      const reply = (o: object) => h.post(`/api/prs/${b}/reply-run`, { wait: true, ...o });
      expect((await reply({ threads: [101, 102] })).body.waiting).not.toHaveProperty("without");
      expect((await reply({ threads: [102], judge: { fix: false } })).body.error).toBe(
        "The comment by Alex Smith on src/lock.ts:102 is already in the reply drafts that wait.",
      );
      const two = "The comment by Alex Smith on src/lock.ts:101 and the comment by Alex Smith on src/lock.ts:102";
      const all = `${two} are already in the reply drafts that wait.`;
      expect((await reply({ threads: [101, 102, 103], bulk: true })).body.waiting).toMatchObject({ place: 2, without: all });
      expect((await reply({})).body.waiting).toMatchObject({ place: 2, of: 2, without: all });
      h.comment(b, 104);
      expect((await reply({ threads: [104], judge: { fix: false } })).body.waiting).not.toHaveProperty("without");
      const judged = "The comment by Alex Smith on src/lock.ts:104 is already in Judge comments, which waits.";
      expect((await reply({ threads: [104] })).body.error).toBe(judged);
      const held =
        "The comment by Alex Smith on src/lock.ts:101, the comment by Alex Smith on src/lock.ts:102, and the comment by Alex Smith on src/lock.ts:103 are already in the reply drafts that wait.";
      expect((await reply({ threads: [101, 102, 103], judge: { fix: true } })).body.error).toBe(held);
      const fix = await h.post(`/api/prs/${b}/fix-run`, { threads: [101], wait: true });
      expect(fix.body.waiting).toMatchObject({ place: 4, of: 4 });
      expect(fix.body.waiting).not.toHaveProperty("without");

      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      await h.end(b);
      expect(await waitFor(() => h.started(b).length === 2)).toBe(true);
      expect(h.started(b)[0]?.key).toEndWith(":101@101:102@102");
      // "all": the run keeps a current draft, as it does without a wait.
      expect(h.started(b)[1]?.key).toEndWith(":103@103:all");
      await h.end(b);
      expect(await waitFor(() => h.started(b).length === 3)).toBe(true);
      expect((await reply({ threads: [104] })).body.error).toBe(judged.replace("waits", "runs"));
    },
    SLOW,
  );
});

describe("what the user settles by hand while a start waits", () => {
  type H = Awaited<ReturnType<typeof setup>>;
  // A fix run that ended, with a note for each thread or finding.
  const fixed = (h: H, pr: number, notes: object[]) =>
    (
      h.db
        .query(
          `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at, fix_json)
          VALUES ($pr, 'fix', 'general', '', 'old', $head, $head, 'completed', 5, 6, $j) RETURNING id`,
        )
        .get({ pr, head: h.remote.source, j: JSON.stringify(notes.map((n) => ({ fixed: true, reason: "Done.", proof: null, ...n }))) }) as {
        id: number;
      }
    ).id;
  const draft = (h: H, run: number, thread: number, judgement = "valid", status = "new") =>
    h.db
      .query("INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'Yes.', $status, $thread)")
      .run({
        ...{ run, thread, status },
        p: JSON.stringify({ thread, action: "reply", body: "Yes.", reason: "R", evidenceStatus: "code", judgement, replyTo: thread }),
      });
  const edit = (h: H, thread: number, sql: string) => h.db.run(`UPDATE review_item SET ${sql} WHERE kind = 'reply' AND thread = ${thread}`);
  const answer = (h: H, pr: number, thread: number, slug = FAKE_USER) =>
    h.db
      .query(
        `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at)
        VALUES ($pr, $id, 0, $thread, $thread, $slug, 'Me', 'Done.', 0, $id, $id)`,
      )
      .run({ pr, thread, slug, id: thread + 1000 });
  const at = (id: number) => `the comment by Alex Smith on src/lock.ts:${id}`;

  test(
    "AC-B581: a Fix leaves out a thread whose fix you declined or applied, or that you answered without a fix; the state at the click stays your wish",
    async () => {
      const h = await setup(1);
      const [a, b] = h.prs;
      h.own(b);
      const threads = [101, 102, 103, 104, 105, 106];
      for (const id of threads) h.comment(b, id);
      const run = fixed(
        h,
        b,
        [101, 102, 103].map((thread) => ({ thread })),
      );
      for (const id of [104, 105, 106]) draft(h, run, id, id === 104 ? "question" : "valid");
      const decline = (thread: number) => h.json("/api/fix-declines", { run, thread, reason: "Not here." }).catch(() => null);
      await decline(102);
      await h.start(a);
      expect((await h.post(`/api/prs/${b}/fix-run`, { threads, wait: true })).body.waiting).toMatchObject({ place: 1 });
      await decline(101);
      h.db.run(
        `INSERT INTO fix_edit (run, ord, thread, path, old, new, start, rows_json) VALUES (${run}, 0, 103, 'src/lock.ts', 'a', 'b', 1, '[]')`,
      );
      h.db.run(`INSERT INTO fix_commit (pr, run, idem_key, edits_json, mode, before_head, commit_hash, short_hash, state, message, created_at, updated_at)
        SELECT ${b}, ${run}, 'k', json_array(MAX(id)), 'cache', '${h.remote.source}', '${h.remote.source}', 'c0ffee0', 'committed', 'Fix.', 5, 5 FROM fix_edit`);
      h.db.run(`INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES (${b}, '${h.remote.source}', 0, 'm', 'Me', 1)`);
      edit(h, 104, "status = 'accepted'");
      // A reply that agrees, and a message, do not end the wish for a fix.
      edit(h, 105, "edited = 1, body = 'Right.'");
      answer(h, b, 106);
      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      expect(h.started(b)[0]?.key).toMatch(/:102@\d+:105@105:106@1106$/);
      const why = `you declined the fix of ${at(101)}. You applied a fix of ${at(103)}. You accepted a reply without a fix to ${at(104)}.`;
      expect(await h.left()).toMatchObject([{ pr: b, kind: "fix", run: h.started(b)[0]?.id, why }]);
    },
    SLOW,
  );

  test(
    "AC-B581: reply drafts leave out a thread that you answered, or whose draft you edited, accepted, or posted since the click",
    async () => {
      const h = await setup(1);
      const [a, b, c] = h.prs;
      const threads = [201, 202, 203, 204, 205, 206];
      h.own(b);
      h.own(c);
      for (const id of threads) h.comment(b, id);
      h.comment(c, 301);
      const run = fixed(h, b, []);
      for (const id of [203, 204, 205]) draft(h, run, id);
      answer(h, b, 202);
      edit(h, 204, "status = 'accepted'");
      await h.start(a);
      const reply = (pr: number, o: object) => h.post(`/api/prs/${pr}/reply-run`, { wait: true, ...o });
      expect((await reply(b, { threads })).body.waiting).toMatchObject({ place: 1 });
      expect((await reply(c, { threads: [301], judge: { fix: false } })).body.waiting).toMatchObject({ place: 2 });
      answer(h, b, 201);
      edit(h, 203, "edited = 1, body = 'No.'");
      edit(h, 205, "status = 'posted'");
      // A new message of another person is what the draft answers.
      answer(h, b, 206, "blee");
      answer(h, c, 301);
      await h.end(a);
      expect(await waitFor(async () => (await h.entries()).length === 0 || h.started(b).length === 1)).toBe(true);
      expect(h.started(b)[0]?.key).toEndWith(":202@1202:204@204:206@1206");
      await h.end(b);
      expect(await waitFor(async () => (await h.left()).length === 2)).toBe(true);
      expect(h.started(c)).toEqual([]);
      const why = `you answered ${at(201)}. You edited the reply to ${at(203)}. You posted the reply to ${at(205)}.`;
      expect(await h.left()).toMatchObject([
        { pr: b, kind: "reply", why },
        { pr: c, kind: "reply", judge: true, why: `you answered ${at(301)}.` },
      ]);
    },
    SLOW,
  );

  test(
    "AC-B582: a Fix for all threads leaves out a resolved one, and the start without the list does the same",
    async () => {
      const h = await setup(3);
      const [, b] = h.prs;
      h.own(b);
      const run = fixed(h, b, []);
      for (const id of [101, 102]) {
        h.comment(b, id);
        draft(h, run, id);
      }
      h.db.run("UPDATE comment SET thread_resolved = 1 WHERE comment_id = 102");
      const r = await h.post(`/api/prs/${b}/fix-run`);
      expect([r.status, h.started(b)[0]?.key.endsWith(":101@101")]).toEqual([202, true]);
      expect(h.review.fix(h.db, b, {})).toMatchObject({ status: 200, run: { id: r.body.id } });
    },
    SLOW,
  );
});

describe("the order against task steps and the confirm (wait-for-slot.md D2, D5)", () => {
  test(
    "AC-B567, AC-B568: a Fix goes before ten reviews of the confirm; it goes before a younger step and after an older one",
    async () => {
      const h = await setup(1, 14);
      const [a, b, c, d, ...rest] = h.prs;
      const [f] = h.own(b) as [number];
      const [g] = h.own(c) as [number];
      await h.start(a);
      await h.confirm([d, ...rest.slice(0, 9)]);
      const fix = (pr: number, id: number) => h.post(`/api/prs/${pr}/fix-run`, { findings: [id], wait: true });
      expect((await fix(b, f)).body.waiting).toMatchObject({ place: 1, of: 11 });
      const { id: task } = h.db
        .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', 'repo', 'ABC-1', 'Add a flag', 'implementing', 'main', 'specs/ABC-1/', 1, 1) RETURNING id`)
        .get() as { id: number };
      // loop.ts waitSlot: the row of the step and its wait in the pool.
      // look: a step that asks for the cause of a red build writes no reason.
      const step = (at: number, look = false) => {
        const { id } = h.db
          .query(
            `INSERT INTO task_step (task, ord, kind, item, state, started_at) VALUES ($task, $at, $kind, $item, 'waiting', $at) RETURNING id`,
          )
          .get({ task, at, kind: look ? "question" : "implement", item: look ? "ci" : null }) as { id: number };
        const b = JSON.stringify({ kind: "slot", step: id, text: "" });
        if (!look) h.db.query("UPDATE task SET blocked_json = $b WHERE id = $task").run({ task, b });
        const s = { woke: false };
        h.review.onFree(() => {
          s.woke = true;
          h.db.query("UPDATE task SET blocked_json = NULL WHERE id = $task").run({ task });
        });
        return { id, s };
      };
      // The step came after the Fix.
      const young = step(Date.now() + 60_000);
      await h.end(a);
      expect(await waitFor(() => h.started(b).length === 1)).toBe(true);
      await settle();
      expect([young.s.woke, await h.running()]).toEqual([false, [b]]);
      h.db.run(`UPDATE task_step SET state = 'ok' WHERE id = ${young.id}`);

      // The next Fix is younger than its step.
      const old = step(Date.now() - 60_000, true);
      expect((await fix(c, g)).body.waiting).toMatchObject({ place: 1, of: 11 });
      await h.end(b);
      expect(await waitFor(() => old.s.woke)).toBe(true);
      await settle();
      expect([await h.running(), h.started(c)]).toEqual([[], []]);
      h.db.run(`UPDATE task_step SET state = 'running' WHERE id = ${old.id}`);
      expect(await waitFor(async () => (await h.running())[0] === c, STEP / 2)).toBe(true);
      expect(await h.entries()).toHaveLength(10);
    },
    SLOW,
  );
});
