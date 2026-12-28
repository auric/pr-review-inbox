// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The fixture of spec-pr.test.ts (SP-1) and spec-edit.test.ts (SP-2) of docs/plans/review-v2/spec-pr-path.md section 5: a task ABC-10
// in spec_draft with a plan of three parts, the app routes, a temp bare remote, the fake Bitbucket, and the fake CLI. No test starts the
// real CLI or reaches a forge or Jira.
import type { Database } from "bun:sqlite";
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
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import type { ApiError, TaskDto } from "../../src/shared/dto";
import { branchName, specResult } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";
import { cleanup as fixtureCleanup, remoteCommit, WHO } from "./update-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
export const SLOW = 240_000;
export const KEY = "ABC-10";
export const TITLE = "Speed up the cache";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
export const NAMES = ["one", "two", "three"];
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
export const CLEAN = { summary: "Fine.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] };
export const REPO_MAX_OPEN = 4;
export const SPEC_BRANCH = branchName("feature/", KEY, { kind: "spec" });
export const MEDIUM_BRANCH = branchName("feature/", KEY, { kind: "small", title: TITLE });
export const BRANCHES = NAMES.map((name, i) => branchName("feature/", KEY, { kind: "part", n: i + 1, title: `Part ${name}` }));
export const [B1, B2, B3] = BRANCHES as [string, string, string];
export const PLAN = `${KEY} (plan)`;
// spec-pr-path.md section 4.2: the plan files of each level after PS9.
export const LEVEL_FILES = {
  medium: [`specs/${KEY}/brief.md`],
  large: [`specs/${KEY}/design.md`, `specs/${KEY}/spec.md`, `specs/${KEY}/tasks.md`],
};

// The approved test command: green when each tests/<name>.test.ts has a src/<name>.ts that holds "works".
export const CHECK = `import { existsSync, readdirSync, readFileSync } from "node:fs";
const tests = existsSync("tests") ? readdirSync("tests").filter((f) => f.endsWith(".test.ts")) : [];
const bad = tests.filter((f) => {
  const src = "src/" + f.slice(0, -".test.ts".length) + ".ts";
  return !existsSync(src) || !readFileSync(src, "utf8").includes("works");
});
console.log(bad.length ? "FAIL " + bad.join(", ") : tests.length + " pass");
process.exit(bad.length ? 1 : 0);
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
export const SPEC = specResult.parse({
  ...echoSpec(),
  title: TITLE,
  map: NAMES.map((name) => ({ path: `src/${name}.ts`, line: null, symbol: "", kind: "change", what: `The ${name}.` })),
  parts: NAMES.map((name, i) => planPart(i + 1, name)),
});

export const dirs: string[] = [];
export const cleanup: (() => Promise<void> | void)[] = [];
// The afterEach of each test file that uses this fixture.
export async function endTest() {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  await fixtureCleanup();
}

export const until = async (f: () => Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("Timed out.");
    await Bun.sleep(50);
  }
};

// The argv of each process that the app spawns while a test runs.
export function spySpawn() {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd)) calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  cleanup.unshift(() => {
    (Bun as { spawn: unknown }).spawn = spawn;
  });
  return calls;
}

// ---------- The plan approval and the spec part build through the app routes ----------

// A task ABC-10 in spec_draft with a plan of three parts. maxOpen: the repository max_open.
// budget: the repository line budget. prGrant: ReviewJobsOptions.prGrant of the first start. seq: more runs of the fake CLI. main: files of one more commit on main before the task base.
export async function planned(o: {
  size: "medium" | "large";
  maxOpen?: number;
  budget?: number;
  seq?: FakeScenario["seq"];
  main?: Record<string, string>;
  prGrant?: boolean;
}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-sp1-")));
  dirs.push(root);
  const r = await taskRemote(root);
  if (o.main) await remoteCommit(r, "main", o.main, "Add the plan");
  const runner = fakeRunner(root);
  const file = (path: string, text: string) => ({ path: `repo/${path}`, text });
  runner.write({
    fixture: claudeStream(root, "sp1", "claude-synthetic/review-flat.jsonl"),
    seq: {
      "implement:build": NAMES.map((n) => ({
        writes: [file(`tests/${n}.test.ts`, `test("${n}", () => {});\n`), file(`src/${n}.ts`, `export const ${n} = "todo";\n`)],
        ticks: { path: "*", ids: ["*"] },
      })),
      "implement:fix": NAMES.map((n) => ({ writes: [file(`src/${n}.ts`, `export const ${n} = "works";\n`)] })),
      review: [{ review: CLEAN }],
      ...o.seq,
    },
  });
  const spawned = spySpawn();
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo");
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, taskPlanCheck: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  let syncs = 0;
  // One start of the app on the data folder. prGrant: absent is the app as it ships.
  const boot = (prGrant?: boolean) => {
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
      prGrant,
    });
    const db = review.open() as Database;
    const sync = createSyncEngine({ settings, live });
    sync.syncNow = async () => {
      syncs++;
    };
    // The task part hook of the sync: the test calls it as a sync of the PR rows would.
    let synced: ((prs: number[]) => Promise<void> | void) | null = null;
    const onTaskPrs = sync.onTaskPrs.bind(sync);
    sync.onTaskPrs = (fn) => {
      synced = fn;
      onTaskPrs(fn);
    };
    const app = createApp({ port: PORT, token: SESSION, live, settings, review, sync });
    return { live, review, db, app, synced: (prs: number[]) => (synced as NonNullable<typeof synced>)(prs) };
  };
  let on = boot(o.prGrant);
  const { live, db } = on;
  const halt = async () => {
    await on.review.stop();
    on.db.close();
  };
  // The app stops and starts again on the same data. The db and live of the result belong to the first start.
  const restart = async () => {
    await halt();
    on = boot();
  };
  cleanup.unshift(async () => {
    await halt();
    fake.stop();
  });
  const { base } = await taskCache(dataDir, r.remote);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env: r.env });
  await git(["-C", clone, "config", "user.name", WHO.name], { env: r.env });
  await git(["-C", clone, "config", "user.email", WHO.email], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  writeFileSync(join(root, "setup.ts"), "process.exit(0);\n");
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, max_open, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, $budget, $max, 1, 1)`,
  ).run({ commands: JSON.stringify(commands), max: o.maxOpen ?? REPO_MAX_OPEN, budget: o.budget ?? 400 });
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const docs = { ...renderDocs(KEY, TITLE, o.size, plan), version: 1, parsed: plan, approved: false };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, $title, 'spec_draft', $size, 'claude', 'main', $base, $dir, $docs, $estimate, 1, 1)
        RETURNING id`,
      )
      .get({
        key: KEY,
        title: TITLE,
        size: o.size,
        base,
        dir: `specs/${KEY}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
      }) as { id: number }
  ).id;
  const json = async <T>(path: string, body?: unknown) => {
    const res = await on.app.request(`${ORIGIN}${path}`, {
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
  const post = async (path: string, body: Record<string, unknown> = {}) =>
    json<TaskDto & ApiError>(`/api/tasks/${task}${path}`, { version: (await get()).version, ...body });
  const remote = async (args: string[]) => (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
  const cache = cachePath(longPath(dataDir), { project: "PROJ", repo: "repo", id: task });
  const cacheGit = async (args: string[]) => (await git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env })).trim();
  // The files and subjects of the commits from..to in the task cache.
  const changed = async (from: string, to: string) => (await cacheGit(["diff", "--name-only", from, to])).split("\n");
  const subjects = async (from: string, to: string) => (await cacheGit(["log", "--reverse", "--format=%s", `${from}..${to}`])).split("\n");
  const claudeRuns = () => readRecords<{ argv?: string[] }>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p")).length;
  const commandRuns = () => spawned.filter((a) => a.some((x) => x.endsWith("check.ts") || x.endsWith("setup.ts"))).length;
  // The sync of a PR row: its head, its reviewers as [name, status] pairs, its state, and a failed build of the head.
  const prRow = (pr: number, head: string, o2: { reviewers?: [string, string][]; state?: string; failed?: boolean }) => {
    const json2 = JSON.stringify((o2.reviewers ?? []).map(([name, status]) => ({ slug: name.toLowerCase(), name, login: null, status })));
    on.db.query("UPDATE pull_request SET reviewers_json = $json, state = $state, source_head = $head WHERE id = $id").run({
      id: pr,
      json: json2,
      state: o2.state ?? "OPEN",
      head,
    });
    if (o2.failed)
      on.db.query("INSERT OR REPLACE INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $head, $stats, NULL, 1)").run({
        pr,
        head,
        stats: JSON.stringify({ successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 }),
      });
  };
  const sync1 = async (pr: number, head: string, o2: { reviewers?: [string, string][]; state?: string; failed?: boolean }) => {
    prRow(pr, head, o2);
    await on.synced([pr]);
  };
  const steps = (t: TaskDto, part: number) => t.steps.filter((x) => x.part === part).map((x) => `${x.kind}:${x.item ?? "-"}:${x.state}`);
  return {
    root,
    r,
    db,
    live,
    fake,
    w,
    // The calls of the sync after a route, such as the move of a PR (spec-pr-path.md SP-6).
    syncs: () => syncs,
    base,
    task,
    json,
    get,
    approve,
    settle,
    restart,
    // The database of the newest start.
    now: () => on.db,
    post,
    remote,
    cacheGit,
    changed,
    subjects,
    claudeRuns,
    commandRuns,
    prRow,
    sync1,
    steps,
  };
}

export const partOf = (t: TaskDto, ord: number) => t.parts.find((p) => p.ord === ord) as TaskDto["parts"][number];
