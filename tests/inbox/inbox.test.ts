// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hc } from "hono/client";
import { type AppType, createApp } from "../../src/server/app";
import { dbPath, writeConfig } from "../../src/server/config";
import { cleanupEvents } from "../../src/server/inbox/queries";
import { createLive, type LiveEvent } from "../../src/server/live";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { openDb } from "../../src/server/storage/db";
import type { SyncEngine } from "../../src/server/sync/engine";
import type { ClaimedEvent, FollowState, PrDetail, PrRow } from "../../src/shared/dto";
import { archived, VIEWS } from "../../src/shared/views";
import { FAKE_TOKEN, FAKE_USER, type FakeBitbucket, fixture, key, startFakeBitbucket } from "../support/fake-bitbucket";
import { DASHBOARD_PATH, PR_PATH } from "../support/scenarios";

process.env.REVIEW_LOOP_SECRETS = "memory";
const root = mkdtempSync(join(tmpdir(), "rl-inbox-"));
process.env.REVIEW_LOOP_DATA_DIR = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION };
const ME = FAKE_USER;
const DAY = 86_400_000;

let fake: FakeBitbucket;
beforeEach(() => {
  fake = startFakeBitbucket({ routes: { [key("GET", PR_PATH)]: fixture("pull-request.json") } });
});
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
  fake.stop();
});

let n = 0;
async function setup(me = ME) {
  const dir = join(root, `case-${n++}`);
  writeConfig(dir, { baseUrl: fake.url, userSlug: me, notifications: true });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const sent: [LiveEvent, unknown][] = [];
  const live = { ...createLive(), broadcast: (e: LiveEvent, d: unknown) => void sent.push([e, d]) };
  const syncs = { count: 0 };
  const sync = {
    start() {},
    stop() {},
    async syncNow() {
      syncs.count++;
    },
    status: () => ({ running: false, state: "ok", lastCompleteAt: 5, nextAt: null, error: null }),
    onTaskPrs() {},
  } satisfies SyncEngine;
  const app = createApp({ port: PORT, token: SESSION, live, settings, sync });
  const db = settings.db() as Database;
  cleanup.push(() => db.close());

  const call = (path: string, init: { method?: string; body?: unknown } = {}) =>
    app.request(`${ORIGIN}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { ...HEADERS, "content-type": "application/json" },
      body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
    });
  const json = async <T>(path: string, init?: { method?: string; body?: unknown }) => {
    const res = await call(path, init);
    return { status: res.status, body: (await res.json()) as T };
  };

  let nextPr = 1;
  const pr = (o: Record<string, string | number | null> = {}) =>
    (
      db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, my_status, last_reviewed_commit, state,
            source_head, updated_date, on_dashboard, followed, archived_at)
          VALUES ($project, $repo, $pr_id, $title, $author_slug, $author_name, $my_role, $my_status, $last_reviewed_commit, $state,
            $source_head, $updated_date, $on_dashboard, $followed, $archived_at) RETURNING id`,
        )
        .get({
          project: "PROJ1",
          repo: "repo",
          pr_id: nextPr++,
          title: "A change",
          author_slug: "other",
          author_name: "Other Person",
          my_role: "REVIEWER",
          my_status: "UNAPPROVED",
          last_reviewed_commit: null,
          state: "OPEN",
          source_head: "head1",
          updated_date: 1000,
          on_dashboard: 1,
          followed: 1,
          archived_at: null,
          ...o,
        }) as { id: number }
    ).id;
  const comment = (prId: number, id: number, o: Record<string, string | number | null> = {}) =>
    db
      .query(
        `INSERT INTO comment (pr, comment_id, version, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at, ack_version,
          tombstoned_at)
        VALUES ($pr, $id, $version, $root_id, $author_slug, $author_name, $text, $thread_resolved, $created_at, $updated_at, $ack_version,
          $tombstoned_at)`,
      )
      .run({
        pr: prId,
        id,
        version: 0,
        root_id: id,
        author_slug: "other",
        author_name: null,
        text: `Comment ${id}`,
        thread_resolved: 0,
        created_at: 2000,
        updated_at: 2000,
        ack_version: null,
        tombstoned_at: null,
        ...o,
      });
  const ack = (prId: number, id: number) =>
    (
      db.query("SELECT ack_version FROM comment WHERE pr = $pr AND comment_id = $id").get({ pr: prId, id }) as {
        ack_version: number | null;
      }
    ).ack_version;
  const rows = async () => (await json<PrRow[]>("/api/prs")).body;
  const row = async (id: number) => (await rows()).find((r) => r.id === id);

  return { dir, settings, app, db, sent, syncs, call, json, pr, comment, ack, rows, row };
}

describe("branch links", () => {
  test("a row gives the stored branch pages and author page, and null before a sync stores them", async () => {
    const h = await setup();
    const p = h.pr();
    expect(await h.row(p)).toMatchObject({ sourceBranchUrl: null, targetBranchUrl: null, authorUrl: null });
    h.db
      .query("INSERT INTO pr_branch_link (pr, source_url, target_url, author_url) VALUES ($pr, $s, NULL, $a)")
      .run({ pr: p, s: "https://h.test/users/a/repos/r/browse?at=refs%2Fheads%2Fx", a: "https://h.test/users/a" });
    expect(await h.row(p)).toMatchObject({
      sourceBranchUrl: "https://h.test/users/a/repos/r/browse?at=refs%2Fheads%2Fx",
      targetBranchUrl: null,
      authorUrl: "https://h.test/users/a",
    });
  });
});

describe("POST /api/read (A2)", () => {
  test("an ack for version 0 leaves a version-1 comment unread", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 10, { version: 1 });
    expect((await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 0 }] } })).status).toBe(200);
    expect(h.ack(p, 10)).toBe(0);
    expect((await h.row(p))?.unread).toBe(1);
  });

  test("a comment absent from the payload stays unread", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 10);
    h.comment(p, 11);
    await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 0 }] } });
    expect(h.ack(p, 10)).toBe(0);
    expect(h.ack(p, 11)).toBeNull();
    expect((await h.row(p))?.unread).toBe(1);
  });

  test("an older ack after a newer one changes nothing", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 10, { version: 2 });
    await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 2 }] } });
    await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 1 }] } });
    expect(h.ack(p, 10)).toBe(2);
    expect((await h.row(p))?.unread).toBe(0);
  });

  test("an ack above the stored version stops at the stored version", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 10, { version: 1 });
    await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 9 }] } });
    expect(h.ack(p, 10)).toBe(1);
    h.db.query("UPDATE comment SET version = 2 WHERE pr = $pr AND comment_id = 10").run({ pr: p });
    expect((await h.row(p))?.unread).toBe(1);
  });

  test("a read broadcasts changed", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 10);
    await h.call("/api/read", { body: { pr: p, items: [{ id: 10, version: 0 }] } });
    expect(h.sent).toEqual([["changed", { prs: [p] }]]);
  });

  test("a bad payload gives 400", async () => {
    const h = await setup();
    for (const body of ["{", { pr: "1", items: [] }, { pr: 1, items: [{ id: 1, version: -1 }] }, { pr: 1 }]) {
      expect((await h.call("/api/read", { body })).status).toBe(400);
    }
    expect(h.sent).toEqual([]);
  });

  test("a read without the session token gives 403", async () => {
    const h = await setup();
    const res = await h.app.request(`${ORIGIN}/api/read`, {
      method: "POST",
      headers: { host: HEADERS.host, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ pr: 1, items: [] }),
    });
    expect(res.status).toBe(403);
  });
});

describe("reviewers", () => {
  test("rows give the stored reviewers, and an empty list before the first write", async () => {
    const h = await setup();
    const fresh = h.pr();
    const synced = h.pr();
    const kenji = { slug: "kito", name: "Kenji Ito", status: "APPROVED" };
    const list = [kenji];
    h.db.query("UPDATE pull_request SET reviewers_json = $j WHERE id = $id").run({ j: JSON.stringify(list), id: synced });
    expect((await h.row(fresh))?.reviewers).toEqual([]);
    expect((await h.row(synced))?.reviewers).toEqual([{ ...kenji, login: null }]);
    const withLogin = [{ ...kenji, login: "KIto" }];
    h.db.query("UPDATE pull_request SET reviewers_json = $j WHERE id = $id").run({ j: JSON.stringify(withLogin), id: synced });
    expect((await h.row(synced))?.reviewers).toEqual(withLogin);
  });
});

describe("POST /api/notifications/claim (A14)", () => {
  test("two concurrent claims return each event once", async () => {
    const h = await setup();
    const p = h.pr();
    for (const ref of ["1", "2", "3"]) {
      h.db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES ($pr, 'comment_new', $ref, 1)").run({ pr: p, ref });
    }
    const [a, b] = await Promise.all([
      h.json<ClaimedEvent[]>("/api/notifications/claim", { method: "POST" }),
      h.json<ClaimedEvent[]>("/api/notifications/claim", { method: "POST" }),
    ]);
    const all = [...(a?.body ?? []), ...(b?.body ?? [])];
    expect(all.map((e) => e.ref).sort()).toEqual(["1", "2", "3"]);
    expect(all[0]).toMatchObject({ pr: p, kind: "comment_new", project: "PROJ1", repo: "repo", title: "A change", digest: false });
    expect((await h.json<ClaimedEvent[]>("/api/notifications/claim", { method: "POST" })).body).toEqual([]);
  });

  test("events of archived or unfollowed PRs are claimed but not returned", async () => {
    const h = await setup();
    const shown = h.pr();
    const unfollowed = h.pr({ followed: 0 });
    const archived = h.pr({ archived_at: 5 });
    const ins = h.db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES ($pr, 'comment_new', $ref, 1)");
    for (const pr of [shown, unfollowed, archived]) ins.run({ pr, ref: String(pr) });
    const res = await h.json<ClaimedEvent[]>("/api/notifications/claim", { method: "POST" });
    expect(res.body.map((e) => e.pr)).toEqual([shown]);
    expect(h.db.query("SELECT COUNT(*) AS n FROM event WHERE claimed_at IS NULL").get()).toEqual({ n: 0 });
  });

  test("a run event carries its run, also for an unfollowed PR; a removed run gives run null", async () => {
    const h = await setup();
    const p = h.pr({ followed: 0 });
    const run = (kind: string, status: string, since: string | null, error: string | null) =>
      (
        h.db
          .query(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, since_head, error_text)
            VALUES ($p, $kind, 'general', '', $key, 'a', 'b', $status, 1, $since, $error) RETURNING id`)
          .get({ p, kind, status, since, error, key: `k${kind}${status}` }) as { id: number }
      ).id;
    const done = run("review", "completed", "s", null);
    const finding = (o: object) =>
      h.db
        .query("INSERT INTO review_item (run, kind, payload_json, body, status) VALUES ($run, 'finding', $payload, 'x', 'new')")
        .run({ run: done, payload: JSON.stringify(o) });
    finding({});
    finding({});
    finding({ discardedBy: "verify" });
    const failed = run("explain", "failed", null, "Claude stopped.");
    const ins = h.db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES ($pr, $kind, $ref, 1)");
    ins.run({ pr: p, kind: "run_finished", ref: String(done) });
    ins.run({ pr: p, kind: "run_failed", ref: String(failed) });
    ins.run({ pr: p, kind: "run_failed", ref: "999" });
    const res = await h.json<ClaimedEvent[]>("/api/notifications/claim", { method: "POST" });
    expect(res.body.map((e) => e.run)).toEqual([
      { kind: "review", rereview: true, status: "completed", findings: 2, error: null },
      { kind: "explain", rereview: false, status: "failed", findings: 0, error: "Claude stopped." },
      null,
    ]);
  });

  test("claimed events older than 30 days are deleted when the inbox first opens the database", async () => {
    const h = await setup();
    const p = h.pr();
    const ins = h.db.query("INSERT INTO event (pr, kind, ref, created_at, claimed_at) VALUES ($pr, 'comment_new', $ref, 1, $claimed)");
    ins.run({ pr: p, ref: "old", claimed: Date.now() - 31 * DAY });
    ins.run({ pr: p, ref: "recent", claimed: Date.now() - DAY });
    ins.run({ pr: p, ref: "open", claimed: null });
    await h.rows();
    const refs = (h.db.query("SELECT ref FROM event ORDER BY ref").all() as { ref: string }[]).map((r) => r.ref);
    expect(refs).toEqual(["open", "recent"]);
  });
});

describe("follow, unfollow, archive", () => {
  test("follow, unfollow, and archive twice give the same state", async () => {
    const h = await setup();
    const p = h.pr({ followed: 0 });
    const state = async (path: string, body: unknown) => {
      const first = await h.json<FollowState>(`/api/prs/${p}/${path}`, { body });
      const second = await h.json<FollowState>(`/api/prs/${p}/${path}`, { body });
      expect(first.status).toBe(200);
      expect(second.body).toEqual(first.body);
      return first.body;
    };
    expect(await state("follow", { followed: true })).toEqual({ id: p, followed: true, archivedAt: null });
    expect(await state("follow", { followed: false })).toEqual({ id: p, followed: false, archivedAt: null });
    const archived = await state("archive", { archived: true });
    expect(archived.archivedAt).toBeNumber();
    expect(await h.row(p)).toBeUndefined();
    expect(await state("archive", { archived: false })).toEqual({ id: p, followed: false, archivedAt: null });
    expect(h.sent.every(([e, d]) => e === "changed" && JSON.stringify(d) === JSON.stringify({ prs: [p] }))).toBe(true);
    expect(h.sent.length).toBe(8);
  });

  test("follow clears archived_at and starts a sync", async () => {
    const h = await setup();
    const p = h.pr({ followed: 0, archived_at: 5 });
    expect((await h.json<FollowState>(`/api/prs/${p}/follow`, { body: { followed: true } })).body).toEqual({
      id: p,
      followed: true,
      archivedAt: null,
    });
    expect(h.syncs.count).toBe(1);
  });

  test("an unknown PR gives 404 and a bad payload gives 400", async () => {
    const h = await setup();
    expect((await h.call("/api/prs/999/follow", { body: { followed: true } })).status).toBe(404);
    expect((await h.call("/api/prs/999/archive", { body: { archived: true } })).status).toBe(404);
    expect((await h.call("/api/prs/abc/follow", { body: { followed: true } })).status).toBe(400);
    expect((await h.call("/api/prs/1/follow", { body: { followed: "yes" } })).status).toBe(400);
    expect((await h.call("/api/prs/1/archive", { body: {} })).status).toBe(400);
  });
});

describe("POST /api/follow (by URL)", () => {
  test("a foreign origin gives 400 and sends no request", async () => {
    const h = await setup();
    const res = await h.call("/api/follow", { body: { url: "https://other.example/projects/P/repos/r/pull-requests/1" } });
    expect(res.status).toBe(400);
    expect(fake.requests).toEqual([]);
    expect(h.syncs.count).toBe(0);
  });

  test("a bad payload gives 400", async () => {
    const h = await setup();
    expect((await h.call("/api/follow", { body: { url: "" } })).status).toBe(400);
    expect((await h.call("/api/follow", { body: { url: `${fake.url}/not/a/pr` } })).status).toBe(400);
    expect(fake.requests).toEqual([]);
  });

  test("a valid URL inserts the PR with the key from the response and starts a sync", async () => {
    const h = await setup();
    const res = await h.json<FollowState>("/api/follow", {
      body: { url: `${fake.url}/users/jdoe/repos/sample-repo-1/pull-requests/2/overview` },
    });
    expect(res.status).toBe(200);
    expect(fake.requests).toEqual([`GET ${PR_PATH}`]);
    expect(h.syncs.count).toBe(1);
    const stored = h.db.query("SELECT project, repo, pr_id, followed, archived_at, initialized_at FROM pull_request WHERE id = $id").get({
      id: res.body.id,
    });
    expect(stored).toEqual({ project: "~JDOE", repo: "sample-repo-1", pr_id: 2, followed: 1, archived_at: null, initialized_at: null });
    expect(h.sent).toEqual([["changed", { prs: [res.body.id] }]]);
  });

  test("an existing archived row is followed again", async () => {
    const h = await setup();
    const p = h.pr({ project: "~JDOE", repo: "sample-repo-1", pr_id: 2, followed: 0, archived_at: 5 });
    const res = await h.json<FollowState>("/api/follow", { body: { url: `${fake.url}/users/jdoe/repos/sample-repo-1/pull-requests/2` } });
    expect(res.body).toEqual({ id: p, followed: true, archivedAt: null });
  });

  test("a settings change to another origin during the PR request gives 409 and writes no row", async () => {
    const h = await setup();
    fake.routes[key("GET", PR_PATH)] = { ...fixture<object>("pull-request.json"), delayMs: 300 };
    const other = startFakeBitbucket({ routes: { [key("GET", DASHBOARD_PATH)]: fixture("dashboard-pull-requests-page.json") } });
    cleanup.push(() => other.stop());
    const follow = h.call("/api/follow", { body: { url: `${fake.url}/users/jdoe/repos/sample-repo-1/pull-requests/2` } });
    for (const end = Date.now() + 2000; fake.inFlight !== 1; await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
    expect((await h.call("/api/settings", { method: "PUT", body: { baseUrl: other.url, token: FAKE_TOKEN } })).status).toBe(200);
    expect((await follow).status).toBe(409);
    const next = h.settings.db() as Database;
    cleanup.push(() => next.close());
    const old = openDb(dbPath(h.dir, fake.url));
    cleanup.push(() => old.close());
    for (const db of [old, next]) expect(db.query("SELECT COUNT(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
    expect(h.syncs.count).toBe(0);
  });

  test("a PR that Bitbucket does not know gives 404", async () => {
    const h = await setup();
    expect((await h.call("/api/follow", { body: { url: `${fake.url}/projects/P/repos/r/pull-requests/7` } })).status).toBe(404);
    expect(h.syncs.count).toBe(0);
  });
});

describe("GET /api/prs and /api/prs/:id", () => {
  test("rows carry groups, unread counts, and follow state", async () => {
    const h = await setup();
    const requested = h.pr();
    const newCommits = h.pr({ last_reviewed_commit: "head0", my_status: "NEEDS_WORK" });
    const approved = h.pr({ my_status: "APPROVED", last_reviewed_commit: "head1" });
    const mine = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    const unfollowed = h.pr({ followed: 0 });
    const offDashboard = h.pr({ on_dashboard: 0, followed: 0 });
    const archived = h.pr({ archived_at: 5 });
    // A thread that holds my comment, with an unread reply by another user.
    h.comment(mine, 1, { author_slug: ME, ack_version: 0 });
    h.comment(mine, 2, { root_id: 1, updated_at: 9000 });
    // An unread comment in a thread without my comment.
    h.comment(approved, 3);
    // Deleted (D8): never unread.
    h.comment(approved, 4, { tombstoned_at: 1 });
    h.comment(unfollowed, 5);

    const list = await h.rows();
    expect(list.map((r) => r.id).sort()).toEqual([requested, newCommits, approved, mine, unfollowed].sort());
    expect(list.find((r) => r.id === offDashboard || r.id === archived)).toBeUndefined();
    const by = (id: number) => list.find((r) => r.id === id) as PrRow;
    expect(by(approved)).toMatchObject({ unread: 1 });
    expect(by(mine)).toMatchObject({ yourTurn: 1, unread: 1, lastActivity: 9000, role: "AUTHOR" });
    expect(by(unfollowed)).toMatchObject({ followed: false, unread: 0 });
    // v3 order: reason order first (your, review, commits, comments), then unread, then the newest activity. M1 put unread first.
    expect(list.map((r) => [r.id, r.group])).toEqual([
      [mine, "your"],
      [unfollowed, "review"],
      [requested, "review"],
      [newCommits, "commits"],
      [approved, "comments"],
    ]);
  });

  test("a merged PR with unread replies stays listed and unread (A15)", async () => {
    const h = await setup();
    const p = h.pr({ state: "MERGED", on_dashboard: 0 });
    h.comment(p, 1, { author_slug: ME, ack_version: 0 });
    h.comment(p, 2, { root_id: 1 });
    h.comment(p, 3, { root_id: 1 });
    expect(await h.row(p)).toMatchObject({ state: "MERGED", unread: 2, group: "your", followed: true });
  });

  test("a closed PR with a your-turn or unread reason keeps it (D1), else it is closed", async () => {
    const h = await setup();
    const yours = h.pr({ state: "MERGED", on_dashboard: 0 });
    h.comment(yours, 1, { author_slug: ME, created_at: 10, ack_version: 0 });
    h.comment(yours, 2, { root_id: 1, created_at: 20, ack_version: 0 });
    const unread = h.pr({ state: "DECLINED" });
    h.comment(unread, 3);
    const quiet = h.pr({ state: "MERGED" });
    h.comment(quiet, 4, { ack_version: 0 });
    const list = await h.rows();
    expect(list.map((r) => [r.id, r.group])).toEqual([
      [yours, "your"],
      [unread, "comments"],
      [quiet, "closed"],
    ]);
  });

  test("groups follow the reason order, and waitSince names the longest wait", async () => {
    const h = await setup();
    const review = h.pr();
    const waiting = h.pr({ my_status: "NEEDS_WORK", last_reviewed_commit: "head1" });
    h.comment(waiting, 1, { created_at: 10, ack_version: 0 });
    h.comment(waiting, 2, { root_id: 1, author_slug: ME, created_at: 30, ack_version: 0 });
    h.comment(waiting, 3, { author_slug: ME, created_at: 20, ack_version: 0 });
    const quiet = h.pr({ my_status: "APPROVED", last_reviewed_commit: "head1" });
    h.comment(quiet, 4, { ack_version: 0 });
    const list = await h.rows();
    expect(list.map((r) => [r.id, r.group, r.waitSince])).toEqual([
      [review, "review", null],
      [waiting, "waiting", 20],
      [quiet, "quiet", null],
    ]);
    expect(list.every((r) => r.yourTurn === 0 && r.cause === null && r.seenAt === null && r.tasks.length === 0)).toBe(true);
  });

  test("my open PR without a wait thread waits, a quiet review PR stays quiet, and my merged PR is closed", async () => {
    const h = await setup();
    const mine = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    const resolved = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    h.comment(resolved, 1, { ack_version: 0, thread_resolved: 1 });
    const review = h.pr({ my_status: "APPROVED", last_reviewed_commit: "head1" });
    const merged = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME, state: "MERGED" });
    const list = await h.rows();
    const group = (id: number) => list.find((r) => r.id === id)?.group;
    expect([group(mine), group(resolved), group(review), group(merged)]).toEqual(["waiting", "waiting", "quiet", "closed"]);
    expect(list.find((r) => r.id === mine)).toMatchObject({ waitSince: null, yourTurn: 0, unread: 0 });
  });

  test("the cause is the newest unread your-turn thread and opens at its first unread message", async () => {
    const h = await setup();
    const p = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    // Your turn, read, newest.
    h.comment(p, 1, { created_at: 100, ack_version: 0 });
    // Your turn, unread from message 3.
    h.comment(p, 2, { created_at: 10, ack_version: 0 });
    h.comment(p, 3, { root_id: 2, created_at: 20, author_name: "Kenji Sato", text: "First  `new`\n reply" });
    h.comment(p, 4, { root_id: 2, created_at: 30, author_name: "Mira Patel", text: `Second ${"x".repeat(200)}` });
    // Unread, but resolved.
    h.comment(p, 5, { created_at: 200, thread_resolved: 1 });
    const r = (await h.row(p)) as PrRow;
    expect(r).toMatchObject({ group: "your", yourTurn: 2, unread: 3 });
    expect(r.cause).toMatchObject({ thread: 2, msg: 3, author: "Mira Patel" });
    expect(r.cause?.snippet).toHaveLength(110);
    expect(r.cause?.snippet.startsWith("Second xxx")).toBe(true);
    expect(r.cause?.snippet.endsWith("…")).toBe(true);
  });

  test("without unread your-turn threads, the cause is the newest your-turn thread, then the newest unread thread", async () => {
    const h = await setup();
    const read = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    h.comment(read, 1, { created_at: 10, ack_version: 0, text: "Old" });
    h.comment(read, 2, { created_at: 20, ack_version: 0, text: "Why  `x`?\n\nSee   here." });
    const other = h.pr({ my_status: "APPROVED", last_reviewed_commit: "head1" });
    h.comment(other, 3, { created_at: 10 });
    h.comment(other, 4, { created_at: 20 });
    h.comment(other, 5, { root_id: 3, created_at: 30, tombstoned_at: 1 });
    expect((await h.row(read))?.cause).toEqual({ thread: 2, msg: 2, author: "other", snippet: "Why x? See here." });
    expect((await h.row(other))?.cause).toEqual({ thread: 4, msg: 4, author: "other", snippet: "Comment 4" });
    // The list row shows plain text, not the Markdown marks.
    const md = h.pr({ my_role: "AUTHOR", my_status: null, author_slug: ME });
    h.comment(md, 6, { created_at: 10, ack_version: 0, text: "> quoted\n\n**Blocker:** see [the docs](https://example.test/x)." });
    expect((await h.row(md))?.cause?.snippet).toBe("quoted Blocker: see the docs.");
  });

  test("a read your-turn PR stays in Needs you", async () => {
    const h = await setup();
    const p = h.pr({ my_status: "APPROVED", last_reviewed_commit: "head1" });
    h.comment(p, 1, { author_slug: ME, created_at: 10, ack_version: 0 });
    h.comment(p, 2, { root_id: 1, created_at: 20, ack_version: 0 });
    const r = (await h.row(p)) as PrRow;
    expect(r).toMatchObject({ unread: 0, yourTurn: 1, group: "your" });
    expect(VIEWS.needs(r)).toBe(true);
    // A deleted reply hands the turn back to the other side.
    h.db.query("UPDATE comment SET tombstoned_at = 1 WHERE comment_id = 2").run();
    const after = (await h.row(p)) as PrRow;
    expect(after).toMatchObject({ yourTurn: 0, group: "waiting", waitSince: 10 });
    expect(VIEWS.needs(after)).toBe(false);
  });

  test("the detail gives comments with unread flags, deleted comments without text, and the checkpoint", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 1, { ack_version: 0 });
    h.comment(p, 2, { version: 1, ack_version: 0 });
    h.comment(p, 3, { tombstoned_at: 1 });
    h.db.query("UPDATE comment SET author_login = 'Other' WHERE comment_id = 1").run();
    h.db
      .query(
        "INSERT INTO sync_checkpoint (scope, last_complete_at, incomplete_reason, last_error, updated_at) VALUES ($s, 7, 'gap', 'x', 8)",
      )
      .run({ s: `pr:${p}` });
    const { status, body } = await h.json<PrDetail>(`/api/prs/${p}`);
    expect(status).toBe(200);
    expect(body.pr.checkpoint).toEqual({ lastCompleteAt: 7, reason: "gap", error: "x" });
    expect(body.comments.map((c) => [c.id, c.unread, c.deleted, c.text])).toEqual([
      [1, false, false, "Comment 1"],
      [2, true, false, "Comment 2"],
      [3, false, true, null],
    ]);
    expect(body.comments.map((c) => c.authorLogin)).toEqual(["Other", null, null]);
    expect((await h.call("/api/prs/999")).status).toBe(404);
  });

  test("GET /api/status gives the sync state and the dashboard checkpoint", async () => {
    const h = await setup();
    h.db
      .query(
        "INSERT INTO sync_checkpoint (scope, last_complete_at, incomplete_reason, last_error, updated_at) VALUES ('dashboard', 3, 'server', 'HTTP 503', 4)",
      )
      .run();
    expect((await h.json("/api/status")).body).toEqual({
      sync: { running: false, state: "ok", lastCompleteAt: 5, nextAt: null, error: null },
      dashboard: { lastCompleteAt: 3, reason: "server", error: "HTTP 503" },
    });
  });

  test("the endpoints are typed through AppType", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 1);
    const client = hc<AppType>(ORIGIN, {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => h.app.request(input, init),
      headers: HEADERS,
    });
    const list = await (await client.api.prs.$get()).json();
    const unread: number = list[0]?.unread ?? -1;
    expect(unread).toBe(1);
    const read = await client.api.read.$post({ json: { pr: p, items: [{ id: 1, version: 0 }] } });
    expect(read.status).toBe(200);
    const detail = await client.api.prs[":id"].$get({ param: { id: String(p) } });
    if (detail.status !== 200) throw new Error(`status ${detail.status}`);
    const body = await detail.json();
    const flag: boolean | undefined = body.comments[0]?.unread;
    expect(flag).toBe(false);
    const archive = await (await client.api.archive.$get()).json();
    const at: number | null | undefined = archive[0]?.archivedAt;
    expect(at).toBeUndefined();
  });
});

describe("GET /api/archive", () => {
  test("it lists every PR that GET /api/prs leaves out, newest archive first", async () => {
    const h = await setup();
    const listed = h.pr();
    const unfollowed = h.pr({ followed: 0 });
    const followedAway = h.pr({ on_dashboard: 0 });
    const old = h.pr({ archived_at: 10 });
    const recent = h.pr({ archived_at: 50, followed: 0 });
    const away = h.pr({ followed: 0, on_dashboard: 0, updated_date: 30 });
    h.comment(old, 1);
    const { status, body } = await h.json<PrRow[]>("/api/archive");
    expect(status).toBe(200);
    // old has newer activity (2000), but its archive time sorts it.
    expect(body.map((r) => [r.id, r.archivedAt, r.followed])).toEqual([
      [recent, 50, false],
      [away, null, false],
      [old, 10, true],
    ]);
    expect(body.every((r) => archived(r))).toBe(true);
    const rows = await h.rows();
    expect(rows.map((r) => r.id).sort()).toEqual([listed, unfollowed, followedAway].sort());
    expect(rows.every((r) => r.archivedAt === null && !archived(r))).toBe(true);
  });

  test("the detail opens an archived PR and an unfollowed PR off the dashboard", async () => {
    const h = await setup();
    const p = h.pr({ archived_at: 5 });
    h.comment(p, 1);
    const { status, body } = await h.json<PrDetail>(`/api/prs/${p}`);
    expect(status).toBe(200);
    expect(body.pr).toMatchObject({ id: p, archivedAt: 5, followed: true });
    expect(body.comments.map((c) => c.id)).toEqual([1]);
    const away = h.pr({ followed: 0, on_dashboard: 0 });
    expect((await h.json<PrDetail>(`/api/prs/${away}`)).body.pr).toMatchObject({ followed: false, onDashboard: false, archivedAt: null });
  });

  test("restore through follow moves the PR back to GET /api/prs, keeps its comments, and starts a sync", async () => {
    const h = await setup();
    const p = h.pr({ archived_at: 5, followed: 0 });
    h.comment(p, 1, { ack_version: 0 });
    expect((await h.json<PrRow[]>("/api/archive")).body.map((r) => r.id)).toEqual([p]);
    expect((await h.json<FollowState>(`/api/prs/${p}/follow`, { body: { followed: true } })).status).toBe(200);
    expect((await h.json<PrRow[]>("/api/archive")).body).toEqual([]);
    expect(await h.row(p)).toMatchObject({ followed: true, archivedAt: null });
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.comments.map((c) => c.id)).toEqual([1]);
    expect(h.syncs.count).toBe(1);
  });
});

describe("POST /api/prs/:id/seen", () => {
  test("seen sets seenAt on the row and the detail, and broadcasts changed", async () => {
    const h = await setup();
    const p = h.pr();
    expect((await h.row(p))?.seenAt).toBeNull();
    const res = await h.json<{ id: number; seenAt: number }>(`/api/prs/${p}/seen`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(p);
    expect(typeof res.body.seenAt).toBe("number");
    expect((await h.row(p))?.seenAt).toBe(res.body.seenAt);
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.pr.seenAt).toBe(res.body.seenAt);
    expect(h.sent).toEqual([["changed", { prs: [p] }]]);
  });

  test("an unknown PR gives 404, a bad ID gives 400, and no session gives 403", async () => {
    const h = await setup();
    const p = h.pr();
    expect((await h.call("/api/prs/999/seen", { method: "POST" })).status).toBe(404);
    expect((await h.call("/api/prs/abc/seen", { method: "POST" })).status).toBe(400);
    const res = await h.app.request(`${ORIGIN}/api/prs/${p}/seen`, { method: "POST", headers: { host: HEADERS.host, origin: ORIGIN } });
    expect(res.status).toBe(403);
    expect((await h.row(p))?.seenAt).toBeNull();
    expect(h.sent).toEqual([]);
  });
});

describe("POST /api/prs/:id/unread", () => {
  test("the newest live message is unread again, the seen time goes back to never, and the row counts it", async () => {
    const h = await setup();
    const p = h.pr();
    h.comment(p, 1, { ack_version: 0, updated_at: 1000 });
    h.comment(p, 2, { ack_version: 0, updated_at: 3000 });
    h.comment(p, 3, { ack_version: 0, updated_at: 4000, tombstoned_at: 4500 });
    // Your own newest message never counts as unread.
    h.comment(p, 4, { ack_version: 0, updated_at: 5000, author_slug: ME.toUpperCase() });
    await h.json(`/api/prs/${p}/seen`, { method: "POST" });
    expect((await h.row(p))?.unread).toBe(0);
    h.sent.length = 0;
    const res = await h.json<{ id: number; seenAt: null }>(`/api/prs/${p}/unread`, { method: "POST" });
    expect(res).toEqual({ status: 200, body: { id: p, seenAt: null } } as never);
    expect(await h.row(p)).toMatchObject({ unread: 1, seenAt: null });
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.comments.filter((c) => c.unread).map((c) => c.id)).toEqual([2]);
    expect(h.sent).toEqual([["changed", { prs: [p] }]]);
  });

  test("a PR with no message or not followed gives 409 and changes nothing. An unknown PR gives 404", async () => {
    const h = await setup();
    const empty = h.pr();
    await h.json(`/api/prs/${empty}/seen`, { method: "POST" });
    const seenAt = (await h.row(empty))?.seenAt;
    expect((await h.call(`/api/prs/${empty}/unread`, { method: "POST" })).status).toBe(409);
    expect((await h.row(empty))?.seenAt).toBe(seenAt as number);
    const off = h.pr({ followed: 0, on_dashboard: 1 });
    h.comment(off, 1, { ack_version: 0 });
    expect((await h.call(`/api/prs/${off}/unread`, { method: "POST" })).status).toBe(409);
    const mine = h.pr();
    h.comment(mine, 1, { ack_version: 0, author_slug: ME });
    expect((await h.call(`/api/prs/${mine}/unread`, { method: "POST" })).status).toBe(409);
    expect((await h.call("/api/prs/999/unread", { method: "POST" })).status).toBe(404);
  });
});

describe("GET /api/meta", () => {
  test("meta gives the forge name and no setting value", async () => {
    const h = await setup();
    const res = await h.call("/api/meta");
    expect(res.status).toBe(200);
    const text = await res.text();
    // tests/review/jobs.test.ts checks the review fields.
    expect(JSON.parse(text)).toMatchObject({
      forge: { name: "Bitbucket" },
      runner: { check: null },
      context: [{ id: "jira", name: "Jira", configured: false }],
    });
    expect(text).not.toContain(FAKE_TOKEN);
    expect(text).not.toContain(fake.url);
    expect(text).not.toContain(SESSION);
  });
});

describe("PrRow.staleDrafts (thread-outcome.md section 11)", () => {
  test("the count holds the current open draft per thread that would post and is out of date or resolved since", async () => {
    const h = await setup();
    const p = h.pr();
    const { id: run } = h.db
      .query(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES ($p, 'reply', 'general', '', 'k', 'a', 'b', 'completed', 1) RETURNING id`)
      .get({ p }) as { id: number };
    h.db
      .query(`INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
        VALUES (5, $p, $run, 'f', '[]', 'clone', 'a', 'undone', 'm', 1, 1)`)
      .run({ p, run });
    const draft = (thread: number, replyTo: number, o: { body?: string; status?: string; payload?: object } = {}) =>
      h.db
        .query(
          "INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $payload, $body, $status, $thread)",
        )
        .run({
          run,
          thread,
          body: o.body ?? "Thanks.",
          status: o.status ?? "accepted",
          payload: JSON.stringify({ thread, replyTo, threadOpen: true, ...o.payload }),
        });
    // Thread N: the root N, then the reply N + 1, the newest message.
    for (const t of [10, 20, 30, 40, 50, 60, 70, 80, 90]) {
      h.comment(p, t);
      h.comment(p, t + 1, { root_id: t, created_at: 2001 });
    }
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE pr = $p AND comment_id = 80").run({ p });
    expect((await h.row(p))?.staleDrafts).toBe(0);
    draft(10, 10);
    draft(20, 21);
    draft(30, 30, { status: "discarded" });
    draft(40, 40, { status: "posted" });
    draft(50, 50, { payload: { fix: { id: 5, commit: "abc" } } });
    draft(60, 60, { body: " " });
    draft(70, 70, { body: "", payload: { resolveTick: true } });
    draft(80, 81);
    draft(90, 90);
    draft(90, 91);
    // Counted: thread 10 (out of date), 70 (a resolve tick, out of date), and 80 (resolved since).
    expect((await h.row(p))?.staleDrafts).toBe(3);
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.pr.staleDrafts).toBe(3);
  });
});

// The page counts from the DTOs of three routes (useReview.tsx open). The row counts in SQL. Both must give one number.
describe("PrRow.toCheck: the count of Check N drafts", () => {
  test("it counts the open drafts of the Drafts list, the open questions, and the open reply drafts, without the folds", async () => {
    const h = await setup();
    const p = h.pr();
    const run = (kind: string, o: { status?: string; volume?: string } = {}) =>
      (
        h.db
          .query(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json)
          VALUES ($p, $kind, 'general', '', $key, 'a', 'b', $status, 1, $summary) RETURNING id`)
          .get({
            p,
            kind,
            key: crypto.randomUUID(),
            status: o.status ?? "completed",
            summary: o.volume ? JSON.stringify({ volume: o.volume }) : null,
          }) as { id: number }
      ).id;
    const item = (run: number, kind: string, payload: object, o: { status?: string; body?: string; thread?: number } = {}) =>
      (
        h.db
          .query(`INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, $kind, $payload, $body, $status, $thread)
          RETURNING id`)
          .get({
            run,
            kind,
            payload: JSON.stringify(payload),
            body: o.body ?? "B",
            status: o.status ?? "new",
            thread: o.thread ?? null,
          }) as { id: number }
      ).id;
    const row = async () => (await h.row(p))?.toCheck;
    expect(await row()).toBe(0);

    // An older review never counts, and a failed newer one does not hide the result.
    item(run("review", { volume: "balanced" }), "finding", { severity: "blocker" });
    const review = run("review", { volume: "balanced" });
    run("review", { status: "failed" });
    const first = item(review, "finding", { severity: "major" });
    item(review, "finding", { severity: "minor" });
    item(review, "question", { text: "?" });
    // Not in the Drafts list: a fold, a refuted finding, unchanged code, a waiting new text, and handled drafts.
    item(review, "finding", { severity: "nit" });
    item(review, "finding", { severity: "major", discardedBy: "verify", verify: { verdict: "refuted" } });
    item(review, "finding", { severity: "major", preexisting: true });
    item(review, "finding", { severity: "major", revises: first });
    item(review, "finding", { severity: "major" }, { status: "accepted" });
    item(review, "question", { text: "?" }, { status: "discarded" });
    expect(await row()).toBe(3);

    // A later Ask, a talk, and a fix leave the count. The drafts that the user made from Explain and Ask join it, also as a nit.
    run("fix");
    const explain = run("explain");
    item(explain, "question", { text: "?" });
    item(explain, "finding", { severity: "nit", fromExplain: 0 });
    const ask = run("ask");
    item(ask, "finding", { severity: "nit", fromAsk: ask });
    item(ask, "finding", { severity: "major" });
    expect(await row()).toBe(6);

    const reply = run("reply");
    for (const t of [10, 20, 30, 40]) h.comment(p, t);
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE pr = $p AND comment_id = 40").run({ p });
    const draft = (thread: number, payload: object, body = "Thanks.", status = "new") =>
      item(reply, "reply", { thread, replyTo: thread, ...payload }, { thread, body, status });
    draft(10, {});
    draft(20, { resolve: true }, "");
    // "No reply needed" has no Accept. A resolved thread settles its proposal. A thread that is not on the page has no card.
    draft(30, { action: "none" }, "");
    draft(40, { origin: "resolve", recheck: { verdict: "outdated" }, resolve: true }, "");
    draft(99, {});
    expect(await row()).toBe(8);
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.pr.toCheck).toBe(8);

    h.db.query("UPDATE review_item SET status = 'accepted' WHERE status = 'new' AND id <> $first").run({ first });
    expect(await row()).toBe(1);
    h.db.query("UPDATE review_item SET status = 'discarded' WHERE id = $first").run({ first });
    expect(await row()).toBe(0);
  });
});

describe("PrRow.rereview (web/review/model.ts rereviewState)", () => {
  test("it shows when the newest review run ended with a result and the source head moved since", async () => {
    const h = await setup();
    const p = h.pr({ source_head: "c3" });
    const run = (o: { kind?: string; status?: string; head?: string; summary?: string | null; explain?: number | null } = {}) =>
      h.db
        .query(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json, explain)
          VALUES ($p, $kind, 'general', '', $key, $head, 't', $status, 1, $summary, $explain) RETURNING id`)
        .get({
          p,
          kind: o.kind ?? "review",
          key: crypto.randomUUID(),
          head: o.head ?? "c1",
          status: o.status ?? "completed",
          summary: o.summary === undefined ? "{}" : o.summary,
          explain: o.explain === undefined ? 0 : o.explain,
        }) as { id: number };
    const commit = (hash: string, ord: number) =>
      h.db
        .query("INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES ($p, $hash, $ord, 'm', 'A', 1)")
        .run({ p, hash, ord });
    const rereview = async () => (await h.row(p))?.rereview;

    expect(await rereview()).toBeNull();
    const first = run();
    // The stored commit list does not hold the head of the run yet.
    expect(await rereview()).toEqual({ commits: null });
    commit("c3", 0);
    commit("c2", 1);
    commit("c1", 2);
    expect(await rereview()).toEqual({ commits: 2 });
    // A newer run of another kind and a newer failed or cancelled review do not hide it.
    run({ kind: "ask" });
    run({ status: "failed", summary: null });
    run({ status: "cancelled", summary: null });
    expect(await rereview()).toEqual({ commits: 2 });
    // A running review hides it.
    const running = run({ status: "running", summary: null });
    expect(await rereview()).toBeNull();
    h.db.query("DELETE FROM review_run WHERE id = $id").run({ id: running.id });
    // An Explain run hides it, also one made before the explain flag was stored.
    const explain = run({ explain: 1 });
    expect(await rereview()).toBeNull();
    h.db.query("UPDATE review_run SET explain = NULL, profile = 'explain' WHERE id = $id").run({ id: explain.id });
    expect(await rereview()).toBeNull();
    h.db.query("DELETE FROM review_run WHERE id = $id").run({ id: explain.id });
    // A run without a result hides it.
    h.db.query("UPDATE review_run SET summary_json = NULL WHERE id = $id").run({ id: first.id });
    expect(await rereview()).toBeNull();
    h.db.query("UPDATE review_run SET summary_json = '{}' WHERE id = $id").run({ id: first.id });
    // A review of the current head hides it.
    run({ head: "c3" });
    expect(await rereview()).toBeNull();
    expect((await h.json<PrDetail>(`/api/prs/${p}`)).body.pr.rereview).toBeNull();
  });
});

describe("PrRow.toReview (review-queue.md D14 and D16)", () => {
  type Run = { kind?: string; status?: string; head?: string; result?: boolean; explain?: number };
  const FIRST = { kind: "review", taskReviewed: false } as const;
  const AGAIN = { kind: "rereview", taskReviewed: false } as const;
  const own = { my_role: "AUTHOR", my_status: null };
  const failed: Run = { status: "failed", result: false };
  const running: Run = { status: "running", result: false };
  const cases: [string, Record<string, string | null>, Run[], PrRow["toReview"]][] = [
    ["own PR without a run", own, [], FIRST],
    ["own merged PR", { ...own, state: "MERGED" }, [], null],
    ["own PR without a target head", { ...own, target_head: null }, [], null],
    ["own PR with a running review", own, [running], null],
    ["own PR with a failed review", own, [failed], FIRST],
    ["own PR with a cancelled review", own, [{ status: "cancelled", result: false }], FIRST],
    ["own PR with an Explain run and an Ask", own, [{ explain: 1 }, { kind: "ask" }], FIRST],
    ["own PR with a review of this head", own, [{}], null],
    ["own PR with an incomplete review of this head", own, [{ status: "incomplete" }], null],
    ["a failed run after a result at this head", own, [{}, failed], null],
    ["an Explain run after a result at this head", own, [{}, { explain: 1 }], null],
    ["a push back to a reviewed head", own, [{}, { head: "head0" }], null],
    ["own PR with new commits", own, [{ head: "head0" }], AGAIN],
    ["a failed run after a result at an older head", own, [{ head: "head0" }, failed], AGAIN],
    ["an Explain run after a result at an older head", own, [{ head: "head0" }, { explain: 1 }], AGAIN],
    ["a running review of new commits", own, [{ head: "head0" }, running], null],
    ["your first review is due", {}, [], FIRST],
    ["your first review is due, and Claude reviewed it", {}, [{}], null],
    ["you approved it", { my_status: "APPROVED", last_reviewed_commit: "head1" }, [], null],
    ["new commits after your review", { my_status: "NEEDS_WORK", last_reviewed_commit: "head0" }, [{ head: "head0" }], AGAIN],
    ["new commits after your approval", { my_status: "APPROVED", last_reviewed_commit: "head0" }, [{ head: "head0" }], AGAIN],
    ["neither author nor reviewer", { my_role: null, my_status: null }, [], null],
  ];
  const addRun = (db: Database, pr: number | null, o: Run, task: number | null = null) =>
    (
      db
        .query(`INSERT INTO review_run (pr, task, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json, explain)
          VALUES ($pr, $task, $kind, 'general', '', $key, $head, 't', $status, 1, $summary, $explain) RETURNING id`)
        .get({
          pr,
          task,
          kind: o.kind ?? "review",
          key: crypto.randomUUID(),
          head: o.head ?? "head1",
          status: o.status ?? "completed",
          summary: o.result === false ? null : "{}",
          explain: o.explain ?? 0,
        }) as { id: number }
    ).id;
  // The insert of setup() names no target head.
  const add = (h: Awaited<ReturnType<typeof setup>>, { target_head = "t", ...o }: Record<string, string | null>) => {
    const id = h.pr(o);
    h.db.query("UPDATE pull_request SET target_head = $t WHERE id = $id").run({ id, t: target_head });
    return id;
  };

  test("role, state, your status, and the newest runs decide it", async () => {
    const h = await setup();
    const ids = cases.map(([, pr, runs]) => {
      const id = add(h, pr);
      for (const r of runs) addRun(h.db, id, r);
      return id;
    });
    const rows = new Map((await h.rows()).map((r) => [r.id, r.toReview]));
    expect(cases.map(([name], i) => [name, rows.get(ids[i] as number)])).toEqual(cases.map(([name, , , want]) => [name, want]));
  });

  test("a thread that waits for you does not hide a due review", async () => {
    const h = await setup();
    const id = add(h, {});
    h.comment(id, 1, { author_slug: ME });
    h.comment(id, 2, { root_id: 1 });
    expect(await h.row(id)).toMatchObject({ group: "your", toReview: FIRST });
  });

  test("taskReviewed: only the own review of the live task at the current head", async () => {
    const h = await setup();
    const id = add(h, own);
    const { id: task } = h.db
      .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
        VALUES ('PROJ1', 'repo', 'ABC-1', 'T', 'implementing', 'main', 's/', 1, 1) RETURNING id`)
      .get() as { id: number };
    const { id: part } = h.db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, pr, created_at, updated_at)
        VALUES ($task, 1, 'part', 'P', 'feature/a', 'main', 'pr_open', $id, 1, 1) RETURNING id`)
      .get({ task, id }) as { id: number };
    const step = (item: string, run: Run) =>
      h.db
        .query(
          `INSERT INTO task_step (task, part, ord, kind, item, run, state, started_at) VALUES ($task, $part, 1, 'review', $item, $run, 'ok', 1)`,
        )
        .run({ task, part, item, run: addRun(h.db, null, run, task) });
    const reviewed = async () => (await h.row(id))?.toReview?.taskReviewed;
    step("critic", {});
    step("review", { head: "head0" });
    step("review", failed);
    expect(await reviewed()).toBe(false);
    step("review", {});
    expect(await reviewed()).toBe(true);
    // A done task has no live PR.
    h.db.query("UPDATE task SET state = 'done' WHERE id = $task").run({ task });
    expect(await reviewed()).toBe(false);
  });
});

// A run at this head, and one outbox row of it. state "none": Claude reviewed, and nothing was posted.
function postAt(db: Database, p: number, head: string, o: { kind?: string; state?: string; run?: string; at?: number } = {}) {
  const { id: run } = db
    .query(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json)
      VALUES ($p, $kind, 'general', '', $key, $head, 't', 'completed', 1, '{}') RETURNING id`)
    .get({ p, kind: o.run ?? "review", key: crypto.randomUUID(), head }) as { id: number };
  if (o.state !== "none")
    db.query(`INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
        VALUES ($p, $run, $kind, $key, 'b', '{}', '[]', $state, $at, $at)`).run({
      p,
      run,
      kind: o.kind ?? "inline",
      key: crypto.randomUUID(),
      state: o.state ?? "confirmed",
      at: o.at ?? 1,
    });
}

// BRIEF.md section 7, "Review due".
describe("a posted review without Approve or Needs work", () => {
  const added = (db: Database, p: number, at: number, claimed: number | null = null) =>
    db
      .query("INSERT INTO event (pr, kind, ref, created_at, claimed_at) VALUES ($p, 'reviewer_added', $at, $at, $claimed)")
      .run({ p, at, claimed });
  type H = Awaited<ReturnType<typeof setup>>;
  const REVIEWED = { my_status: "UNAPPROVED", last_reviewed_commit: null };
  type Case = [name: string, pr: Record<string, string | null>, prepare: (h: H, p: number) => void, group: PrRow["group"], needs: boolean];
  const cases: Case[] = [
    ["never reviewed", REVIEWED, () => {}, "review", true],
    ["posted at the head", REVIEWED, (h, p) => postAt(h.db, p, "head1"), "quiet", false],
    ["a general comment only", REVIEWED, (h, p) => postAt(h.db, p, "head1", { kind: "general" }), "quiet", false],
    ["posted, then new commits", REVIEWED, (h, p) => postAt(h.db, p, "head0"), "commits", true],
    ["a run without a post", REVIEWED, (h, p) => postAt(h.db, p, "head1", { state: "none" }), "review", true],
    ["a failed post", REVIEWED, (h, p) => postAt(h.db, p, "head1", { state: "failed" }), "review", true],
    ["a post with an unknown result", REVIEWED, (h, p) => postAt(h.db, p, "head1", { state: "unknown" }), "review", true],
    ["a reply only", REVIEWED, (h, p) => postAt(h.db, p, "head1", { kind: "reply", run: "reply" }), "review", true],
    ["a post on another PR", REVIEWED, (h) => postAt(h.db, h.pr({ archived_at: 1 }), "head1"), "review", true],
    [
      "Needs work at an older head, then a post at the head",
      { my_status: "NEEDS_WORK", last_reviewed_commit: "head0" },
      (h, p) => postAt(h.db, p, "head1"),
      "quiet",
      false,
    ],
    [
      "a post at an older head, then a verdict at a head that the commit list does not hold yet",
      { my_status: "APPROVED", last_reviewed_commit: "head1" },
      (h, p) => {
        postAt(h.db, p, "head0");
        h.db.query("INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES ($p, 'head0', 0, 'm', 'A', 1)").run({ p });
      },
      "quiet",
      false,
    ],
    [
      "asked before the post",
      REVIEWED,
      (h, p) => {
        added(h.db, p, 5);
        postAt(h.db, p, "head1", { at: 9 });
      },
      "quiet",
      false,
    ],
    [
      "asked again after the post",
      REVIEWED,
      (h, p) => {
        postAt(h.db, p, "head1", { at: 5 });
        added(h.db, p, 9);
      },
      "review",
      true,
    ],
    [
      "asked again, then approved",
      { my_status: "APPROVED", last_reviewed_commit: "head1" },
      (h, p) => {
        postAt(h.db, p, "head1", { at: 5 });
        added(h.db, p, 9);
      },
      "quiet",
      false,
    ],
    [
      "asked again, then a second post",
      REVIEWED,
      (h, p) => {
        postAt(h.db, p, "head1", { at: 5 });
        added(h.db, p, 9);
        postAt(h.db, p, "head1", { at: 12 });
      },
      "quiet",
      false,
    ],
    ["Needs work at the head", { my_status: "NEEDS_WORK", last_reviewed_commit: "head1" }, () => {}, "quiet", false],
    ["Needs work, then new commits", { my_status: "NEEDS_WORK", last_reviewed_commit: "head0" }, () => {}, "commits", true],
    [
      "comments posted with Needs work",
      { my_status: "NEEDS_WORK", last_reviewed_commit: null },
      (h, p) => postAt(h.db, p, "head1"),
      "quiet",
      false,
    ],
    ["approved, then new commits", { my_status: "APPROVED", last_reviewed_commit: "head0" }, () => {}, "commits", true],
    ["approved at the head", { my_status: "APPROVED", last_reviewed_commit: "head1" }, () => {}, "quiet", false],
    ...["APPROVED", "NEEDS_WORK"].map(
      (my_status): Case => [
        `${my_status} without a commit, and an older post`,
        { my_status, last_reviewed_commit: null },
        (h, p) => postAt(h.db, p, "head0"),
        "quiet",
        false,
      ],
    ),
    ["a status that was taken back at the head", { my_status: "UNAPPROVED", last_reviewed_commit: "head1" }, () => {}, "quiet", false],
    ["a status that a push reset", { my_status: "UNAPPROVED", last_reviewed_commit: "head0" }, () => {}, "commits", true],
    ["my own PR", { my_role: "AUTHOR", my_status: null, author_slug: ME }, (h, p) => postAt(h.db, p, "head0"), "waiting", false],
    ["not a reviewer", { my_role: null, my_status: null }, (h, p) => postAt(h.db, p, "head0"), "quiet", false],
    ["a merged PR", { ...REVIEWED, state: "MERGED" }, (h, p) => postAt(h.db, p, "head0"), "closed", false],
  ];
  test.each(cases)("%s", async (_, o, prepare, group, needs) => {
    const h = await setup();
    const p = h.pr(o);
    prepare(h, p);
    const r = (await h.row(p)) as PrRow;
    expect([r.group, VIEWS.needs(r)]).toEqual([group, needs]);
  });

  test("after your comments the row waits, a reply gives you the turn, and new commits offer a re-review", async () => {
    const h = await setup();
    const p = h.pr();
    h.db.query("UPDATE pull_request SET target_head = 't' WHERE id = $p").run({ p });
    postAt(h.db, p, "head1");
    h.comment(p, 1, { author_slug: ME, created_at: 10, ack_version: 0 });
    expect(await h.row(p)).toMatchObject({ group: "waiting", waitSince: 10, toReview: null });
    h.comment(p, 2, { root_id: 1, created_at: 20 });
    expect(await h.row(p)).toMatchObject({ group: "your" });
    h.db.query("UPDATE comment SET thread_resolved = 1, ack_version = version").run();
    h.db.query("UPDATE pull_request SET source_head = 'head2' WHERE id = $p").run({ p });
    expect(await h.row(p)).toMatchObject({ group: "commits", toReview: { kind: "rereview" } });
  });

  test("a claimed review request of an open PR stays, so the PR does not leave Needs you after 30 days", async () => {
    const h = await setup();
    const p = h.pr();
    postAt(h.db, p, "head1", { at: 5 });
    added(h.db, p, 9, 10);
    h.db.query("INSERT INTO event (pr, kind, ref, created_at, claimed_at) VALUES ($p, 'commits_pushed', 'x', 9, 10)").run({ p });
    cleanupEvents(h.db, 31 * 86_400_000);
    expect(h.db.query("SELECT kind FROM event").all()).toEqual([{ kind: "reviewer_added" }]);
    expect(await h.row(p)).toMatchObject({ group: "review" });
    h.db.query("UPDATE pull_request SET state = 'MERGED'").run();
    cleanupEvents(h.db, 31 * 86_400_000);
    expect(h.db.query("SELECT kind FROM event").all()).toEqual([]);
  });
});

// docs/plans/diff-since-review.md section 3.
describe("PrDetail.reviewedHead", () => {
  test("the nearer one of the last posted review comment and the last verdict wins", async () => {
    const h = await setup();
    const make = (o: { verdict?: string; role?: string; commits?: string[] }) => {
      const p = h.pr({ source_head: "c4", last_reviewed_commit: o.verdict ?? null, my_role: o.role ?? "REVIEWER" });
      for (const [ord, hash] of (o.commits ?? ["c4", "c3", "c2", "c1"]).entries())
        h.db
          .query("INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES ($p, $hash, $ord, 'm', 'A', 1)")
          .run({ p, hash, ord });
      return p;
    };
    const post = (p: number, head: string, o?: Parameters<typeof postAt>[3]) => postAt(h.db, p, head, o);
    const head = async (p: number) => (await h.json<PrDetail>(`/api/prs/${p}`)).body.reviewedHead;

    // A review by Claude without a post, a failed post, a reply, and a post of another run kind do not count.
    const none = make({});
    post(none, "c3", { state: "none" });
    post(none, "c3", { state: "failed" });
    post(none, "c3", { kind: "reply" });
    post(none, "c3", { kind: "general", run: "reply" });
    expect(await head(none)).toBeNull();

    const posts = make({});
    post(posts, "c1");
    post(posts, "c2", { kind: "general", run: "explain" });
    expect(await head(posts)).toBe("c2");
    expect(await head(make({ verdict: "c3" }))).toBe("c3");

    const newVerdict = make({ verdict: "c3" });
    post(newVerdict, "c1");
    expect(await head(newVerdict)).toBe("c3");
    const newPost = make({ verdict: "c1" });
    post(newPost, "c3");
    expect(await head(newPost)).toBe("c3");

    // A force push removed one of them, then both.
    const oneGone = make({ verdict: "c1" });
    post(oneGone, "gone");
    expect(await head(oneGone)).toBe("c1");
    const bothGone = make({ verdict: "gone1" });
    post(bothGone, "gone2");
    expect(await head(bothGone)).toBe("gone2");

    // Your own pull request, and a post on another pull request.
    const own = make({ verdict: "c3", role: "AUTHOR" });
    post(own, "c3");
    expect(await head(own)).toBeNull();
    expect(await head(make({}))).toBeNull();
  });
});
