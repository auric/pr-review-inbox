// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The automatic task read of docs/plans/review-v2/jira-context.md sections 3.1, 3.2, 4.1, and 4.4 against the fake Jira: the key
// choice, the start table, the late writes, the shared read, the stored parent, JIRA_SAVED, the CA file, and no Jira. No test calls a
// real server.
import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import type { FetchState } from "../../src/server/context/fetch-machine";
import { createJiraSource } from "../../src/server/context/jira";
import type { ContextErrorKind } from "../../src/server/context/source";
import {
  ATTEMPTS,
  autoFetch,
  due,
  type FetchRow,
  fetchGen,
  fetchStates,
  gate,
  jiraSaved,
  type KeyRow,
  keyRows,
  MAX_KEYS,
  PAUSES_MS,
  plan,
  RETRY,
  type RetryEvent,
  type RetryPhase,
  readIssue,
  readLinked,
  retryStep,
  STICKY,
  type TaskFetchDto,
  WINDOW_MS,
  writeFetch,
} from "../../src/server/context/task-fetch";
import { createLive } from "../../src/server/live";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings, type Settings } from "../../src/server/settings";
import { openDb } from "../../src/server/storage/db";
import type { IssueContext, RunKind } from "../../src/shared/dto";
import { key as route } from "../support/fake-bitbucket";
import { type FakeJira, ISSUE_KEY, JIRA_TOKEN, startFakeJira } from "../support/fake-jira";

for (const m of ["context/task-fetch", "context/routes"])
  console.log(`task-fetch.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const root = mkdtempSync(join(tmpdir(), "rl-task-fetch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let jira: FakeJira;
let n = 0;
const opened: Settings[] = [];
beforeEach(() => {
  jira = startFakeJira();
});
afterEach(() => {
  jira.stop();
  for (const s of opened.splice(0)) s.close();
});

const ISSUE_PATH = `/rest/api/2/issue/${ISSUE_KEY}`;
const KINDS: RunKind[] = ["review", "explain", "ask", "reply", "fix", "discuss", "session", "interview", "spec", "implement"];
const REFRESH: RunKind[] = ["review", "explain"];
const MISSING: RunKind[] = ["ask", "reply", "fix", "discuss"];

// A database with one PR that names these keys in this order.
function dbWith(keys: string[] = [ISSUE_KEY]): { db: Database; pr: number } {
  const db = openDb(":memory:");
  const { id: pr } = db.query("INSERT INTO pull_request (project, repo, pr_id) VALUES ('P', 'r', 1) RETURNING id").get() as { id: number };
  for (const [ord, key] of keys.entries())
    db.query("INSERT INTO pr_task (pr, key, source, url, ord) VALUES ($pr, $key, 'title', NULL, $ord)").run({ pr, key, ord });
  return { db, pr };
}
const source = () => createJiraSource({ baseUrl: jira.url, token: JIRA_TOKEN });
const deps = (db: Database) => ({ db: () => db, jira: async () => source() });
const text = (db: Database, key: string) =>
  db.query("SELECT json, fetched_at FROM task_context WHERE key = $key").get({ key }) as { json: string; fetched_at: number } | null;
const ISSUE = (key: string): IssueContext => ({
  key,
  summary: "Stored",
  status: null,
  description: null,
  comments: [],
  commentsTotal: 0,
  truncated: false,
});

// Holds each GET of path until release. started resolves when the first one arrives. A test that never releases ends at its timeout.
function hold(path: string) {
  const k = route("GET", path);
  const inner = jira.routes[k];
  let release = () => {};
  let arrived = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    arrived = r;
  });
  jira.routes[k] = async (req) => {
    arrived();
    await gate;
    return typeof inner === "function" ? inner(req) : (inner ?? { status: 404, body: null });
  };
  return { release, started };
}
const within = <T>(p: Promise<T>, ms = 5_000) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no result in ${ms} ms`)), ms))]);

describe("due(): the start table of section 4.4", () => {
  const NOW = 10 * WINDOW_MS;
  const row = (state: FetchState, age: number | null, kind: FetchRow["kind"] = null): FetchRow => ({
    state,
    kind,
    at: state === "failed" || state === "refreshFailed" || state === "skipped" ? NOW - (age ?? 0) : null,
    fetchedAt: state === "fetched" || state === "refreshFailed" ? NOW - (age ?? 0) : null,
  });
  // [row, review/re-review/Explain, Ask/reply/Fix/discuss]. Ages: exactly 5 min, and 1 ms less.
  const OTHER = ["rate", "server", "shape", "timeout", "network"] as const;
  const cases: [string, FetchRow, boolean, boolean][] = [
    ["none", row("none", null), true, true],
    ["fetched 5 min ago", row("fetched", WINDOW_MS), true, false],
    ["fetched 5 min - 1 ms ago", row("fetched", WINDOW_MS - 1), false, false],
    ...[...STICKY].map((k): [string, FetchRow, boolean, boolean] => [
      `failed ${k} long ago`,
      row("failed", 9 * WINDOW_MS, k),
      false,
      false,
    ]),
    ...OTHER.map((k): [string, FetchRow, boolean, boolean] => [`failed ${k} 5 min ago`, row("failed", WINDOW_MS, k), true, true]),
    ["failed timeout 5 min - 1 ms ago", row("failed", WINDOW_MS - 1, "timeout"), false, false],
    ...[...STICKY].map((k): [string, FetchRow, boolean, boolean] => [
      `refreshFailed ${k} long ago`,
      row("refreshFailed", 9 * WINDOW_MS, k),
      false,
      false,
    ]),
    ...OTHER.map((k): [string, FetchRow, boolean, boolean] => [
      `refreshFailed ${k} 5 min ago`,
      row("refreshFailed", WINDOW_MS, k),
      true,
      false,
    ]),
    ["refreshFailed rate 5 min - 1 ms ago", row("refreshFailed", WINDOW_MS - 1, "rate"), false, false],
    ["skipped long ago", row("skipped", 9 * WINDOW_MS), false, false],
  ];

  test("the sticky kinds are auth, forbidden, not_found, and redirect", () => {
    expect([...STICKY].sort()).toEqual(["auth", "forbidden", "not_found", "redirect"]);
  });

  for (const [name, r, refresh, missing] of cases)
    test(`${name}: review, re-review, and Explain ${refresh ? "start" : "do not start"}; Ask, reply, Fix, and discuss ${missing ? "start" : "do not start"}`, () => {
      for (const k of REFRESH) expect({ k, start: due(r, k, NOW) }).toEqual({ k, start: refresh });
      for (const k of MISSING) expect({ k, start: due(r, k, NOW) }).toEqual({ k, start: missing });
      // Section 4.7: session consult and the task runs never read.
      for (const k of KINDS.filter((x) => !REFRESH.includes(x) && !MISSING.includes(x)))
        expect({ k, start: due(r, k, NOW) }).toEqual({ k, start: false });
    });

  // jira-wait-attachments.md section 2, the due() table with the wait flag: a failed key with another kind starts at once; every other
  // row is as without the flag.
  for (const [name, r, refresh, missing] of [
    ...cases,
    ...OTHER.map((k): [string, FetchRow, boolean, boolean] => [`failed ${k} 0 ms ago`, row("failed", 0, k), false, false]),
  ]) {
    const now = r.state === "failed" && r.kind !== null && !STICKY.has(r.kind);
    test(`with the wait flag, ${name}: ${now ? "every reading run kind starts at once" : "as without the flag"}`, () => {
      for (const k of REFRESH) expect({ k, start: due(r, k, NOW, true) }).toEqual({ k, start: now || refresh });
      for (const k of MISSING) expect({ k, start: due(r, k, NOW, true) }).toEqual({ k, start: now || missing });
      for (const k of KINDS.filter((x) => !REFRESH.includes(x) && !MISSING.includes(x)))
        expect({ k, start: due(r, k, NOW, true) }).toEqual({ k, start: false });
    });
  }
});

describe("plan(): the key choice of section 3.2 (AC-JC4)", () => {
  const NOW = 100 * WINDOW_MS;
  const NONE = ["ABC-10", "ABC-11", "ABC-12", "ABC-13", "ABC-14", "ABC-15"];
  // In pr_task order: skipped, sticky failure, task-owned, an invalid key, fresh text, no text, an old timeout, no text, old text, then
  // 6 keys without text. So 11 keys are eligible.
  function mixed() {
    const keys = ["ABC-1", "ABC-2", "ABC-3", "abc-4", "ABC-5", "ABC-6", "ABC-7", "ABC-8", "ABC-9", ...NONE];
    const { db, pr } = dbWith(keys);
    const fetchRow = (key: string, state: string, kind: string | null, at: number) =>
      db
        .query("INSERT INTO task_fetch (pr, key, state, kind, at) VALUES ($pr, $key, $state, $kind, $at)")
        .run({ pr, key, state, kind, at });
    const textRow = (key: string, at: number) =>
      db.query("INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES ($pr, $key, 'jira', '{}', $at)").run({ pr, key, at });
    fetchRow("ABC-1", "skipped", null, 1);
    fetchRow("ABC-2", "failed", "not_found", 1);
    db.run(`INSERT INTO task (id, project, repo, key, title, origin_pr, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'ABC-3', 'T', ${pr}, 'implementing', 'main', 'specs/ABC-3/', 1, 1)`);
    textRow("ABC-5", NOW - 1);
    fetchRow("ABC-7", "failed", "timeout", NOW - WINDOW_MS);
    textRow("ABC-9", 1);
    return { db, pr };
  }

  test("the first 10 eligible keys in pr_task order; skipped, sticky, task-owned, and invalid keys do not count; fresh text uses a slot", () => {
    const { db, pr } = mixed();
    expect(MAX_KEYS).toBe(10);
    const read = NONE.slice(0, 5);
    for (const k of REFRESH)
      expect(plan(db, pr, k, NOW)).toEqual({ due: ["ABC-6", "ABC-7", "ABC-8", "ABC-9", ...read], capped: ["ABC-15"] });
    for (const k of MISSING) expect(plan(db, pr, k, NOW)).toEqual({ due: ["ABC-6", "ABC-7", "ABC-8", ...read], capped: ["ABC-15"] });
    for (const k of ["session", "interview", "spec", "implement"] as const) expect(plan(db, pr, k, NOW)).toEqual({ due: [], capped: [] });
    db.close();
  });

  test("Clear, then Fetch: the key leaves the eligible list and comes back", () => {
    const keys = Array.from({ length: 11 }, (_, i) => `ABC-${i + 1}`);
    const { db, pr } = dbWith(keys);
    expect(plan(db, pr, "review", NOW)).toEqual({ due: keys.slice(0, 10), capped: ["ABC-11"] });
    expect(writeFetch(db, pr, "ABC-1", { type: "MANUAL_OK", issue: ISSUE("ABC-1") }, NOW)).toBe("fetched");
    expect(writeFetch(db, pr, "ABC-1", { type: "CLEAR" }, NOW)).toBe("skipped");
    expect(plan(db, pr, "review", NOW)).toEqual({ due: keys.slice(1), capped: [] });
    expect(writeFetch(db, pr, "ABC-1", { type: "MANUAL_OK", issue: ISSUE("ABC-1") }, NOW)).toBe("fetched");
    expect(plan(db, pr, "review", NOW + WINDOW_MS)).toEqual({ due: keys.slice(0, 10), capped: ["ABC-11"] });
    db.close();
  });

  test("the wait flag reads the failed key at once, and the other keys as before", () => {
    const { db, pr } = mixed();
    db.query("UPDATE task_fetch SET at = $at WHERE key = 'ABC-7'").run({ at: NOW - 1 });
    expect(plan(db, pr, "review", NOW).due).not.toContain("ABC-7");
    const read = NONE.slice(0, 5);
    expect(plan(db, pr, "review", NOW, true)).toEqual({ due: ["ABC-6", "ABC-7", "ABC-8", "ABC-9", ...read], capped: ["ABC-15"] });
    expect(plan(db, pr, "ask", NOW, true)).toEqual({ due: ["ABC-6", "ABC-7", "ABC-8", ...read], capped: ["ABC-15"] });
    db.close();
  });
});

describe("autoFetch()", () => {
  test("AC-JC1, section 4.2: a due key gets one issue read and one epic read; the row stores the parent text", async () => {
    jira.addFullIssue("ABC-17");
    const { db, pr } = dbWith(["ABC-17"]);
    const a = await autoFetch(db, pr, "review", deps(db));
    expect({ ca: a.ca, capped: a.capped, keys: a.reads.map((r) => r.key) }).toEqual({ ca: false, capped: [], keys: ["ABC-17"] });
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "fetched", kind: null });
    const stored = JSON.parse(text(db, "ABC-17")?.json ?? "{}") as IssueContext;
    expect(stored.parentIssue).toMatchObject({ key: "ABC-30", summary: "Rework the cache layer" });
    expect([jira.count("GET", "/rest/api/2/issue/ABC-17"), jira.count("GET", "/rest/api/2/issue/ABC-30")]).toEqual([1, 1]);
    // Section 3.7: the row also stores the Duplicate and Cloners texts.
    expect(stored.linkedFull?.map((l) => [l.relation, l.key, l.text, l.summary])).toEqual([
      ["duplicate", "ABC-33", "duplicates", "Flush stalls under the write lock"],
      ["clone", "ABC-34", "is cloned by", "Flush stalls in the replica worker"],
    ]);
    // AC-JC2 and AC-JC3: a younger text gets no request from any run kind.
    const before = jira.requests.length;
    for (const k of [...REFRESH, ...MISSING]) expect((await autoFetch(db, pr, k, deps(db))).reads).toEqual([]);
    expect(jira.requests.length).toBe(before);
    db.close();
  });

  test("a failed read stores failed with its kind and logs the key and the kind only; a non-ContextError counts as server", async () => {
    jira.routes[route("GET", ISSUE_PATH)] = { status: 404, body: { errorMessages: ["BODY-CANARY jdoe@example.com"] } };
    const { db, pr } = dbWith();
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...l: unknown[]) => void lines.push(l.map(String).join(" ")));
    try {
      const a = await autoFetch(db, pr, "review", deps(db));
      expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "not_found" });
      expect(fetchStates(db, pr)).toEqual([{ key: ISSUE_KEY, state: "failed", kind: "not_found", at: expect.any(Number) }]);
      // not_found is sticky: no later run reads it.
      expect((await autoFetch(db, pr, "review", deps(db))).reads).toEqual([]);

      const other = dbWith();
      const broken = {
        db: () => other.db,
        jira: async () => ({
          ...source(),
          fetchIssue: async () => {
            throw new TypeError(`token ${JIRA_TOKEN}`);
          },
        }),
      };
      const b = await autoFetch(other.db, other.pr, "ask", broken);
      expect(await within(b.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "server" });
      other.db.close();
    } finally {
      spy.mockRestore();
    }
    expect(lines).toEqual([`Jira task read of ${ISSUE_KEY} failed: not_found`, `Jira task read of ${ISSUE_KEY} failed: TypeError`]);
    for (const l of lines) for (const bad of ["BODY-CANARY", "jdoe@", JIRA_TOKEN]) expect(l).not.toContain(bad);
    expect(JSON.stringify(db.query("SELECT * FROM task_fetch").all())).not.toContain("CANARY");
    db.close();
  });

  test("AC-JC7: without Jira settings no request starts; with no due key, jira() is not called", async () => {
    const { db, pr } = dbWith(["ABC-1", "ABC-2", "ABC-3", "ABC-4"]);
    expect(await autoFetch(db, pr, "review", { db: () => db, jira: async () => null })).toEqual({ ca: false, capped: [], reads: [] });
    for (const k of ["ABC-1", "ABC-2", "ABC-3", "ABC-4"]) writeFetch(db, pr, k, { type: "MANUAL_OK", issue: ISSUE(k) });
    let calls = 0;
    const counted = {
      db: () => db,
      jira: async () => {
        calls++;
        return source();
      },
    };
    expect(await autoFetch(db, pr, "review", counted)).toEqual({ ca: false, capped: [], reads: [] });
    expect(await autoFetch(db, pr, "session", counted)).toEqual({ ca: false, capped: [], reads: [] });
    expect(calls).toBe(0);
    expect(jira.requests).toEqual([]);
    db.close();
  });

  test("section 4.6: an unreadable CA file gives ca and no read; the capped keys come back with Jira", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `ABC-${i + 1}`);
    const { db, pr } = dbWith(keys);
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...l: unknown[]) => void lines.push(l.map(String).join(" ")));
    try {
      const ca = {
        db: () => db,
        jira: async (): Promise<null> => {
          throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
        },
      };
      expect(await autoFetch(db, pr, "review", ca)).toEqual({ ca: true, capped: [], reads: [] });
    } finally {
      spy.mockRestore();
    }
    expect(lines).toEqual(["Jira task read: cannot read the Jira CA file."]);
    expect(jira.requests).toEqual([]);
    expect(fetchStates(db, pr).map((r) => r.state)).toEqual(keys.map(() => "none"));
    const a = await autoFetch(db, pr, "review", deps(db));
    expect({ capped: a.capped, keys: a.reads.map((r) => r.key) }).toEqual({ capped: ["ABC-11", "ABC-12"], keys: keys.slice(0, 10) });
    await within(Promise.all(a.reads.map((r) => r.done)));
    db.close();
  });

  test("AC-JC12: the key of a task with this PR as origin gets no automatic read", async () => {
    const { db, pr } = dbWith();
    db.run(`INSERT INTO task (id, project, repo, key, title, origin_pr, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', '${ISSUE_KEY}', 'T', ${pr}, 'implementing', 'main', 'specs/${ISSUE_KEY}/', 1, 1)`);
    expect(await autoFetch(db, pr, "review", deps(db))).toEqual({ ca: false, capped: [], reads: [] });
    expect(jira.requests).toEqual([]);
    db.close();
  });

  test("AC-JC5: a result after the caller stopped waiting is stored for the next run", async () => {
    const held = hold(ISSUE_PATH);
    const { db, pr } = dbWith();
    const a = await autoFetch(db, pr, "review", deps(db));
    const done = a.reads[0]?.done as Promise<unknown>;
    expect(await Promise.race([done, Bun.sleep(20).then(() => "deadline")])).toBe("deadline");
    expect(text(db, ISSUE_KEY)).toBeNull();
    held.release();
    expect(await within(done)).toEqual({ state: "fetched", kind: null });
    expect(fetchStates(db, pr)[0]?.state).toBe("fetched");
    db.close();
  });

  test("AC-JC8: a late result after Clear is ignored; the key stays skipped", async () => {
    const { db, pr } = dbWith();
    writeFetch(db, pr, ISSUE_KEY, { type: "MANUAL_OK", issue: ISSUE(ISSUE_KEY) }, 1);
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(db, pr, "review", deps(db));
    await within(held.started);
    expect(writeFetch(db, pr, ISSUE_KEY, { type: "CLEAR" })).toBe("skipped");
    held.release();
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toBeNull();
    expect(fetchStates(db, pr)[0]?.state).toBe("skipped");
    expect(text(db, ISSUE_KEY)).toBeNull();
    expect((await autoFetch(db, pr, "review", deps(db))).reads).toEqual([]);
    db.close();
  });

  test("section 4.1 step 4: a late result after a database change drops; neither database gets a row", async () => {
    const { db, pr } = dbWith();
    const next = dbWith();
    let current = db;
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(db, pr, "review", { db: () => current, jira: async () => source() });
    await within(held.started);
    current = next.db;
    held.release();
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toBeNull();
    for (const d of [db, next.db]) {
      expect(d.query("SELECT COUNT(*) AS n FROM task_context").get()).toEqual({ n: 0 });
      expect(d.query("SELECT COUNT(*) AS n FROM task_fetch").get()).toEqual({ n: 0 });
    }
    // A closed database also drops the result, and done still resolves.
    const held2 = hold(ISSUE_PATH);
    const b = await autoFetch(next.db, next.pr, "review", { db: () => next.db, jira: async () => source() });
    await within(held2.started);
    next.db.close();
    held2.release();
    expect(await within(b.reads[0]?.done as Promise<unknown>)).toBeNull();
    // A database accessor that throws drops the result too, and done still resolves.
    const third = dbWith();
    const held3 = hold(ISSUE_PATH);
    let broken = false;
    const c = await autoFetch(third.db, third.pr, "review", {
      db: () => {
        if (broken) throw new Error("settings gone");
        return third.db;
      },
      jira: async () => source(),
    });
    await within(held3.started);
    broken = true;
    held3.release();
    expect(await within(c.reads[0]?.done as Promise<unknown>)).toBeNull();
    expect(third.db.query("SELECT COUNT(*) AS n FROM task_context").get()).toEqual({ n: 0 });
    third.db.close();
    db.close();
  });
});

// docs/plans/review-v2/jira-wait-attachments.md section 2: the run waits for the task.
describe("autoFetch() with the wait flag", () => {
  const waiting = (ms = 60_000, cancelled = () => false) => ({ ends: Date.now() + ms, cancelled, pausesMs: [5, 10] });
  // Answers the first GETs of path with these statuses, then as before.
  function answers(path: string, ...statuses: number[]) {
    const k = route("GET", path);
    const inner = jira.routes[k];
    jira.routes[k] = async (req) => {
      const status = statuses.shift();
      if (status !== undefined) return { status, body: { errorMessages: ["BODY-CANARY"] } };
      return typeof inner === "function" ? inner(req) : (inner ?? { status: 404, body: null });
    };
  }

  test("AC-JW2: the issue answers 503, 503, then 200: 3 issue GETs, and the text is stored", async () => {
    answers(ISSUE_PATH, 503, 503);
    const { db, pr } = dbWith();
    const a = await autoFetch(db, pr, "review", deps(db), undefined, waiting());
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "fetched", kind: null });
    expect(jira.count("GET", ISSUE_PATH)).toBe(3);
    expect(JSON.parse(text(db, ISSUE_KEY)?.json ?? "{}")).toMatchObject({ key: ISSUE_KEY });
    expect(fetchStates(db, pr)[0]?.state).toBe("fetched");
    db.close();
  });

  test("AC-JW6: a read less than 5 min after a timeout reads Jira again with the wait flag, and not without it", async () => {
    const { db, pr } = dbWith();
    const held = hold(ISSUE_PATH);
    const slow = { db: () => db, jira: async () => createJiraSource({ baseUrl: jira.url, token: JIRA_TOKEN, timeoutMs: 50 }) };
    const first = await autoFetch(db, pr, "review", slow);
    expect(await within(first.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "timeout" });
    held.release();
    for (const k of [...REFRESH, ...MISSING]) expect((await autoFetch(db, pr, k, deps(db))).reads).toEqual([]);
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    const second = await autoFetch(db, pr, "ask", deps(db), undefined, waiting());
    expect(second.reads.map((r) => r.key)).toEqual([ISSUE_KEY]);
    expect(await within(second.reads[0]?.done as Promise<unknown>)).toEqual({ state: "fetched", kind: null });
    expect(jira.count("GET", ISSUE_PATH)).toBe(2);
    db.close();
  });

  test("the numbers: 3 attempts, pauses of 2 s and 4 s, retries for timeout, network, rate, and server only", () => {
    expect({ ATTEMPTS, PAUSES_MS, RETRY: [...RETRY].sort() }).toEqual({
      ATTEMPTS: 3,
      PAUSES_MS: [2_000, 4_000],
      RETRY: ["network", "rate", "server", "timeout"],
    });
  });

  test("AC-JW1: without the wait flag a 503 gets one GET and stores failed", async () => {
    answers(ISSUE_PATH, 503, 503);
    const { db, pr } = dbWith();
    const a = await autoFetch(db, pr, "review", deps(db));
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    db.close();
  });

  test("three server errors: 3 GETs, then failed; not_found gets one GET; each attempt reads the Jira settings again", async () => {
    answers(ISSUE_PATH, 500, 502, 500, 500);
    const { db, pr } = dbWith();
    let calls = 0;
    const counted = {
      db: () => db,
      jira: async () => {
        calls++;
        return source();
      },
    };
    const a = await autoFetch(db, pr, "review", counted, undefined, waiting());
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "server" });
    expect([jira.count("GET", ISSUE_PATH), calls]).toEqual([3, 3]);
    const other = dbWith(["ABC-77"]);
    const b = await autoFetch(other.db, other.pr, "review", deps(other.db), undefined, waiting());
    expect(await within(b.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "not_found" });
    expect(jira.count("GET", "/rest/api/2/issue/ABC-77")).toBe(1);
    db.close();
    other.db.close();
  });

  test("no read starts after the deadline: a pause that ends after it, and a deadline during the pause", async () => {
    answers(ISSUE_PATH, 503, 503, 503, 503);
    const { db, pr } = dbWith();
    const a = await autoFetch(db, pr, "review", deps(db), undefined, { ...waiting(1_000), pausesMs: [5_000, 5_000] });
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    // A 10 s pause: done resolves within 5 s only because the deadline ends the pause.
    const until = new AbortController();
    const b = await autoFetch(db, pr, "review", deps(db), until.signal, { ...waiting(), pausesMs: [10_000, 10_000] });
    await within(
      (async () => {
        while (jira.count("GET", ISSUE_PATH) < 2) await Bun.sleep(5);
      })(),
    );
    // The 503 answer reaches the loop well within 100 ms, so the abort comes during the pause.
    await Bun.sleep(100);
    until.abort();
    expect(await within(b.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    await Bun.sleep(50);
    expect(jira.count("GET", ISSUE_PATH)).toBe(2);
    db.close();
  });

  test("AC-JW7: no read starts after Cancel", async () => {
    answers(ISSUE_PATH, 503, 503, 503);
    const { db, pr } = dbWith();
    let cancelled = false;
    const k = route("GET", ISSUE_PATH);
    const inner = jira.routes[k];
    jira.routes[k] = async (req) => {
      cancelled = true;
      return typeof inner === "function" ? inner(req) : { status: 404, body: null };
    };
    const a = await autoFetch(
      db,
      pr,
      "review",
      deps(db),
      undefined,
      waiting(60_000, () => cancelled),
    );
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    await Bun.sleep(50);
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    db.close();
  });

  test("each new read takes the generation after a Jira settings save, so its failure writes a failed row", async () => {
    answers(ISSUE_PATH, 503, 503, 503);
    const { db, pr } = dbWith();
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(db, pr, "review", deps(db), undefined, waiting());
    await within(held.started);
    jiraSaved(db);
    held.release();
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    expect(jira.count("GET", ISSUE_PATH)).toBe(3);
    expect(fetchStates(db, pr)).toEqual([{ key: ISSUE_KEY, state: "failed", kind: "rate", at: expect.any(Number) }]);
    db.close();
  });

  test("Jira settings that are gone at a new read end the retries", async () => {
    answers(ISSUE_PATH, 503, 503);
    const { db, pr } = dbWith();
    let calls = 0;
    const once = { db: () => db, jira: async () => (calls++ === 0 ? source() : null) };
    const a = await autoFetch(db, pr, "review", once, undefined, waiting());
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "failed", kind: "rate" });
    expect([jira.count("GET", ISSUE_PATH), calls]).toEqual([1, 2]);
    db.close();
  });

  test("Skip during a read ends the retries", async () => {
    answers(ISSUE_PATH, 503, 503, 503);
    const { db, pr } = dbWith();
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(db, pr, "review", deps(db), undefined, waiting());
    await within(held.started);
    expect(writeFetch(db, pr, ISSUE_KEY, { type: "CLEAR" })).toBe("skipped");
    held.release();
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toBeNull();
    await Bun.sleep(50);
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    db.close();
  });

  test("a Jira settings save during a read does not end the retries; the next read has the new generation and stores the text", async () => {
    answers(ISSUE_PATH, 503);
    const { db, pr } = dbWith();
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(db, pr, "review", deps(db), undefined, waiting());
    await within(held.started);
    const gen = fetchGen(db);
    jiraSaved(db);
    held.release();
    // The 503 of the old generation drops. The read after the pause has the new generation.
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toEqual({ state: "fetched", kind: null });
    expect([jira.count("GET", ISSUE_PATH), fetchGen(db)]).toEqual([2, gen + 1]);
    db.close();
  });
});

// jira-wait-attachments.md section 2: the per-key rows of the run-start table, one test per cell. Every pair that the table does not
// name keeps the phase and has no effect.
describe("retryStep()", () => {
  const PHASES: RetryPhase[] = ["read", "pause", "settled", "cancelled"];
  const KINDS_ALL: ContextErrorKind[] = ["auth", "forbidden", "not_found", "redirect", "rate", "server", "shape", "timeout", "network"];
  const err = (kind: ContextErrorKind, attempt: number, fits: boolean): RetryEvent => ({ type: "ERR", kind, attempt, fits });
  const cell = (phase: RetryPhase, event: RetryEvent, next: RetryPhase, effect: ReturnType<typeof retryStep>["effect"]) =>
    expect({ phase, event, ...retryStep(phase, event) }).toEqual({ phase, event, next, effect });

  test("read, OK: settled, AUTO_OK write", () => cell("read", { type: "OK" }, "settled", "AUTO_OK"));

  test("read, ERR timeout, network, rate, or server; attempt < 3; the pause fits: pause, AUTO_ERR write", () => {
    for (const k of RETRY) for (const n of [1, 2]) cell("read", err(k, n, true), "pause", "AUTO_ERR");
  });

  test("read, ERR of another kind, or attempt 3, or no time left: settled, AUTO_ERR write", () => {
    for (const k of KINDS_ALL.filter((x) => !RETRY.has(x))) for (const n of [1, 2, 3]) cell("read", err(k, n, true), "settled", "AUTO_ERR");
    for (const k of RETRY) cell("read", err(k, 3, true), "settled", "AUTO_ERR");
    for (const k of KINDS_ALL) for (const n of [1, 2, 3]) cell("read", err(k, n, false), "settled", "AUTO_ERR");
  });

  test("pause, the pause ends: read, a new readShared", () => cell("pause", { type: "PAUSE_END" }, "read", "read"));

  test("read or pause, deadline: settled; an open read writes later", () => {
    cell("read", { type: "DEADLINE" }, "settled", null);
    cell("pause", { type: "DEADLINE" }, "settled", null);
  });

  test("any phase, Cancel: cancelled, no new read", () => {
    for (const p of PHASES) cell(p, { type: "CANCEL" }, "cancelled", null);
  });

  test("the other pairs change nothing", () => {
    const named = new Set(["read OK", "read ERR", "read DEADLINE", "pause PAUSE_END", "pause DEADLINE"]);
    const events: RetryEvent[] = [{ type: "OK" }, err("rate", 1, true), { type: "PAUSE_END" }, { type: "DEADLINE" }];
    for (const p of PHASES) for (const e of events) if (!named.has(`${p} ${e.type}`)) cell(p, e, p, null);
  });
});

// jira-wait-attachments.md section 2: the gate rows of the run-start table.
describe("gate()", () => {
  const key = (k: string, state: FetchState, more: Partial<KeyRow> = {}): KeyRow => ({
    key: k,
    owned: false,
    state,
    kind: null,
    at: null,
    fetchedAt: state === "fetched" || state === "refreshFailed" ? 1 : null,
    ...more,
  });

  test("no required key: the run goes on", () => {
    expect(gate([])).toBeNull();
    expect(gate([key("abc-1", "none"), key("ABC-2", "skipped"), key("ABC-3", "none", { owned: true })])).toBeNull();
  });

  test("each required key has text, a failed refresh and a sticky kind included: the run goes on", () => {
    expect(
      gate([
        key("ABC-1", "fetched"),
        key("ABC-2", "refreshFailed", { kind: "not_found" }),
        key("ABC-3", "refreshFailed", { kind: "timeout" }),
      ]),
    ).toBeNull();
  });

  test("a required key has no text: the run stops on the first such key, with the kind of its failed read", () => {
    expect(gate([key("ABC-1", "fetched"), key("ABC-2", "none"), key("ABC-3", "failed", { kind: "auth" })])).toEqual({
      key: "ABC-2",
      kind: null,
    });
    expect(gate([key("ABC-1", "skipped"), key("ABC-3", "failed", { kind: "not_found" })])).toEqual({ key: "ABC-3", kind: "not_found" });
    expect(gate([key("ABC-3", "failed", { kind: "timeout" })])).toEqual({ key: "ABC-3", kind: "timeout" });
  });

  test("only the first 10 required keys count; keyRows reads them in pr_task order", () => {
    const keys = Array.from({ length: 11 }, (_, i) => `ABC-${i + 1}`);
    const { db, pr } = dbWith(keys);
    for (const k of keys.slice(0, 10)) writeFetch(db, pr, k, { type: "MANUAL_OK", issue: ISSUE(k) });
    expect(gate(keyRows(db, pr))).toBeNull();
    writeFetch(db, pr, "ABC-1", { type: "CLEAR" });
    expect(gate(keyRows(db, pr))).toEqual({ key: "ABC-11", kind: null });
    db.close();
  });
});

// Section 3.7: the full reads of Duplicate and Cloners issues.
describe("readLinked() and readIssue()", () => {
  const rel = (k: string, name: string | null, text = "rel") => ({
    key: k,
    text,
    name,
    summary: `S ${k}`,
    status: null,
    category: null,
    type: null,
  });
  // Captures the log lines of fn.
  async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...l: unknown[]) => void lines.push(l.map(String).join(" ")));
    try {
      return { value: await fn(), lines };
    } finally {
      spy.mockRestore();
    }
  }

  test("duplicates first, then clones, at most 3, one read per key; other types, odd names, and the own key get no read", async () => {
    for (const k of ["ABC-50", "ABC-51", "ABC-52", "ABC-53", "ABC-54", "ABC-55", "ABC-56"]) jira.addIssue(k);
    const issue = {
      ...ISSUE("ABC-1"),
      related: [
        rel("ABC-50", "Relates"),
        rel("ABC-51", "Cloners", "clones"),
        rel("ABC-52", "Duplicate", "duplicates"),
        rel("ABC-52", "Duplicate", "is duplicated by"),
        rel("ABC-53", "Clones"),
        rel("ABC-54", "Duplicate"),
        rel("ABC-55", "duplicate"),
        rel("ABC-56", null),
        rel("ABC-1", "Duplicate"),
      ],
    };
    const r = await readLinked(source(), issue);
    expect(r.linkedFull?.map((l) => [l.relation, l.key, l.text])).toEqual([
      ["duplicate", "ABC-52", "duplicates"],
      ["duplicate", "ABC-54", "rel"],
      ["clone", "ABC-51", "clones"],
    ]);
    expect(r.linkedFull?.[0]).toMatchObject({ summary: "Flush the cache before the write lock", commentsTotal: 3, format: "markdown" });
    const reads = ["ABC-50", "ABC-51", "ABC-52", "ABC-53", "ABC-54", "ABC-55", "ABC-56", "ABC-1"].map((k) =>
      jira.count("GET", `/rest/api/2/issue/${k}`),
    );
    expect(reads).toEqual([0, 1, 1, 0, 1, 0, 0, 0]);
    // No such link: no read and no field.
    expect(await readLinked(source(), { ...ISSUE("ABC-1"), related: [rel("ABC-50", "Relates")] })).toEqual({});
    expect(await readLinked(source(), ISSUE("ABC-1"))).toEqual({});
  });

  test("the Cloud fallback name Clones counts as a clone link", async () => {
    jira.addIssue("ABC-53");
    const r = await readLinked(source(), { ...ISSUE("ABC-1"), related: [rel("ABC-53", "Clones")] });
    expect(r.linkedFull?.map((l) => [l.relation, l.key])).toEqual([["clone", "ABC-53"]]);
  });

  test("an until that aborted before the linked and parent reads sends no such request; the issue read still ends", async () => {
    jira.addFullIssue("ABC-17");
    const until = new AbortController();
    until.abort();
    const { value, lines } = await logged(() => readIssue(source(), "ABC-17", until.signal));
    expect(value.key).toBe("ABC-17");
    expect(value.linkedFull).toBeUndefined();
    // jira-wait-attachments.md section 2: the field stays absent, so a later run reads the parent.
    expect("parentIssue" in value).toBe(false);
    expect(["ABC-30", "ABC-33", "ABC-34"].map((k) => jira.count("GET", `/rest/api/2/issue/${k}`))).toEqual([0, 0, 0]);
    expect(lines).toEqual([
      "Jira parent read of ABC-17 not read in time",
      "Jira linked read of ABC-33 for ABC-17 not read in time",
      "Jira linked read of ABC-34 for ABC-17 not read in time",
    ]);
  });

  test("the deadline: a parent read that is still open when until aborts leaves the field absent, and readIssue ends", async () => {
    jira.addFullIssue("ABC-17");
    const held = hold("/rest/api/2/issue/ABC-30");
    try {
      const until = new AbortController();
      const read = logged(() => readIssue(source(), "ABC-17", until.signal));
      await within(held.started);
      until.abort();
      const { value, lines } = await within(read);
      expect(value.key).toBe("ABC-17");
      expect("parentIssue" in value).toBe(false);
      expect(lines).toContain("Jira parent read of ABC-17 not read in time");
    } finally {
      held.release();
    }
    // A failed parent read without the deadline stores null, as before.
    jira.routes[route("GET", "/rest/api/2/issue/ABC-30")] = { status: 500, body: null };
    const { value } = await logged(() => readIssue(source(), "ABC-17", new AbortController().signal));
    expect(value.parentIssue).toBeNull();
  });

  test("a failed linked read logs one line without the answer text and leaves that issue out", async () => {
    jira.addIssue("ABC-52");
    jira.routes[route("GET", "/rest/api/2/issue/ABC-51")] = { status: 500, body: { errorMessages: ["BODY-CANARY"] } };
    const issue = { ...ISSUE("ABC-1"), related: [rel("ABC-51", "Duplicate"), rel("ABC-52", "Cloners")] };
    const { value, lines } = await logged(() => readLinked(source(), issue));
    expect(value.linkedFull?.map((l) => l.key)).toEqual(["ABC-52"]);
    expect(lines).toEqual(["Jira linked read of ABC-51 for ABC-1 failed: server 500: /rest/api/2/issue/ABC-51"]);
  });

  test("the deadline: a linked read that is still open when until aborts leaves its issue out, and readIssue ends", async () => {
    jira.addFullIssue("ABC-17");
    const held = hold("/rest/api/2/issue/ABC-34");
    try {
      const s = source();
      const reads = new Map<string, Promise<unknown>>();
      const counted = {
        ...s,
        fetchLinked: (k: string) => reads.set(k, s.fetchLinked(k)).get(k) as ReturnType<typeof s.fetchLinked>,
        fetchParent: (k: string) => reads.set(k, s.fetchParent(k)).get(k) as ReturnType<typeof s.fetchParent>,
      };
      const until = new AbortController();
      const read = logged(() => readIssue(counted, "ABC-17", until.signal));
      await within(held.started);
      await within(reads.get("ABC-33") as Promise<unknown>);
      await within(reads.get("ABC-30") as Promise<unknown>);
      until.abort();
      const { value, lines } = await within(read);
      expect(value.linkedFull?.map((l) => l.key)).toEqual(["ABC-33"]);
      expect(value.parentIssue).toMatchObject({ key: "ABC-30" });
      expect(lines).toEqual(["Jira linked read of ABC-34 for ABC-17 not read in time"]);
    } finally {
      held.release();
    }
  });
});

describe("with the routes", () => {
  const PORT = 7317;
  const SESSION = "s".repeat(64);
  const ORIGIN = `http://127.0.0.1:${PORT}`;
  const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };

  function setup(keys: string[]) {
    const dir = join(root, `case-${n++}`);
    writeConfig(dir, { baseUrl: "https://bitbucket.example.test", userSlug: "jdoe", notifications: false });
    const settings = createSettings({ dir, secrets: createSecrets(null), jiraSecrets: createSecrets(null, "jira-token") });
    opened.push(settings);
    const db = settings.db();
    if (!db) throw new Error("no db");
    const prs = [1, 2].map((id) => {
      const pr = (
        db.query("INSERT INTO pull_request (project, repo, pr_id) VALUES ('P', 'r', $id) RETURNING id").get({ id }) as { id: number }
      ).id;
      for (const [ord, key] of keys.entries())
        db.query("INSERT INTO pr_task (pr, key, source, url, ord) VALUES ($pr, $key, 'title', NULL, $ord)").run({ pr, key, ord });
      return pr;
    });
    const live = createLive();
    const events: unknown[] = [];
    live.broadcast = (event, data) => void events.push({ event, data });
    const review = createReviewJobs({ settings, live, dataDir: dir });
    const app = createApp({ port: PORT, token: SESSION, live, settings, review });
    const call = (method: string, path: string, body?: unknown) =>
      app.request(`${ORIGIN}/api${path}`, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
    const connect = () => call("PUT", "/settings/jira", { baseUrl: jira.url, token: JIRA_TOKEN });
    return { settings, db, prs, events, call, connect };
  }

  test("AC-JC10: two runs and a Fetch of the same key send one issue read; each writes its own row", async () => {
    const s = setup([ISSUE_KEY]);
    expect((await s.connect()).status).toBe(200);
    const before = jira.requests.length;
    const held = hold(ISSUE_PATH);
    const [p1, p2] = s.prs as [number, number];
    const a = await autoFetch(s.db, p1, "review", s.settings);
    const b = await autoFetch(s.db, p2, "explain", s.settings);
    await within(held.started);
    const post = Promise.resolve(s.call("POST", `/prs/${p1}/task-context/${ISSUE_KEY}`));
    held.release();
    expect((await within(post)).status).toBe(200);
    expect(await within(Promise.all([...a.reads, ...b.reads].map((r) => r.done)))).toEqual([
      { state: "fetched", kind: null },
      { state: "fetched", kind: null },
    ]);
    expect(jira.count("GET", ISSUE_PATH)).toBe(1);
    expect(jira.requests.length - before).toBe(3);
    for (const pr of s.prs) expect(fetchStates(s.db, pr)).toEqual([{ key: ISSUE_KEY, state: "fetched", kind: null, at: null }]);
    // The next read is a new one.
    expect((await s.call("POST", `/prs/${p2}/task-context/${ISSUE_KEY}`)).status).toBe(200);
    expect(jira.count("GET", ISSUE_PATH)).toBe(2);
  });

  test("a read that started before a Jira settings save writes no failed row; a read after the save does not join it", async () => {
    const s = setup([ISSUE_KEY]);
    expect((await s.connect()).status).toBe(200);
    const [p1, p2] = s.prs as [number, number];
    // The first issue read gets 401, as a read with an old token does. Later reads get the issue.
    const k = route("GET", ISSUE_PATH);
    const issue = jira.routes[k];
    let reads = 0;
    jira.routes[k] = (req) =>
      reads++ === 0 ? { status: 401, body: null } : typeof issue === "function" ? issue(req) : (issue ?? { status: 404, body: null });
    const held = hold(ISSUE_PATH);
    const a = await autoFetch(s.db, p1, "review", s.settings);
    const post = Promise.resolve(s.call("POST", `/prs/${p2}/task-context/${ISSUE_KEY}`));
    await within(held.started);
    expect((await s.connect()).status).toBe(200);
    // This Fetch starts after the save. It sends its own read with the new token.
    const after = Promise.resolve(s.call("POST", `/prs/${p1}/task-context/${ISSUE_KEY}`));
    held.release();
    expect(await within(a.reads[0]?.done as Promise<unknown>)).toBeNull();
    expect((await within(post)).status).toBe(502);
    expect((await within(after)).status).toBe(200);
    expect(jira.count("GET", ISSUE_PATH)).toBe(2);
    expect(fetchStates(s.db, p1)).toEqual([{ key: ISSUE_KEY, state: "fetched", kind: null, at: null }]);
    expect(fetchStates(s.db, p2)).toEqual([{ key: ISSUE_KEY, state: "none", kind: null, at: null }]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM task_fetch").get()).toEqual({ n: 0 });
  });

  test("AC-JC9: a Jira settings save ends every failed state; fetched text stays, skipped stays, and the PRs get changed", async () => {
    const s = setup(["ABC-1", "ABC-2", "ABC-3"]);
    expect((await s.connect()).status).toBe(200);
    const [p1, p2] = s.prs as [number, number];
    writeFetch(s.db, p1, "ABC-1", { type: "AUTO_ERR", kind: "auth", gen: fetchGen(s.db) });
    writeFetch(s.db, p1, "ABC-2", { type: "MANUAL_OK", issue: ISSUE("ABC-2") }, 7);
    writeFetch(s.db, p1, "ABC-2", { type: "AUTO_ERR", kind: "timeout", gen: fetchGen(s.db) });
    writeFetch(s.db, p1, "ABC-3", { type: "MANUAL_OK", issue: ISSUE("ABC-3") }, 7);
    writeFetch(s.db, p1, "ABC-3", { type: "CLEAR" });
    writeFetch(s.db, p2, "ABC-1", { type: "MANUAL_ERR", kind: "forbidden", gen: fetchGen(s.db) });
    const get = async (pr: number) => (await (await s.call("GET", `/prs/${pr}/task-fetch`)).json()) as TaskFetchDto[];
    expect((await get(p1)).map((r) => [r.key, r.state, r.kind])).toEqual([
      ["ABC-1", "failed", "auth"],
      ["ABC-2", "refreshFailed", "timeout"],
      ["ABC-3", "skipped", null],
    ]);
    s.events.length = 0;
    expect((await s.connect()).status).toBe(200);
    expect(s.events).toEqual([{ event: "changed", data: { prs: [p1, p2] } }]);
    expect((await get(p1)).map((r) => [r.key, r.state])).toEqual([
      ["ABC-1", "none"],
      ["ABC-2", "fetched"],
      ["ABC-3", "skipped"],
    ]);
    expect(text(s.db, "ABC-2")?.fetched_at).toBe(7);
    expect((await get(p2)).map((r) => r.state)).toEqual(["none", "none", "none"]);
    // A save with no failed row broadcasts nothing.
    s.events.length = 0;
    expect((await s.connect()).status).toBe(200);
    expect(s.events).toEqual([]);
  });
});
