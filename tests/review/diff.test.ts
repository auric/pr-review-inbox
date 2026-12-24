// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plan r2 S-DIFF: the diff API with temp git repositories and a file remote. No test reaches the network.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { git, gitEnv } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import type { GitRemote } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { SyncEngine } from "../../src/server/sync/engine";
import type { ApiError, DiffFetchNeeded, DiffIndexDto, DiffPageDto, RunDetail, RunDto } from "../../src/shared/dto";
import { claudeStream, fakeRunner, REVIEW_RESULT, stubListTools } from "../support/review-fixture";

const SLOW = 120_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "d".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const TOKEN = "rl-diff-token-7c1e40b2";
const APP = `${Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
const NAME = `${Array.from({ length: 20 }, (_, i) => `export const n${i} = ${i};`).join("\n")}\n`;
const BIG = `${Array.from({ length: 2500 }, (_, i) => (i === 0 ? "x".repeat(3000) : `big ${i}`)).join("\n")}\n`;

process.env.REVIEW_LOOP_SECRETS = "memory";

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

// link: the commit of a submodule.
type Entry = string | Buffer | null | { link: string };

// A bare remote. Commits go through a temp index. null removes a path.
async function remoteRepo(root: string) {
  mkdirSync(root, { recursive: true });
  const empty = join(root, "author.gitconfig");
  writeFileSync(empty, "");
  const remote = join(root, "remote.git");
  const env = {
    ...gitEnv(empty),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    GIT_INDEX_FILE: join(root, "author.index"),
  };
  const g = async (args: string[], stdin?: string) => (await git(["--git-dir", remote, ...args], { env, stdin })).trim();
  await git(["init", "-q", "--bare", "--template=", remote], { env });
  let n = 0;
  async function commit(parent: string | string[] | null, files: Record<string, Entry>) {
    // A merge starts from the tree of its first parent.
    const parents = parent ? [parent].flat() : [];
    await g(["read-tree", parents[0] ?? "--empty"]);
    const info: string[] = [];
    for (const [path, v] of Object.entries(files)) {
      if (v === null) {
        info.push(`0 ${"0".repeat(40)}\t${path}`);
        continue;
      }
      if (typeof v === "object" && "link" in v) {
        info.push(`160000 ${v.link}\t${path}`);
        continue;
      }
      const f = join(root, `blob-${n++}`);
      writeFileSync(f, v);
      info.push(`100644 ${await g(["hash-object", "-w", "--no-filters", f])}\t${path}`);
    }
    if (info.length) await g(["update-index", "--index-info"], `${info.join("\n")}\n`);
    return g(["commit-tree", await g(["write-tree"]), ...parents.flatMap((p) => ["-p", p]), "-m", "change"]);
  }
  const base = await commit(null, {
    "src/app.ts": APP,
    "old/name.ts": NAME,
    "gone.txt": "bye\n",
    "img.bin": Buffer.from([0, 1, 2, 3, 0, 255]),
  });
  const target = await commit(base, { "docs/main.md": "main\n" });
  const source = await commit(base, {
    "src/app.ts": APP.replace("line 3\n", "line 3 changed\n"),
    "old/name.ts": null,
    "new/name.ts": NAME.replace("n19 = 19", "n19 = 190"),
    "gone.txt": null,
    "img.bin": Buffer.from([0, 9, 9, 9, 0, 255]),
    "big.txt": BIG,
  });
  // 33 MB of changed lines: the diff text is over the 32 MB cap.
  const huge = await commit(source, { "huge.txt": "y".repeat(99).concat("\n").repeat(340_000) });
  for (const [ref, sha] of [
    ["refs/heads/main", target],
    ["refs/heads/feature", source],
    ["refs/pull-requests/2/from", source],
  ] as const)
    await g(["update-ref", ref, sha]);
  return { remote, base, target, source, huge, g, commit };
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "rl-diff-"));
  dirs.push(root);
  const repo = await remoteRepo(join(root, "remote"));
  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: "http://127.0.0.1:9", userSlug: "jdoe", notifications: false });
  const secrets = createSecrets(null);
  await secrets.set(TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const { id: pr } = db
    .query(
      `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, source_head, target_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', 'repo', 2, 'Diff', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target, 'feature', 'main', 1000, 1, 1) RETURNING id`,
    )
    .get({ source: repo.source, target: repo.target }) as { id: number };

  const runner = fakeRunner(root);
  runner.write({ fixture: claudeStream(root, "run", "claude-synthetic/review-agent-tree.jsonl", REVIEW_RESULT) });
  const fileRemote: GitRemote = {
    url: repo.remote,
    sourceUrl: repo.remote,
    sourceRef: "refs/heads/feature",
    targetRef: "refs/heads/main",
    fetchConfig: [["http.extraHeader", `Authorization: Bearer ${TOKEN}`]],
  };
  const remote = { value: fileRemote };
  const live = createLive();
  const sync = {
    start() {},
    stop() {},
    async syncNow() {},
    status: () => ({ running: false, state: "ok", lastCompleteAt: 5, nextAt: null, error: null }),
    onTaskPrs() {},
  } satisfies SyncEngine;
  const review = createReviewJobs({
    settings,
    live,
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: async () => remote.value,
    listTools: stubListTools,
  });
  const app = createApp({ port: PORT, token: SESSION, live, settings, sync, review });
  cleanup.unshift(async () => {
    await review.stop();
    db.close();
  });
  const json = async <T>(path: string, method = "GET") => {
    const res = await app.request(`${ORIGIN}/api/prs/${pr}${path}`, { method, headers: HEADERS });
    return { status: res.status, body: (await res.json()) as T };
  };
  const setHeads = (source: string, target = repo.target) =>
    db.query("UPDATE pull_request SET source_head = $source, target_head = $target WHERE id = $pr").run({ source, target, pr });
  return { root, dir, repo, db, pr, review, remote, json, setHeads };
}

describe("diff API", () => {
  test(
    "GET needs a fetch, POST fetches, then GET reads the cache",
    async () => {
      const h = await setup();
      const before = await h.json<DiffFetchNeeded>("/diff");
      expect(before.status).toBe(409);
      expect(before.body.fetch).toBe(true);

      const fetched = await h.json<DiffIndexDto>("/diff/fetch", "POST");
      expect(fetched.status).toBe(200);
      expect(fetched.body).toMatchObject({ sourceHead: h.repo.source, targetHead: h.repo.target, mergeBase: h.repo.base });

      const after = await h.json<DiffIndexDto>("/diff");
      expect(after.status).toBe(200);
      expect(after.body).toEqual(fetched.body);

      // A head that the cache does not hold needs a new fetch.
      h.setHeads(h.repo.huge);
      expect((await h.json<DiffFetchNeeded>("/diff")).body).toMatchObject({ fetch: true });
      expect((await h.json<DiffFetchNeeded>("/diff/file?path=src/app.ts")).body).toMatchObject({ fetch: true });
    },
    SLOW,
  );

  test(
    "the index counts a rename, a binary, a deleted, and an added file",
    async () => {
      const h = await setup();
      const { body } = await h.json<DiffIndexDto>("/diff/fetch", "POST");
      const byPath = new Map(body.files.map((f) => [f.path ?? f.oldPath, f]));
      expect(byPath.get("src/app.ts")).toEqual({ path: "src/app.ts", oldPath: "src/app.ts", binary: false, added: 1, removed: 1, rows: 7 });
      expect(byPath.get("new/name.ts")).toMatchObject({ path: "new/name.ts", oldPath: "old/name.ts", binary: false, added: 1, removed: 1 });
      expect(byPath.get("img.bin")).toEqual({ path: "img.bin", oldPath: "img.bin", binary: true, added: 0, removed: 0, rows: 0 });
      expect(byPath.get("gone.txt")).toEqual({ path: null, oldPath: "gone.txt", binary: false, added: 0, removed: 1, rows: 1 });
      expect(byPath.get("big.txt")).toEqual({ path: "big.txt", oldPath: null, binary: false, added: 2500, removed: 0, rows: 2500 });
      expect(body.files).toHaveLength(5);
    },
    SLOW,
  );

  test(
    "file pages hold 1,000 rows and cut long lines",
    async () => {
      const h = await setup();
      await h.json("/diff/fetch", "POST");
      const pages: DiffPageDto[] = [];
      for (let start: number | null = 0; start !== null; ) {
        const r: { status: number; body: DiffPageDto } = await h.json<DiffPageDto>(`/diff/file?path=big.txt&start=${start}`);
        expect(r.status).toBe(200);
        pages.push(r.body);
        start = r.body.next;
      }
      expect(pages.map((p) => [p.start, p.next, p.rows.length])).toEqual([
        [0, 1000, 1000],
        [1000, 2000, 1000],
        [2000, null, 500],
      ]);
      expect(pages[0]?.rows[0]).toEqual({ kind: "add", old: 1, new: 1, text: "x".repeat(2000) });
      expect(pages[2]?.rows.at(-1)).toEqual({ kind: "add", old: 1, new: 2500, text: "big 2499" });

      const gone = await h.json<DiffPageDto>("/diff/file?path=gone.txt");
      expect(gone.body).toMatchObject({ path: null, oldPath: "gone.txt", next: null, rows: [{ kind: "del", old: 1, text: "bye" }] });
      expect((await h.json<ApiError>("/diff/file?path=nope.ts")).status).toBe(404);
      expect((await h.json<ApiError>("/diff/file?path=old/name.ts")).status).toBe(404);
      expect((await h.json<ApiError>("/diff/file?path=big.txt&start=2500")).status).toBe(400);
      expect((await h.json<ApiError>("/diff/file?path=big.txt&start=-1")).status).toBe(400);
      expect((await h.json<ApiError>("/diff/file")).status).toBe(400);
    },
    SLOW,
  );

  test(
    "a fetch runs next to a review run on the same cache",
    async () => {
      const h = await setup();
      const [run, fetched] = await Promise.all([h.json<RunDto>("/review", "POST"), h.json<DiffIndexDto>("/diff/fetch", "POST")]);
      expect(run.status).toBe(202);
      expect(fetched).toMatchObject({ status: 200 });
      await h.review.wait();
      const detail = h.review.run(h.db, run.body.id) as RunDetail;
      expect(detail.run.errorKind).toBeNull();
      expect(["completed", "incomplete"]).toContain(detail.run.status);
    },
    SLOW,
  );

  test(
    "a moved head asks for a sync, and a diff over 32 MB lists its files and serves each file that fits",
    async () => {
      const h = await setup();
      h.setHeads(h.repo.target);
      const moved = await h.json<ApiError>("/diff/fetch", "POST");
      expect(moved.status).toBe(409);
      expect(moved.body.error).toContain("Sync first");

      await h.repo.g(["update-ref", "refs/pull-requests/2/from", h.repo.huge]);
      h.setHeads(h.repo.huge);
      const big = await h.json<DiffIndexDto>("/diff/fetch", "POST");
      expect(big.status).toBe(200);
      const byPath = new Map(big.body.files.map((f) => [f.path ?? f.oldPath, f]));
      expect(byPath.get("huge.txt")).toEqual({ path: "huge.txt", oldPath: null, binary: false, added: 340_000, removed: 0, rows: null });
      expect(byPath.get("src/app.ts")).toEqual({
        path: "src/app.ts",
        oldPath: "src/app.ts",
        binary: false,
        added: 1,
        removed: 1,
        rows: null,
      });
      expect(byPath.get("new/name.ts")).toMatchObject({ path: "new/name.ts", oldPath: "old/name.ts", added: 1, removed: 1 });
      expect(byPath.get("img.bin")).toMatchObject({ path: "img.bin", oldPath: "img.bin", binary: true, added: 0, removed: 0 });
      expect(byPath.get("gone.txt")).toMatchObject({ path: null, oldPath: "gone.txt", added: 0, removed: 1 });
      expect(big.body.files).toHaveLength(6);
      expect((await h.json<DiffIndexDto>("/diff")).body).toEqual(big.body);

      const app = await h.json<DiffPageDto>("/diff/file?path=src/app.ts");
      expect(app.status).toBe(200);
      expect(app.body).toMatchObject({ path: "src/app.ts", next: null, total: 7 });
      expect(app.body.rows.filter((r) => r.kind !== "ctx")).toEqual([
        { kind: "del", old: 3, new: 3, text: "line 3" },
        { kind: "add", old: 4, new: 3, text: "line 3 changed" },
      ]);
      // The one-file diff of a rename keeps the old name.
      expect((await h.json<DiffPageDto>("/diff/file?path=new/name.ts")).body).toMatchObject({
        path: "new/name.ts",
        oldPath: "old/name.ts",
      });
      const page = await h.json<DiffPageDto>("/diff/file?path=big.txt&start=1000");
      expect(page.body).toMatchObject({ start: 1000, next: 2000, total: 2500 });
      expect((await h.json<ApiError>("/diff/file?path=nope.ts")).status).toBe(404);
      const one = await h.json<ApiError>("/diff/file?path=huge.txt");
      expect(one.status).toBe(409);
      expect(one.body.error).toContain("too large");
    },
    SLOW,
  );

  test(
    "a git error shows no URL and no token",
    async () => {
      const h = await setup();
      // Port 9 on loopback refuses the connection. No request leaves the machine.
      h.remote.value = {
        ...h.remote.value,
        url: "http://127.0.0.1:9/scm/proj/repo.git",
        sourceUrl: "http://127.0.0.1:9/scm/proj/repo.git",
      };
      const r = await h.json<ApiError>("/diff/fetch", "POST");
      expect(r.status).toBe(502);
      expect(r.body.error).not.toContain(TOKEN);
      expect(r.body.error).not.toContain("http://");
    },
    SLOW,
  );
});

// docs/plans/diff-since-review.md section 4.
describe("the diff since a reviewed commit", () => {
  // src/app.ts with some lines replaced.
  const app = (lines: Record<number, string>) => APP.replace(/^line (\d+)$/gm, (l, n) => lines[Number(n)] ?? l);

  async function since() {
    const h = await setup();
    const { base, commit, g } = h.repo;
    const head = async (source: string, target: string) => {
      await g(["update-ref", "refs/pull-requests/2/from", source]);
      await g(["update-ref", "refs/heads/main", target]);
      h.setHeads(source, target);
    };
    // The view as "<path>: <changed rows>", read through the page API.
    const view = async (reviewed: string) => {
      const { status, body } = await h.json<DiffIndexDto>(`/diff/fetch?since=${reviewed}`, "POST");
      expect(status).toBe(200);
      const s = body.since;
      if (s?.state !== "ready") throw new Error(`No range: ${JSON.stringify(s)}`);
      const rows: string[] = [];
      for (const f of s.files) {
        const path = (f.path ?? f.oldPath) as string;
        const page = await h.json<DiffPageDto>(`/diff/file?path=${encodeURIComponent(path)}&base=${s.base}`);
        expect(page.status).toBe(200);
        const changed = page.body.rows.filter((r) => r.kind !== "ctx").map((r) => (r.kind === "add" ? "+" : "-") + r.text);
        expect([f.added, f.removed]).toEqual([changed.filter((r) => r[0] === "+").length, changed.filter((r) => r[0] === "-").length]);
        rows.push(`${f.path ? "" : "deleted "}${path}: ${changed.join(" ")}`);
      }
      return { body, base: s.base, conflict: s.conflict, rows };
    };
    return { ...h, base, commit, head, view };
  }

  test(
    "a normal push shows the new commits only, and the full list stays",
    async () => {
      const h = await since();
      const old = await h.commit(h.base, { "src/app.ts": app({ 3: "mine" }), "new.txt": "new\n" });
      const now = await h.commit(old, { "src/app.ts": app({ 3: "mine", 10: "later" }) });
      await h.head(now, h.repo.target);
      const v = await h.view(old);
      expect(v).toMatchObject({ base: old, conflict: false, rows: ["src/app.ts: -line 10 +later"] });
      expect(v.body.files.map((f) => f.path).sort()).toEqual(["new.txt", "src/app.ts"]);
      // The old side of the page is the reviewed commit.
      const page = (await h.json<DiffPageDto>(`/diff/file?path=src/app.ts&base=${old}`)).body;
      expect(page.rows.find((r) => r.text === "line 9")).toMatchObject({ old: 9, new: 9 });
      expect(await h.json(`/diff?since=${old}`)).toEqual({ status: 200, body: v.body });

      // Without since and base, nothing changes.
      const { since: _, ...plain } = v.body;
      const res = await h.json<DiffIndexDto>("/diff");
      expect(res.body).toEqual(plain);
      expect("since" in res.body).toBe(false);
      expect((await h.json<DiffPageDto>("/diff/file?path=src/app.ts")).body.rows.filter((r) => r.kind === "add")).toHaveLength(2);
      expect((await h.json<ApiError>(`/diff/file?path=new.txt&base=${old}`)).status).toBe(404);

      // The ref keeps the reviewed commit for gc.
      const cache = join(h.dir, "git", "PROJ", "repo.git");
      const env = gitEnv(join(h.root, "remote", "author.gitconfig"));
      expect((await git([`--git-dir=${cache}`, "rev-parse", "refs/rl/2/since"], { env })).trim()).toBe(old);
    },
    SLOW,
  );

  test(
    "a base merge, a rebase, and a rebase onto an older base leave the base changes out",
    async () => {
      const h = await since();
      const target = await h.commit(h.repo.target, { "src/app.ts": app({ 30: "base" }), "base.txt": "base\n" });
      const old = await h.commit(h.base, { "src/app.ts": app({ 3: "mine" }), "new.txt": "new\n" });
      const both = { "src/app.ts": app({ 3: "mine", 30: "base" }), "base.txt": "base\n", "docs/main.md": "main\n" };
      const later = { "src/app.ts": app({ 3: "mine", 10: "later", 30: "base" }) };
      const want = { conflict: false, rows: ["src/app.ts: -line 10 +later"] };

      const merge = await h.commit([old, target], both);
      await h.head(merge, target);
      expect(await h.view(old)).toMatchObject({ conflict: false, rows: [] });
      await h.head(await h.commit(merge, later), target);
      expect(await h.view(old)).toMatchObject(want);

      const rebased = await h.commit(target, { "src/app.ts": app({ 3: "mine", 30: "base" }), "new.txt": "new\n" });
      await h.head(rebased, target);
      expect(await h.view(old)).toMatchObject({ conflict: false, rows: [] });
      await h.head(await h.commit(rebased, later), target);
      expect(await h.view(old)).toMatchObject(want);

      await h.head(await h.commit(h.base, { "src/app.ts": app({ 3: "mine", 10: "later" }), "new.txt": "new\n" }), target);
      expect(await h.view(rebased)).toMatchObject(want);
    },
    SLOW,
  );

  test(
    "a conflicting block takes the text of the base, and the other changes stay out",
    async () => {
      const h = await since();
      const target = await h.commit(h.base, { "src/app.ts": app({ 3: "base" }), "img.bin": Buffer.from([0, 7]) });
      const old = await h.commit(h.base, { "src/app.ts": app({ 3: "mine", 20: "seen" }), "img.bin": Buffer.from([0, 8]) });
      await h.head(await h.commit([old, target], { "src/app.ts": app({ 3: "solved", 20: "seen" }) }), target);
      expect(await h.view(old)).toMatchObject({ conflict: true, rows: ["img.bin: ", "src/app.ts: -base +solved"] });
    },
    SLOW,
  );

  test(
    "a delete against a change and a submodule pointer that both sides moved show the version of the base",
    async () => {
      const h = await since();
      const [a, b, c] = ["a", "b", "c"].map((x) => ({ link: x.repeat(40) })) as [{ link: string }, { link: string }, { link: string }];
      const start = await h.commit(h.base, { "x.txt": "x\n", sub: a, "two words.txt": "1\n" });
      const target = await h.commit(start, { "gone.txt": "base\n", "x.txt": null, sub: b, "two words.txt": null });
      const old = await h.commit(start, { "gone.txt": null, "x.txt": "mine\n", sub: c, "two words.txt": "2\n", "seen.txt": "seen\n" });
      // The author keeps the reviewed side of each conflict. git alone hides that.
      await h.head(await h.commit([old, target], {}), target);
      expect(await h.view(old)).toMatchObject({
        conflict: true,
        rows: [
          "deleted gone.txt: -base",
          `sub: -Subproject commit ${b.link} +Subproject commit ${c.link}`,
          "two words.txt: +2",
          "x.txt: +mine",
        ],
      });
      // The author takes the side of the base.
      await h.head(await h.commit([target, old], { "seen.txt": "seen\n" }), target);
      expect(await h.view(old)).toMatchObject({ conflict: true, rows: [] });
      // No conflict: one row from the old pointer to the new pointer.
      await h.head(await h.commit(old, { sub: a }), target);
      expect(await h.view(old)).toMatchObject({ base: old, rows: [`sub: -Subproject commit ${c.link} +Subproject commit ${a.link}`] });
    },
    SLOW,
  );

  test(
    "a conflict with a path that git invents shows all changes",
    async () => {
      const h = await since();
      const target = await h.commit(h.base, { "gone.txt": "base\n" });
      const old = await h.commit(h.base, { "gone.txt": null, "gone.txt/a": "in\n" });
      await h.head(await h.commit([old, target], {}), target);
      expect(await h.view(old)).toMatchObject({ base: target, conflict: true, rows: ["deleted gone.txt: -base", "gone.txt/a: +in"] });
    },
    SLOW,
  );

  test(
    "a missing commit, a refused fetch, and a commit without a common base are states, not errors",
    async () => {
      const h = await since();
      await h.json("/diff/fetch", "POST");
      // A force push removed the commit, and the cache never had it.
      const old = await h.commit(h.base, { "src/app.ts": app({ 3: "old" }) });
      const missing = await h.json<DiffIndexDto>(`/diff?since=${old}`);
      expect(missing).toMatchObject({ status: 200, body: { since: { head: old, state: "missing" } } });
      expect(missing.body.files).toHaveLength(5);
      const got = await h.json<DiffIndexDto>(`/diff/fetch?since=${old}`, "POST");
      expect(got.body.since).toMatchObject({ head: old, state: "ready", base: old });

      const none = "f".repeat(40);
      const refused = await h.json<DiffIndexDto>(`/diff/fetch?since=${none}`, "POST");
      expect(refused.status).toBe(200);
      expect(refused.body).toEqual({ ...missing.body, since: { head: none, state: "missing" } });

      const foreign = await h.commit(null, { "a.txt": "a\n" });
      const failed = await h.json<DiffIndexDto>(`/diff/fetch?since=${foreign}`, "POST");
      expect(failed.status).toBe(200);
      expect(failed.body).toEqual({ ...missing.body, since: { head: foreign, state: "failed" } });
      // A result tree that gc deleted.
      expect((await h.json<ApiError>(`/diff/file?path=src/app.ts&base=${none}`)).status).toBe(409);
    },
    SLOW,
  );

  test(
    "since and base take full lowercase hashes only",
    async () => {
      const h = await since();
      await h.json("/diff/fetch", "POST");
      for (const bad of [
        "",
        "HEAD",
        "a1b2c3d",
        "A".repeat(40),
        "a".repeat(41),
        "--output=x",
        `${"a".repeat(40)}%0A`,
        `-${"a".repeat(39)}`,
      ]) {
        expect((await h.json<ApiError>(`/diff?since=${bad}`)).status).toBe(400);
        expect((await h.json<ApiError>(`/diff/fetch?since=${bad}`, "POST")).status).toBe(400);
        expect((await h.json<ApiError>(`/diff/file?path=src/app.ts&base=${bad}`)).status).toBe(400);
      }
    },
    SLOW,
  );
});
