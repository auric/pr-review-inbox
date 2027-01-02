// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/suggested-checks.md sections 2 and 3: the usable threads of merged PRs and their state. A fake Bitbucket and a
// synthetic cache repository.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBitbucketProvider } from "../../src/server/bitbucket/provider";
import { git } from "../../src/server/review/git";
import {
  enoughThreads,
  MAX_AGE_MS,
  type PastThread,
  readPastThreads,
  type ThreadState,
  threadStates,
} from "../../src/server/review/past-threads";
import { cachePath, gitSetup, longData } from "../../src/server/review/workspace";
import { openDb } from "../../src/server/storage/db";
import { FAKE_TOKEN, FAKE_USER, type PastComment, type PastPr, pastPrRoutes, startFakeBitbucket } from "../support/fake-bitbucket";

const NOW = 1_800_000_000_000;
const TMP = mkdtempSync(join(tmpdir(), "rl-past-threads-"));
const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function forge(prs: PastPr[]) {
  const fake = startFakeBitbucket({ routes: pastPrRoutes("PROJ", "repo", prs) });
  stops.push(fake.stop);
  return { fake, provider: createBitbucketProvider({ baseUrl: fake.url, token: FAKE_TOKEN }) };
}
const pr = (id: number, comments: PastComment[], o: Partial<PastPr> = {}): PastPr => ({ id, closed: NOW - 1000, comments, ...o });
const at = { project: "PROJ", repo: "repo", now: NOW };
function storedPr(db: ReturnType<typeof openDb>, id: number, prId: number) {
  db.query("INSERT INTO pull_request (id, project, repo, pr_id, state) VALUES (?, 'PROJ', 'repo', ?, 'MERGED')").run(id, prId);
}
const postRow = (db: ReturnType<typeof openDb>, local: number, remote: number) =>
  db
    .query(
      `INSERT INTO post (pr, kind, idem_key, body, destination_json, items_json, state, remote_id, created_at, updated_at)
      VALUES (?, 'inline', ?, 'b', '{}', '[]', 'confirmed', ?, 1, 1)`,
    )
    .run(local, `p${remote}`, remote);

describe("readPastThreads", () => {
  test("each thread that is not usable counts at one rule, and GET is the only method", async () => {
    const { fake, provider } = forge([
      pr(1, [
        {
          id: 100,
          replies: [
            ["bwhite", "One."],
            ["asmith", "Two."],
          ],
        },
        { id: 200, anchor: null },
        { id: 300, anchor: { line: undefined, lineType: undefined } },
        { id: 310, anchor: { line: 0 }, excerpt: false },
        { id: 400, by: "bwhite" },
        { id: 500, by: "build-bot", account: { type: "SERVICE" } },
        { id: 600, anchor: { orphaned: undefined } },
        { id: 700, anchor: { orphaned: false }, resolved: true },
        { id: 710, anchor: { orphaned: false }, severity: "BLOCKER", state: "RESOLVED" },
        { id: 800, anchor: { orphaned: false } },
        { id: 900, account: { active: false } },
      ]),
    ]);
    const r = await readPastThreads({ provider, ...at, known: { me: FAKE_USER } });
    expect(r).toMatchObject({ listed: 1, old: 0, undated: 0, unread: {}, threads: 11 });
    expect(r.removed).toEqual({ general: 1, file: 2, author: 1, service: 1, unmarked: 1, resolved: 2, unchanged: 1, app: 0 });
    // The newest first.
    expect(r.usable.map((t) => t.root.id)).toEqual([900, 100]);
    expect(r.usable[0]?.root.authorInactive).toBe(true);
    expect(r.usable[1]).toMatchObject({ pr: 1, spot: { path: "src/a.ts", side: "new", line: 5, lineEnd: 5 } });
    expect(r.usable[1]?.replies.map((c) => c.text)).toEqual(["One.", "Two."]);
    expect(fake.requests.every((q) => q.startsWith("GET "))).toBe(true);
  });

  test("a comment is cut to 2000 characters, and a thread keeps six replies", async () => {
    const replies = Array.from({ length: 8 }, (_, i): [string, string] => ["bwhite", `Reply ${i}`]);
    const { provider } = forge([pr(1, [{ id: 100, text: "x".repeat(2_500), replies }])]);
    const [t] = (await readPastThreads({ provider, ...at, known: { me: FAKE_USER } })).usable;
    expect(t?.root.text.length).toBe(2_000);
    expect(t?.replies.map((c) => c.text)).toEqual(replies.slice(0, 6).map((x) => x[1]));
  });

  test("a comment of the user: with the database only a posted one is the app's, without it each one on a commit diff can be", async () => {
    const mine: PastComment[] = [
      { id: 100, by: FAKE_USER, anchor: { diffType: "COMMIT" } },
      { id: 200, by: FAKE_USER, anchor: { diffType: "COMMIT" } },
      { id: 300, by: FAKE_USER },
    ];
    const { provider } = forge([pr(1, mine)]);
    const db = openDb(":memory:");
    storedPr(db, 7, 1);
    postRow(db, 7, 100);
    const stored = await readPastThreads({ provider, ...at, known: { db } });
    expect(stored.removed.app).toBe(1);
    expect(stored.usable.map((t) => t.root.id)).toEqual([300, 200]);
    const bare = await readPastThreads({ provider, ...at, known: { me: FAKE_USER.toUpperCase() } });
    expect(bare.removed.app).toBe(2);
    expect(bare.usable.map((t) => t.root.id)).toEqual([300]);
    db.close();
  });

  test("a PR closed more than 180 days ago or without a close date gets no read", async () => {
    const { fake, provider } = forge([
      pr(1, [{ id: 100 }], { closed: NOW - MAX_AGE_MS - 1 }),
      pr(2, [{ id: 200 }], { closed: undefined }),
      pr(3, [{ id: 300 }], { closed: NOW - MAX_AGE_MS }),
    ]);
    const r = await readPastThreads({ provider, ...at, known: { me: FAKE_USER } });
    expect(r).toMatchObject({ listed: 3, old: 1, undated: 1, threads: 1 });
    expect(fake.requests.filter((q) => q.includes("activities")).length).toBe(1);
  });

  test("onRead counts the PRs that it reads, the link names the comment, and a stop ends it after the request that is out", async () => {
    const prs = [pr(1, [{ id: 100 }]), pr(2, [], { closed: undefined }), pr(3, [{ id: 300 }])];
    const { fake, provider } = forge(prs);
    const seen: number[][] = [];
    const r = await readPastThreads({ provider, ...at, known: { me: FAKE_USER }, onRead: (done, of) => seen.push([done, of]) });
    expect(seen).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
    expect(r.usable.map((t) => t.url)).toEqual(
      [3, 1].map((id) => `${fake.url}/projects/PROJ/repos/repo/pull-requests/${id}/overview?commentId=${id * 100}`),
    );
    const none: number[][] = [];
    await readPastThreads({ provider: forge([]).provider, ...at, known: { me: FAKE_USER }, onRead: (...x) => none.push(x) });
    expect(none).toEqual([[0, 0]]);

    const reads = () => fake.requests.filter((q) => q.includes("activities")).length;
    const before = reads();
    for (const last of [1, 2]) {
      const stop = new AbortController();
      const onRead = (done: number) => {
        if (done === last - 1) queueMicrotask(() => stop.abort(new Error("Stopped.")));
      };
      await expect(readPastThreads({ provider, ...at, known: { me: FAKE_USER }, signal: stop.signal, onRead })).rejects.toThrow("Stopped.");
    }
    expect(reads() - before).toBe(3);
  });

  test("a search needs usable threads in two PRs, however many threads one PR has", () => {
    expect([[], [1], [1, 1, 1], [1, 2], [1, 1, 2]].map((l) => enoughThreads(l.map((n) => ({ pr: n }))))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  test("the stored comments of a merged PR replace the read only when the app read them after the merge", async () => {
    const { fake, provider } = forge([pr(1, [{ id: 100 }]), pr(2, [{ id: 200 }])]);
    const db = openDb(":memory:");
    storedPr(db, 7, 1);
    storedPr(db, 8, 2);
    db.run("INSERT INTO pr_merge_commit (pr, hash) VALUES (7, '')");
    const insert = db.query(
      `INSERT INTO comment (pr, comment_id, version, root_id, author_slug, text, anchor_json, created_at, updated_at, tombstoned_at)
      VALUES (7, ?, 0, ?, 'asmith', 't', ?, 10, 10, ?)`,
    );
    const anchor = JSON.stringify({ path: "src/a.ts", line: 5, lineType: "ADDED", fileType: "TO", orphaned: true });
    insert.run(110, 110, anchor, null);
    insert.run(120, 120, anchor, 5);
    const r = await readPastThreads({ provider, ...at, known: { db } });
    expect(r.usable.map((t) => [t.pr, t.root.id])).toEqual([
      [2, 200],
      [1, 110],
    ]);
    expect(fake.requests.filter((q) => q.includes("activities")).map((q) => q.split("?")[0])).toEqual([
      "GET /rest/api/1.0/projects/PROJ/repos/repo/pull-requests/2/activities",
    ]);
    db.close();
  });

  test("one unreadable PR is counted, the first one fails the search, and 401, 403, and 429 stop it", async () => {
    const broken = { status: 200, body: { start: 0, isLastPage: true, values: [{ id: 1, action: "COMMENTED", comment: { id: 1 } }] } };
    const read = (prs: PastPr[]) => {
      const f = forge(prs);
      return { ...f, run: () => readPastThreads({ provider: f.provider, ...at, known: { me: FAKE_USER } }) };
    };
    const ok = await read([
      pr(1, [{ id: 100 }]),
      pr(2, [], { reply: broken }),
      pr(3, [], { reply: { status: 500 } }),
      pr(4, [{ id: 400 }]),
    ]).run();
    expect(ok).toMatchObject({ unread: { shape: 1, server: 1 }, threads: 2 });
    await expect(read([pr(1, [], { reply: broken }), pr(2, [{ id: 200 }])]).run()).rejects.toMatchObject({ kind: "shape" });
    for (const [status, kind] of [
      [401, "auth"],
      [403, "forbidden"],
      [429, "rate"],
    ] as const) {
      const f = read([pr(1, [{ id: 100 }]), pr(2, [], { reply: { status } }), pr(3, [{ id: 300 }])]);
      await expect(f.run()).rejects.toMatchObject({ kind, status });
      expect(f.fake.requests.some((q) => q.includes("/3/activities"))).toBe(false);
    }
  });
});

describe("threadStates", () => {
  // a: the file of the comment. b: another version of the file. c: only another file differs from a.
  const dataDir = longData(join(TMP, "data"));
  const { env } = gitSetup(dataDir);
  const cache = cachePath(dataDir, { project: "PROJ", repo: "repo", id: 0 });
  const tree = join(TMP, "tree");
  const commit = async (files: Record<string, string>) => {
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(dirname(join(tree, p)), { recursive: true });
      writeFileSync(join(tree, p), text);
    }
    const g = [`--git-dir=${cache}`, `--work-tree=${tree}`, "-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    await git([...g, "add", "-A"], { env, cwd: tree });
    await git([...g, "commit", "-q", "-m", "c"], { env, cwd: tree });
    return (await git([`--git-dir=${cache}`, "rev-parse", "HEAD"], { env })).trim();
  };
  let a = "";
  let b = "";
  let c = "";
  beforeAll(async () => {
    mkdirSync(dirname(cache), { recursive: true });
    await git(["init", "-q", "--bare", cache], { env });
    a = await commit({ "src/a.ts": "one\n", "src/b.ts": "one\n" });
    b = await commit({ "src/a.ts": "two\n" });
    c = await commit({ "src/a.ts": "one\n", "src/b.ts": "two\n" });
  });
  const AT = 1_000;

  type RunOf = { started?: number; status?: string; head?: string; range?: string; profile?: string; kind?: string; summary?: object };
  type Item = { path?: string; side?: string; line?: number; lineEnd?: number; payload?: object };
  async function state(runs: (RunOf & { items?: Item[] })[], thread: { side?: "new" | "old"; toHash?: string } = {}): Promise<ThreadState> {
    const db = openDb(":memory:");
    storedPr(db, 7, 1);
    for (const [i, r] of runs.entries()) {
      const { id } = db
        .query(
          `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, merge_base, range_base, status, started_at, summary_json)
          VALUES (7, ?, ?, '', ?, ?, 't', 'base', ?, ?, ?, ?) RETURNING id`,
        )
        .get(
          r.kind ?? "review",
          r.profile ?? "general",
          `k${i}`,
          r.head ?? c,
          r.range ?? "base",
          r.status ?? "completed",
          r.started ?? AT - 1,
          JSON.stringify({ volume: "balanced", ...r.summary }),
        ) as { id: number };
      for (const f of r.items ?? [])
        db.query(
          `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, line_end, status, revision, edited)
          VALUES (?, 'finding', ?, 'b', ?, ?, ?, ?, 'new', 0, 0)`,
        ).run(
          id,
          JSON.stringify({ severity: "major", ...f.payload }),
          f.path ?? "src/a.ts",
          f.side ?? "new",
          f.line ?? 5,
          f.lineEnd ?? f.line ?? 5,
        );
    }
    const t = {
      pr: 1,
      spot: { path: "src/a.ts", side: thread.side ?? "new", line: 5, lineEnd: 6, orphaned: true },
      root: { id: 1, createdAt: AT, anchor: { toHash: thread.toHash ?? a } },
      replies: [],
    } as unknown as PastThread;
    const got = await threadStates({ db, dataDir, project: "PROJ", repo: "repo", threads: [t] });
    db.close();
    return got[0] as ThreadState;
  }

  test("a review that read the same file before the comment and shows nothing on the lines: missed", async () => {
    expect(await state([{}])).toBe("missed");
    expect(await state([{ items: [{ line: 4 }, { line: 7 }, { path: "src/b.ts" }, { side: "old" }] }])).toBe("missed");
  });
  test("a shown finding that overlaps the lines: covered, also in More and in another run", async () => {
    expect(await state([{ items: [{ line: 3, lineEnd: 5 }] }])).toBe("covered");
    expect(await state([{ items: [{ line: 6, payload: { severity: "nit" } }] }])).toBe("covered");
    expect(await state([{ items: [{}] }, {}])).toBe("covered");
    expect(await state([{}, { items: [{}] }])).toBe("covered");
  });
  test("a finding that the check hid does not cover the thread", async () => {
    expect(await state([{ items: [{ payload: { discardedBy: "verify" } }] }])).toBe("missed");
  });
  test("no review, or one that started at or after the comment: not known", async () => {
    expect(await state([])).toBe("unknown");
    expect(await state([{ started: AT }, { started: AT + 1, items: [{}] }])).toBe("unknown");
  });
  test("another version of the file, or a commit that is not in the copy: not known", async () => {
    expect(await state([{ head: b }])).toBe("unknown");
    expect(await state([{ head: "f".repeat(40) }])).toBe("unknown");
    expect(await state([{}], { toHash: "f".repeat(40) })).toBe("unknown");
    expect(await state([{}], { toHash: "--all" })).toBe("unknown");
  });
  test("one git call reads the files of all threads, also of a path with a line break, and a stop ends it", async () => {
    const db = openDb(":memory:");
    storedPr(db, 7, 1);
    db.run(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, merge_base, range_base, status, started_at, summary_json)
      VALUES (7, 'review', 'general', '', 'k', '${c}', 't', 'base', 'base', 'completed', 1, '{"volume":"balanced"}')`);
    const thread = (path: string) =>
      ({
        pr: 1,
        spot: { path, side: "new", line: 5, lineEnd: 5 },
        root: { id: 1, createdAt: AT, anchor: { toHash: a } },
        replies: [],
      }) as never;
    const spawn = spyOn(Bun, "spawn");
    try {
      const o = {
        db,
        dataDir,
        project: "PROJ",
        repo: "repo",
        threads: ["src/a.ts", "src/no\nfile.ts", "src/b.ts", "src/a.ts"].map(thread),
      };
      expect(await threadStates(o)).toEqual(["missed", "unknown", "unknown", "missed"]);
      expect(spawn.mock.calls).toHaveLength(1);
      await expect(threadStates({ ...o, signal: AbortSignal.abort(new Error("stopped")) })).rejects.toThrow("stopped");
      expect(spawn.mock.calls).toHaveLength(1);
    } finally {
      spawn.mockRestore();
      db.close();
    }
  });
  test("a run that is no finished full review of the file never proves a miss", async () => {
    expect(await state([{ status: "failed" }, { status: "running" }, { profile: "explain" }, { kind: "ask" }])).toBe("unknown");
    expect(await state([{ status: "incomplete" }])).toBe("unknown");
    expect(await state([{ range: "later" }])).toBe("unknown");
    expect(await state([{ summary: { unreadFiles: 1, unreadPaths: ["src/a.ts"] } }])).toBe("unknown");
    expect(await state([{ summary: { unreadFiles: 2, unreadPaths: ["src/b.ts"] } }])).toBe("unknown");
    expect(await state([{ summary: { unreadFiles: 1, unreadPaths: ["src/b.ts"] } }])).toBe("missed");
    // An incomplete run and a re-review still show their findings.
    expect(await state([{ status: "incomplete", items: [{}] }])).toBe("covered");
    expect(await state([{ range: "later", items: [{}] }])).toBe("covered");
  });
  test("an old-side line: no overlap proves a miss only without a finding that can be on it", async () => {
    expect(await state([{}], { side: "old" })).toBe("missed");
    expect(await state([{ items: [{ side: "old" }] }], { side: "old" })).toBe("covered");
    expect(await state([{ items: [{ line: 40 }] }], { side: "old" })).toBe("unknown");
    expect(await state([{ items: [{ side: "old", path: "src/old-name.ts" }] }], { side: "old" })).toBe("unknown");
    expect(await state([{ items: [{ path: "src/b.ts" }] }], { side: "old" })).toBe("missed");
  });
});
