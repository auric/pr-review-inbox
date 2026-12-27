// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// A task with three parts, a submodule, and an added repository, for the start commits and the gone base branches
// (docs/plans/review-v2/add-repo.md WAR-5 and WAR-6): temp bare remotes, the fake Bitbucket, and the fake CLI. No test starts the real CLI
// or reaches a forge or Jira.
import type { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { git } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { cachePath, fetchInto, gitSetup } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { createLoop } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { createPrOpener } from "../../src/server/tasks/pr";
import { resolveTaskRepos, type TaskRepoRow, taskRepos } from "../../src/server/tasks/repos";
import { advancePart, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { type PartState, specResult } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { bareRepo, depsOf, gitmodules, type MultiOptions, mainCache, multiRepo, OTHER_URL } from "./repos-fixture";
import { implement, remoteCommit } from "./update-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
export const SLOW = 240_000;
const CLEAN = {
  summary: "Fine.",
  risks: [],
  questions: [],
  coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
  findings: [],
};
const NAMES = ["one", "two", "three"];
const SPEC = specResult.parse({
  ...echoSpec(),
  title: "Build the parts",
  map: NAMES.map((n) => ({ path: `src/${n}.ts`, line: null, symbol: "", kind: "change", what: `The ${n}.` })),
  parts: NAMES.map((n, i) => ({
    n: i + 1,
    kind: "part",
    title: `Part ${n}`,
    goal: `The ${n} works.`,
    lines: 20,
    acceptance: [{ id: "A1", text: `The ${n} works.` }],
    tests: [{ test: `tests/${n}.test.ts`, proves: ["A1"] }],
    tasks: [{ id: "T1", title: `Write ${n}`, files: [`src/${n}.ts`], run: [`tests/${n}.test.ts`], done: "The test passes." }],
  })),
});

export const dirs: string[] = [];
export const cleanup: (() => Promise<void> | void)[] = [];
// Each test file runs it after each test.
export async function cleanupAll() {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
}

// A task K-10 in PROJ/app with the submodule lib and its nested submodule lib/deep. Part 1 (K-11) is started in the state one. Parts 2 and
// 3 (K-12, K-13) are planned from main. seq: the runs of the fake CLI, over the default ones. PROJ/tools is on the server, and joinTools
// adds it to the task.
export async function setup(one: PartState, o: MultiOptions & { seq?: FakeScenario["seq"] } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-pin-")));
  dirs.push(root);
  const fake = startFakeBitbucket();
  const m = await multiRepo(root, fake, o);
  const tools = await bareRepo(root, "tools", { "tool.c": "int tool;\n" });
  m.remotes.tools = tools.remote;
  repoWrites(fake, "PROJ", "tools", { remote: tools });
  const runner = fakeRunner(root);
  runner.write({
    fixture: claudeStream(root, "pin", "claude-synthetic/review-flat.jsonl"),
    seq: {
      "implement:build": ["two", "three"].map((n) => ({
        writes: [
          { path: `repo/tests/${n}.test.ts`, text: `test("${n}", () => {});\n` },
          { path: `repo/src/${n}.ts`, text: `export const ${n} = 1;\n` },
        ],
        ticks: { path: "*", ids: ["*"] },
      })),
      review: [{ review: CLEAN }],
      ...o.seq,
    },
  });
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
    repoRemote: m.remote,
    listTools: stubListTools,
    claudeConfigDir: join(root, "no-claude-config"),
  });
  const db = jobs.open() as Database;
  let loop = createLoop({ review: jobs, settings, live });
  jobs.onStop(() => loop.shutdown());
  cleanup.unshift(async () => {
    await jobs.stop();
    fake.stop();
    db.close();
  });
  const { env } = gitSetup(dataDir);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env });
  await git(["-C", clone, "config", "user.name", "Ada Example"], { env });
  await git(["-C", clone, "config", "user.email", "ada@example.invalid"], { env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'app', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), 'console.log("1 pass");\n');
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, warned_at, updated_at)
    VALUES ('PROJ', 'app', $commands, 400, 1, 1)`,
  ).run({ commands: JSON.stringify(commands) });
  const base = m.app.base;
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const issue = (key: string) => ({
    key,
    summary: `Do ${key}`,
    status: "To Do",
    description: "Do it.",
    comments: [],
    commentsTotal: 0,
    truncated: false,
    attachments: [],
  });
  const id = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          settings_json, issue_json, subtasks, created_at, updated_at)
        VALUES ('PROJ', 'app', 'K-10', 'Change both', 'implementing', 'small', 'rule', 'main', $base, 'specs/K-10/', $docs, $estimate,
          $settings, $issue, 1, 1, 1) RETURNING id`,
      )
      .get({
        base,
        docs: JSON.stringify({ ...renderDocs("K-10", "Change both", "small", plan), version: 1, parsed: plan, approved: true }),
        estimate: JSON.stringify(plan.estimate),
        settings: JSON.stringify({ branchPrefix: "feature/", maxOpen: 5, buildsAtOnce: 1 }),
        issue: JSON.stringify(issue("K-10")),
      }) as { id: number }
  ).id;
  const parts = NAMES.map((n, i) => {
    const key = `K-1${i + 1}`;
    db.query(
      `INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, found_json, read_at, status_at)
      VALUES ($task, $key, $ord, $title, 'To Do', 'new', $issue, '[]', '[]', 1, 1)`,
    ).run({ task: id, key, ord: i + 1, title: n, issue: JSON.stringify(issue(key)) });
    return (
      db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, spec_dir, created_at, updated_at)
          VALUES ($task, $ord, 'single', $title, $branch, 'main', 'planned', $keys, 'base', $dir, 1, 1) RETURNING id`,
        )
        .get({
          task: id,
          ord: i + 1,
          title: `Part ${n}`,
          branch: `feature/${key}-${n}`,
          keys: JSON.stringify([key]),
          dir: `specs/${key}/`,
        }) as {
        id: number;
      }
    ).id;
  }) as [number, number, number];
  const t = () => taskRow(db, id) as TaskRow;
  const resolve = async (head: string) => {
    await mainCache(dataDir, m);
    await resolveTaskRepos(db, depsOf(m, dataDir), t(), head);
  };
  db.query("DELETE FROM task_part WHERE id = $id").run({ id: parts[2] });
  await resolve(base);
  // Part 1 has a commit of its own on the first base.
  const own = await m.app.commit(
    { "own.txt": "own\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL }) },
    { lib: m.lib.base, vendor: m.vendorCommit },
    base,
  );
  await m.app.g(["update-ref", "refs/heads/feature/K-11-one", own]);
  await git(
    [`--git-dir=${cachePath(dataDir, { project: "PROJ", repo: "app", id })}`, "fetch", "-q", m.app.remote, "refs/heads/feature/K-11-one"],
    {
      env,
    },
  );
  db.query("UPDATE task_part SET state = $s, base_commit = $base, head = $own, pushed = $own WHERE id = $id").run({
    s: one,
    base,
    own,
    id: parts[0],
  });
  const part = (p: number) =>
    db.query("SELECT state, branch, base_commit, head, pin_wait FROM task_part WHERE id = $id").get({ id: p }) as {
      state: PartState;
      branch: string;
      base_commit: string;
      head: string;
      pin_wait: string | null;
    };
  const row = (path: string) => taskRepos(db, t()).find((r) => r.path === path) as TaskRepoRow;
  const link = async (repo: "app" | "lib", commit: string, path: string) =>
    (await git([`--git-dir=${cachePath(dataDir, { project: "PROJ", repo, id })}`, "ls-tree", commit, path], { env })).split(/\s/)[2];
  return {
    m,
    tools,
    joinTools: () =>
      db
        .query(
          `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, proposal, created_at)
          VALUES ($id, 'added', 'PROJ', 'tools', 0, 'edit', 'main', $base, 'added', 1)`,
        )
        .run({ id, base: tools.base }),
    db,
    fake,
    jobs,
    settings,
    live,
    id,
    base,
    own,
    parts,
    t,
    part,
    row,
    link,
    resolve,
    dataDir,
    loop: () => loop,
    restart: async () => {
      await loop.shutdown();
      loop = createLoop({ review: jobs, settings, live });
    },
    build: async () => {
      loop.build(db, id);
      await loop.idle(id);
    },
    wait: (p: number) => taskDto(db, t()).parts.find((x) => x.id === p)?.wait ?? null,
    runs: () =>
      readRecords<{ argv: string[] }>(join(root, "calls.jsonl")).filter((c) => Array.isArray(c.argv) && c.argv.includes("-p")).length,
    // The text of one context file in each run.
    contexts: (name: string) =>
      readRecords<{ context?: Record<string, string> }>(join(root, "calls.jsonl")).flatMap((c) => c.context?.[name] ?? []),
    // Part 3 from main, as part 2.
    third: () =>
      db
        .query(
          `INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, spec_dir, created_at, updated_at)
          VALUES ($id, $task, 3, 'single', 'Part three', 'feature/K-13-three', 'main', 'planned', '["K-13"]', 'base', 'specs/K-13/', 1, 1)`,
        )
        .run({ id: parts[2], task: id }),
    // The next main of PROJ/app: it points lib at a new commit, whose nested deep is new too when deep is set.
    move: async (deep = false) => {
      const deep2 = await m.deep.commit({ "deep.txt": "deep 2\n" }, {}, m.deep.base);
      if (deep) await m.deep.g(["update-ref", "refs/heads/main", deep2]);
      const lib2 = await m.lib.commit(
        { "lib.c": "int lib2;\n", ".gitmodules": gitmodules({ deep: "../deep.git" }) },
        { deep: deep ? deep2 : m.deep.base },
        m.lib.base,
      );
      await m.lib.g(["update-ref", "refs/heads/main", lib2]);
      const head = await m.app.commit(
        { "README.md": "app 2\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL }) },
        { lib: lib2, vendor: m.vendorCommit },
        base,
      );
      await m.app.g(["update-ref", "refs/heads/main", head]);
      return { head, lib2, deep2 };
    },
    merge: (p: number) => {
      const r = advancePart(db, { task: id, version: t().version, part: p }, { type: "MERGED" }, {});
      expect(r.status).toBe(200);
    },
  };
}
export type S = Awaited<ReturnType<typeof setup>>;

export type Build = NonNullable<NonNullable<FakeScenario["seq"]>[string]>[number];
export const ALL = { path: "*", ids: ["*"] };
export const file = (n: string) => ({ path: `repo/src/${n}.ts`, text: `export const ${n} = 1;\n` });
export const toolFile = (n: string) => ({ path: `repos/PROJ/tools/${n}.c`, text: `int ${n};\n` });
// Each build changes PROJ/app, and PROJ/tools too when both is true.
export const makes = (n: string, both = true): Build => ({
  writes: [file(n), ...(both ? [toolFile(n)] : [])],
  ticks: ALL,
  implement: implement(),
});
export const TWO = "feature/K-12-two";
export const toolsRow = (s: S) => taskRepos(s.db, s.t()).find((r) => r.role === "added") as TaskRepoRow;
export const toolsPr = (s: S, p: number) =>
  s.db
    .query("SELECT base_commit AS base, head, files, lines FROM task_pr WHERE part = $p AND task_repo = $r")
    .get({ p, r: toolsRow(s).id }) as {
    base: string;
    head: string;
    files: number;
    lines: number;
  } | null;
export const startIn = (s: S, p: number) =>
  (s.db.query("SELECT base_commit AS c FROM task_part_start WHERE part = $p").get({ p }) as { c: string } | null)?.c ?? null;
export const moveTools = (s: S, n: string) => remoteCommit(s.tools, "main", { [`${n}.h`]: `int ${n};\n` });
export const blockedOf = (s: S) => JSON.parse(s.t().blocked_json ?? "null");
// The added row at another commit. As the add does, the app copy holds the base branch.
export const joinAt = async (s: S, commit: string) => {
  await fetchInto(s.dataDir, "PROJ", "tools", await s.jobs.taskRemote("PROJ", "tools"), ["+refs/heads/main:refs/rl/base/main"]);
  s.joinTools();
  s.db.query("UPDATE task_repo SET base_commit = $commit WHERE role = 'added'").run({ commit });
};
export const openAll = async (s: S, p: number) => {
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop().running, syncNow: () => {} });
  const rows = taskDto(s.db, s.t()).prs.filter((r) => r.part === p);
  const r = await op.openRows(s.db, s.id, p, {
    version: s.t().version,
    rows: rows.map((x) => ({ taskRepo: x.taskRepo, reviewers: [] })),
  });
  await op.idle(s.id);
  return [r.status, "error" in r ? r.error : null];
};
export const pick = async (s: S, taskRepo: number, branch: string) => {
  const r = await s.loop().base(s.db, s.id, { version: s.t().version, taskRepo, branch });
  await s.loop().idle(s.id);
  return [r.status, "error" in r ? r.error : null];
};
export const undo = async (s: S, p: number) => {
  expect(await s.loop().undoUpdate(s.db, s.id, p, { version: s.t().version })).toMatchObject({ status: 200 });
  await s.loop().idle(s.id);
};
export const marks = (s: S) =>
  s.db
    .query("SELECT b.part, b.task_repo FROM task_base_change b JOIN task_part p ON p.id = b.part WHERE p.state <> 'merged' ORDER BY 1, 2")
    .values();
export const say = async (s: S, p: number, text: string) => {
  const r = await s.loop().instruct(s.db, s.id, { version: s.t().version, part: p, text });
  expect(r.status).toBe(202);
  await s.loop().idle(s.id);
};
export const update = async (s: S, p: number) => {
  const r = await s.loop().update(s.db, s.id, p, { version: s.t().version });
  expect(r.status).toBe(202);
  await s.loop().idle(s.id);
  expect(s.t().blocked_json).toBeNull();
};
