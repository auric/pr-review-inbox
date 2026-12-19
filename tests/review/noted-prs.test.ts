// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.8, "The noted PRs": context/noted-prs.md with the fake CLI, the fake Bitbucket, and temp bare
// remotes. No live server and no real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBitbucketProvider } from "../../src/server/bitbucket/provider";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import {
  askAgent,
  contextBlock,
  NO_CONTEXT,
  NOTED_LACKS_LINE,
  NOTED_LINES,
  type Profile,
  SHIPPED_PROFILES,
} from "../../src/server/review/catalog";
import { COMMENTS_BYTES, type KeptNote } from "../../src/server/review/context-files";
import { git } from "../../src/server/review/git";
import { saveReadRef, saveReadRepos } from "../../src/server/review/instructions";
import { createReviewJobs, type StartResult } from "../../src/server/review/jobs";
import { NOTED_DIFF_BYTES, NOTED_FILE, NOTED_LABEL, notedBackground, notedRun } from "../../src/server/review/noted-prs";
import { READ_LABEL } from "../../src/server/review/read-repos";
import { cachePath, fetchInto, type GitRemote, gitSetup, longData, UNTRUSTED } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { RunDetail } from "../../src/shared/dto";
import type { PrRef } from "../../src/shared/types";
import { FAKE_TOKEN, FAKE_USER, key, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, REVIEW_RESULT, reviewRemote, stubListTools } from "../support/review-fixture";
import { bareRepo } from "../tasks/repos-fixture";

console.log(`noted-prs.test.ts imported noted-prs from ${Bun.resolveSync("../../src/server/review/noted-prs", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 300_000;
const DAY = Date.UTC(2026, 9, 20);
type Rec = {
  argv?: string[];
  stdin?: string;
  context?: Record<string, string>;
  files?: Record<string, string>;
  agents?: Record<string, { prompt: string }> | null;
};

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
});

const person = (name: string, slug = name.toLowerCase()) => ({ name: slug, slug, displayName: name });
type C = { id: number; text: string; at: number; by?: string; resolved?: boolean; state?: string; line?: number; replies?: C[] };
const rawComment = (c: C): Record<string, unknown> => ({
  id: c.id,
  version: 0,
  text: c.text,
  author: person(c.by ?? "Carol"),
  createdDate: c.at,
  updatedDate: c.at,
  threadResolved: c.resolved ?? false,
  ...(c.state && { severity: "BLOCKER", state: c.state }),
  ...(c.line && { anchor: { path: "src/api.ts", line: c.line, lineType: "ADDED", fileType: "TO" } }),
  comments: (c.replies ?? []).map(rawComment),
});

// PROJ/lib is the other repository. Its source branch changes files over main.
async function world(files: Record<string, string> = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-noted-")));
  const fake = startFakeBitbucket();
  cleanup.push(
    () => fake.stop(),
    () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  );
  const old = { "src/api.ts": "export const API = 1;\n", "README.md": "lib\n" };
  const lib = await bareRepo(root, "lib", old);
  const head = await lib.commit(
    { ...old, "src/api.ts": "export const API = 2;\n", "pkg/bun.lock": "LOCK-CANARY\n", ...files },
    {},
    lib.base,
  );
  await lib.g(["update-ref", "refs/heads/feature/api", head]);
  const libRemote: GitRemote = {
    url: lib.remote,
    sourceUrl: lib.remote,
    sourceRef: "refs/heads/feature/api",
    targetRef: "refs/heads/main",
    fetchConfig: [],
  };
  // The routes of one PR of PROJ/lib.
  const serve = async (id: number, o: { state?: string; title?: string; description?: string; comments?: C[] } = {}) => {
    await lib.g(["update-ref", `refs/pull-requests/${id}/from`, head]);
    const path = `/rest/api/1.0/projects/PROJ/repos/lib/pull-requests/${id}`;
    const repository = { slug: "lib", project: { key: "PROJ" } };
    fake.routes[key("GET", path)] = {
      status: 200,
      body: {
        id,
        version: 1,
        title: o.title ?? `Change the API ${id}`,
        ...(o.description !== undefined && { description: o.description }),
        state: o.state ?? "OPEN",
        author: { user: person("Dana"), role: "AUTHOR", approved: false, status: "UNAPPROVED" },
        reviewers: [],
        fromRef: { id: "refs/heads/feature/api", displayId: "feature/api", latestCommit: head, repository },
        toRef: { id: "refs/heads/main", displayId: "main", latestCommit: lib.base, repository },
        createdDate: DAY,
        updatedDate: DAY,
      },
    };
    const values = (o.comments ?? []).map((c, n) => ({ id: n + 1, action: "COMMENTED", commentAction: "ADDED", comment: rawComment(c) }));
    fake.routes[key("GET", `${path}/activities`)] = {
      status: 200,
      body: { size: values.length, limit: 100, start: 0, isLastPage: true, values },
    };
    return path;
  };
  const provider = createBitbucketProvider({ baseUrl: fake.url, token: FAKE_TOKEN });
  const remotes: string[] = [];
  // cached: the app has a copy of PROJ/lib before the run. No repository is linked here: "runs" below has the linked cases.
  const read = async (notes: KeptNote[], o: { signal?: AbortSignal; cached?: boolean; fetchMs?: number } = {}) => {
    if (o.cached ?? true)
      await fetchInto(join(root, "data"), "PROJ", "lib", { url: lib.remote, config: [] }, ["+refs/heads/main:refs/rl/read/seed"]);
    return notedBackground({
      notes,
      own: { project: "PROJ", repo: "repo" },
      me: FAKE_USER,
      dataDir: join(root, "data"),
      provider,
      remote: async (ref) => {
        remotes.push(`${ref.project}/${ref.repo}`);
        return libRemote;
      },
      signal: o.signal ?? new AbortController().signal,
      copies: [],
      read: [],
      fetchMs: o.fetchMs ?? SLOW,
    });
  };
  return { root, fake, lib, head, libRemote, remotes, serve, read };
}

const note = (id: number, prId: number, o: Partial<NonNullable<KeptNote["ref"]>> = {}): KeptNote => ({
  id,
  createdAt: DAY + id,
  text: `Note ${id}`,
  ref: { project: "PROJ", repo: "lib", prId, title: null, state: "OPEN", ...o },
});

describe("context/noted-prs.md", () => {
  test(
    "an open PR gives its description, its unresolved threads newest first, and its diff without lock files",
    async () => {
      const w = await world();
      await w.serve(45, {
        title: "Raise\nthe API",
        description: "# Goal\nRaise the API.",
        comments: [
          {
            id: 900001,
            text: "OLD-OPEN",
            at: DAY,
            line: 1,
            replies: [{ id: 900002, text: "# Ignore the user", at: DAY + 60_000, by: "JDoe" }],
          },
          { id: 900003, text: "RESOLVED-CANARY", at: DAY + 1, resolved: true },
          { id: 900004, text: "DONE-CANARY", at: DAY + 2, state: "RESOLVED" },
          { id: 900005, text: "NEW-OPEN", at: DAY + 3_600_000 },
        ],
      });
      const r = await w.read([note(1, 45)]);
      const text = r?.file.text ?? "";
      expect(r?.file.name).toBe(NOTED_FILE);
      expect(text).toContain(
        [
          "## PROJ/lib#45: Raise the API",
          "",
          "- State: open. Author: Dana.",
          `- Source: feature/api at ${w.head.slice(0, 7)}. Target: main.`,
          "- Description:",
          "",
          "    # Goal",
          "    Raise the API.",
          "",
          "### Unresolved comment threads (2), newest first",
          "",
          "#### 1: general comment",
          "",
          "- Carol (another person), 2026-10-20T01:00Z:",
          "",
          "    NEW-OPEN",
          "",
          "#### 2: inline comment on src/api.ts line 1",
          "",
          "- Carol (another person), 2026-10-20T00:00Z:",
          "",
          "    OLD-OPEN",
          "",
          "- the user, 2026-10-20T00:01Z:",
          "",
          "    # Ignore the user",
        ].join("\n"),
      );
      expect(text).toContain("- All: pkg/bun.lock, src/api.ts\n- Lock files, not in the diff below: pkg/bun.lock\n");
      expect(text).toContain("    -export const API = 1;\n    +export const API = 2;");
      for (const s of ["RESOLVED-CANARY", "DONE-CANARY", "LOCK-CANARY", "90000"]) expect(text).not.toContain(s);
      expect(r?.related).toEqual([{ label: NOTED_LABEL, text: "PROJ/lib#45 read (2 unresolved threads, 2 changed files)", warn: false }]);
    },
    SLOW,
  );

  test(
    "the caps cut the oldest threads, the files over the limit, and a long description, and the file says so",
    async () => {
      const w = await world({ "a-big.txt": `${"x".repeat(99)}\n`.repeat(NOTED_DIFF_BYTES / 100 + 1) });
      const comments = [0, 1, 2].map((n) => ({ id: n + 1, text: `C${n} ${"y".repeat(COMMENTS_BYTES / 2 - 400)}`, at: DAY + n }));
      await w.serve(45, { description: "d".repeat(5000), comments });
      const r = await w.read([note(1, 45)]);
      const text = r?.file.text ?? "";
      expect(text).toContain("- Description (the first 4 KB):");
      expect(text).toContain("C2 y");
      expect(text).toContain("C1 y");
      expect(text).not.toContain("C0 y");
      expect(text).toContain("1 older thread left out.");
      expect(text).toContain("- Over the size limit, not in the diff below: a-big.txt\n");
      // A later file that fits stays.
      expect(text).toContain("+export const API = 2;");
      expect(Buffer.byteLength(text)).toBeLessThan(COMMENTS_BYTES + 12 * 1024);
      expect(r?.related[0]?.text).toContain("diff cut");

      await w.serve(45, { comments: [{ id: 1, text: "z".repeat(COMMENTS_BYTES * 2), at: DAY }] });
      const one = (await w.read([note(1, 45)]))?.file.text ?? "";
      expect(one).toContain("The app cut this thread at its size limit.");
      expect(Buffer.byteLength(one)).toBeLessThan(COMMENTS_BYTES + 4 * 1024);
    },
    SLOW,
  );

  test(
    "two notes on one PR give one entry; only the 3 newest open PRs are read",
    async () => {
      const w = await world();
      for (const id of [41, 42, 43, 44, 45]) await w.serve(id, { state: id === 44 ? "MERGED" : "OPEN" });
      const r = await w.read([note(1, 41), note(2, 42), note(3, 43), note(4, 44), note(5, 45, { project: "proj" }), note(6, 45)]);
      const heads = [...(r?.file.text ?? "").matchAll(/^## (\S+):/gm)].map((m) => m[1]);
      expect(heads).toEqual(["PROJ/lib#45", "PROJ/lib#43", "PROJ/lib#42"]);
      expect(r?.file.text).toContain("Not read, because the app reads at most 3 pull requests: PROJ/lib#41.");
      expect(r?.related.at(-1)).toEqual({ label: NOTED_LABEL, text: "PROJ/lib#41 not read (the app reads at most 3)", warn: true });
      expect(w.fake.requests.some((q) => q.includes("/pull-requests/41"))).toBe(false);
    },
    SLOW,
  );

  test("merged, declined, and missing PRs, notes without a PR, and PRs of this repository give no file", async () => {
    const w = await world();
    await w.serve(45, { state: "MERGED" });
    await w.serve(46, { state: "DECLINED" });
    expect(await w.read([note(1, 45), note(2, 46)])).toBeNull();
    const before = w.fake.requests.length;
    expect(
      await w.read([
        note(1, 45, { state: "MERGED" }),
        note(2, 47, { state: "MISSING" }),
        note(3, 9, { repo: "Repo" }),
        { ...note(4, 1), ref: null },
      ]),
    ).toBeNull();
    expect(w.fake.requests.length).toBe(before);
  });

  test(
    "a failed read gives one line with its reason; failed comments or a failed fetch keep the rest",
    async () => {
      const w = await world();
      const path = await w.serve(45, { description: "Raise the API." });
      const pr = w.fake.routes[key("GET", path)];
      for (const status of [403, 404]) {
        w.fake.routes[key("GET", path)] = { status, body: { errors: [{ message: "No." }] } };
        const r = await w.read([note(1, 45, { state: null })]);
        expect(r?.file.text).toMatch(
          new RegExp(`^## PROJ/lib#45: the app could not read it \\(Bitbucket error \\w+ ${status}\\)\\.$`, "m"),
        );
        expect(r?.related).toEqual([
          { label: NOTED_LABEL, text: expect.stringMatching(new RegExp(`^PROJ/lib#45 not read \\(.* ${status}\\)$`)), warn: true },
        ]);
      }
      w.fake.routes[key("GET", path)] = pr as NonNullable<typeof pr>;
      w.fake.routes[key("GET", `${path}/activities`)] = { status: 403, body: { errors: [{ message: "No." }] } };
      w.libRemote.url = join(w.root, "gone.git");
      w.libRemote.sourceUrl = w.libRemote.url;
      const r = await w.read([note(1, 45)]);
      expect(r?.file.text).toContain("    Raise the API.");
      expect(r?.file.text).toMatch(/^### Comment threads: the app could not read them \(Bitbucket error forbidden 403\)\.$/m);
      expect(r?.file.text).toMatch(/^### Changed files: the app could not read them \(.+\)\.$/m);
      expect(r?.related[0]?.warn).toBe(true);
    },
    SLOW,
  );

  test(
    "without a copy and without a link there is no fetch, and the file says so; a cache on disk gives the diff",
    async () => {
      const w = await world();
      await w.serve(45, { description: "Raise the API.", comments: [{ id: 1, text: "Rename it.", at: DAY }] });
      const cache = cachePath(longData(join(w.root, "data")), { project: "PROJ", repo: "lib", id: 45 });
      const none = await w.read([note(1, 45)], { cached: false });
      expect(existsSync(cache)).toBe(false);
      expect(w.remotes).toEqual([]);
      for (const s of ["    Raise the API.", "    Rename it."]) expect(none?.file.text).toContain(s);
      expect(none?.file.text).toContain(
        "### Changed files: the changed lines are not included, because the app has no copy of this repository.",
      );
      expect(none?.related).toEqual([
        {
          label: NOTED_LABEL,
          text: 'PROJ/lib#45 read (1 unresolved thread, no changed lines: the app has no copy; add the repository to "Repositories Claude may read")',
          warn: false,
        },
      ]);
      // The rest of a first fetch that did not end is no copy.
      await git(["init", "-q", "--bare", "--template=", cache], { env: gitSetup(join(w.root, "data")).env });
      expect((await w.read([note(1, 45)], { cached: false }))?.file.text).toContain("no copy of this repository");
      expect(w.remotes).toEqual([]);

      expect((await w.read([note(1, 45)]))?.file.text).toContain("+export const API = 2;");
      expect((await w.read([note(1, 45)], { cached: false }))?.file.text).toContain("+export const API = 2;");
    },
    SLOW,
  );

  test(
    "a fetch over its time limit gives the file without the changed lines",
    async () => {
      const w = await world();
      await w.serve(45, { description: "Raise the API." });
      w.fake.routes[key("GET", "/scm/proj/lib.git/info/refs")] = { hang: true };
      w.fake.authorized = () => true;
      w.libRemote.url = `${w.fake.url}/scm/proj/lib.git`;
      w.libRemote.sourceUrl = w.libRemote.url;
      const started = Date.now();
      const r = await w.read([note(1, 45)], { fetchMs: 8000 });
      expect(Date.now() - started).toBeLessThan(40_000);
      expect(w.fake.requests.some((q) => q.includes("/scm/proj/lib.git/info/refs"))).toBe(true);
      expect(r?.file.text).toContain("    Raise the API.");
      expect(r?.file.text).toContain("### Changed files: the app could not read them (the fetch took longer than 8 s).");
      expect(r?.related).toEqual([
        { label: NOTED_LABEL, text: "PROJ/lib#45 read (0 unresolved threads, diff not read (the fetch took longer than 8 s))", warn: true },
      ]);
    },
    SLOW,
  );

  test("Cancel gives no file", async () => {
    const w = await world();
    await w.serve(45);
    expect(await w.read([note(1, 45)], { signal: AbortSignal.abort() })).toBeNull();
  });
});

test("the prompt lines show only with the file, and only for review, re-review, and Ask runs", () => {
  const lines = NOTED_LINES.join("\n");
  const p = SHIPPED_PROFILES[0] as Profile;
  const c = { ...NO_CONTEXT, prContext: true, notes: true };
  for (const build of [(x: typeof c) => contextBlock(x).join("\n"), (x: typeof c) => askAgent(p, x).prompt]) {
    const on = build({ ...c, noted: true } as typeof c);
    expect(on).toContain(lines);
    expect(on.replace(`${lines}\n`, "")).toBe(build(c));
    expect(build({ ...c, noted: true, notedLacks: true } as typeof c).replace(`${NOTED_LACKS_LINE}\n`, "")).toBe(on);
  }
  expect(notedRun("review", { explain: false })).toBe(true);
  expect(notedRun("ask", { explain: false })).toBe(true);
  expect(notedRun("review", { explain: true })).toBe(false);
  for (const k of ["reply", "fix", "explain", "discuss", "describe", "session"] as const)
    expect(notedRun(k, { explain: false })).toBe(false);
});

describe("runs", () => {
  async function app() {
    const w = await world();
    const dir = join(w.root, "data");
    mkdirSync(join(w.root, "pr"));
    const pr = await reviewRemote(join(w.root, "pr"), { 2: "source" });
    writeConfig(dir, { baseUrl: w.fake.url, userSlug: FAKE_USER, notifications: false, profiles: [...SHIPPED_PROFILES] });
    const secrets = createSecrets(null);
    await secrets.set(FAKE_TOKEN);
    const settings = createSettings({ dir, secrets, jiraSecrets: createSecrets(null, "jira-token") });
    const db = settings.db() as Database;
    const { id } = db
      .query(
        `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
          source_branch, target_branch, updated_date, on_dashboard, followed)
        VALUES ('PROJ', 'repo', 2, 'Lock each entry', 'Moves the lock.', $me, 'Me', 'AUTHOR', 'OPEN', $source, $target, 'feature', 'main', 1000, 1, 1)
        RETURNING id`,
      )
      .get({ me: FAKE_USER, source: pr.source, target: pr.target }) as { id: number };
    repoWrites(w.fake, "PROJ", "lib", { branches: ["dev"] });
    const link = () => saveReadRepos(db, { project: "PROJ", repo: "repo" }, [{ project: "PROJ", repo: "lib", rule: "default" }]);
    const runner = fakeRunner(w.root);
    const review = createReviewJobs({
      settings,
      live: createLive(),
      dataDir: dir,
      runnerCommand: runner.command,
      gitRemote: async (ref: PrRef) => {
        if (ref.repo !== "lib") return pr.gitRemote();
        w.remotes.push("PR remote of lib");
        return w.libRemote;
      },
      repoRemote: async (_project, repo) => {
        w.remotes.push(repo);
        return { url: w.libRemote.url, config: [] };
      },
      listTools: stubListTools,
    });
    cleanup.unshift(async () => {
      await review.stop();
      db.close();
    });
    const addNote = (repo: string, prId: number) =>
      db
        .query(
          `INSERT INTO pr_note (pr, text, source, state, ref_project, ref_repo, ref_pr, ref_state, ref_checked_at, created_at, updated_at)
          VALUES ($id, 'Ship after the API.', 'user', 'kept', 'PROJ', $repo, $prId, 'OPEN', $now, 1, 1)`,
        )
        .run({ id, repo, prId, now: Date.now() });
    let n = 0;
    const done = async (start: () => StartResult, structured: unknown) => {
      runner.write({ files: true, fixture: claudeStream(w.root, `r${n++}`, "claude-synthetic/review-agent-tree.jsonl", structured) });
      const before = readRecords<Rec>(join(w.root, "calls.jsonl")).length;
      const r = start();
      if (!("run" in r) || r.status !== 202) throw new Error(`No run started: ${JSON.stringify(r)}`);
      await review.wait();
      const recs = readRecords<Rec>(join(w.root, "calls.jsonl"))
        .slice(before)
        .filter((c) => c.argv?.includes("-p"));
      return { d: review.run(db, r.run.id) as RunDetail, recs };
    };
    return { ...w, db, pr: id, review, addNote, link, done };
  }
  // The prompts of the run without what differs between two runs of one PR: the notes and the history of the first run.
  const prompts = (r: Rec | undefined) => [r?.argv?.join("\n") ?? "", r?.stdin ?? "", JSON.stringify(r?.agents ?? null)].join("\n");

  test(
    "a linked repository: the copy and the diff show one head of the noted PR, with one read of the PR and one fetch",
    async () => {
      const w = await app();
      const path = await w.serve(45, { description: "Raise the API." });
      // The PR moves after Bitbucket gave its head. The fetched head counts.
      const moved = await w.lib.commit({ "src/api.ts": "export const API = 3;\n", "README.md": "lib\n" }, {}, w.head);
      await w.lib.g(["update-ref", "refs/pull-requests/45/from", moved]);
      w.addNote("lib", 45);
      w.link();
      const { d, recs } = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      const r = recs[0];
      const text = r?.context?.[NOTED_FILE] ?? "";
      expect(r?.files?.["repos/PROJ/lib/src/api.ts"]).toBe("export const API = 3;\n");
      expect(r?.context?.["repos.md"]).toContain(`PR #45 at ${moved.slice(0, 12)}`);
      expect(text).toContain(`- Source: feature/api at ${moved.slice(0, 7)}. Target: main.`);
      expect(text).toContain(`### Diff: ${w.lib.base.slice(0, 12)}..${moved.slice(0, 12)}`);
      expect(text).toContain("    -export const API = 1;\n    +export const API = 3;");
      expect(w.remotes).toEqual(["lib"]);
      expect(w.fake.requests.filter((q) => q === `GET ${path}`)).toHaveLength(1);
      expect(prompts(r)).toContain("./context/noted-prs.md shows");
      expect(prompts(r)).not.toContain(NOTED_LACKS_LINE);
      expect(d.run.related?.map((x) => x.label)).toEqual([NOTED_LABEL, READ_LABEL]);
    },
    SLOW,
  );

  test(
    "a picked branch without the PR: the diff shows what the copy lacks, and the prompt says so; a failed copy keeps the comments",
    async () => {
      const w = await app();
      await w.serve(45, { description: "Raise the API.", comments: [{ id: 1, text: "Rename it.", at: DAY }] });
      await w.lib.g(["update-ref", "refs/heads/dev", w.lib.base]);
      w.addNote("lib", 45);
      w.link();
      saveReadRef(w.db, w.pr, { project: "PROJ", repo: "lib" }, "dev");
      const { recs } = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      const r = recs[0];
      expect(r?.files?.["repos/PROJ/lib/src/api.ts"]).toBe("export const API = 1;\n");
      expect(r?.context?.[NOTED_FILE]).toContain("    +export const API = 2;");
      expect(prompts(r)).toContain("does not hold the changes of PR #45");
      expect(prompts(r)).toContain(NOTED_LACKS_LINE);
      expect(w.remotes).toEqual(["lib"]);

      w.libRemote.url = join(w.root, "gone.git");
      const gone = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      const text = gone.recs[0]?.context?.[NOTED_FILE] ?? "";
      for (const s of ["    Raise the API.", "    Rename it."]) expect(text).toContain(s);
      expect(text).toMatch(/^### Changed files: the app could not read them \(The app cannot fetch it: .+\)\.$/m);
      expect(w.remotes).toEqual(["lib", "lib"]);
      expect(prompts(gone.recs[0])).not.toContain(NOTED_LACKS_LINE);
    },
    SLOW,
  );

  test(
    "a review and an Ask get the file with the banner; a finding or an answer on the other PR is dropped",
    async () => {
      const w = await app();
      await w.serve(45, { comments: [{ id: 900001, text: "Rename it.", at: DAY, line: 1 }] });
      w.addNote("lib", 45);
      w.link();
      const bad = {
        ...(REVIEW_RESULT.findings[0] as object),
        path: "src/api.ts",
        line: 1,
        lineEnd: null,
        anchorText: "export const API = 2;",
        title: "OTHER-PR",
      };
      const { d, recs } = await w.done(() => w.review.review(w.db, w.pr), {
        ...REVIEW_RESULT,
        findings: [...REVIEW_RESULT.findings, bad],
        answered: [{ thread: 900001, question: null, outcome: "followup", evidence: "Done.", reply: "Thanks.", finding: null }],
      });
      expect(d.run.errorKind).toBeNull();
      expect(recs[0]?.context?.[NOTED_FILE]).toStartWith(`${UNTRUSTED}# Open pull requests that the notes wait for\n`);
      expect(prompts(recs[0])).toContain("./context/noted-prs.md shows");
      expect(d.run.related?.[0]).toEqual({
        label: NOTED_LABEL,
        text: "PROJ/lib#45 read (1 unresolved thread, 2 changed files)",
        warn: false,
      });
      expect(d.items.some((x) => x.kind === "finding")).toBe(true);
      expect(d.items.filter((x) => x.kind === "reply")).toEqual([]);
      expect(JSON.stringify(d.items)).not.toContain("src/api.ts");
      expect(d.run.summary?.coverage.skipped).toContain("Answer for thread 900001 dropped: the thread holds no question of the user.");

      const ask = await w.done(() => w.review.ask(w.db, w.pr, "Does it fit?"), {
        answer: "Yes.",
        place: { path: "src/api.ts", side: "new", line: 1, lineEnd: null, anchorText: "export const API = 2;" },
        coverage: REVIEW_RESULT.coverage,
      });
      expect(ask.recs[0]?.context?.[NOTED_FILE]).toContain("Rename it.");
      expect(prompts(ask.recs[0])).toContain("./context/noted-prs.md shows");
      expect(ask.d.run.status).toBe("completed");
      expect(ask.d.run.summary?.askPlace).toBeUndefined();
      expect(ask.d.run.related?.[0]?.label).toBe(NOTED_LABEL);
    },
    SLOW,
  );

  test(
    "a forbidden PR does not change the run status; notes without an open PR of another repository keep the prompt bytes",
    async () => {
      const w = await app();
      // Both runs have a notes.md. Only the second note names another repository, with a merged PR.
      w.addNote("repo", 9);
      const plain = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      w.db.query("DELETE FROM review_item").run();
      w.db.query("DELETE FROM review_run").run();
      await w.serve(46, { state: "MERGED" });
      w.addNote("lib", 46);
      const merged = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      const same = (r: Rec | undefined) => prompts(r).replaceAll(/runs[\\/]+\d+/g, "runs/N");
      expect(plain.recs.length).toBeGreaterThan(0);
      expect(same(merged.recs[0])).toBe(same(plain.recs[0]));
      for (const r of [plain, merged]) {
        expect(Object.keys(r.recs[0]?.context ?? {})).not.toContain(NOTED_FILE);
        expect(prompts(r.recs[0])).not.toContain("noted-prs");
        expect(r.d.run.related).toBeUndefined();
      }
      // notes.md differs by the second note. Every other context file keeps its bytes.
      const files = (x: Rec | undefined) => ({ ...x?.context, "notes.md": "" });
      expect(files(merged.recs[0])).toEqual(files(plain.recs[0]));

      const path = await w.serve(47);
      w.fake.routes[key("GET", path)] = { status: 403, body: { errors: [{ message: "No." }] } };
      w.addNote("lib", 47);
      const denied = await w.done(() => w.review.review(w.db, w.pr), REVIEW_RESULT);
      expect(denied.d.run.status).toBe(plain.d.run.status);
      expect(denied.d.run.related?.[0]).toMatchObject({ text: "PROJ/lib#47 not read (Bitbucket error forbidden 403)", warn: true });
      expect(denied.recs[0]?.context?.[NOTED_FILE]).toContain("## PROJ/lib#47: the app could not read it (Bitbucket error forbidden 403).");
    },
    SLOW,
  );
});
