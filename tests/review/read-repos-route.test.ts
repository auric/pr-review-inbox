// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md sections 7.2 and 8 (WP-LR1, WP-LR4): PUT /api/repos/:project/:repo/read-repos, the read list in
// GET /api/instructions, and GET /api/tasks/repos?access=read. The fake Bitbucket and the fake CLI only. No test reaches a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { InstructionRepoDto, PrDetail, PrReadRepoDto, ReadRule, TaskRepoListDto } from "../../src/shared/dto";
import { FAKE_TOKEN, FAKE_USER, key, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { fakeRunner, stubListTools } from "../support/review-fixture";

for (const m of ["review/fix-routes", "review/instructions", "tasks/routes", "tasks/tasks"])
  console.log(`read-repos-route.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const PUT = "/api/repos/PROJ/tests/read-repos";
const APP_PATH = "/rest/api/1.0/projects/PROJ/repos/app";

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const entry = (repo: string, project = "PROJ", rule: ReadRule = "default") => ({ project, repo, rule });

// PROJ/tests has a stored PR. PROJ/app, PROJ/lib, and the read-only PROJ/locked exist on the fake.
async function setup() {
  const root = mkdtempSync(join(tmpdir(), "rl-readrepos-"));
  dirs.push(root);
  const fake = startFakeBitbucket();
  repoWrites(fake, "PROJ", "tests");
  repoWrites(fake, "PROJ", "app");
  repoWrites(fake, "PROJ", "lib");
  repoWrites(fake, "PROJ", "locked", { writable: false });
  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const live = createLive();
  const review = createReviewJobs({ settings, live, dataDir: dir, runnerCommand: fakeRunner(root).command, listTools: stubListTools });
  const db = review.open() as Database;
  const app = createApp({ port: PORT, token: SESSION, live, settings, review });
  cleanup.unshift(async () => {
    await review.stop();
    fake.stop();
    db.close();
  });
  db.query(
    `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
      source_branch, target_branch, updated_date, on_dashboard, followed)
    VALUES ('PROJ', 'tests', 2, 'T', '', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $h, $h, 'feature', 'main', 1000, 1, 1)`,
  ).run({ h: "a".repeat(40) });
  const json = async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "PUT") => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const put = (repos: unknown, path = PUT) => json<unknown>(path, { repos });
  const listed = async () => (await json<InstructionRepoDto[]>("/api/instructions")).body.find((r) => r.repo === "tests")?.read;
  // The forge reads since the last call.
  let seen = 0;
  const reads = () => {
    const out = fake.requests.slice(seen);
    seen = fake.requests.length;
    return out;
  };
  return { fake, db, json, put, listed, reads };
}

describe("PUT /api/repos/:project/:repo/read-repos (AC-B417)", () => {
  test("saves the list, GET /api/instructions returns it, and only new entries get one repository GET", async () => {
    const s = await setup();
    expect(await s.listed()).toEqual([]);
    s.reads();
    expect(await s.put([entry("app"), entry("locked")])).toEqual({ status: 200, body: [entry("app"), entry("locked")] });
    expect(s.reads()).toEqual([`GET ${APP_PATH}`, "GET /rest/api/1.0/projects/PROJ/repos/locked"]);
    expect(await s.listed()).toEqual([entry("app"), entry("locked")]);
    // The stored entries get no new read. The list order is the saved order.
    expect(await s.put([entry("lib"), entry("locked"), entry("app")])).toEqual({
      status: 200,
      body: [entry("lib"), entry("locked"), entry("app")],
    });
    expect(s.reads()).toEqual(["GET /rest/api/1.0/projects/PROJ/repos/lib"]);
    // An instructions PUT keeps the list.
    const instr = { target: false, local: [], extra: "KEEP" };
    expect(await s.json("/api/repos/PROJ/tests/instructions", instr)).toEqual({ status: 200, body: instr });
    expect(await s.listed()).toEqual([entry("lib"), entry("locked"), entry("app")]);
    expect(s.reads()).toEqual([]);
  });

  test("Remove of an entry that the token can no longer read still works; adding it again gets 409", async () => {
    const s = await setup();
    expect((await s.put([entry("app"), entry("lib")])).status).toBe(200);
    delete s.fake.routes[key("GET", APP_PATH)];
    s.reads();
    expect(await s.put([entry("lib")])).toEqual({ status: 200, body: [entry("lib")] });
    expect(await s.put([])).toEqual({ status: 200, body: [] });
    expect(s.reads()).toEqual([]);
    expect(await s.put([entry("app")])).toEqual({ status: 409, body: { error: "Your token cannot read PROJ/app, or it does not exist." } });
    expect(await s.listed()).toEqual([]);
  });

  test("each refusal gives its status and sentence, in the order of section 7.2, and saves nothing", async () => {
    const s = await setup();
    const eleven = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"].map((r) => entry(r));
    const refused = (status: number, error: string) => ({ status, body: { error } });
    // An unknown PR repository comes first, even with a bad body.
    expect(await s.put([entry("../x")], "/api/repos/PROJ/nope/read-repos")).toEqual(refused(404, "Repository not found."));
    expect(await s.put([entry("../x")])).toEqual(refused(400, "Invalid repository name."));
    expect(await s.put([entry("app", "")])).toEqual(refused(400, "Invalid repository name."));
    expect(await s.json(PUT, { list: [] })).toEqual(refused(400, "Invalid repository name."));
    expect(await s.put([...eleven.slice(0, 10), entry("bad name")])).toEqual(refused(400, "Invalid repository name."));
    expect(await s.put(eleven)).toEqual(refused(400, "The list holds at most 10 repositories."));
    expect(await s.put([entry("app"), entry("tests"), entry("app")])).toEqual(
      refused(400, "PROJ/tests is the repository of the pull request."),
    );
    expect(await s.put([entry("app"), entry("lib"), entry("app")])).toEqual(refused(400, "PROJ/app is in the list twice."));
    expect(await s.put([entry("lib"), entry("gone")])).toEqual(refused(409, "Your token cannot read PROJ/gone, or it does not exist."));
    s.fake.routes[key("GET", APP_PATH)] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
    expect(await s.put([entry("app")])).toEqual(refused(409, "Your token cannot read PROJ/app, or it does not exist."));
    s.fake.routes[key("GET", APP_PATH)] = { status: 500, body: { errors: [{ message: "Boom" }] } };
    expect(await s.put([entry("app")])).toEqual(refused(502, "Could not read PROJ/app on Bitbucket."));
    expect(await s.listed()).toEqual([]);
    // Ten entries fit.
    for (const r of eleven) repoWrites(s.fake, "PROJ", r.repo);
    expect((await s.put(eleven.slice(0, 10))).status).toBe(200);
    expect(await s.listed()).toEqual(eleven.slice(0, 10));
    // Each forge call of the route is a GET.
    expect(s.reads().filter((r) => !r.startsWith("GET "))).toEqual([]);
  });
});

describe("GET /api/tasks/repos?access=read (linked-repos.md section 7.2)", () => {
  test("lists the readable repositories; without access it keeps the writable list", async () => {
    const s = await setup();
    const read = await s.json<TaskRepoListDto>("/api/tasks/repos?access=read");
    expect(read.status).toBe(200);
    expect(read.body.complete).toBe(true);
    expect(read.body.repos.map((x) => `${x.project}/${x.repo}`).sort()).toEqual(["PROJ/app", "PROJ/lib", "PROJ/locked", "PROJ/tests"]);
    const write = await s.json<TaskRepoListDto>("/api/tasks/repos");
    expect(write.body.repos.map((x) => `${x.project}/${x.repo}`).sort()).toEqual(["PROJ/app", "PROJ/lib", "PROJ/tests"]);
    expect(s.reads()).toEqual([
      "GET /rest/api/1.0/repos?permission=REPO_READ&start=0&limit=100",
      "GET /rest/api/1.0/repos?permission=REPO_WRITE&start=0&limit=100",
    ]);
    expect(await s.json("/api/tasks/repos?access=admin")).toEqual({ status: 400, body: { error: "Invalid repository search." } });
  });

  test("a cut readable list says complete false, as the writable list does", async () => {
    const s = await setup();
    // A page without isLastPage and without nextPageStart stops the list (provider.ts pages).
    const one = { slug: "app", name: "app", project: { key: "PROJ" }, links: { clone: [], self: [] } };
    s.fake.routes[key("GET", "/rest/api/1.0/repos")] = {
      status: 200,
      body: { size: 1, limit: 100, start: 0, isLastPage: false, values: [one] },
    };
    const read = await s.json<TaskRepoListDto>("/api/tasks/repos?access=read");
    expect(read).toEqual({ status: 200, body: { repos: [{ project: "PROJ", repo: "app" }], complete: false } });
  });

  test("q finds a repository past REPO_LIST_MAX with the projectkey and name filters, and keeps only keys that hold q", async () => {
    const s = await setup();
    // 1100 repositories in pages of the limit. The target is the last one. PROJ9/other-slug has the target name but another slug.
    const repo = (project: string, slug: string, name = slug) => ({
      slug,
      name,
      project: { key: project },
      links: { clone: [], self: [] },
    });
    const all = [
      ...Array.from({ length: 1098 }, (_, i) => repo("PROJ8", `bulk-${String(i).padStart(4, "0")}`)),
      repo("PROJ9", "other-slug", "repo_name"),
      repo("PROJ8", "repo_name"),
    ];
    s.fake.routes[key("GET", "/rest/api/1.0/repos")] = (req) => {
      const q = new URL(req.url).searchParams;
      const name = q.get("name")?.toLowerCase();
      const values = all.filter(
        (r) => (!q.get("projectkey") || r.project.key === q.get("projectkey")) && (!name || r.name.toLowerCase() === name),
      );
      const start = Number(q.get("start") ?? 0);
      const limit = Number(q.get("limit") ?? 25);
      const page = values.slice(start, start + limit);
      const last = start + limit >= values.length;
      return {
        status: 200,
        body: { size: page.length, limit, start, isLastPage: last, values: page, ...(!last && { nextPageStart: start + limit }) },
      };
    };
    const keys = (b: TaskRepoListDto) => b.repos.map((x) => `${x.project}/${x.repo}`);
    const cut = await s.json<TaskRepoListDto>("/api/tasks/repos?access=read");
    expect(cut.body.complete).toBe(false);
    expect(cut.body.repos.length).toBe(1000);
    expect(keys(cut.body)).not.toContain("PROJ8/repo_name");
    s.reads();
    const hit = await s.json<TaskRepoListDto>("/api/tasks/repos?access=read&q=%20PROJ8/REPO_NAME%20");
    expect(hit).toEqual({ status: 200, body: { repos: [{ project: "PROJ8", repo: "repo_name" }], complete: true } });
    expect(s.reads()).toEqual(["GET /rest/api/1.0/repos?permission=REPO_READ&projectkey=PROJ8&name=REPO_NAME&start=0&limit=100"]);
    // Text without a slash is the name. The server drops PROJ9/other-slug: its key does not hold the text.
    const byName = await s.json<TaskRepoListDto>("/api/tasks/repos?q=repo_name");
    expect(keys(byName.body)).toEqual(["PROJ8/repo_name"]);
    expect(s.reads()).toEqual(["GET /rest/api/1.0/repos?permission=REPO_WRITE&name=repo_name&start=0&limit=100"]);
    const invalid = { status: 400, body: { error: "Invalid repository search." } };
    expect(await s.json("/api/tasks/repos?q=a")).toEqual(invalid);
    expect(await s.json(`/api/tasks/repos?q=${"a".repeat(512)}`)).toEqual(invalid);
  });
});

describe("the branch rule of an entry (linked-repos.md section 8)", () => {
  test("a missing rule saves as default; a rule change of a stored entry gets no forge read; a bad rule gives 400", async () => {
    const s = await setup();
    s.reads();
    expect(await s.put([{ project: "PROJ", repo: "app" }])).toEqual({ status: 200, body: [entry("app")] });
    expect(s.reads()).toEqual([`GET ${APP_PATH}`]);
    expect(await s.put([entry("app", "PROJ", "sameBranch")])).toEqual({ status: 200, body: [entry("app", "PROJ", "sameBranch")] });
    expect(await s.put([entry("app", "PROJ", "jiraKey"), entry("lib")])).toEqual({
      status: 200,
      body: [entry("app", "PROJ", "jiraKey"), entry("lib")],
    });
    expect(s.reads()).toEqual(["GET /rest/api/1.0/projects/PROJ/repos/lib"]);
    expect(await s.listed()).toEqual([entry("app", "PROJ", "jiraKey"), entry("lib")]);
    expect(await s.put([{ ...entry("app"), rule: "newest" }])).toEqual({ status: 400, body: { error: "Invalid branch rule." } });
    expect(await s.listed()).toEqual([entry("app", "PROJ", "jiraKey"), entry("lib")]);
  });
});

describe("PUT /api/prs/:id/read-ref (linked-repos.md section 8)", () => {
  const BRANCHES = `${APP_PATH}/branches`;
  async function linked() {
    const s = await setup();
    repoWrites(s.fake, "PROJ", "app", { branches: ["feature/x", "feature/x-2", "dev"] });
    expect((await s.put([entry("app", "PROJ", "sameBranch"), entry("lib")])).status).toBe(200);
    const pr = (s.db.query("SELECT id FROM pull_request WHERE repo = 'tests'").get() as { id: number }).id;
    const ref = (body: unknown, id: number | string = pr) => s.json<unknown>(`/api/prs/${id}/read-ref`, body);
    const read = async () => (await s.json<PrDetail>(`/api/prs/${pr}`)).body.read;
    s.reads();
    return { ...s, pr, ref, read };
  }
  const listed = (app: string | null, lib: string | null = null): PrReadRepoDto[] => [
    { ...entry("app", "PROJ", "sameBranch"), override: app },
    { ...entry("lib"), override: lib },
  ];

  test("PrDetail.read lists the linked repositories; a set branch gets one branch search; null clears it with no forge read", async () => {
    const s = await linked();
    expect(await s.read()).toEqual(listed(null));
    expect(await s.ref({ project: "PROJ", repo: "app", branch: "feature/x" })).toEqual({ status: 200, body: listed("feature/x") });
    expect(s.reads()).toEqual([`GET ${BRANCHES}?filterText=feature%2Fx&boostMatches=true&orderBy=MODIFICATION&limit=25`]);
    expect(await s.read()).toEqual(listed("feature/x"));
    expect(await s.ref({ project: "PROJ", repo: "lib", branch: "main" })).toEqual({ status: 200, body: listed("feature/x", "main") });
    expect(await s.ref({ project: "PROJ", repo: "app", branch: "dev" })).toEqual({ status: 200, body: listed("dev", "main") });
    s.reads();
    expect(await s.ref({ project: "PROJ", repo: "app", branch: null })).toEqual({ status: 200, body: listed(null, "main") });
    expect(s.reads()).toEqual([]);
    expect(await s.read()).toEqual(listed(null, "main"));
    // A clear of a branch that is not set is no error.
    expect(await s.ref({ project: "PROJ", repo: "app", branch: null })).toEqual({ status: 200, body: listed(null, "main") });
    // A removed entry leaves PrDetail.read. Its row stays and applies again when the entry comes back.
    expect((await s.put([entry("app", "PROJ", "sameBranch")])).status).toBe(200);
    expect(await s.read()).toEqual(listed(null).slice(0, 1));
    expect((await s.put([entry("app", "PROJ", "sameBranch"), entry("lib")])).status).toBe(200);
    expect(await s.read()).toEqual(listed(null, "main"));
  });

  test("each refusal gives its status and sentence, in the order of spec.md section 6.34, and saves nothing", async () => {
    const s = await linked();
    const refused = (status: number, error: string) => ({ status, body: { error } });
    const app = (branch: string | null) => ({ project: "PROJ", repo: "app", branch });
    // An unknown PR comes first, even with a bad body.
    expect(await s.ref({ project: "../x" }, 999)).toEqual(refused(404, "Pull request not found."));
    expect(await s.ref(app("dev"), "abc")).toEqual(refused(400, "Invalid pull request ID."));
    expect(await s.ref({ project: "PROJ", repo: "app" })).toEqual(refused(400, "Give a repository and a branch name, or null."));
    expect(await s.ref({ project: "PROJ", repo: "../app", branch: "dev" })).toEqual(
      refused(400, "Give a repository and a branch name, or null."),
    );
    expect(await s.ref({ project: "PROJ", repo: "locked", branch: "bad..name" })).toEqual(
      refused(400, "PROJ/locked is not a linked repository of this pull request."),
    );
    expect(await s.ref({ project: "PROJ", repo: "tests", branch: null })).toEqual(
      refused(400, "PROJ/tests is not a linked repository of this pull request."),
    );
    for (const bad of ["bad..name", "-x", "a b", "x.lock", ""])
      expect(await s.ref(app(bad)), bad).toEqual(refused(400, "Invalid branch name."));
    expect(s.reads()).toEqual([]);
    // "feature" is a part of two names, but no branch has exactly that name.
    expect(await s.ref(app("feature"))).toEqual(refused(409, "PROJ/app has no branch feature."));
    s.fake.routes[key("GET", BRANCHES)] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
    expect(await s.ref(app("dev"))).toEqual(refused(409, "Your token cannot read PROJ/app, or it does not exist."));
    s.fake.routes[key("GET", BRANCHES)] = { status: 500, body: { errors: [{ message: "Boom" }] } };
    expect(await s.ref(app("dev"))).toEqual(refused(502, "Could not read the branches of PROJ/app on Bitbucket."));
    expect(await s.read()).toEqual(listed(null));
    expect(s.db.query("SELECT COUNT(*) AS n FROM pr_read_ref").get()).toEqual({ n: 0 });
    // Each forge call of the route is a GET of the branch search.
    const calls = s.reads();
    expect(calls.length).toBe(3);
    expect(calls.every((r) => r.startsWith(`GET ${BRANCHES}?`))).toBe(true);
  });
});
