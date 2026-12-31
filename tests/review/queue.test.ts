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
  return {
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
      // The run of the PR refuses, as before.
      const same = await h.json<Start>(`/api/prs/${a}/review`, { volume: "thorough" });
      expect([same.status, same.body.full]).toEqual([409, undefined]);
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
      expect((await h.left())[0]?.why).toMatch(/^Run \d+ reviewed this source head\. No new commits\.$/);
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
      const TEXT = "50 reviews wait already. Start this one later.";
      expect(await h.start(x)).toEqual({ status: 409, body: { error: TEXT } } as never);
      expect((await h.start(rest[7] as number)).body.waiting).toMatchObject({ place: 8, of: 50 });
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
      expect(await h.waiting()).toEqual([...list.slice(0, -1), gone, explain]);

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
