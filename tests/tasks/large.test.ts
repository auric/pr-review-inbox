// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/self-approved-plans.md sections 3.2 and 5 (SA-2, AC-SA5 to AC-SA11) and large-repos.md (LG-1): a large plan that the user approves alone
// builds as stacked part PRs on the part engine. Part 1 starts from the target, part k builds on part k-1 and targets its branch, and each
// part takes the card of its slice and commits no plan file. Temp bare remotes, the fake Bitbucket, and the fake CLI. No test starts the real CLI or
// reaches a forge or Jira. Each push and PR write runs only on a route call, which stands for the user's click.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { git } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { createSyncEngine } from "../../src/server/sync/engine";
import { repoWaits } from "../../src/server/tasks/gates";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { createLoop } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { createPrOpener } from "../../src/server/tasks/pr";
import { resolveTaskRepos } from "../../src/server/tasks/repos";
import { stackParts } from "../../src/server/tasks/subtasks";
import { liveTaskPart } from "../../src/server/tasks/task-pr";
import { advancePart, RESTART_TEXT, recoverTasks, rowDto, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { commitStep, openWorktree, partDir } from "../../src/server/tasks/worktree";
import type { ApiError, TaskDto } from "../../src/shared/dto";
import { branchName, specResult, type TaskBlocked } from "../../src/shared/task";
import { rowStatus } from "../../src/shared/task-status";
import { FAKE_TOKEN, FAKE_USER, forgeMerge, key, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";
import { bareRepo, depsOf } from "./repos-fixture";
import { cleanup as fixtureCleanup, implement, multiTask, remoteCommit, WHO, write } from "./update-fixture";

for (const m of ["tasks/tasks", "tasks/loop", "tasks/pr", "tasks/subtasks", "tasks/task-pr", "tasks/schedule"])
  console.log(`large.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 240_000;
const KEY = "ABC-10";
const TITLE = "Speed up the cache";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const NAMES = ["one", "two", "three"];
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const CLEAN = { summary: "Fine.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] };
const NO_TEST = "Needs you: add a test command in More, Commands of this task. The build needs it to see red and green tests.";
// The repository max_open: neither TASK_DEFAULTS.maxOpen (2) nor MAX_OPEN_DEFAULT (3).
const REPO_MAX_OPEN = 4;
const BRANCHES = NAMES.map((name, i) => branchName("feature/", KEY, { kind: "part", n: i + 1, title: `Part ${name}` }));
const [B1, B2, B3] = BRANCHES as [string, string, string];

// The approved test command of the build: green when each tests/<name>.test.ts has a src/<name>.ts that holds "works", and no file under
// src/ holds a conflict marker.
const CHECK = `import { existsSync, readdirSync, readFileSync } from "node:fs";
const tests = existsSync("tests") ? readdirSync("tests").filter((f) => f.endsWith(".test.ts")) : [];
const bad = tests.filter((f) => {
  const src = "src/" + f.slice(0, -".test.ts".length) + ".ts";
  return !existsSync(src) || !readFileSync(src, "utf8").includes("works");
});
const marked = existsSync("src") && readdirSync("src").some((f) => readFileSync("src/" + f, "utf8").includes("<<<<<<<"));
console.log(bad.length || marked ? "FAIL " + bad.join(", ") : tests.length + " pass");
process.exit(bad.length || marked ? 1 : 0);
`;

const planPart = (n: number, name: string) => ({
  n,
  kind: "part",
  title: `Part ${name}`,
  goal: `The ${name} works.`,
  lines: 20,
  acceptance: [{ id: "A1", text: `The ${name} works.` }],
  tests: [{ test: `tests/${name}.test.ts`, proves: ["A1"] }],
  tasks: [{ id: "T1", title: `Write ${name}`, files: [`src/${name}.ts`], run: [`tests/${name}.test.ts`], done: "The test passes." }],
});
const SPEC = specResult.parse({
  ...echoSpec(),
  title: TITLE,
  map: NAMES.map((name) => ({ path: `src/${name}.ts`, line: null, symbol: "", kind: "change", what: `The ${name}.` })),
  parts: NAMES.map((name, i) => planPart(i + 1, name)),
});

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  await fixtureCleanup();
});

const until = async (f: () => Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("Timed out.");
    await Bun.sleep(50);
  }
};

// The git argv of the app while a test runs. Each push of the app is one argv.
function spyGit() {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git") calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  cleanup.unshift(() => {
    (Bun as { spawn: unknown }).spawn = spawn;
  });
  return {
    calls,
    pushes: () => calls.filter((a) => a[1]?.startsWith("--git-dir=") && a[2] === "push"),
    merges: () => calls.filter((a) => a.includes("merge") && a.includes("--no-ff")),
  };
}

// AC-SA10: no push argv has a force flag or a "+" refspec, and each push after the first push of a branch leases the commit of the push
// before it.
function noForce(pushes: string[][], before: Map<string, string>) {
  const last = new Map(before);
  for (const a of pushes) {
    expect(a.filter((x) => x === "--force" || x === "-f" || x.startsWith("--force-if-includes") || x === "--mirror")).toEqual([]);
    const refspec = a.at(-1) as string;
    expect(refspec.startsWith("+")).toBe(false);
    const [commit, ref] = refspec.split(":") as [string, string];
    const branch = ref.replace(/^refs\/heads\//, "");
    expect(a).toContain(`--force-with-lease=refs/heads/${branch}:${last.get(branch) ?? ""}`);
    last.set(branch, commit);
  }
}

// ---------- The plan screen and the build through the app routes ----------

// A task ABC-10 with a large plan of three parts in spec_draft. subtasks: a task that builds its Jira sub-tasks (size small).
async function planned(o: { subtasks?: boolean; approved?: boolean } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-sa2-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  const file = (path: string, text: string) => ({ path: `repo/${path}`, text });
  runner.write({
    fixture: claudeStream(root, "sa2", "claude-synthetic/review-flat.jsonl"),
    seq: {
      "implement:build": NAMES.map((n) => ({
        writes: [file(`tests/${n}.test.ts`, `test("${n}", () => {});\n`), file(`src/${n}.ts`, `export const ${n} = "todo";\n`)],
        ticks: { path: "*", ids: ["*"] },
      })),
      "implement:fix": NAMES.map((n) => ({ writes: [file(`src/${n}.ts`, `export const ${n} = "works";\n`)] })),
      review: [{ review: CLEAN }],
    },
  });
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo");
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, taskPlanCheck: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir: dataDir, secrets, jiraSecrets: createSecrets(null, "jira-token") });
  const live = createLive();
  const review = createReviewJobs({
    settings,
    live,
    dataDir,
    runnerCommand: runner.command,
    repoRemote: async () => ({ url: r.remote, config: [] }),
    listTools: stubListTools,
    claudeConfigDir: join(root, "no-claude-config"),
  });
  const db = review.open() as Database;
  const sync = createSyncEngine({ settings, live });
  sync.syncNow = async () => {};
  const app = createApp({ port: PORT, token: SESSION, live, settings, review, sync });
  cleanup.unshift(async () => {
    await review.stop();
    fake.stop();
    db.close();
  });
  const { base } = await taskCache(dataDir, r.remote);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env: r.env });
  await git(["-C", clone, "config", "user.name", WHO.name], { env: r.env });
  await git(["-C", clone, "config", "user.email", WHO.email], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, max_open, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, 400, $max, 1, 1)`,
  ).run({ commands: JSON.stringify(commands), max: REPO_MAX_OPEN });
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const size = o.subtasks ? "small" : "large";
  const docs = { ...renderDocs(KEY, TITLE, size, plan), version: 1, parsed: plan, approved: o.approved ?? false };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          subtasks, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, $title, 'spec_draft', $size, 'claude', 'main', $base, $dir, $docs, $estimate, $subtasks, 1, 1)
        RETURNING id`,
      )
      .get({
        key: KEY,
        title: TITLE,
        size,
        base,
        dir: `specs/${KEY}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
        subtasks: o.subtasks ? 1 : 0,
      }) as { id: number }
  ).id;
  const json = async <T>(path: string, body?: unknown) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const get = async () => (await json<TaskDto>(`/api/tasks/${task}`)).body;
  const approve = async (body: Record<string, unknown>) =>
    json<TaskDto & ApiError>(`/api/tasks/${task}/plan`, { version: (await get()).version, commands: ["t"], prefix: "feature/", ...body });
  const settle = async () => {
    await until(async () => {
      const t = await get();
      return !t.working && !t.steps.some((s) => s.state === "running" || s.state === "waiting");
    });
    return get();
  };
  const remote = async (args: string[]) => (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
  // The paths and subjects of a part branch on the server since from.
  const changed = async (from: string, branch: string) => (await remote(["diff", "--name-only", from, `refs/heads/${branch}`])).split("\n");
  const subjects = async (from: string, branch: string) =>
    (await remote(["log", "--reverse", "--format=%s", `${from}..refs/heads/${branch}`])).split("\n");
  return { root, r, db, w, base, task, json, get, approve, settle, remote, changed, subjects };
}

const partOf = (t: TaskDto, ord: number) => t.parts.find((p) => p.ord === ord) as TaskDto["parts"][number];

describe("the plan review choice (self-approved-plans.md section 3.2)", () => {
  test(
    "AC-SA7, AC-SP2: review with a small plan gives 400; review on a task with sub-tasks gives 400, also while it builds",
    async () => {
      const s = await planned();
      // spec-pr-path.md section 2: medium takes the plan review choice too.
      for (const review of ["self", "spec-pr"])
        expect(await s.approve({ size: "small", review })).toMatchObject({
          status: 400,
          body: { error: "Only a medium or large plan takes a plan review choice." },
        });
      const t = await s.get();
      expect([t.state, t.plan?.approved, t.settings.planReview]).toEqual(["spec_draft", false, undefined]);

      const sub = await planned({ subtasks: true });
      const SUB = "A task with sub-tasks builds one PR per sub-task. It takes no plan review.";
      expect(await sub.approve({ size: "small", review: "self" })).toMatchObject({ status: 400, body: { error: SUB } });
      sub.db.query("UPDATE task SET state = 'implementing' WHERE id = $id").run({ id: sub.task });
      expect(await sub.approve({ size: "small", review: "spec-pr" })).toMatchObject({ status: 400, body: { error: SUB } });
      expect(sub.w.writes).toEqual([]);
    },
    SLOW,
  );

  // spec-pr-path.md section 3.2 (AC-SP1, AC-SP4): APPROVE with spec-pr goes to implementing and writes the spec part. The stack test
  // covers self. tests/tasks/spec-pr.test.ts covers the spec part build.
  test(
    "AC-SA6, AC-SP4: large with review spec-pr or with no review goes to implementing with the spec part and the stack",
    async () => {
      for (const body of [{ review: "spec-pr" }, {}]) {
        const s = await planned();
        const pr = await s.approve({ size: "large", ...body });
        expect([pr.status, pr.body.state, pr.body.plan?.approved, pr.body.settings.planReview]).toEqual([
          200,
          "implementing",
          true,
          "spec-pr",
        ]);
        expect(pr.body.parts.map((p) => [p.ord, p.kind])).toEqual([
          [0, "spec"],
          [1, "single"],
          [2, "single"],
          [3, "single"],
        ]);
        expect(s.w.writes).toEqual([]);
      }
    },
    SLOW,
  );
});

describe("the stack build (self-approved-plans.md sections 5.2 to 5.6)", () => {
  test(
    "part 2 starts on top of part 1",
    async () => {
      const s = await planned();
      // AC-SA5: the approval writes one row per plan part, keys [], and the stack links. Nothing goes to Bitbucket.
      const ok = await s.approve({ size: "large", review: "self" });
      expect([ok.status, ok.body.state, ok.body.size, ok.body.plan?.approved]).toEqual([200, "implementing", "large", true]);
      expect([ok.body.settings.planReview, ok.body.settings.maxOpen]).toEqual(["self", REPO_MAX_OPEN]);
      const [id1, id2] = ok.body.parts.map((p) => p.id) as [number, number, number];
      expect(ok.body.parts.map((p) => [p.ord, p.keys, p.branch, p.baseBranch, p.start, p.after, p.specDir, p.state])).toEqual([
        [1, [], B1, "main", "base", null, `specs/${KEY}/part-1/`, "planned"],
        [2, [], B2, B1, "stack", id1, `specs/${KEY}/part-2/`, "planned"],
        [3, [], B3, B2, "stack", id2, `specs/${KEY}/part-3/`, "planned"],
      ]);
      expect(s.w.writes).toEqual([]);

      // AC-SA8: part 1 builds from the fetched head of the target. Part 2 waits for a review of part 1, part 3 for part 2.
      const built = await s.settle();
      expect(built.parts.map((p) => [p.ord, p.state, p.wait])).toEqual([
        [1, "self_reviewed", null],
        [2, "planned", `Waits for a review of ${KEY} (1 of 3).`],
        [3, "planned", `Waits for a review of ${KEY} (2 of 3).`],
      ]);
      expect([partOf(built, 1).baseBranch, s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: id1 })]).toEqual([
        "main",
        { base_commit: s.base },
      ]);
      expect(s.w.writes).toEqual([]);

      // The user opens the PR of part 1. It targets the target branch.
      const one = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${id1}/pr`, { version: built.version, reviewers: [] });
      expect([one.status, one.body.state]).toEqual([200, "implementing"]);
      const p1 = partOf(one.body, 1);
      const pushed1 = p1.pushed as string;
      const pr1 = s.w.prs.get(p1.remotePr as number);
      expect(pr1?.toRef.id).toBe("refs/heads/main");
      expect(pr1?.fromRef.id).toBe(`refs/heads/${B1}`);
      // AC-SA9, self-approved-plans.md section 7: part 1 commits no plan file. Its PR text holds the card of its own slice, and each
      // commit and the PR title name the part.
      expect((await s.changed(s.base, B1)).filter((f) => f.startsWith("specs/"))).toEqual([]);
      expect(await s.subjects(s.base, B1)).toEqual([`${KEY} (part 1 of 3): Part one`]);
      expect(pr1?.title).toBe(`${KEY} (part 1 of 3): Part one`);
      expect(pr1?.description).toContain("Tasks:\n- T1.1 ");
      expect(pr1?.description).not.toContain("T2.1");
      expect(pr1?.description).not.toContain("The plan:");
      expect(pr1?.description).toContain(`${KEY} (1 of 3): this PR · ${KEY} (2 of 3): next, builds on this PR · ${KEY} (3 of 3): next`);
      expect(pr1?.description).toContain(`Please keep this branch until ${KEY} (2 of 3) moves to the new target.`);
      expect(pr1?.description).not.toContain("Parent:");
      expect(liveTaskPart(s.db, p1.pr as number)?.plan).toEqual([]);
      expect(s.w.writes).toHaveLength(1);

      // AC-SA8: part 2 still waits for the review of part 1. "Start now" overrides the wait.
      expect(partOf(one.body, 2).wait).toBe(`Waits for a review of ${KEY} (1 of 3).`);
      const start = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${id2}/start`, { version: one.body.version, override: true });
      expect(start.status).toBe(202);
      const two = await s.settle();
      expect(two.parts.map((p) => [p.ord, p.state])).toEqual([
        [1, "pr_open"],
        [2, "self_reviewed"],
        [3, "planned"],
      ]);
      // Part 2 branches from the pushed head of part 1, and its base branch is the branch of part 1.
      const p2 = partOf(two, 2);
      const base2 = s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: p2.id }) as { base_commit: string };
      expect([p2.baseBranch, base2.base_commit]).toEqual([B1, pushed1]);

      // Its PR targets the branch of part 1, and its text lists the parts with the keep-branch sentence.
      const opened = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${p2.id}/pr`, { version: two.version, reviewers: [] });
      expect([opened.status, opened.body.state]).toEqual([200, "implementing"]);
      const pr2 = s.w.prs.get(partOf(opened.body, 2).remotePr as number);
      expect(pr2?.toRef.id).toBe(`refs/heads/${B1}`);
      expect(await s.remote(["merge-base", `refs/heads/${B2}`, pushed1])).toBe(pushed1);
      expect((await s.changed(pushed1, B2)).filter((f) => f.startsWith("specs/"))).toEqual([]);
      expect(await s.subjects(pushed1, B2)).toEqual([`${KEY} (part 2 of 3): Part two`]);
      expect(pr2?.title).toBe(`${KEY} (part 2 of 3): Part two`);
      expect(pr2?.description).toContain(
        `${KEY} (1 of 3): #${p1.remotePr} (in review) · ${KEY} (2 of 3): this PR · ${KEY} (3 of 3): next, builds on this PR`,
      );
      expect(pr2?.description).toContain(`Please keep this branch until ${KEY} (3 of 3) moves to the new target.`);
      expect(pr2?.description).not.toContain("Parent:");
      expect(s.w.writes).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "a restart between two parts gives a reason only when part 2 can start; Continue builds part 2",
    async () => {
      const s = await planned();
      await s.approve({ size: "large", review: "self" });
      const built = await s.settle();
      const one = partOf(built, 1);
      const opened = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${one.id}/pr`, { version: built.version, reviewers: [] });
      expect(opened.status).toBe(200);
      const quiet = await s.settle();
      // Part 2 waits for the review of part 1.
      recoverTasks(s.db);
      expect([(await s.get()).blocked, (await s.get()).version]).toEqual([null, quiet.version]);
      // The sync wrote the passed gate, and the app stopped before part 2 started.
      const gate = { task: s.task, version: quiet.version, part: one.id };
      expect(advancePart(s.db, gate, { type: "GATE_PASSED" }, { gate: true }).status).toBe(200);
      recoverTasks(s.db);
      const cut = await s.get();
      expect([cut.working, cut.blocked]).toMatchObject([false, { kind: "error", cause: "restart", step: null, text: RESTART_TEXT(null) }]);
      expect((await s.json(`/api/tasks/${s.task}/resume`, { version: cut.version })).status).toBeLessThan(300);
      const two = await s.settle();
      expect([two.blocked, two.parts.map((p) => p.state)]).toEqual([null, ["approved", "self_reviewed", "planned"]]);
    },
    SLOW,
  );
});

// ---------- Updates, merges, Skip, and Drop on stored part rows ----------

// A task ABC-10 as the approval and the build leave it: part 1 built and open into main, part 2 on top of part 1, part 3 planned on top of
// part 2. b: part 2 open into part 1's branch, built with no PR, or planned. subtasks: a task with the sub-tasks ABC-11 to ABC-13 instead.
async function stacked(o: { b: "open" | "built" | "planned"; subtasks?: boolean }) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-sa2s-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  runner.write({ fixture: claudeStream(root, "sa2s", "claude-synthetic/review-flat.jsonl"), seq: { review: [{ review: CLEAN }] } });
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo");
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, taskPlanCheck: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir: dataDir, secrets, jiraSecrets: createSecrets(null, "jira-token") });
  const live = createLive();
  const jobs = createReviewJobs({
    settings,
    live,
    dataDir,
    runnerCommand: runner.command,
    repoRemote: async () => ({ url: r.remote, config: [] }),
    listTools: stubListTools,
    claudeConfigDir: join(root, "no-claude-config"),
  });
  const db = jobs.open() as Database;
  const loop = createLoop({ review: jobs, settings, live });
  jobs.onStop(() => loop.shutdown());
  const prs = createPrOpener({ review: jobs, settings, live, working: loop.running, syncNow: () => {} });
  cleanup.push(async () => {
    await prs.shutdown();
    await jobs.stop();
    fake.stop();
    db.close();
  });
  const { base } = await taskCache(dataDir, r.remote);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env: r.env });
  await git(["-C", clone, "config", "user.name", WHO.name], { env: r.env });
  await git(["-C", clone, "config", "user.email", WHO.email], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, 400, 1, 1)`,
  ).run({ commands: JSON.stringify(commands) });
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const size = o.subtasks ? "small" : "large";
  const docs = { ...renderDocs(KEY, TITLE, size, plan), version: 1, parsed: plan, approved: true };
  const taskSettings = { branchPrefix: "feature/", existing: "continue", maxOpen: 3, ...(!o.subtasks && { planReview: "self" }) };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          settings_json, subtasks, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, $title, 'implementing', $size, 'claude', 'main', $base, $dir, $docs, $estimate, $settings, $subtasks,
          1, 1)
        RETURNING id`,
      )
      .get({
        key: KEY,
        title: TITLE,
        size,
        base,
        dir: `specs/${KEY}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
        settings: JSON.stringify(taskSettings),
        subtasks: o.subtasks ? 1 : 0,
      }) as { id: number }
  ).id;
  // The stack rows of the approval, or the rows of three sub-tasks that build on each other.
  const rows = o.subtasks
    ? NAMES.map((name, i) => {
        const key = `ABC-1${i + 1}`;
        const branch = branchName("feature/", key, { kind: "small", title: `Part ${name}` });
        return { keys: [key], branch, specDir: `specs/${key}/` };
      })
    : stackParts({ key: KEY, target_branch: "main", spec_dir: `specs/${KEY}/` }, SPEC.parts, "feature/");
  const ids: number[] = [];
  for (const [i, p] of rows.entries())
    ids.push(
      (
        db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, after_part, spec_dir,
              created_at, updated_at)
            VALUES ($task, $ord, 'single', $title, $branch, $base, 'planned', $keys, $start, $after, $dir, 1, 1) RETURNING id`,
          )
          .get({
            task,
            ord: i + 1,
            title: `Part ${NAMES[i]}`,
            branch: p.branch,
            base: rows[i - 1]?.branch ?? "main",
            keys: JSON.stringify(p.keys),
            start: i ? "stack" : "base",
            after: ids[i - 1] ?? null,
            dir: p.specDir,
          }) as { id: number }
      ).id,
    );
  const [pA, pB, pC] = ids as [number, number, number];
  const [A, B] = rows.map((p) => p.branch) as [string, string];
  const t = () => taskRow(db, task) as TaskRow;
  const part = (id: number) =>
    db.query("SELECT * FROM task_part WHERE id = $id").get({ id }) as {
      id: number;
      state: string;
      branch: string;
      base_branch: string;
      base_commit: string | null;
      after_part: number | null;
      head: string | null;
      pushed: string | null;
      pr: number | null;
      remote_pr: number | null;
    };
  const wt = (ord: number, branch: string, from: string) =>
    openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task, ord, branch, base: from });
  const built = (id: number, head: string, commit: string) =>
    db.query("UPDATE task_part SET head = $head, base_commit = $commit, state = 'self_reviewed' WHERE id = $id").run({ id, head, commit });
  const open = async (id: number) => {
    const res = await prs.open(db, task, id, { version: t().version, reviewers: [] });
    if (res.status !== 200) throw new Error(`The PR of part ${id} did not open: ${JSON.stringify(res)}`);
  };
  // Part 1 adds src/a.txt with line 3 "a3". Part 2 changes line 3 to "b3" and adds src/b.txt.
  const lines = (third: string) => `${["line 1", "line 2", third, "line 4"].join("\n")}\n`;
  // part-session.md section 2.19: a part of a part plan commits no plan file. Its card stays outside the repository.
  const wa = await wt(1, A, base);
  await write(wa, { "src/a.txt": lines("a3") });
  const aHead = (await commitStep(wa, `${KEY}: Add a`, WHO, ["src/a.txt"])) as string;
  built(pA, aHead, base);
  await open(pA);
  let bHead: string | null = null;
  if (o.b !== "planned") {
    const wb = await wt(2, B, aHead);
    await write(wb, { "src/a.txt": lines("b3"), "src/b.txt": "b\n" });
    bHead = (await commitStep(wb, `${KEY}: Add b`, WHO, ["src/a.txt", "src/b.txt"])) as string;
    built(pB, bHead, aHead);
    if (o.b === "open") await open(pB);
  }
  const cache = cachePath(longPath(dataDir), { project: "PROJ", repo: "repo", id: task });
  const cacheGit = async (args: string[]) => (await git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env })).trim();
  const dto = () => taskDto(db, t());
  const blocked = () => {
    const b = t().blocked_json;
    return b === null ? null : (JSON.parse(b) as TaskBlocked);
  };
  const flow = () =>
    (
      db.query("SELECT kind, item, state FROM task_step WHERE task = $id ORDER BY id").all({ id: task }) as {
        kind: string;
        item: string;
        state: string;
      }[]
    )
      .filter((s) => !["push", "pr", "retarget"].includes(s.kind))
      .map((s) => `${s.kind}:${s.item ?? "-"}:${s.state}`);
  const v = () => ({ version: t().version });
  const prOf = (id: number) => w.prs.get(part(id).remote_pr as number);
  const lowerOfPart = (id: number) => dto().parts.find((p) => p.id === id)?.lower ?? null;
  // The sync marks the merge of part 1: the part state, else the synced PR state.
  const merged = (how: "part" | "pr") => {
    if (how === "pr") db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: part(pA).pr });
    else {
      const res = advancePart(db, { task, version: t().version, part: pA }, { type: "MERGED" });
      if (res.status !== 200) throw new Error(res.error);
    }
  };
  // Bitbucket merges the PR of part 1 into main.
  const mergeA = async (m: { squash: boolean }) => {
    const res = await forgeMerge(r, { target: "main", source: A, ...m });
    w.merge(part(pA).remote_pr as number, { activity: res.commit, parents: res.parents });
    return res;
  };
  return {
    r,
    db,
    w,
    loop,
    prs,
    base,
    task,
    pA,
    pB,
    pC,
    A,
    B,
    aHead,
    bHead,
    t,
    part,
    dto,
    blocked,
    flow,
    v,
    prOf,
    lowerOfPart,
    merged,
    mergeA,
    cacheGit,
  };
}

describe("updates and merges in a stack plan (self-approved-plans.md section 5.7)", () => {
  test(
    "AC-SA10: part 1 merged with a merge commit gives one PUT to main and no git merge",
    async () => {
      const s = await stacked({ b: "open" });
      await s.mergeA({ squash: false });
      s.merged("pr");
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: `${KEY} (1 of 3)`, how: "merge" });
      const writes = s.w.writes.length;
      const spy = spyGit();
      expect((await s.prs.move(s.db, s.task, s.pB, s.v())).status).toBe(202);
      expect(s.w.writes.slice(writes).map((x) => [x.method, x.body.toRef?.id])).toEqual([["PUT", "refs/heads/main"]]);
      expect(spy.calls.filter((a) => a.includes("merge") || a.includes("push") || a.includes("rebase"))).toEqual([]);
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
      expect([s.part(s.pB).base_branch, s.part(s.pB).base_commit]).toEqual(["main", s.aHead]);
    },
    SLOW,
  );

  test(
    "AC-PRG261: the move of a part without a PR ends the reason of its refused opening",
    async () => {
      const s = await stacked({ b: "built" });
      const note = "The PR of the part below is merged on Bitbucket now.";
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.pB, kind: "push", item: "PROJ/repo" }, 1), "failed", { notes: [note] }, 1);
      const row = () => s.dto().prs.find((r) => r.part === s.pB);
      expect([row()?.state, row()?.error]).toEqual(["failed", note]);
      await s.mergeA({ squash: false });
      s.merged("part");
      await s.loop.checkBases(s.db, s.task);
      expect((await s.prs.move(s.db, s.task, s.pB, s.v())).status).toBe(202);
      expect([row()?.state, row()?.error, row()?.baseBranch]).toEqual(["changed", null, "main"]);
      const last = s.dto().steps.find((x) => x.part === s.pB);
      expect([last?.kind, last?.state, last?.detail.notes]).toEqual(["retarget", "ok", [`Moved ${KEY} (2 of 3) from ${s.A} to main.`]]);
    },
    SLOW,
  );

  test(
    "AC-SA10: part 1 merged with a squash gives the three merges; no push after the first push has a force flag or a + refspec",
    async () => {
      const s = await stacked({ b: "open" });
      const d1 = await remoteCommit(s.r, "main", { "dev1.txt": "d1\n" }, "Develop one");
      const sq = await s.mergeA({ squash: true });
      const m1 = await remoteCommit(s.r, "main", { "dev2.txt": "d2\n" }, "Develop two");
      s.merged("part");
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: `${KEY} (1 of 3)`, how: "squash" });
      const spy = spyGit();
      expect((await s.loop.update(s.db, s.task, s.pB, s.v())).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      // Part 2 holds the last head of part 1, so step a is skipped. Then the base before S, S with -s ours, and the rest of the base.
      expect(spy.merges().map((a) => [a.includes("ours"), a.at(-1)])).toEqual([
        [false, d1],
        [true, sq.commit],
        [false, m1],
      ]);
      const head = s.part(s.pB).head as string;
      expect((await s.cacheGit(["diff", "--name-only", `${m1}...${head}`])).split("\n")).toEqual(["src/a.txt", "src/b.txt"]);
      expect((await s.prs.move(s.db, s.task, s.pB, { ...s.v(), push: true })).status).toBe(202);
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
      expect([s.part(s.pB).base_branch, s.part(s.pB).pushed]).toEqual(["main", head]);
      noForce(spy.pushes(), new Map([[s.B, s.bHead as string]]));
    },
    SLOW,
  );
});

describe("Skip and Drop in a stack plan (self-approved-plans.md section 5.8)", () => {
  test(
    "AC-SA11: a Drop of planned part 2 makes part 3 build on part 1",
    async () => {
      const s = await stacked({ b: "planned" });
      expect((await s.loop.drop(s.db, s.task, s.pB, s.v())).status).toBe(200);
      expect([s.part(s.pB).state, s.part(s.pC).after_part, s.part(s.pC).base_branch]).toEqual(["abandoned", s.pA, s.A]);
      await s.loop.idle(s.task);
      expect(s.dto().parts.find((p) => p.id === s.pC)?.wait).toBe(`Waits for a review of ${KEY} (1 of 3).`);
      // Start now: part 3 branches from the pushed head of part 1. No test command stops its build before any Claude step.
      s.db.query("UPDATE repo_task_settings SET commands_json = '[]'").run();
      expect(s.loop.startNow(s.db, s.task, s.pC, s.v()).status).toBe(202);
      await s.loop.idle(s.task);
      const c = s.part(s.pC);
      expect([c.state, c.base_branch, c.base_commit]).toEqual(["implementing", s.A, s.aHead]);
      expect(s.blocked()?.text).toBe(NO_TEST);
    },
    SLOW,
  );

  test(
    "AC-SA11: a Skip of built part 2 makes part 3 build on part 1",
    async () => {
      const s = await stacked({ b: "built" });
      expect((await s.loop.skip(s.db, s.task, s.pB, s.v())).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.part(s.pB).state, s.part(s.pC).after_part, s.part(s.pC).base_branch]).toEqual(["abandoned", s.pA, s.A]);
      expect(s.dto().parts.find((p) => p.id === s.pC)?.wait).toBe(`Waits for a review of ${KEY} (1 of 3).`);
    },
    SLOW,
  );

  test(
    "AC-SA11: a task with sub-tasks keeps the base start of a planned part on top of a dropped part",
    async () => {
      const s = await stacked({ b: "planned", subtasks: true });
      s.db.query("UPDATE repo_task_settings SET commands_json = '[]'").run();
      expect((await s.loop.drop(s.db, s.task, s.pB, s.v())).status).toBe(200);
      expect(s.part(s.pC).after_part).toBe(s.pB);
      await s.loop.idle(s.task);
      const c = s.part(s.pC);
      expect([c.state, c.base_branch, c.base_commit]).toEqual(["implementing", "main", s.base]);
      expect(s.blocked()?.text).toBe(NO_TEST);
    },
    SLOW,
  );
});

describe("a large task with several repositories (large-repos.md)", () => {
  // The reason that the app stored before large-repos.md LG-1.
  const OLD_REASON = {
    kind: "size",
    cause: "large_repos",
    step: null,
    text: "Needs you: large tasks change one repository for now. Make it medium, or split the task.",
  };
  const ALL = { path: "*", ids: ["*"] };
  const app = (name: string, text = "works") => ({ path: `repo/src/${name}.ts`, text: `export const ${name} = "${text}";\n` });
  const lib = (n: number) => ({ path: "repo/lib/lib.c", text: `int lib = ${n};\n` });

  // An approved large plan of count stacked parts in PROJ/app with the submodule PROJ/lib. The plan names no file of lib, and no part started.
  async function several(seq: NonNullable<Parameters<typeof multiTask>[0]>["seq"], count = 2) {
    const s = await multiTask({ forge: true, built: false, seq });
    const spec = specResult.parse({ ...SPEC, parts: NAMES.slice(0, count).map((name, i) => planPart(i + 1, name)) });
    const plan = toPlan(
      spec,
      s.base,
      NAMES.slice(0, count).map(() => false),
      [],
    );
    const docs = { ...renderDocs(s.t().key, TITLE, "large", plan), version: 1, parsed: plan, approved: true };
    s.db
      .query("UPDATE task SET size = 'large', docs_json = $docs, settings_json = $settings WHERE id = $id")
      .run({ id: s.task, docs: JSON.stringify(docs), settings: JSON.stringify({ planReview: "self", maxOpen: REPO_MAX_OPEN }) });
    const ids: number[] = [];
    for (const [i, p] of stackParts(s.t(), plan.parts, "feature/").entries())
      ids.push(
        (
          s.db
            .query(
              `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, after_part, spec_dir,
                created_at, updated_at)
              VALUES ($task, $ord, 'single', $title, $branch, $base, 'planned', '[]', $start, $after, $dir, 1, 1) RETURNING id`,
            )
            .get({
              task: s.task,
              ord: i + 1,
              title: `Part ${NAMES[i]}`,
              branch: p.branch,
              base: "main",
              start: i ? "stack" : "base",
              after: ids[i - 1] ?? null,
              dir: p.specDir,
            }) as { id: number }
        ).id,
      );
    const [p1, p2, p3] = ids as [number, number, number];
    const v = () => ({ version: s.t().version });
    const dto = () => taskDto(s.db, s.t());
    const at = (id: number) => dto().parts.find((p) => p.id === id) as TaskDto["parts"][number];
    const prs = (id: number) =>
      dto()
        .prs.filter((r) => r.part === id)
        .map((r) => [r.repo, r.role, r.state]);
    const opener = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
    const open = async (id: number) => {
      const rows = dto().prs.flatMap((r) => (r.part === id ? [{ taskRepo: r.taskRepo, reviewers: [] }] : []));
      expect((await opener.openRows(s.db, s.task, id, { ...v(), rows })).status).toBe(202);
      await opener.idle(s.task);
    };
    const build = async () => {
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
    };
    // The app has no Git name, so the task stops at the commit, after the green checks: the place of the old size check. Then the task gets
    // the old reason.
    const user = (name: string) => git(["-C", join(s.root, "clone"), "config", "user.name", name], { env: s.m.app.env });
    const oldStop = async (run: () => Promise<void> | void) => {
      await user("");
      await run();
      await s.loop.idle(s.task);
      expect(s.blocked()?.text).toBe("Needs you: set user.name and user.email in your git config.");
      await user(WHO.name);
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(OLD_REASON) });
      expect(dto().blocked).toEqual({ kind: "size", step: null, text: OLD_REASON.text });
    };
    const resume = async () => {
      expect(s.loop.resume(s.db, s.task, v()).status).toBe(200);
      await s.loop.idle(s.task);
    };
    const runs = (mode: string) => s.runCalls().filter((c) => s.modeOf(c) === mode).length;
    // The routes and the sync engine of the app, as after its start. cycle: one sync cycle.
    const start = () => {
      s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = {
        status: 200,
        body: { size: 0, limit: 100, start: 0, isLastPage: true, values: [] },
      };
      const sync = createSyncEngine({ settings: s.settings, live: s.live });
      const web = createApp({ port: PORT, token: SESSION, live: s.live, settings: s.settings, review: s.jobs, sync });
      cleanup.unshift(() => sync.stop());
      const post = async (path: string, input = {}) => {
        const body = JSON.stringify({ ...v(), ...input });
        const r = await web.request(`${ORIGIN}/api/tasks/${s.task}${path}`, { method: "POST", headers: HEADERS, body });
        return [r.status, ((await r.json()) as Partial<ApiError>).error] as const;
      };
      return { cycle: () => sync.syncNow(), post };
    };
    const git1 = async (repo: "app" | "lib", ...args: string[]) =>
      (await git(["--git-dir", s.m[repo].remote, ...args], { env: s.m[repo].env })).trim();
    // The PR of a part on the fake Bitbucket.
    const prAt = (repo: "app" | "lib", id: number) => {
      const row = dto().prs.find((r) => r.part === id && r.repo === repo);
      const pr = s.m.forges[repo]?.prs.get(row?.remotePr as number);
      if (!row || !pr) throw new Error(`Part ${id} has no PR in ${repo}.`);
      return { row, pr };
    };
    const merge = async (repo: "app" | "lib", id: number, squash: boolean) => {
      const { pr } = prAt(repo, id);
      const source = pr.fromRef.id.replace("refs/heads/", "");
      pr.fromRef.latestCommit = await git1(repo, "rev-parse", source);
      const m = await forgeMerge(s.m[repo], { target: pr.toRef.id.replace("refs/heads/", ""), source, squash });
      s.m.forges[repo]?.merge(pr.id, { activity: m.commit, parents: m.parents });
      return m.commit;
    };
    const approve = (id: number) => {
      const { pr } = prAt("app", id);
      const user = pr.author.user;
      pr.reviewers = [{ user: { ...user, name: "ann", slug: "ann" }, role: "REVIEWER", approved: true, status: "APPROVED" }];
      pr.updatedDate++;
    };
    const point = async (id: number) => {
      const lib = prAt("lib", id).row.id as number;
      expect((await opener.pointer(s.db, s.task, lib, v())).status).toBe(202);
      await opener.idle(s.task);
    };
    const reached = (id: number, state: string) =>
      until(async () => {
        if (s.blocked()) throw new Error(s.blocked()?.text);
        return at(id).state === state;
      });
    const built = (id: number) => reached(id, "self_reviewed");
    // The kinds of the waits that make the task "Needs you" in the inbox.
    const needs = () => rowDto(s.db, s.t(), null).progress.waits.map((w) => w.kind);
    const more = { start, git1, prAt, merge, approve, point, reached, built, needs, opener };
    return { ...s, ...more, p1, p2, p3, v, dto, at, prs, open, build, oldStop, resume, runs };
  }

  // The waits of part 2 for the library change of part 1 (large-repos.md section 7.4).
  const WAIT = {
    open: "Waits for the PROJ/lib change of TU-1 (1 of 2) to merge.",
    declined: "Waits: the PROJ/lib PR of TU-1 (1 of 2) is declined. Reopen it, or tell Claude to take its change back and push.",
    pointer: "Waits until TU-1 (1 of 2) points at the merged commit of PROJ/lib.",
    review: "Waits for a review of TU-1 (1 of 2).",
  };
  // Part 1 changes app and lib, and its PRs are open. two: the files of part 2.
  async function libBelow(two = [app("two")]) {
    const s = await several({
      "implement:build": [
        { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
        { writes: two, ticks: ALL },
      ],
    });
    await s.build();
    await s.open(s.p1);
    return s;
  }

  test(
    "AC-LG1: a large plan that names a submodule file, or that has an added repository, passes the approval",
    async () => {
      for (const role of ["submodule", "added"]) {
        const s = await planned();
        s.db
          .query(
            `INSERT INTO task_repo (task, role, project, repo, path, depth, access, base_branch, base_commit, proposal, created_at)
            VALUES ($task, $role, 'PROJ', 'lib', $path, $depth, 'edit', 'main', $base, $proposal, 1)`,
          )
          .run({
            task: s.task,
            role,
            path: role === "added" ? null : "lib",
            depth: role === "added" ? 0 : 1,
            base: s.base,
            proposal: role === "added" ? "added" : null,
          });
        if (role === "submodule")
          s.db.query("UPDATE task SET docs_json = replace(docs_json, 'src/one.ts', 'lib/one.ts') WHERE id = $id").run({ id: s.task });
        const r = await s.approve({ size: "large", review: "self" });
        expect([r.status, r.body.state, r.body.parts?.length]).toEqual([200, "implementing", 3]);
      }
    },
    SLOW,
  );

  test(
    "AC-LG2, AC-LG13: part 1 commits a submodule change that the plan did not name; part 2 waits for its merge, and Start now answers 409",
    async () => {
      const s = await several({ "implement:build": [{ writes: [app("feature"), app("one"), lib(2)], ticks: ALL }] });
      await s.build();
      expect([s.blocked(), s.at(s.p1).state]).toEqual([null, "self_reviewed"]);
      expect(s.prs(s.p1)).toEqual([
        ["lib", "submodule", "changed"],
        ["app", "main", "changed"],
      ]);
      await s.open(s.p1);
      const branch = s.at(s.p1).branch;
      const remote = async (r: typeof s.m.app, args: string[]) => (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
      expect(await remote(s.m.lib, ["show", `${branch}:lib.c`])).toBe("int lib = 2;");
      // The main branch of part 1 points at the pushed commit of the library.
      expect(await remote(s.m.app, ["rev-parse", `${branch}:lib`])).toBe(await remote(s.m.lib, ["rev-parse", branch]));

      const before = s.t().version;
      expect(s.loop.startNow(s.db, s.task, s.p2, s.v())).toMatchObject({ status: 409, error: WAIT.open });
      expect([s.blocked(), s.t().version, s.at(s.p2).state, s.at(s.p2).wait]).toEqual([null, before, "planned", WAIT.open]);
    },
    SLOW,
  );

  for (const squash of [false, true])
    test(
      `AC-LG8, AC-LG9, AC-LG12, AC-LG16: part 2 waits for the ${squash ? "squash " : ""}merge and for the pointer, starts once by itself, and each of its diffs holds only its own change`,
      async () => {
        const s = await libBelow([app("two"), { path: "repo/lib/two.c", text: "int two;\n" }]);
        const web = s.start();
        s.approve(s.p1);
        await web.cycle();
        expect([s.at(s.p1).state, s.at(s.p2).wait, s.needs()]).toEqual(["approved", WAIT.open, []]);

        // Only the library PR merged, so no part changed.
        const merged = await s.merge("lib", s.p1, squash);
        await web.cycle();
        expect([s.at(s.p2).wait, s.needs()]).toEqual([WAIT.pointer, ["pointer"]]);
        expect(await web.post(`/parts/${s.p2}/start`, { override: true })).toEqual([409, WAIT.pointer]);

        await s.point(s.p1);
        const [branch1, branch2] = [s.at(s.p1).branch, s.at(s.p2).branch];
        const head1 = s.at(s.p1).head as string;
        expect(s.at(s.p2).state).toBe("planned");
        await Promise.all([web.cycle(), web.cycle()]);
        await s.built(s.p2);
        await web.cycle();
        expect([s.runs("build"), s.at(s.p2).baseBranch]).toEqual([2, branch1]);
        await s.open(s.p2);
        // Part 2 started on the commit of part 1 that points at the merged library commit.
        expect(await s.git1("app", "merge-base", branch1, branch2)).toBe(head1);
        expect(await s.git1("app", "rev-parse", `${head1}:lib`)).toBe(merged);
        expect((await s.git1("lib", "log", "--format=%P", `main..${branch2}`)).split("\n")).toEqual([merged]);
        expect(await s.git1("lib", "diff", "--name-only", `main...${branch2}`)).toBe("two.c");
        expect(s.prAt("lib", s.p2).pr.toRef.id).toBe("refs/heads/main");

        // The main PR of part 1 merges, and part 2 updates and moves to the target.
        await s.merge("app", s.p1, squash);
        await web.cycle();
        await until(async () => s.at(s.p2).lower !== null);
        expect(s.at(s.p1).state).toBe("merged");
        expect((await s.loop.update(s.db, s.task, s.p2, s.v())).status).toBe(202);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
        expect((await s.opener.move(s.db, s.task, s.p2, { ...s.v(), push: true })).status).toBe(202);
        await s.opener.idle(s.task);
        expect(s.prAt("app", s.p2).pr.toRef.id).toBe("refs/heads/main");
        expect((await s.git1("app", "diff", "--name-only", `main...${branch2}`)).split("\n")).toEqual(["lib", "src/two.ts"]);
        expect(await s.git1("lib", "diff", "--name-only", `main...${branch2}`)).toBe("two.c");
        expect(await s.git1("app", "rev-parse", `${branch2}:lib`)).toBe(await s.git1("lib", "rev-parse", branch2));
      },
      SLOW,
    );

  for (const squash of [false, true])
    test(
      `AC-LG10, AC-LG14: the main PR of part 1 merges first; part 2 waits for the ${squash ? "squash " : ""}merge of the library, also when it comes while the app is off`,
      async () => {
        const s = await libBelow([app("two"), { path: "repo/lib/two.c", text: "int two;\n" }]);
        let web = s.start();
        await s.merge("app", s.p1, squash);
        await web.cycle();
        recoverTasks(s.db);
        expect([s.at(s.p1).state, s.blocked(), s.at(s.p2).wait]).toEqual(["merged", null, WAIT.open]);
        // The app is off during the merge.
        await s.merge("lib", s.p1, squash);
        recoverTasks(s.db);
        web = s.start();
        expect(s.at(s.p2).wait).toBe(WAIT.open);
        await web.cycle();
        await s.built(s.p2);
        expect([s.runs("build"), s.at(s.p2).baseBranch]).toEqual([2, "main"]);
        await s.open(s.p2);
        const branch = s.at(s.p2).branch;
        expect((await s.git1("app", "diff", "--name-only", `main...${branch}`)).split("\n")).toEqual(["lib", "src/two.ts"]);
        // The target points at the task branch commit of part 1, which holds the change of the library.
        const [gitlink, head] = [await s.git1("app", "rev-parse", "main:lib"), await s.git1("lib", "rev-parse", branch)];
        expect(await s.git1("lib", "rev-parse", `${head}~1`)).toBe(gitlink);
        expect(await s.git1("lib", "diff", "--name-only", "main", await s.git1("lib", "merge-tree", "--write-tree", "main", head))).toBe(
          "two.c",
        );
      },
      SLOW,
    );

  test(
    "AC-LG11, AC-LG15: a library change that part 1 gets later holds part 3 and stops the update of part 2; both go on after its merge",
    async () => {
      const s = await several(
        {
          "implement:build": [
            { writes: [app("feature"), app("one")], ticks: ALL },
            { writes: [app("two"), { path: "repo/lib/two.c", text: "int two;\n" }], ticks: ALL },
            { writes: [app("three")], ticks: ALL },
          ],
          "implement:instruct": [{ writes: [lib(3)] }],
        },
        3,
      );
      await s.build();
      await s.open(s.p1);
      expect(s.loop.startNow(s.db, s.task, s.p2, s.v()).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.at(s.p2).state, s.at(s.p2).start]).toEqual(["self_reviewed", "stack"]);
      expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "Change lib." }).status).toBe(202);
      await s.loop.idle(s.task);
      await s.open(s.p1);
      expect((await s.opener.pushNow(s.db, s.task, s.p1, s.v())).status).toBe(202);
      await s.opener.idle(s.task);
      expect(s.at(s.p3).wait).toBe("Waits for the PROJ/lib change of TU-1 (1 of 3) to merge.");

      const heads = () => s.dto().prs.map((r) => [r.repo, r.part, r.head]);
      const before = heads();
      const point = 'In TU-1 (1 of 3), click "Point PROJ/app at the merged commit". Then update again.';
      const update = async (hint?: string) => {
        expect((await s.loop.update(s.db, s.task, s.p2, s.v())).status).toBe(202);
        await s.loop.idle(s.task);
        if (!hint) return expect(s.blocked()).toBeNull();
        expect(s.blocked()?.text).toContain(`does not contain. Click "Stop" in More, then "Continue". ${hint}`);
        expect(heads()).toEqual(before);
        // Each step that the text names.
        expect(s.loop.stop(s.db, s.task, s.v()).status).toBe(200);
        await s.resume();
        expect(s.blocked()).toBeNull();
      };
      await update(`Merge the PROJ/lib PR of TU-1 (1 of 3). ${point}`);
      const web = s.start();
      const merged = await s.merge("lib", s.p1, true);
      await web.cycle();
      await update(point);
      await s.point(s.p1);
      await update();
      const head = (repo: string) => s.dto().prs.find((r) => r.part === s.p2 && r.repo === repo)?.head as string;
      const { wt } = await s.tree("lib");
      if (!wt) throw new Error("lib has no worktree.");
      expect((await git([`--git-dir=${wt.admin}`, "diff", "--name-only", merged, head("lib")], { env: wt.env })).trim()).toBe("two.c");
      // The library change of part 2 has no PR yet.
      expect(s.at(s.p3).wait).toBe("Waits for the PROJ/lib change of TU-1 (2 of 3) to merge.");
    },
    SLOW,
  );

  // tests/tasks/landed.test.ts has the grid of merge kinds and commits of colleagues.
  for (const [squash, foreign] of [
    [true, true],
    [false, false],
  ] as const)
    test(
      `AC-LG64: main has app of part 1 before the ${squash ? "squash " : ""}merge of the next library PR${foreign ? ", and commits of a colleague" : ""}: the stop names its clicks, and then part 2 moves to main`,
      async () => {
        const s = await several({
          "implement:build": [
            { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
            { writes: [app("two"), { path: "repo/lib/two.c", text: "int two;\n" }], ticks: ALL },
          ],
          "implement:instruct": [{ writes: [lib(3)] }],
        });
        await s.build();
        await s.open(s.p1);
        s.approve(s.p1);
        const web = s.start();
        await s.merge("lib", s.p1, squash);
        await web.cycle();
        await s.point(s.p1);
        await web.cycle();
        await s.built(s.p2);
        await s.open(s.p2);
        expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "Change lib again." }).status).toBe(202);
        await s.loop.idle(s.task);
        await until(async () => {
          await web.cycle();
          return s.dto().prs.some((r) => r.part === s.p1 && r.repo === "lib" && r.state === "changed");
        });
        await s.open(s.p1);
        await s.merge("app", s.p1, squash);
        await web.cycle();
        await until(async () => s.at(s.p1).state === "merged");

        const heads = () =>
          s
            .dto()
            .prs.filter((r) => r.part === s.p2)
            .map((r) => r.head);
        const before = heads();
        const update = async () => {
          await s.loop.idle(s.task);
          await s.loop.checkBases(s.db, s.task);
          expect(await s.loop.update(s.db, s.task, s.p2, s.v())).toMatchObject({ status: 202 });
          await s.loop.idle(s.task);
          return s.blocked()?.text;
        };
        const clear = async () => {
          expect(heads()).toEqual(before);
          expect(s.loop.resume(s.db, s.task, { ...s.v(), option: "leave" }).status).toBe(200);
          expect(s.blocked()).toBeNull();
        };
        expect(await update()).toEndWith(
          `points lib at a commit that the PROJ/lib task branch does not contain. Click "Leave it" in More. Merge the PROJ/lib PR of TU-1 (1 of 2). Then update again. The branch is as it was.`,
        );
        await clear();
        if (foreign) await remoteCommit(s.m.lib, "main", { "ada.c": "int ada;\n" }, "By a colleague");
        await s.merge("lib", s.p1, squash);
        await web.cycle();
        expect(await update()).toBeUndefined();
        expect((await s.opener.move(s.db, s.task, s.p2, { ...s.v(), push: true })).status).toBe(202);
        await s.opener.idle(s.task);
        const branch = s.at(s.p2).branch;
        const pin = await s.git1("app", "rev-parse", `${branch}:lib`);
        expect([s.at(s.p2).baseBranch, pin]).toEqual(["main", await s.git1("lib", "rev-parse", branch)]);
        expect((await s.git1("lib", "ls-tree", "--name-only", pin)).split("\n")).toEqual([
          ".gitmodules",
          ...(foreign ? ["ada.c"] : []),
          ...["deep", "lib.c", "two.c"],
        ]);
        expect(await s.git1("lib", "show", `${pin}:lib.c`)).toBe("int lib = 3;");
        expect(await s.git1("lib", "diff", "--name-only", `main...${branch}`)).toBe("two.c");
      },
      SLOW,
    );

  test(
    "AC-LG14: the stored reason of the old button goes at the app start, and part 2 starts by itself; one Continue ends it too",
    async () => {
      const s = await libBelow();
      const old = (cause?: string) =>
        s.db.query("UPDATE task SET blocked_json = $b, version = version + 1 WHERE id = $id").run({
          id: s.task,
          b: JSON.stringify({
            kind: "error",
            ...(cause && { cause }),
            step: null,
            part: s.p2,
            text: "Needs you: TU-1 (2 of 2) builds on TU-1 (1 of 2), which also changes PROJ/lib. Let TU-1 (2 of 2) wait for the merge of TU-1 (1 of 2).",
          }),
        });
      old();
      expect(s.loop.resume(s.db, s.task, s.v()).status).toBeLessThan(300);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.at(s.p2).state, s.at(s.p2).wait]).toEqual([null, "planned", WAIT.open]);

      for (const cause of [undefined, "lower_repo"]) {
        old(cause);
        recoverTasks(s.db);
        await s.start().cycle();
        expect([s.blocked(), s.at(s.p2).wait]).toEqual([null, WAIT.open]);
      }
      await s.merge("lib", s.p1, false);
      const web = s.start();
      await web.cycle();
      recoverTasks(s.db);
      expect([s.blocked(), s.at(s.p2).wait]).toEqual([null, WAIT.pointer]);
      await s.point(s.p1);
      old();
      recoverTasks(s.db);
      const last = s.start();
      await last.cycle();
      expect([s.blocked(), s.at(s.p2).wait]).toEqual([null, WAIT.review]);
      // "Start now" beside the sync starts the part once.
      s.approve(s.p1);
      const [started] = await Promise.all([last.post(`/parts/${s.p2}/start`, { override: true }), last.cycle(), last.cycle()]);
      expect([202, 409]).toContain(started[0]);
      await s.built(s.p2);
      await last.cycle();
      expect(s.runs("build")).toBe(2);
    },
    SLOW,
  );

  test(
    "AC-LG14: a part that waits for the merge of part 1 after the old click waits for its library change too, then starts from the target",
    async () => {
      const s = await libBelow();
      s.db.query("UPDATE task_part SET start_mode = 'merge' WHERE id = $id").run({ id: s.p2 });
      const web = s.start();
      await web.cycle();
      expect(s.at(s.p2).wait).toBe("Waits for TU-1 (1 of 2) to merge.");
      // The sync asks only a building task without a reason.
      const asks = (set: string) => {
        s.db.query("SAVEPOINT asks").run();
        s.db.query(`UPDATE task SET ${set}`).run();
        const ids = repoWaits(s.db);
        s.db.query("ROLLBACK TO asks").run();
        s.db.query("RELEASE asks").run();
        return ids;
      };
      expect(repoWaits(s.db)).toEqual([s.task]);
      for (const set of [
        `blocked_json = '{"kind":"error","step":null,"text":"x"}'`,
        "state = 'stopped'",
        "state = 'done'",
        "state = 'ready'",
      ])
        expect([set, asks(set)]).toEqual([set, []]);
      await s.merge("app", s.p1, false);
      await web.cycle();
      expect(s.at(s.p2).wait).toBe(WAIT.open);
      await s.merge("lib", s.p1, false);
      await web.cycle();
      await s.built(s.p2);
      expect(s.at(s.p2).baseBranch).toBe("main");
    },
    SLOW,
  );

  test(
    "table 7.3: a declined library PR holds part 2 until it opens again; after the merge of part 1 it holds nothing",
    async () => {
      const s = await libBelow();
      const { pr } = s.prAt("lib", s.p1);
      let web = s.start();
      // The sync reads a declined PR again only after some minutes, or after a start of the app.
      const set = async (state: string) => {
        pr.state = state;
        pr.updatedDate++;
        web = s.start();
        await web.cycle();
      };
      await set("DECLINED");
      expect(s.at(s.p2).wait).toBe(WAIT.declined);
      expect(await web.post(`/parts/${s.p2}/start`, { override: true })).toEqual([409, WAIT.declined]);
      await set("OPEN");
      expect(s.at(s.p2).wait).toBe(WAIT.open);
      await set("DECLINED");
      await s.merge("app", s.p1, false);
      await web.cycle();
      await s.built(s.p2);
      expect(s.at(s.p2).baseBranch).toBe("main");
    },
    SLOW,
  );

  test(
    "AC-LG9: the update of part 1 takes the merged pointer from the target; part 2 waits for its push",
    async () => {
      const s = await libBelow();
      const web = s.start();
      const merged = await s.merge("lib", s.p1, false);
      await web.cycle();
      await remoteCommit(s.m.app, "main", { lib: { gitlink: merged } });
      expect((await s.loop.update(s.db, s.task, s.p1, s.v())).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      s.approve(s.p1);
      await web.cycle();
      await until(async () => s.at(s.p2).wait !== null || s.at(s.p2).state !== "planned");
      // The pushed branch of part 1 still points at the old library commit.
      expect([s.at(s.p2).state, s.at(s.p2).wait]).toEqual([
        "planned",
        "Waits: TU-1 (1 of 2) builds on another commit of lib than this part needs. Merge the PR of TU-1 (1 of 2).",
      ]);
      expect((await s.opener.pushNow(s.db, s.task, s.p1, s.v())).status).toBe(202);
      await s.opener.idle(s.task);
      await web.cycle();
      await s.built(s.p2);
      const wt = s.at(s.p2);
      expect(await s.git1("app", "rev-parse", `${s.at(s.p1).branch}:lib`)).toBe(merged);
      expect([s.runs("build"), wt.baseBranch]).toEqual([2, s.at(s.p1).branch]);
      await s.open(s.p2);
      expect(await s.git1("app", "rev-parse", `${wt.branch}:lib`)).toBe(merged);
    },
    SLOW,
  );

  test(
    "AC-LG3: Continue on the stored old reason commits the kept work of a part in its build, also after a Stop",
    async () => {
      for (const stop of [false, true]) {
        const s = await several({ "implement:build": [{ writes: [app("feature"), app("one"), lib(2)], ticks: ALL }] });
        await s.oldStop(s.build);
        expect([s.at(s.p1).state, s.prs(s.p1)]).toEqual(["implementing", []]);
        if (stop) expect(s.loop.stop(s.db, s.task, s.v()).status).toBe(200);
        await s.resume();
        expect([s.blocked(), s.at(s.p1).state, s.runs("build")]).toEqual([null, "self_reviewed", 1]);
        expect(s.prs(s.p1).map((r) => r[0])).toEqual(["lib", "app"]);
      }
    },
    SLOW,
  );

  test(
    "AC-LG4: Continue on the stored old reason of a follow-up commits in its part, in implementing and in ready",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one")], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
        "implement:instruct": [{ writes: [lib(3)] }, { writes: [lib(4)] }],
      });
      await s.build();
      await s.open(s.p1);
      expect(s.loop.startNow(s.db, s.task, s.p2, s.v()).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.at(s.p1).state, s.at(s.p2).state]).toEqual(["pr_open", "self_reviewed"]);
      const head = s.at(s.p2).head;
      for (const [n, state] of [
        [3, "implementing"],
        [4, "ready"],
      ] as const) {
        if (state === "ready") await s.open(s.p2);
        expect(s.t().state).toBe(state);
        const before = s.at(s.p1).head;
        await s.oldStop(() => {
          expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "Change lib." }).status).toBe(202);
        });
        expect(s.at(s.p1).head).toBe(before);
        await s.resume();
        expect([s.blocked(), s.t().state, s.runs("instruct")]).toEqual([null, state, n - 2]);
        expect(s.at(s.p1).head).not.toBe(before);
        expect(s.prs(s.p1)[0]?.slice(0, 2)).toEqual(["lib", "submodule"]);
        // Part 2 is the newest built part, and it got no commit.
        expect([s.at(s.p2).head, s.prs(s.p2).map((r) => r[0])]).toEqual([head, ["app"]]);
      }
    },
    SLOW,
  );

  test(
    "AC-LG5: a run of a large part asks for a repository, and Add takes it into the part",
    async () => {
      const ask = implement({ done: false, needsRepo: { repo: "PROJ/tools", why: "The helper lives there." } });
      const s = await several({
        "implement:build": [
          { writes: [app("feature")], implement: ask },
          { writes: [app("one"), { path: "repos/PROJ/tools/tool.c", text: "int tool = 2;\n" }], ticks: ALL, implement: implement() },
        ],
      });
      const tools = await bareRepo(s.root, "tools", { "tool.c": "int tool;\n" });
      s.m.remotes.tools = tools.remote;
      repoWrites(s.fake, "PROJ", "tools", { remote: tools });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "repo", text: "Needs you: Claude needs another repository: PROJ/tools." });
      const step = s.blocked()?.step as number;
      const add = await s.loop.repoAsk(s.db, s.task, { ...s.v(), step, choice: "add", project: "PROJ", repo: "tools" });
      expect(add.status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.at(s.p1).state]).toEqual([null, "self_reviewed"]);
      expect(s.prs(s.p1)).toEqual([
        ["tools", "added", "changed"],
        ["app", "main", "changed"],
      ]);
    },
    SLOW,
  );

  // several with PROJ/tools as an added repository. ok: a colleague approves its PR of a part.
  async function withTools(seq: Parameters<typeof several>[0], count = 2) {
    const s = await several(seq, count);
    writeFileSync(join(s.root, "check.ts"), "process.exit(0);\n");
    const tools = await bareRepo(s.root, "tools", { "tool.c": "int tool;\n" });
    s.m.remotes.tools = tools.remote;
    const forge = repoWrites(s.fake, "PROJ", "tools", { remote: tools });
    s.db
      .query(
        `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, proposal, proposal_reason, created_at)
        VALUES ($task, 'added', 'PROJ', 'tools', 0, 'edit', 'main', 'added', 'x', 1)`,
      )
      .run({ task: s.task });
    await resolveTaskRepos(s.db, depsOf(s.m, s.dataDir), s.t(), s.base);
    const prOf = (id: number) => {
      const pr = forge.prs.get(s.dto().prs.find((r) => r.part === id && r.repo === "tools")?.remotePr as number);
      if (!pr) throw new Error(`Part ${id} has no PR in tools.`);
      return pr;
    };
    const ok = (id: number) => {
      const pr = prOf(id);
      pr.reviewers = [{ user: { ...pr.author.user, name: "ann", slug: "ann" }, role: "REVIEWER", approved: true, status: "APPROVED" }];
      pr.updatedDate++;
    };
    const mergeTools = async (id: number) => {
      const pr = prOf(id);
      const source = pr.fromRef.id.replace("refs/heads/", "");
      pr.fromRef.latestCommit = (await git(["--git-dir", tools.remote, "rev-parse", source], { env: tools.env })).trim();
      const m = await forgeMerge(tools, { target: "main", source, squash: true });
      forge.merge(pr.id, { activity: m.commit, parents: m.parents });
    };
    const git1 = async (repo: "app" | "lib" | "tools", ...args: string[]) =>
      repo === "tools" ? (await git(["--git-dir", tools.remote, ...args], { env: tools.env })).trim() : s.git1(repo, ...args);
    return { ...s, git1, prOf, ok, mergeTools };
  }
  const tool = { path: "repos/PROJ/tools/tool.c", text: "int tool = 2;\n" };

  for (const kind of ["stack", "merge", "sub-task"])
    test(
      `AC-LG17: part 1 changes only an added repository; after its merge, part 1 ends by itself and part 2 starts from the target (${kind})`,
      async () => {
        const s = await withTools({
          "implement:build": [
            { writes: [tool], ticks: ALL },
            { writes: [app("two")], ticks: ALL },
          ],
        });
        if (kind === "merge") s.db.query("UPDATE task_part SET start_mode = 'merge' WHERE id = $id").run({ id: s.p2 });
        if (kind === "sub-task") {
          s.db.query("UPDATE task SET size = 'small', subtasks = 1 WHERE id = $id").run({ id: s.task });
          for (const [id, k] of [
            [s.p1, "TU-2"],
            [s.p2, "TU-3"],
          ] as const)
            s.db
              .query("UPDATE task_part SET keys_json = $k, branch = $b WHERE id = $id")
              .run({ id, k: JSON.stringify([k]), b: `feature/${k}-part` });
        }
        await s.build();
        await s.open(s.p1);
        const web = s.start();
        s.ok(s.p1);
        await web.cycle();
        await s.mergeTools(s.p1);
        await web.cycle();
        // The base check of the cycle ends part 1, and the next cycle starts part 2.
        await s.reached(s.p1, "merged");
        await web.cycle();
        await s.built(s.p2);
        expect([s.at(s.p2).baseBranch, s.runs("build")]).toEqual(["main", 2]);
      },
      SLOW,
    );

  test(
    "AC-LG18: part 2 of 3 changes only an added repository; part 3 waits for part 1 and for the move of part 2, then starts from the target",
    async () => {
      const s = await withTools(
        {
          "implement:build": [
            { writes: [app("one")], ticks: ALL },
            { writes: [tool], ticks: ALL },
            { writes: [app("three")], ticks: ALL },
          ],
        },
        3,
      );
      await s.build();
      await s.open(s.p1);
      expect(s.loop.startNow(s.db, s.task, s.p2, s.v()).status).toBe(202);
      await s.loop.idle(s.task);
      await s.open(s.p2);
      const web = s.start();
      s.ok(s.p2);
      await web.cycle();
      await s.mergeTools(s.p2);
      await web.cycle();
      await s.loop.idle(s.task);
      // Part 2 pushed no branch in app, so only the merge of part 1 brings the code that part 3 needs.
      expect([s.blocked(), s.at(s.p3).state, s.at(s.p3).wait]).toEqual([null, "planned", "Waits for TU-1 (1 of 3) to merge."]);
      await s.merge("app", s.p1, false);
      await web.cycle();
      await until(async () => s.needs().includes("lower"));
      expect([s.at(s.p3).state, s.at(s.p3).wait]).toEqual(["planned", "Waits for TU-1 (2 of 3) to merge."]);
      expect((await web.post(`/parts/${s.p2}/move`))[0]).toBe(202);
      await web.cycle();
      await s.reached(s.p2, "merged");
      await web.cycle();
      await s.built(s.p3);
      expect(s.at(s.p3).baseBranch).toBe("main");
      await s.open(s.p3);
      expect(await s.git1("app", "show", `${s.at(s.p3).branch}:src/one.ts`)).toContain("works");
    },
    SLOW,
  );

  test(
    "AC-LG19, AC-LG21: a declined library PR is a wait of the user; a change that Claude took back frees part 2 after the push",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
        "implement:instruct": [{ writes: [lib(4)] }, { writes: [{ path: "repo/lib/lib.c", text: "int lib;\n" }] }],
      });
      await s.build();
      await s.open(s.p1);
      let web = s.start();
      const { pr } = s.prAt("lib", s.p1);
      s.approve(s.p1);
      pr.state = "DECLINED";
      pr.updatedDate++;
      await web.cycle();
      expect([s.at(s.p2).wait, s.needs()]).toEqual([WAIT.declined, ["other-declined"]]);
      expect(rowStatus(rowDto(s.db, s.t(), null))).toEqual({ text: "Needs you: a PR in another repository was declined", needsYou: true });
      const refs = () => (s.db.query("SELECT ref FROM task_event WHERE kind = 'needs_you'").all() as { ref: string }[]).map((e) => e.ref);
      await until(async () => refs().some((r) => r.includes(`${s.p1}:other-declined`)));

      const tell = async (text: string) => {
        expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text }).status).toBe(202);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
      };
      await tell("Change lib again.");
      expect(await web.post(`/parts/${s.p1}/push`)).toEqual([
        409,
        "PROJ/app waits, because the PR of PROJ/lib is declined and its new commits are not on the server. Open that PR again, or tell Claude to take the change of PROJ/lib back. Then try again.",
      ]);
      await tell("Take the lib change back.");
      expect(s.prAt("lib", s.p1).row.head).toBe(s.m.lib.base);
      // The pushed branch of part 1 still points at the declined change.
      await web.cycle();
      expect([s.at(s.p2).state, s.at(s.p2).wait, s.needs()]).toEqual(["planned", WAIT.declined, ["push"]]);
      const set = async (state: string) => {
        pr.state = state;
        pr.updatedDate++;
        web = s.start();
        await web.cycle();
      };
      await set("OPEN");
      expect(await web.post(`/parts/${s.p1}/push`)).toEqual([
        409,
        "The PR of PROJ/lib is open again, but this part took its change back. Decline that PR, then push again.",
      ]);
      await set("DECLINED");
      expect(await web.post(`/parts/${s.p1}/push`)).toEqual([202, undefined]);
      await web.cycle();
      await s.built(s.p2);
      const { branch } = s.at(s.p1);
      expect([s.at(s.p2).baseBranch, await s.git1("app", "rev-parse", `${branch}:lib`), s.needs()]).toEqual([
        branch,
        s.m.lib.base,
        ["open-pr"],
      ]);
    },
    SLOW,
  );

  for (const squash of [false, true])
    test(
      `AC-LG20, AC-LG22: Tell Claude changes the library again after its ${squash ? "squash " : ""}merge; part 2 waits, and app goes to the server only without that change`,
      async () => {
        const s = await several({
          "implement:build": [
            { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
            { writes: [app("two")], ticks: ALL },
          ],
          "implement:instruct": [{ writes: [lib(3)] }, { writes: [lib(2)] }],
        });
        await s.build();
        await s.open(s.p1);
        const web = s.start();
        const merged = await s.merge("lib", s.p1, squash);
        await web.cycle();
        await s.point(s.p1);
        const tell = async (text: string) => {
          expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text }).status).toBe(202);
          await s.loop.idle(s.task);
          expect(s.blocked()).toBeNull();
        };
        await tell("Change lib again.");
        s.approve(s.p1);
        await web.cycle();
        await s.loop.idle(s.task);
        const { branch } = s.at(s.p1);
        // library-again.md section 3: the change starts a new round, and its commits start at the merged commit.
        const row = () => s.db.query("SELECT * FROM task_pr WHERE part = $part").get({ part: s.p1 }) as { state: string; branch: string };
        expect(row()).toMatchObject({ state: "changed", branch: `${branch}-2`, base_commit: merged, remote_pr: null });
        expect([s.at(s.p2).state, s.at(s.p2).wait, s.needs()]).toEqual(["planned", WAIT.open, ["late-pr"]]);
        // The server of app does not point at a library commit that is in no PR.
        expect(await s.git1("app", "rev-parse", `${branch}:lib`)).toBe(merged);
        expect(await s.git1("lib", "for-each-ref", "--format=%(refname:short)", "refs/heads")).not.toContain(`${branch}-2`);
        // A round without a commit goes back to its merged PR.
        await tell("Take the new lib change back.");
        expect(s.prAt("lib", s.p1).row).toMatchObject({ state: "merged", remotePr: 101, head: merged, same: true });
        expect(row()).toMatchObject({ branch, earlier_json: null });
        expect(await web.post(`/parts/${s.p1}/push`)).toEqual([202, undefined]);
        await web.cycle();
        await s.built(s.p2);
        expect([s.at(s.p2).baseBranch, await s.git1("app", "rev-parse", `${branch}:lib`)]).toEqual([branch, merged]);
      },
      SLOW,
    );

  // Part 1 changes app and lib, and its library PR is declined. later: the messages after it, the first one takes the change back.
  async function declinedLib(later: { writes: { path: string; text: string }[] }[]) {
    const s = await several({
      "implement:build": [{ writes: [app("feature"), app("one"), lib(2)], ticks: ALL }],
      "implement:instruct": [{ writes: [{ path: "repo/lib/lib.c", text: "int lib;\n" }] }, ...later],
    });
    await s.build();
    await s.open(s.p1);
    const { pr } = s.prAt("lib", s.p1);
    let web = s.start();
    // The sync reads a declined PR again only after some minutes, or after a start of the app.
    const set = async (state: string) => {
      pr.state = state;
      pr.updatedDate++;
      web = s.start();
      await web.cycle();
    };
    await set("DECLINED");
    const send = async (text: string) => {
      expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text }).status).toBe(202);
      await s.loop.idle(s.task);
    };
    const tell = async (text: string) => {
      await send(text);
      expect(s.blocked()).toBeNull();
    };
    const push = () => web.post(`/parts/${s.p1}/push`);
    const row = () => s.prAt("lib", s.p1).row;
    const libHead = () => row().head as string;
    const { branch } = s.at(s.p1);
    // The files of the library PR on the server, and lib.c in it.
    const shown = async () => {
      const files = await s.git1("lib", "diff", "--name-only", `main...${branch}`);
      return [files.split("\n"), await s.git1("lib", "show", `${branch}:lib.c`), await s.git1("app", "rev-parse", `${branch}:lib`)];
    };
    const update = async (from?: "branch") => {
      expect((await s.loop.update(s.db, s.task, s.p1, s.v(), from)).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
    };
    return { ...s, set, send, tell, push, row, libHead, shown, update, branch };
  }
  const OK = [202, undefined] as const;

  test(
    "AC-LG23: take back, push, the PR opens again, an update from the base, a new library change: the push passes, and the PR shows only the new change",
    async () => {
      const s = await declinedLib([{ writes: [lib(5)] }]);
      await s.tell("Take the lib change back.");
      expect(await s.push()).toEqual(OK);
      await s.set("OPEN");
      const gitlink = await remoteCommit(s.m.lib, "main", { "base.c": "int base;\n" });
      await remoteCommit(s.m.app, "main", { lib: { gitlink } });
      await s.loop.checkBases(s.db, s.task);
      await s.update();
      await s.tell("Change lib in another way.");
      expect(s.row()).toMatchObject({ files: 1, lines: 2 });
      expect(await s.push()).toEqual(OK);
      expect(await s.shown()).toEqual([["lib.c"], "int lib = 5;", s.libHead()]);
    },
    SLOW,
  );

  test(
    "AC-LG23: the PR opens again before the new change, and a colleague pushed to it: the push waits for Get their commits, and nothing gets lost",
    async () => {
      const s = await declinedLib([{ writes: [lib(5)] }]);
      await s.tell("Take the lib change back.");
      await s.set("OPEN");
      const theirs = await remoteCommit(s.m.lib, s.branch, { "ada.c": "int ada;\n" });
      await s.tell("Change lib in another way.");
      const before = s.row().head;
      const refused = await s.push();
      expect([refused[0], await s.git1("lib", "rev-parse", s.branch)]).toEqual([409, theirs]);
      await s.loop.checkBases(s.db, s.task);
      await s.update("branch");
      expect(s.row().head).not.toBe(before);
      expect(await s.push()).toEqual(OK);
      expect(await s.shown()).toEqual([["ada.c", "lib.c"], "int lib = 5;", s.libHead()]);
    },
    SLOW,
  );

  test(
    "AC-LG23: a second take back after the new change goes to the start commit again, and the next change still goes out",
    async () => {
      const s = await declinedLib([
        { writes: [lib(5)] },
        { writes: [{ path: "repo/lib/lib.c", text: "int lib;\n" }] },
        { writes: [lib(6)] },
      ]);
      await s.tell("Take the lib change back.");
      await s.tell("Change lib in another way.");
      await s.set("OPEN");
      expect(await s.push()).toEqual(OK);
      await s.set("DECLINED");
      await s.tell("Take the lib change back again.");
      expect(s.row().head).toBe(s.m.lib.base);
      await s.tell("Change lib once more.");
      await s.set("OPEN");
      expect(await s.push()).toEqual(OK);
      expect(await s.shown()).toEqual([["lib.c"], "int lib = 6;", s.libHead()]);
    },
    SLOW,
  );

  test(
    "AC-LG23: the same with an added repository",
    async () => {
      const at = (text: string) => ({ path: tool.path, text });
      const s = await withTools({
        "implement:build": [{ writes: [app("feature"), tool], ticks: ALL }],
        "implement:instruct": [{ writes: [at("int tool;\n")] }, { writes: [at("int tool = 5;\n")] }],
      });
      await s.build();
      await s.open(s.p1);
      const row = () => s.dto().prs.find((r) => r.part === s.p1 && r.repo === "tools") as TaskDto["prs"][number];
      const pr = s.prOf(s.p1);
      let web = s.start();
      const step = async (state: string, text?: string) => {
        pr.state = state;
        pr.updatedDate++;
        web = s.start();
        await web.cycle();
        if (!text) return;
        expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text }).status).toBe(202);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
      };
      await step("DECLINED", "Take the tool change back.");
      expect(row().same).toBe(true);
      await step("OPEN", "Change the tool in another way.");
      expect(await web.post(`/parts/${s.p1}/push`)).toEqual(OK);
      const { branch } = s.at(s.p1);
      expect(await s.git1("tools", "diff", "--name-only", `main...${branch}`)).toBe("tool.c");
      expect(await s.git1("tools", "show", `${branch}:tool.c`)).toBe("int tool = 5;");
    },
    SLOW,
  );

  test(
    "AC-LG24: a commit by hand points a merged submodule at a commit of another branch on its server: the main repository goes out",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
        "implement:instruct": [{ writes: [app("more")] }],
      });
      await s.build();
      await s.open(s.p1);
      const web = s.start();
      await s.merge("lib", s.p1, true);
      await web.cycle();
      await s.point(s.p1);
      await s.git1("lib", "update-ref", "refs/heads/release", "refs/heads/main");
      const n = await remoteCommit(s.m.lib, "release", { "n.c": "int n;\n" });
      const dir = join(partDir(s.dataDir, s.db, s.task, 1), "repo");
      const { env } = gitSetup(longPath(s.dataDir));
      await git(["-C", join(dir, "lib"), "fetch", "-q", s.m.lib.remote, n], { env });
      await git(["-C", join(dir, "lib"), "merge", "-q", "--ff-only", n], { env });
      await git(["-C", dir, "-c", "user.name=Ada", "-c", "user.email=a@example.invalid", "commit", "-qam", "Move lib by hand"], { env });
      expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "App only." }).status).toBe(202);
      await s.loop.idle(s.task);
      const { branch } = s.at(s.p1);
      const old = await s.git1("lib", "rev-parse", branch);
      expect(await web.post(`/parts/${s.p1}/push`)).toEqual(OK);
      expect([await s.git1("app", "rev-parse", `${branch}:lib`), await s.git1("lib", "rev-parse", branch)]).toEqual([n, old]);
      // The commit is not in the base branch of lib, so part 2 waits for the merge of part 1.
      s.approve(s.p1);
      await web.cycle();
      await s.loop.idle(s.task);
      expect([s.at(s.p2).state, s.at(s.p2).wait, s.needs()]).toEqual(["planned", WAIT.open, []]);
      await s.merge("app", s.p1, false);
      await web.cycle();
      await s.built(s.p2);
      expect(s.at(s.p2).baseBranch).toBe("main");
    },
    SLOW,
  );

  for (const cut of ["before the main commit", "before the rows"])
    test(
      `AC-LG25: the commit step ends after the library went back to its start commit, ${cut}: the next steps go on from there`,
      async () => {
        const s = await declinedLib([{ writes: [lib(5)] }]);
        if (cut === "before the rows")
          s.db.run("CREATE TRIGGER cut BEFORE UPDATE OF head ON task_part BEGIN SELECT RAISE(ABORT, 'cut'); END");
        const spawn = Bun.spawn;
        let back = false;
        const restore = () => {
          (Bun as { spawn: unknown }).spawn = spawn;
        };
        cleanup.unshift(restore);
        (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: unknown) => {
          if (back && cut === "before the main commit" && cmd.includes("commit")) throw new Error("cut");
          back ||= cmd.includes("--soft");
          return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
        }) as unknown;
        await s.send("Take the lib change back.");
        expect([back, s.blocked() !== null, s.row().head === s.m.lib.base]).toEqual([true, true, false]);
        restore();
        s.db.run("DROP TRIGGER IF EXISTS cut");
        expect(s.loop.resume(s.db, s.task, s.v()).status).toBe(200);
        await s.loop.idle(s.task);
        expect([s.blocked(), await s.loop.dueWork(s.db, s.task, s.p1)]).toEqual([null, "checks"]);
        if (cut === "before the main commit") {
          expect(s.loop.resume(s.db, s.task, { ...s.v(), option: "checks", part: s.p1 }).status).toBe(202);
          await s.loop.idle(s.task);
          expect([s.blocked(), s.row().head, s.row().same]).toEqual([null, s.m.lib.base, true]);
          expect(await s.push()).toEqual(OK);
          expect(await s.git1("app", "rev-parse", `${s.branch}:lib`)).toBe(s.m.lib.base);
        }
        await s.tell("Change lib in another way.");
        await s.set("OPEN");
        expect(await s.push()).toEqual(OK);
        expect(await s.shown()).toEqual([["lib.c"], "int lib = 5;", s.libHead()]);
        // The app made each commit, so no step reports one by hand.
        expect(s.dto().steps.filter((x) => x.detail.foreign?.length)).toEqual([]);
      },
      SLOW,
    );

  test(
    "AC-LG26: the grant opens the PRs of part 1, holds nothing while part 2 waits for the library change, and opens part 2 after its build",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
      });
      s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json('true')) WHERE id = $id").run({ id: s.task });
      const web = s.start();
      await s.build();
      await s.reached(s.p1, "pr_open");
      s.approve(s.p1);
      await web.cycle();
      expect([s.at(s.p2).state, s.at(s.p2).wait, s.needs()]).toEqual(["planned", WAIT.open, []]);
      // The grant covers no push after the first one, so the user moves the pointer.
      await s.merge("lib", s.p1, true);
      await web.cycle();
      expect([s.at(s.p2).state, s.at(s.p2).wait, s.needs()]).toEqual(["planned", WAIT.pointer, ["pointer"]]);
      await s.point(s.p1);
      await web.cycle();
      await s.reached(s.p2, "pr_open");
      expect(s.prs(s.p2)).toEqual([["app", "main", "pr_open"]]);
      expect(s.runs("build")).toBe(2);
    },
    SLOW,
  );

  test(
    "AC-LG27: the user merged the library base by hand, and then reset the library to its start commit: no commit of the app drops the merged files",
    async () => {
      const s = await declinedLib([{ writes: [lib(5)] }]);
      const dir = join(partDir(s.dataDir, s.db, s.task, 1), "repo");
      const { env } = gitSetup(longPath(s.dataDir));
      const by = (at: string, ...args: string[]) =>
        git(["-C", at, "-c", "user.name=Ada", "-c", "user.email=a@example.invalid", ...args], { env });
      const inLib = (...args: string[]) => by(join(dir, "lib"), ...args);
      const checks = async () => {
        await by(dir, "commit", "-qam", "Point lib by hand");
        expect(s.loop.resume(s.db, s.task, { ...s.v(), option: "checks", part: s.p1 }).status).toBe(202);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
      };
      await s.set("OPEN");
      const theirs = await remoteCommit(s.m.lib, "main", { "ada.c": "int ada;\n" });
      await inLib("fetch", "-q", s.m.lib.remote, "main");
      await inLib("merge", "-q", "--no-edit", theirs);
      await checks();
      expect(await s.push()).toEqual(OK);
      const pushed = s.libHead();
      await s.set("DECLINED");
      await s.tell("Take the lib change back.");
      await inLib("reset", "-q", "--hard", s.m.lib.base);
      await checks();
      await s.set("OPEN");
      await s.tell("Change lib in another way.");
      expect(await s.push()).toEqual([409, `${s.branch} on the server has commits that this part does not have. Get them first.`]);
      // The way out that the page names.
      await s.loop.checkBases(s.db, s.task);
      expect((await s.loop.update(s.db, s.task, s.p1, s.v(), "branch")).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()?.text).toContain(`run git merge ${pushed.slice(0, 12)} in that folder, solve the conflicts, and commit.`);
      await inLib("merge", "-q", "--no-edit", pushed).catch(() => null);
      writeFileSync(join(dir, "lib", "lib.c"), lib(5).text);
      await inLib("commit", "-qam", "Merge by hand");
      expect((await s.loop.stop(s.db, s.task, s.v())).status).toBe(200);
      expect(s.loop.resume(s.db, s.task, s.v()).status).toBe(200);
      await s.loop.idle(s.task);
      await checks();
      expect(await s.push()).toEqual(OK);
      expect(await s.shown()).toEqual([["lib.c"], "int lib = 5;", s.libHead()]);
      expect(await s.git1("lib", "show", `${s.branch}:ada.c`)).toBe("int ada;");
    },
    SLOW,
  );

  test(
    "AC-LG27: a merge of the base that the app made in an update does not stop the join",
    async () => {
      const s = await declinedLib([{ writes: [lib(5)] }]);
      await s.set("OPEN");
      await remoteCommit(s.m.lib, "main", { "ada.c": "int ada;\n" });
      await s.loop.checkBases(s.db, s.task);
      await s.update();
      expect(await s.push()).toEqual(OK);
      await s.set("DECLINED");
      await s.tell("Take the lib change back.");
      expect(s.row().same).toBe(true);
      await s.tell("Change lib in another way.");
      await s.set("OPEN");
      expect(await s.push()).toEqual(OK);
      expect(await s.shown()).toEqual([["lib.c"], "int lib = 5;", s.libHead()]);
      expect(await s.git1("lib", "show", `${s.branch}:ada.c`)).toBe("int ada;");
    },
    SLOW,
  );

  for (const state of ["DECLINED", "OPEN"])
    test(
      `AC-LG28: the library change is taken back, its PR is ${state}, and an update moves the pointer: Undo brings back the row, the folder, and the pointer`,
      async () => {
        const s = await declinedLib([]);
        await s.tell("Take the lib change back.");
        expect(await s.push()).toEqual(OK);
        await s.set(state);
        const gitlink = await remoteCommit(s.m.lib, "main", { "base.c": "int base;\n" });
        await remoteCommit(s.m.app, "main", { lib: { gitlink } });
        const dir = join(partDir(s.dataDir, s.db, s.task, 1), "repo");
        const { env } = gitSetup(longPath(s.dataDir));
        const at = async () => [
          s.libHead(),
          (await git(["-C", join(dir, "lib"), "rev-parse", "HEAD"], { env })).trim(),
          (await git(["-C", dir, "rev-parse", "HEAD:lib"], { env })).trim(),
          s.row().same,
        ];
        const { base } = s.m.lib;
        expect(await at()).toEqual([base, base, base, true]);
        await s.loop.checkBases(s.db, s.task);
        await s.update();
        expect(await at()).toEqual([gitlink, gitlink, gitlink, true]);
        const undo = await s.loop.undoUpdate(s.db, s.task, s.p1, s.v());
        expect(undo).toMatchObject({ status: 200 });
        expect(await at()).toEqual([base, base, base, true]);
      },
      SLOW,
    );

  test(
    "AC-LG56: main of the library gets the new change as another commit: part 2 waits for the pointer, and then starts at a commit that the server has",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
        "implement:instruct": [{ writes: [lib(3)] }],
      });
      await s.build();
      await s.open(s.p1);
      s.approve(s.p1);
      const web = s.start();
      await s.merge("lib", s.p1, false);
      await web.cycle();
      await s.point(s.p1);
      expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "Change lib again." }).status).toBe(202);
      await s.loop.idle(s.task);
      const tip = await remoteCommit(s.m.lib, "main", { "lib.c": lib(3).text }, "By hand");
      for (let i = 0; i < 2; i++) {
        await web.cycle();
        await s.loop.checkBases(s.db, s.task);
        await s.loop.idle(s.task);
        expect([s.blocked(), s.at(s.p2).state, s.at(s.p2).wait]).toEqual([null, "planned", WAIT.pointer]);
      }
      const { id } = s.prAt("lib", s.p1).row;
      const r = await s.opener.pointer(s.db, s.task, id as number, s.v());
      const leave = "leave" in r ? r.leave?.head : undefined;
      expect((await s.opener.pointer(s.db, s.task, id as number, { ...s.v(), leave })).status).toBe(202);
      await s.opener.idle(s.task);
      await web.cycle();
      await s.built(s.p2);
      const { branch } = s.at(s.p1);
      expect([s.at(s.p2).baseBranch, await s.git1("app", "rev-parse", `${branch}:lib`)]).toEqual([branch, tip]);
    },
    SLOW,
  );

  test(
    "AC-LG42, AC-LG43: part 2 waits for PR 2 of the library, also a declined one, then for the pointer; then it starts by itself",
    async () => {
      const s = await several({
        "implement:build": [
          { writes: [app("feature"), app("one"), lib(2)], ticks: ALL },
          { writes: [app("two")], ticks: ALL },
        ],
        "implement:instruct": [{ writes: [lib(3)] }],
      });
      await s.build();
      await s.open(s.p1);
      s.approve(s.p1);
      let web = s.start();
      await s.merge("lib", s.p1, false);
      await web.cycle();
      await s.point(s.p1);
      expect(s.loop.instruct(s.db, s.task, { ...s.v(), part: s.p1, text: "Change lib again." }).status).toBe(202);
      await s.loop.idle(s.task);
      const waits = async (text: string) => {
        await web.cycle();
        await s.loop.idle(s.task);
        expect([s.blocked(), s.at(s.p2).state, s.at(s.p2).wait]).toEqual([null, "planned", text]);
      };
      await waits(WAIT.open);
      await s.open(s.p1);
      // The new link lines are a write of the main PR, and the fake then forgets its approval.
      s.approve(s.p1);
      await waits(WAIT.open);
      const { pr } = s.prAt("lib", s.p1);
      const set = (state: string) => {
        pr.state = state;
        pr.updatedDate++;
        web = s.start();
      };
      set("DECLINED");
      await waits(WAIT.declined);
      // The main PR is open, so the part does not end.
      expect(s.at(s.p1).state).toBe("approved");
      set("OPEN");
      await waits(WAIT.open);
      const merged = await s.merge("lib", s.p1, true);
      await waits(WAIT.pointer);
      await s.point(s.p1);
      await web.cycle();
      await s.built(s.p2);
      const { branch, head } = s.at(s.p1);
      expect([s.at(s.p2).baseBranch, await s.git1("app", "rev-parse", `${head}:lib`)]).toEqual([branch, merged]);
    },
    SLOW,
  );
});
