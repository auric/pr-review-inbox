// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/add-repo.md WAR-5, Start commits: a part starts each submodule at the gitlink of its own base commit. While another
// started part works on other start commits, the part waits in the scheduler. Temp bare remotes, the fake Bitbucket, and the fake CLI. No
// test starts the real CLI or reaches a forge or Jira.
import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { git } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { cachePath, fetchInto, gitSetup } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { insertStep, oldStart, patchStep } from "../../src/server/tasks/implement";
import { createLoop } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { createPrOpener, partDiff } from "../../src/server/tasks/pr";
import { resolveTaskRepos, type TaskRepoRow, taskRepos } from "../../src/server/tasks/repos";
import { advancePart, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { BranchGone, fetchBase } from "../../src/server/tasks/update";
import { mergeBase } from "../../src/server/tasks/worktree";
import { type PartState, specResult, TASK_STATE_TEXT } from "../../src/shared/task";
import { shownView } from "../../src/web/tasks/model";
import { FAKE_TOKEN, FAKE_USER, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { point, review, until } from "./loop-fixture";
import { bareRepo, depsOf, gitmodules, type MultiOptions, mainCache, multiRepo, OTHER_URL } from "./repos-fixture";
import { implement, remoteCommit } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/schedule", "tasks/tasks", "tasks/repos", "tasks/worktree"])
  console.log(`start-commits.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 240_000;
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

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

// A task K-10 in PROJ/app with the submodule lib and its nested submodule lib/deep. Part 1 (K-11) is started in the state one. Parts 2 and
// 3 (K-12, K-13) are planned from main. seq: the runs of the fake CLI, over the default ones. PROJ/tools is on the server, and joinTools
// adds it to the task.
async function setup(one: PartState, o: MultiOptions & { seq?: FakeScenario["seq"] } = {}) {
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
type S = Awaited<ReturnType<typeof setup>>;

const WAITS = "Waits: K-11 builds on another commit of lib than this part needs.";

// The part waits: no run, no reason of the task, and the rows stay for part 1.
async function waits(s: S, p = s.parts[1], out = "Merge the PR of K-11.") {
  const rows = taskRepos(s.db, s.t());
  await s.build();
  expect([s.part(p).state, s.wait(p)]).toEqual(["planned", `${WAITS} ${out}`]);
  expect([s.t().state, s.t().blocked_json, s.runs()]).toEqual(["implementing", null, 0]);
  expect(taskRepos(s.db, s.t())).toEqual(rows);
}

// The part was built on the new main, and its commit keeps the gitlink.
async function built(s: S, p: number, to: { head: string; lib2: string }) {
  expect([s.t().blocked_json, s.part(p).state, s.wait(p)]).toEqual([null, "self_reviewed", null]);
  expect(s.part(p).base_commit).toBe(to.head);
  expect(s.part(p).head).not.toBe(to.head);
  expect(await s.link("app", s.part(p).head, "lib")).toBe(to.lib2);
  expect(s.row("lib")).toMatchObject({ pinned: to.lib2, base_commit: to.lib2 });
}

test(
  "the target moved without Add to plan: part 2 waits with a sentence, a restart keeps it, and part 2 starts after the merge of part 1",
  async () => {
    const s = await setup("pr_open");
    s.db
      .query(
        `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
        VALUES ($part, $repo, 'feature/K-11-one', 'main', $base, $base, $base, 41, 'pr_open')`,
      )
      .run({ part: s.parts[0], repo: s.row("lib").id, base: s.m.lib.base });
    const to = await s.move();
    await waits(s);
    // The wait is in the schedule, so a new driver does not check the start again. Its base check reads PROJ/app only.
    const asked = () => s.m.remoteCalls.filter((c) => c === "PROJ/lib").length;
    const before = asked();
    expect(before).toBeGreaterThan(0);
    await s.restart();
    await waits(s);
    expect(asked()).toBe(before);
    const prs = s.db.query("SELECT * FROM task_pr").all();
    const diff = await partDiff(s.dataDir, s.t(), s.own, s.base, taskRepos(s.db, s.t()));
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
    // The merged part keeps its PR row and its diff.
    expect(s.db.query("SELECT * FROM task_pr").all()).toEqual(prs);
    expect(await partDiff(s.dataDir, s.t(), s.own, s.base, taskRepos(s.db, s.t()))).toEqual(diff);
  },
  SLOW,
);

test(
  "access read: part 2 waits, then builds after the merge, and no step is refused",
  async () => {
    const s = await setup("approved", { libWritable: false });
    expect(s.row("lib").access).toBe("read");
    const to = await s.move();
    await waits(s);
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "Add to plan on a newer target, and a declined part 1: its drop starts part 2 with no more click",
  async () => {
    const s = await setup("declined");
    const to = await s.move();
    await s.resolve(to.head);
    await waits(s, s.parts[1], "Reopen the PR of K-11, or drop K-11.");
    expect((await s.loop().drop(s.db, s.id, s.parts[0], { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "a part 1 without a PR: its skip starts part 2 with no more click",
  async () => {
    const s = await setup("self_reviewed");
    s.db.query("UPDATE task_part SET pushed = NULL WHERE id = $id").run({ id: s.parts[0] });
    const to = await s.move();
    await waits(s, s.parts[1], "Merge the PR of K-11, or skip K-11.");
    expect((await s.loop().skip(s.db, s.id, s.parts[0], { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "two later parts wait, and both start after the merge; a nested submodule follows its parent",
  async () => {
    const s = await setup("changes_requested");
    s.third();
    const to = await s.move(true);
    await waits(s);
    // The same driver asked for part 3 too.
    expect(s.wait(s.parts[2])).toBe(`${WAITS} Merge the PR of K-11.`);
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
    await built(s, s.parts[2], to);
    expect(s.row("deep")).toMatchObject({ access: "read", pinned: to.deep2 });
  },
  SLOW,
);

test(
  "an update of part 1 to the new commits ends the wait",
  async () => {
    const s = await setup("pr_open");
    const to = await s.move();
    await waits(s);
    // loop.ts driveUpdate, step 5: a submodule without commits of the part follows its gitlink.
    s.db.query("UPDATE task_repo SET pinned = $c, base_commit = $c WHERE id = $id").run({ c: to.lib2, id: s.row("lib").id });
    expect(s.wait(s.parts[1])).toBeNull();
    await s.build();
    await built(s, s.parts[1], to);
  },
  SLOW,
);

for (const how of ["without the submodule", "that is a tracked PR"])
  test(
    `a part 1 ${how} holds nothing`,
    async () => {
      const s = await setup("pr_open");
      if (how === "that is a tracked PR") s.db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: s.parts[0] });
      else {
        const plain = await s.m.app.commit({ "README.md": "plain\n" }, {}, s.base);
        await s.m.app.g(["update-ref", "refs/heads/main", plain]);
        await mainCache(s.dataDir, s.m);
        s.db.query("UPDATE task_part SET base_commit = $c, head = $c WHERE id = $id").run({ c: plain, id: s.parts[0] });
      }
      const to = await s.move();
      await s.build();
      await built(s, s.parts[1], to);
    },
    SLOW,
  );

test(
  "Continue on a branch of the submodule: its base is the fork point, and its nested submodule follows the branch",
  async () => {
    const s = await setup("merged");
    const to = await s.move();
    await s.m.deep.g(["update-ref", "refs/heads/main", to.deep2]);
    const name = s.part(s.parts[1]).branch;
    s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
      f: JSON.stringify([{ kind: "branch", name, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
    });
    const mine = await s.m.lib.commit(
      { "lib.c": "int mine;\n", ".gitmodules": gitmodules({ deep: "../deep.git" }) },
      { deep: to.deep2 },
      s.m.lib.base,
    );
    await s.m.lib.g(["update-ref", `refs/heads/${name}`, mine]);
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect(s.row("lib")).toMatchObject({ pinned: to.lib2, base_commit: s.m.lib.base });
    expect(s.row("deep").pinned).toBe(to.deep2);
    expect(await s.link("app", s.part(s.parts[1]).head, "lib")).toBe(mine);
    expect(s.db.query("SELECT base_commit, pushed FROM task_pr WHERE part = $p").all({ p: s.parts[1] })).toEqual([
      { base_commit: s.m.lib.base, pushed: mine },
    ]);
  },
  SLOW,
);

test(
  "Continue on a branch: the gitlink of the branch counts, not the one of the target",
  async () => {
    const s = await setup("pr_open");
    const found = (name: string) =>
      s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
        f: JSON.stringify([{ kind: "branch", name, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
      });
    const to = await s.move();
    const name = s.part(s.parts[1]).branch;
    found(name);
    // The branch starts on the old main, and its own commit points lib at the new one.
    const mine = await s.m.app.commit(
      { "README.md": "mine\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL }) },
      { lib: to.lib2, vendor: s.m.vendorCommit },
      s.base,
    );
    await s.m.app.g(["update-ref", `refs/heads/${name}`, mine]);
    await waits(s);
    // Another branch starts on the old main, as part 1.
    s.db.query("UPDATE task_part SET pin_wait = NULL, branch = 'feature/K-12-old' WHERE id = $id").run({ id: s.parts[1] });
    found("feature/K-12-old");
    await s.m.app.g(["update-ref", "refs/heads/feature/K-12-old", s.own]);
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(s.parts[1]).base_commit]).toEqual([null, "self_reviewed", s.base]);
    expect(await s.link("app", s.part(s.parts[1]).head, "lib")).toBe(s.m.lib.base);
    expect(s.row("lib").pinned).toBe(s.m.lib.base);
  },
  SLOW,
);

test(
  "a part on top of part 1 waits only for the pushed head that it checked",
  async () => {
    const s = await setup("approved");
    const to = await s.move();
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $a WHERE id = $id").run({ a: s.parts[0], id: s.parts[1] });
    await mainCache(s.dataDir, s.m);
    const pushed = (c: string) => s.db.query("UPDATE task_part SET pushed = $c WHERE id = $id").run({ c, id: s.parts[0] });
    pushed(to.head);
    await waits(s);
    pushed(s.own);
    expect(s.wait(s.parts[1])).toBeNull();
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(s.parts[1]).base_commit]).toEqual([null, "self_reviewed", s.own]);
  },
  SLOW,
);

test(
  "a gitlink to a commit on no branch stops the build with the way out, and Resume starts the part after the push",
  async () => {
    const s = await setup("merged");
    const to = await s.move();
    await s.m.lib.g(["update-ref", "refs/heads/main", s.m.lib.base]);
    await s.build();
    expect(s.t().state).toBe("stopped");
    expect(JSON.stringify(s.db.query("SELECT * FROM task WHERE id = $id").get({ id: s.id }))).toContain(
      `lib points at commit ${to.lib2.slice(0, 10)}, which is on no branch of PROJ/lib. Push it to a branch there, then resume.`,
    );
    expect(s.row("lib").pinned).toBe(s.m.lib.base);
    await s.m.lib.g(["update-ref", "refs/heads/fix", to.lib2]);
    expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBeLessThan(300);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

// ---------- An added repository in each part (add-repo.md WAR-6) ----------

type Build = NonNullable<NonNullable<FakeScenario["seq"]>[string]>[number];
const ALL = { path: "*", ids: ["*"] };
const file = (n: string) => ({ path: `repo/src/${n}.ts`, text: `export const ${n} = 1;\n` });
const toolFile = (n: string) => ({ path: `repos/PROJ/tools/${n}.c`, text: `int ${n};\n` });
// Each build changes PROJ/app, and PROJ/tools too when both is true.
const makes = (n: string, both = true): Build => ({
  writes: [file(n), ...(both ? [toolFile(n)] : [])],
  ticks: ALL,
  implement: implement(),
});
const asks = (n: string): Build => ({
  writes: [file(n)],
  implement: implement({ done: false, needsRepo: { repo: "PROJ/tools", why: "The tool lives there." } }),
});
const TWO = "feature/K-12-two";
const toolsRow = (s: S) => taskRepos(s.db, s.t()).find((r) => r.role === "added") as TaskRepoRow;
const toolsPr = (s: S, p: number) =>
  s.db
    .query("SELECT base_commit AS base, head, files, lines FROM task_pr WHERE part = $p AND task_repo = $r")
    .get({ p, r: toolsRow(s).id }) as {
    base: string;
    head: string;
    files: number;
    lines: number;
  } | null;
const startIn = (s: S, p: number) =>
  (s.db.query("SELECT base_commit AS c FROM task_part_start WHERE part = $p").get({ p }) as { c: string } | null)?.c ?? null;
const toolsGit = async (s: S, ...args: string[]) =>
  (
    await git([`--git-dir=${cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id })}`, ...args], {
      env: gitSetup(s.dataDir).env,
    })
  ).trim();
const moveTools = (s: S, n: string) => remoteCommit(s.tools, "main", { [`${n}.h`]: `int ${n};\n` });
const blockedOf = (s: S) => JSON.parse(s.t().blocked_json ?? "null");
const addTools = (s: S) =>
  s.loop().repoAsk(s.db, s.id, { version: s.t().version, step: blockedOf(s)?.step, choice: "add", project: "PROJ", repo: "tools" });

test(
  "AC-WAR21: a later part asks after an earlier part merged; it starts at the newest base head, and the merged part stays as it was",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two")] } });
    const one = s.db.query("SELECT * FROM task_part WHERE id = $id").get({ id: s.parts[0] });
    // The branch of the merged part is no branch that the add makes.
    await s.tools.g(["update-ref", "refs/heads/feature/K-11-one", s.tools.base]);
    const newest = await moveTools(s, "merged");
    await s.build();
    expect(blockedOf(s)).toMatchObject({ kind: "repo", text: "Needs you: Claude needs another repository: PROJ/tools." });
    expect((await addTools(s)).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect([toolsRow(s).base_commit, startIn(s, s.parts[1]), toolsPr(s, s.parts[1])]).toEqual([
      newest,
      newest,
      expect.objectContaining({ base: newest, files: 1, lines: 1 }),
    ]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(newest);
    expect(s.db.query("SELECT * FROM task_part WHERE id = $id").get({ id: s.parts[0] })).toEqual(one);
    expect([toolsPr(s, s.parts[0]), startIn(s, s.parts[0])]).toEqual([null, null]);
  },
  SLOW,
);

test(
  "AC-WAR22: two parts change the added repository from their own start commits; an update and Start again of one leave the diff of the other",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two"), makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [toolFile("more")] }],
      },
    });
    s.joinTools();
    const [one, two] = s.parts;
    const newest = await moveTools(s, "second");
    // Part 1 started before the repository joined, so it takes the commit of the add. Part 2 starts at the newest head, and does not wait.
    await s.build();
    await say(s, one, "Change the tool.");
    expect([s.t().blocked_json, s.part(two).state, s.wait(two)]).toEqual([null, "self_reviewed", null]);
    expect([startIn(s, one), startIn(s, two), toolsRow(s).base_commit]).toEqual([s.tools.base, newest, s.tools.base]);
    const before = toolsPr(s, one);
    expect(before).toMatchObject({ base: s.tools.base, files: 1, lines: 1 });
    expect(toolsPr(s, two)).toMatchObject({ base: newest, files: 1, lines: 1 });

    const third = await moveTools(s, "third");
    await update(s, two);
    expect(toolsPr(s, two)).toMatchObject({ base: third, files: 1, lines: 1 });
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(third);
    expect(toolsPr(s, one)).toEqual(before);
    await say(s, one, "Change it again.");
    expect(toolsPr(s, one)).toMatchObject({ base: s.tools.base, files: 2, lines: 2 });

    // The update moved the start of part 2, and Start again drops the row that held it.
    expect(await s.loop().restart(s.db, s.id, two, { version: s.t().version })).toMatchObject({ status: 200 });
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(two).state, startIn(s, two), toolsPr(s, two)]).toEqual([null, "self_reviewed", third, null]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}`)).toBe(third);
  },
  2 * SLOW,
);

test(
  "AC-WAR23: a part that changes nothing in the added repository gets no PR row there, also when the shared row has an older commit",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    s.joinTools();
    const newest = await moveTools(s, "second");
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect([toolsRow(s).base_commit, startIn(s, s.parts[1]), toolsPr(s, s.parts[1])]).toEqual([s.tools.base, newest, null]);
  },
  SLOW,
);

test(
  "AC-WAR24: a failed fetch starts nothing, and a base branch that is gone gets its pick; the part then starts at the picked branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const two = s.parts[1];
    const url = s.m.remotes.tools as string;
    s.m.remotes.tools = `${url}.gone`;
    await s.build();
    expect([blockedOf(s)?.kind, s.part(two).state, startIn(s, two), s.runs()]).toEqual(["preflight", "planned", null, 0]);
    expect(blockedOf(s).text).toStartWith("Needs you: Cannot read the branches of PROJ/tools.");
    s.m.remotes.tools = url;
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    const next = await remoteCommit(s.tools, "next", { "next.h": "int next;\n" });
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBe(200);
    await s.loop().idle(s.id);
    expect([blockedOf(s)?.base, s.part(two).state, s.runs()]).toEqual([{ taskRepo: toolsRow(s).id, branch: "main" }, "planned", 0]);
    expect((await s.loop().base(s.db, s.id, { version: s.t().version, taskRepo: toolsRow(s).id, branch: "next" })).status).toBe(200);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)?.base]).toEqual([null, "self_reviewed", next]);
  },
  SLOW,
);

test(
  "AC-WAR25: Continue on a branch of the added repository takes its fork point from the newest base head, and no part waits for it",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const newest = await moveTools(s, "second");
    s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
      f: JSON.stringify([{ kind: "branch", name: TWO, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
    });
    await s.tools.g(["update-ref", `refs/heads/${TWO}`, newest]);
    const mine = await remoteCommit(s.tools, TWO, { "mine.c": "int mine;\n" });
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.wait(s.parts[1])]).toEqual([null, "self_reviewed", null]);
    expect([toolsRow(s).base_commit, toolsPr(s, s.parts[1])]).toEqual([
      s.tools.base,
      expect.objectContaining({ base: newest, files: 2, lines: 2 }),
    ]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(mine);
  },
  SLOW,
);

test(
  "AC-WAR26: the add checks the branch of each started part; the same request of a second part then needs one click and no second add",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two"), makes("three")] } });
    s.third();
    await s.build();
    expect(blockedOf(s)?.kind).toBe("repo");
    // Part 3 built at the same time, and its request waits in its row.
    const three = s.parts[2];
    const step = insertStep(s.db, { task: s.id, part: three, kind: "implement", item: "build", state: "ok" });
    patchStep(s.db, step, { checked: true, repoAsk: { repo: "tools", why: "Too.", state: "open" } });
    const wait = { kind: "repo", step, text: "Needs you: Claude needs another repository: tools." };
    s.db
      .query("UPDATE task_part SET state = 'implementing', base_commit = $base, blocked_json = $b WHERE id = $id")
      .run({ id: three, base: s.base, b: JSON.stringify(wait) });
    await s.tools.g(["update-ref", "refs/heads/feature/K-13-three", s.tools.base]);
    expect(await addTools(s)).toMatchObject({
      status: 409,
      error: "PROJ/tools already has the branch feature/K-13-three. Rename or delete it on the server, or go on without PROJ/tools.",
    });
    await s.tools.g(["update-ref", "-d", "refs/heads/feature/K-13-three"]);
    expect((await addTools(s)).status).toBe(202);
    expect(blockedOf(s)).toEqual(wait);
    expect(await addTools(s)).toMatchObject({ status: 202, task: { blocked: null, repoAsk: null } });
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(three).state]).toEqual([null, "self_reviewed", "self_reviewed"]);
    expect([toolsPr(s, s.parts[1])?.base, toolsPr(s, three)?.base]).toEqual([s.tools.base, s.tools.base]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM task_repo WHERE role = 'added'").get()).toEqual({ n: 1 });
    // Each part reads its own branch only, also for the request of the other part.
    const lines = s.contexts("step.md").filter((x) => x.includes("The user added PROJ/tools"));
    const branches = lines.map((x) => [...x.matchAll(/The user added PROJ\/tools .* on the branch (\S+) from main\./g)].map((m) => m[1]));
    expect(branches.every((b) => b.length === 1)).toBe(true);
    expect([...new Set(branches.flat())].sort()).toEqual([TWO, "feature/K-13-three"].sort());
  },
  SLOW,
);

// The added row at another commit. As the add does, the app copy holds the base branch.
const joinAt = async (s: S, commit: string) => {
  await fetchInto(s.dataDir, "PROJ", "tools", await s.jobs.taskRemote("PROJ", "tools"), ["+refs/heads/main:refs/rl/base/main"]);
  s.joinTools();
  s.db.query("UPDATE task_repo SET base_commit = $commit WHERE role = 'added'").run({ commit });
};
const openAll = async (s: S, p: number) => {
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop().running, syncNow: () => {} });
  const rows = taskDto(s.db, s.t()).prs.filter((r) => r.part === p);
  const r = await op.openRows(s.db, s.id, p, {
    version: s.t().version,
    rows: rows.map((x) => ({ taskRepo: x.taskRepo, reviewers: [] })),
  });
  await op.idle(s.id);
  return [r.status, "error" in r ? r.error : null];
};
const pick = async (s: S, taskRepo: number, branch: string) => {
  const r = await s.loop().base(s.db, s.id, { version: s.t().version, taskRepo, branch });
  await s.loop().idle(s.id);
  return [r.status, "error" in r ? r.error : null];
};
const undo = async (s: S, p: number) => {
  expect(await s.loop().undoUpdate(s.db, s.id, p, { version: s.t().version })).toMatchObject({ status: 200 });
  await s.loop().idle(s.id);
};
const marks = (s: S) =>
  s.db
    .query("SELECT b.part, b.task_repo FROM task_base_change b JOIN task_part p ON p.id = b.part WHERE p.state <> 'merged' ORDER BY 1, 2")
    .values();
const UPDATE_FIRST = "The base branch is now release. Update from it first, so the PR has only your commits.";

test(
  "AC-WAR27: a picked base of an added repository is a mark of each started part; the update of one part leaves the mark of the other",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    await s.build();
    const id = toolsRow(s).id;
    expect(blockedOf(s)?.base).toEqual({ taskRepo: id, branch: "main" });
    expect(await pick(s, id, "release")).toEqual([200, null]);
    // Part 3 started at the new base after the pick, so it has no mark.
    expect([s.part(three).state, startIn(s, three), marks(s)]).toEqual(["self_reviewed", s.tools.base, [[two, id]]]);
    s.db.query("INSERT INTO task_base_change VALUES ($three, $id)").run({ three, id });
    await update(s, three);
    expect(marks(s)).toEqual([[two, id]]);
    await undo(s, three);
    expect(marks(s)).toEqual([
      [two, id],
      [three, id],
    ]);
    expect(await openAll(s, two)).toEqual([409, UPDATE_FIRST]);
    await update(s, two);
    expect(marks(s)).toEqual([[three, id]]);
    expect(await openAll(s, two)).toEqual([202, null]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(s.tools.base);
  },
  2 * SLOW,
);

test(
  "AC-WAR27: a part that makes its first commit in the main repository after a pick there updates before its PR",
  async () => {
    const s = await setup("merged", {
      seq: {
        "implement:build": [{ writes: [toolFile("two")], ticks: ALL, implement: implement() }, makes("three", false)],
        "implement:instruct": [{ writes: [file("two")] }],
      },
    });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    await s.m.app.g(["update-ref", "refs/heads/release", s.base]);
    const old = await remoteCommit(s.m.app, "main", { "old.txt": "old base\n" });
    await s.build();
    expect(s.part(two)).toMatchObject({ state: "self_reviewed", base_commit: old });
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    // The pre-flight of a run of part 2 gives this reason.
    const main = taskRepos(s.db, s.t()).find((r) => r.role === "main")?.id as number;
    const gone = { kind: "preflight", step: null, text: "Needs you: main no longer exists.", base: { taskRepo: main, branch: "main" } };
    s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.id, b: JSON.stringify(gone) });
    expect(await pick(s, main, "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(three).state, marks(s).map((x) => x[0])]).toEqual([null, "self_reviewed", [two]]);
    // The merged part keeps the base branch of its PR.
    expect(taskDto(s.db, s.t()).parts.map((p) => p.baseBranch)).toEqual(["main", "release", "release"]);
    await say(s, two, "Change the app.");
    expect(await openAll(s, two)).toEqual([409, UPDATE_FIRST]);
    await update(s, two);
    expect([marks(s), s.part(two).base_commit]).toEqual([[], s.base]);
    expect(await s.link("app", s.part(two).head, "old.txt")).toBeUndefined();
    expect(await openAll(s, two)).toEqual([202, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR28: a merged part does not stop the pick of another base branch, and an open PR stops it with its number",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const [one, two] = s.parts;
    const id = toolsRow(s).id;
    const head = await moveTools(s, "one");
    s.db
      .query(
        `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
        VALUES ($one, $id, 'feature/K-11-one', 'main', $base, $head, $head, 41, 'pr_open')`,
      )
      .run({ one, id, base: s.tools.base, head });
    await s.tools.g(["update-ref", "refs/heads/next", head]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect(await pick(s, id, "next")).toEqual([
      409,
      'PR #41 of PROJ/tools uses the base branch main, so the task cannot take another one. Create main on the server again, then click "Try again" in More.',
    ]);
    s.db.query("UPDATE task_pr SET state = 'merged'").run();
    expect(await pick(s, id, "next")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)?.base]).toEqual([null, "self_reviewed", head]);
    expect(s.db.query("SELECT base_branch FROM task_pr ORDER BY id").values()).toEqual([["main"], ["next"]]);
  },
  SLOW,
);

test(
  "AC-WAR29: Go on without it counts for the part that asked, and a later part can ask again",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two", false), asks("three"), makes("three")] } });
    s.third();
    const [, two, three] = s.parts;
    await s.build();
    const step = blockedOf(s)?.step;
    expect((await s.loop().repoAsk(s.db, s.id, { version: s.t().version, step, choice: "refuse" })).status).toBeLessThan(300);
    await s.loop().idle(s.id);
    expect([s.part(two).state, blockedOf(s)?.kind]).toEqual(["self_reviewed", "repo"]);
    const line = (x: string) => /refused PROJ\/tools|without PROJ\/tools/.test(x);
    const runs = s.contexts("step.md");
    expect([runs.some(line), runs.at(-1)?.includes("PROJ/tools")]).toEqual([true, false]);
    expect((await addTools(s)).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(three).state, toolsPr(s, three)?.base]).toEqual([null, "self_reviewed", s.tools.base]);
  },
  2 * SLOW,
);

test(
  "AC-WAR30: the main repository gets the added repository as a submodule: a read-only copy with its reason, and the work stays",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two")],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [toolFile("more")] }],
      },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    await say(s, one, "Change the tool.");
    const before = { row: toolsRow(s), pr: toolsPr(s, one) };
    expect(before.pr).toMatchObject({ files: 1 });
    const head = await s.m.app.commit(
      { "README.md": "app 2\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL, tools: "../tools.git" }) },
      { lib: s.m.lib.base, vendor: s.m.vendorCommit, tools: s.tools.base },
      s.base,
    );
    await s.m.app.g(["update-ref", "refs/heads/main", head]);
    for (let i = 0; i < 2; i++) {
      await s.resolve(head);
      expect(s.row("tools")).toMatchObject({
        role: "submodule",
        access: "read",
        project: null,
        source: before.row.id,
        reason: "The same repository is already in the task at ../repos/PROJ/tools.",
      });
      expect([toolsRow(s), toolsPr(s, one)]).toEqual([before.row, before.pr]);
    }
    await s.build();
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)]).toEqual([
      null,
      "self_reviewed",
      expect.objectContaining({ files: 1 }),
    ]);
    await say(s, one, "Change it again.");
    expect(toolsPr(s, one)).toMatchObject({ base: s.tools.base, files: 2 });
  },
  2 * SLOW,
);

test(
  "AC-WAR31: a second answer with another base branch gets a sentence, and the same base joins",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two"), makes("three")] } });
    s.third();
    const three = s.parts[2];
    await s.build();
    const step = insertStep(s.db, { task: s.id, part: three, kind: "implement", item: "build", state: "ok" });
    patchStep(s.db, step, { checked: true, repoAsk: { repo: "tools", why: "Too.", state: "open" } });
    s.db.query("UPDATE task_part SET state = 'implementing', base_commit = $base, blocked_json = $b WHERE id = $id").run({
      id: three,
      base: s.base,
      b: JSON.stringify({ kind: "repo", step, text: "Needs you: Claude needs another repository: tools." }),
    });
    expect((await addTools(s)).status).toBe(202);
    const add = (base: string) =>
      s.loop().repoAsk(s.db, s.id, { version: s.t().version, step, choice: "add", project: "PROJ", repo: "tools", base });
    expect(await add("release")).toMatchObject({
      status: 409,
      error: 'PROJ/tools is in the task already, with the base branch main. Click "Add the repository" again to use that branch.',
    });
    expect(blockedOf(s)?.step).toBe(step);
    expect((await add("main")).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, toolsPr(s, three)?.base]).toEqual([null, s.tools.base]);
  },
  SLOW,
);

test(
  "AC-WAR32: a stacked part hears that the open change of the part below is not in its added repository, and the page says it",
  async () => {
    const s = await setup("pr_open", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("shared")] }, { writes: [file("more")] }],
      },
    });
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $one, override = 1 WHERE id = $two").run({ one, two });
    await s.build();
    await joinAt(s, s.tools.base);
    const page = () => shownView(taskDto(s.db, s.t()), two, { runner: "Claude" } as Parameters<typeof shownView>[2]).view.detail ?? "";
    const note = "K-11 also changes PROJ/tools, and this part does not have that change.";
    expect(page()).not.toContain(note);
    await say(s, one, "Change the tool.");
    const lines = () => s.contexts("step.md").at(-1) ?? "";
    expect(lines()).not.toContain("also changes PROJ/tools");
    expect(page()).toContain(note);
    await say(s, two, "Change the app.");
    expect(lines()).toContain(
      "also changes PROJ/tools, on the branch feature/K-11-one. That change is not in ./repos/PROJ/tools. Do not make it again.",
    );
    // After the PR below merged there, nothing is open.
    s.db.query("UPDATE task_pr SET state = 'merged' WHERE part = $one").run({ one });
    expect(page()).not.toContain(note);
  },
  2 * SLOW,
);

// The start row of part 2 is absent: an older version wrote none, or the app stopped after it made the worktree.
test(
  "AC-WAR33: an Undo of part 1 stores the start of part 2 first, so part 2 without a change gets no PR row",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:build": [makes("two", false)], "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }] },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'merge', after_part = $one WHERE id = $two").run({ one, two });
    await say(s, one, "Change the tool.");
    const next = await moveTools(s, "next");
    await update(s, one);
    s.db.query("UPDATE task_part SET start_mode = 'base', after_part = NULL WHERE id = $two").run({ two });
    await s.build();
    expect([toolsRow(s).base_commit, startIn(s, two)]).toEqual([next, next]);
    s.db.query("DELETE FROM task_part_start").run();
    await s.restart();
    await undo(s, one);
    expect([toolsRow(s).base_commit, startIn(s, two)]).toEqual([s.tools.base, next]);
    await say(s, two, "Only the app.");
    expect([s.t().blocked_json, toolsPr(s, two)]).toEqual([null, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR33: an update of part 1 onto a picked base stores the start of part 2 first",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:build": [makes("two", false)], "implement:instruct": [{ writes: [toolFile("one")] }] },
    });
    const [one, two] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    await say(s, one, "Change the tool.");
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    const id = toolsRow(s).id;
    s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id });
    s.db.query("UPDATE task_pr SET base_branch = 'release' WHERE task_repo = $id").run({ id });
    s.db.query("INSERT INTO task_base_change VALUES ($one, $id), ($two, $id)").run({ one, two, id });
    s.db.query("DELETE FROM task_part_start").run();
    await update(s, one);
    expect([toolsRow(s).base_commit, startIn(s, two), marks(s)]).toEqual([s.tools.base, old, [[two, id]]]);
  },
  2 * SLOW,
);

// ---------- A base branch that is gone (spec.md AC-WAR34 to AC-WAR51) ----------

const rowId = (s: S, repo: string) => taskRepos(s.db, s.t()).find((r) => r.repo === repo)?.id as number;
const goneAt = (s: S, repo: string) => ({
  kind: "preflight",
  step: null,
  text: `Needs you: main no longer exists in PROJ/${repo}. Pick another base branch.`,
  base: { taskRepo: rowId(s, repo), branch: "main" },
});
const again = async (s: S) => {
  expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBeLessThan(300);
  await s.loop().idle(s.id);
};

test(
  "AC-WAR34: a later part whose base branch is gone offers the pick, and it starts at the head of the picked branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const two = s.parts[1];
    await s.m.app.g(["update-ref", "refs/heads/release", s.base]);
    const release = await remoteCommit(s.m.app, "release", { "release.txt": "release\n" });
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect([blockedOf(s), s.t().state, s.part(two).state, s.runs()]).toEqual([goneAt(s, "app"), "implementing", "planned", 0]);
    expect(await pick(s, rowId(s, "app"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", release]);
    expect([marks(s), taskDto(s.db, s.t()).parts.map((p) => p.baseBranch)]).toEqual([[], ["main", "release"]]);
  },
  SLOW,
);

test(
  "AC-WAR34: Start this part again and a later part name a gone base branch of the main repository and of a submodule",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const two = s.parts[1];
    for (const r of [s.m.app, s.m.lib]) await r.g(["update-ref", "refs/heads/release", r.base]);
    await s.m.lib.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect([blockedOf(s), s.part(two).state]).toEqual([goneAt(s, "lib"), "planned"]);
    expect(await pick(s, rowId(s, "lib"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state]).toEqual([null, "self_reviewed"]);
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await s.loop().restart(s.db, s.id, two, { version: s.t().version })).toMatchObject({ status: 200 });
    await s.loop().idle(s.id);
    expect([blockedOf(s), s.part(two).state]).toEqual([goneAt(s, "app"), "implementing"]);
    expect(await pick(s, rowId(s, "app"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state]).toEqual([null, "self_reviewed"]);
  },
  2 * SLOW,
);

test(
  "AC-WAR35: while a part has its branch on the server, a gone base branch names the way out and offers no pick",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two", false)] } });
    const [one, two] = s.parts;
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    const text = (what: string) =>
      `Needs you: main no longer exists in PROJ/app. ${what} uses the base branch main, so the task cannot take another one. Create main on the server again, then click "Try again".`;
    expect(blockedOf(s)).toEqual({
      kind: "preflight",
      step: null,
      text: text("The branch feature/K-11-one of PROJ/app is on the server and"),
      base: { taskRepo: rowId(s, "app"), branch: "main", held: true },
    });
    s.db.query("UPDATE task_part SET remote_pr = 41 WHERE id = $one").run({ one });
    await again(s);
    expect([blockedOf(s)?.text, s.part(two).state]).toEqual([text("PR #41 of PROJ/app"), "planned"]);
    await s.m.app.g(["update-ref", "refs/heads/main", s.base]);
    await again(s);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", s.base]);
  },
  SLOW,
);

test(
  "AC-WAR36: a part on a tracked branch that is gone names that branch, and it starts after the branch is back",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two", false)] } });
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET adopted = 1 WHERE id = $one").run({ one });
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $one, override = 1 WHERE id = $two").run({ one, two });
    await s.m.app.g(["update-ref", "-d", "refs/heads/feature/K-11-one"]);
    await s.build();
    expect(blockedOf(s)).toEqual({
      kind: "preflight",
      step: null,
      text: 'Needs you: feature/K-11-one no longer exists in PROJ/app, and K-12 builds on it. Create feature/K-11-one on the server again, then click "Try again".',
    });
    await s.m.app.g(["update-ref", "refs/heads/feature/K-11-one", s.own]);
    await again(s);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", s.own]);
  },
  SLOW,
);

test(
  "AC-WAR37: a server that does not answer is not a missing branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const at = { row: { id: rowId(s, "app") }, project: "PROJ", repo: "app", base: "nope" } as Parameters<typeof fetchBase>[2];
    const fetched = (url: string) => fetchBase(s.dataDir, s.id, at, { url, config: [] }).catch((e) => e);
    const url = s.m.remotes.app as string;
    expect(await fetched(url)).toBeInstanceOf(BranchGone);
    const e = await fetched(`${url}.gone`);
    expect([e instanceof Error, e instanceof BranchGone]).toEqual([true, false]);
    s.m.remotes.app = `${url}.gone`;
    await s.build();
    expect(blockedOf(s).text).toStartWith("Needs you: Cannot read the branches of PROJ/app.");
    expect([blockedOf(s).kind, blockedOf(s).base, s.part(s.parts[1]).state]).toEqual(["preflight", undefined, "planned"]);
    s.m.remotes.app = url;
    await again(s);
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
  },
  SLOW,
);

const DECLINED = `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
  VALUES ($one, $id, 'feature/K-11-one', 'main', $base, $head, $head, 41, 'declined')`;

test(
  "AC-WAR39 and AC-WAR41: a gone base branch at the PR click offers the pick, and a declined PR of a merged part keeps its base",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    const id = toolsRow(s).id;
    await s.build();
    s.db.query(DECLINED).run({ one, id, base: s.tools.base, head: await moveTools(s, "one") });
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: two });
    // The base check ends the reason only after the branch is back.
    await s.loop().checkBases(s.db, s.id);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: two });
    await s.tools.g(["update-ref", "refs/heads/main", s.tools.base]);
    await s.loop().checkBases(s.db, s.id);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.t().state]).toEqual([null, "implementing"]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    expect(await pick(s, id, "next")).toEqual([200, null]);
    expect(s.db.query("SELECT part, base_branch FROM task_pr WHERE task_repo = $id ORDER BY part").values({ id })).toEqual([
      [one, "main"],
      [two, "next"],
    ]);
    await update(s, two);
    expect(await openAll(s, two)).toEqual([202, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR40: a late change of a merged part after a pick names the rebase onto the new base",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    await s.build();
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const text = `The base branch of PROJ/tools is now release. The app cannot update ${TWO}, because the main PR merged. Run git rebase --onto ${s.tools.base.slice(0, 12)} ${old.slice(0, 12)} in the folder of PROJ/tools. Then push the branch, and open its PR in Bitbucket.`;
    const tools = () => openTools(s, two);
    expect(await tools()).toBe(text);
    s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $three").run({ three });
    expect(await tools()).toBe(`${text} Then close the task.`);
  },
  2 * SLOW,
);

test(
  "AC-WAR42: a part of an older version finds its start behind a moved row, and a commit by hand stays a change",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }],
      },
    });
    const [one, two] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    await say(s, one, "Change the tool.");
    const id = toolsRow(s).id;
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id });
    s.db.query("UPDATE task_pr SET base_branch = 'release' WHERE task_repo = $id").run({ id });
    s.db.query("INSERT INTO task_base_change VALUES ($one, $id)").run({ one, id });
    await update(s, one);
    s.db.query("DELETE FROM task_part_start").run();
    expect(toolsRow(s).base_commit).toBe(s.tools.base);
    await say(s, two, "Change only the app.");
    expect(toolsPr(s, two)).toBeNull();
    s.db.query("DELETE FROM task_part_start").run();
    // A commit by hand is no commit of a base.
    const cache = cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id });
    const g = async (...a: string[]) => (await git([`--git-dir=${cache}`, ...a], { env: s.tools.env })).trim();
    const hand = await g("commit-tree", `${old}^{tree}`, "-p", old, "-m", "by hand");
    const start = (head: string) => oldStart(s.db, toolsRow(s), (c) => mergeBase(s.dataDir, cache, head, ...c));
    expect([await start(old), await start(hand)]).toEqual([old, old]);
  },
  2 * SLOW,
);

// A push takes only a branch with a valid Jira key. The keys of the setup have one letter.
const realKeys = (s: S) => {
  for (const p of s.parts.slice(1))
    s.db
      .query("UPDATE task_part SET branch = replace(branch, 'K-', 'KX-'), keys_json = replace(keys_json, 'K-', 'KX-') WHERE id = $p")
      .run({ p });
  s.db.query("UPDATE task_subtask SET key = replace(key, 'K-', 'KX-') WHERE ord > 1").run();
  s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.maxOpen', 5)").run();
};
// The folder of part 2 in PROJ/tools, as a user works in it.
const toolsFolder = (s: S) => {
  const c = [...new Glob("**/part-2/repos/PROJ/tools/*.c").scanSync({ cwd: s.dataDir, dot: true })][0] as string;
  const wt = join(s.dataDir, c, "..");
  const who = ["-c", "user.name=A", "-c", "user.email=a@example.com", "-c", "core.editor=true"];
  return { wt, g: async (...a: string[]) => (await git(["-C", wt, ...who, ...a], { env: gitSetup(s.dataDir).env })).trim() };
};
// The commands of a text of the app: a merge or a rebase by hand, with each stop solved as the text says.
const obey = async (s: S, theirs: string[]) => {
  const { g } = toolsFolder(s);
  const args =
    /git (merge|rebase --onto \S+) [0-9a-f]{12}/
      .exec(blockedOf(s)?.text ?? "")?.[0]
      .split(" ")
      .slice(1) ?? [];
  let ok = await g(...args).then(
    () => true,
    () => false,
  );
  for (let i = 0; !ok && i < 9; i++) {
    const at = args[0] === "rebase" ? await g("log", "-1", "--format=%s", "REBASE_HEAD") : null;
    if (at === null || !theirs.includes(at)) await g("add", "-A");
    const next = at === null ? ["commit", "-m", "Merge release"] : theirs.includes(at) ? ["rebase", "--skip"] : ["rebase", "--continue"];
    ok = await g(...next).then(
      () => true,
      () => false,
    );
  }
  expect(ok).toBe(true);
  return args;
};
const openTools = async (s: S, p: number) => {
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop().running, syncNow: () => {} });
  const r = await op.openRows(s.db, s.id, p, { version: s.t().version, rows: [{ taskRepo: toolsRow(s).id, reviewers: [] }] });
  await op.idle(s.id);
  return "error" in r ? r.error : null;
};

test(
  "AC-WAR43 and AC-WAR44: a gone base branch stops only the part that needs it, and a Skip of that part ends the reason",
  async () => {
    const s = await setup("merged", {
      seq: { "implement:build": [makes("two"), makes("three", false)], "implement:instruct": [{ writes: [file("more")] }, {}] },
    });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    s.third();
    realKeys(s);
    await s.build();
    expect([s.part(two).state, s.part(three).state]).toEqual(["self_reviewed", "self_reviewed"]);
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    const reason = { ...goneAt(s, "tools"), part: two };
    expect(blockedOf(s)).toEqual(reason);
    // The other part takes a message, its checks, an update, and its PR. The reason comes back after each work.
    const page = shownView(taskDto(s.db, s.t()), three, { runner: "Claude" } as Parameters<typeof shownView>[2]).view;
    expect(page.status).not.toContain("no longer exists");
    const head = s.part(three).head;
    expect(s.loop().fixPoints(s.db, s.id, three, { version: s.t().version })).not.toMatchObject({ error: TASK_STATE_TEXT.implementing });
    await say(s, three, "Change the app more.");
    expect([s.part(three).head === head, s.t().state, blockedOf(s)]).toEqual([false, "implementing", reason]);
    const again = s.loop().resume(s.db, s.id, { version: s.t().version, option: "checks", part: three });
    expect(again.status).toBe(202);
    await s.loop().idle(s.id);
    expect(blockedOf(s)).toEqual(reason);
    const app = await remoteCommit(s.m.app, "main", { "base.txt": "base\n" });
    expect((await s.loop().update(s.db, s.id, three, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.part(three).base_commit, blockedOf(s)]).toEqual([app, reason]);
    expect(await openAll(s, three)).toEqual([202, null]);
    expect([s.part(three).state, blockedOf(s)]).toEqual(["pr_open", reason]);
    expect((await s.loop().skip(s.db, s.id, two, { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    expect(s.t().blocked_json).toBeNull();
  },
  3 * SLOW,
);

test(
  "AC-WAR45: after the PR that held the base branch ended, the base check offers the pick",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    s.third();
    realKeys(s);
    await s.build();
    expect(await openAll(s, two)).toEqual([202, null]);
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect((await openAll(s, three))[0]).toBe(409);
    expect(blockedOf(s)).toMatchObject({ part: three, base: { held: true } });
    const held = s.t().version;
    await s.loop().checkBases(s.db, s.id);
    expect([blockedOf(s)?.base?.held, s.t().version]).toEqual([true, held]);
    s.db.query("UPDATE task_pr SET state = 'declined' WHERE part = $two").run({ two });
    s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $two").run({ two });
    expect((await s.loop().drop(s.db, s.id, two, { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await s.loop().checkBases(s.db, s.id);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: three });
    expect(await pick(s, toolsRow(s).id, "next")).toEqual([200, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR46: the rebase by hand of a branch with a merge starts at the newest commit of the old base, and the text names the edits",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    const two = s.parts[1];
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    const newer = await moveTools(s, "newer");
    // The base check fetches the newer commit, and the user merges it in the folder with an edit.
    await s.loop().checkBases(s.db, s.id);
    const { wt, g } = toolsFolder(s);
    await g("merge", "--no-ff", "--no-commit", newer);
    writeFileSync(join(wt, "byhand.c"), "int byhand;\n");
    await g("add", ".");
    await g("commit", "-m", "Merge main and adapt");
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const text = (await openTools(s, two)) as string;
    const [release, from] = [s.tools.base.slice(0, 12), newer.slice(0, 12)];
    expect(text).toContain(
      `Run git rebase --onto ${release} ${from} in the folder of PROJ/tools. Make the edits of each merge commit again, and commit them. Then push the branch,`,
    );
    await g("rebase", "--onto", release, from);
    // The PR has no commit of the old base.
    expect((await g("log", "--format=%an|%s", `${release}..HEAD`)).split("\n")).toHaveLength(1);
    expect((await g("ls-files")).split("\n")).not.toContain("old.h");
  },
  2 * SLOW,
);

test(
  "AC-WAR48: the texts of the app lead from the pick to a PR with only the commits of the part, also after a merge of the new base",
  async () => {
    const tool = { path: "repos/PROJ/tools/tool.c", text: "int tool = 2;\n" };
    const two = { ...makes("two"), writes: [file("two"), toolFile("two"), tool] };
    const s = await setup("merged", { seq: { "implement:build": [two] } });
    const part = s.parts[1];
    realKeys(s);
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    // release leaves main before the start of the part. Two commits change one line, so git stops at the first one in a second replay.
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await remoteCommit(s.tools, "release", { "tool.c": null, "rel.h": "int rel;\n" }, "release 1");
    const rel = await remoteCommit(s.tools, "release", { "rel.h": "int rel2;\n" }, "release 2");
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, part)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const run = async () => {
      expect((await s.loop().update(s.db, s.id, part, { version: s.t().version })).status).toBe(202);
      await s.loop().idle(s.id);
    };
    const clicks = async () => {
      s.loop().stop(s.db, s.id, { version: s.t().version });
      await s.loop().idle(s.id);
      s.loop().resume(s.db, s.id, { version: s.t().version });
      await s.loop().idle(s.id);
      s.loop().resume(s.db, s.id, { version: s.t().version, option: "checks", part });
      await s.loop().idle(s.id);
    };
    const theirs = ["release 1", "release 2"];
    await run();
    expect(await obey(s, theirs)).toEqual(["merge", rel.slice(0, 12)]);
    await clicks();
    await run();
    expect(blockedOf(s)?.text).toContain(
      "When git stops at a commit of release, run git rebase --skip. Make the edits of each merge commit",
    );
    expect(blockedOf(s)?.text).toContain("again, and commit them. Then click");
    expect(await obey(s, theirs)).toEqual(["rebase", "--onto", rel.slice(0, 12), old.slice(0, 12)]);
    await clicks();
    await run();
    expect(s.t().blocked_json).toBeNull();
    expect(await openAll(s, part)).toEqual([202, null]);
    const sent = await s.tools.g(["log", "--format=%s", `refs/heads/release..refs/heads/${s.part(part).branch}`]);
    expect(sent.split("\n")).toHaveLength(1);
    expect(sent).toContain("Part two");
  },
  3 * SLOW,
);

test(
  "AC-WAR48: a new base behind the merged commit of the old one, and a second click after the rebase",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    const two = s.parts[1];
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    // release holds the start of the part, but not the commit that the user merged.
    const release = await moveTools(s, "middle");
    const newer = await moveTools(s, "newer");
    await s.loop().checkBases(s.db, s.id);
    const { g } = toolsFolder(s);
    await g("merge", "--no-ff", "-m", "Merge main", newer);
    await s.tools.g(["update-ref", "refs/heads/release", release]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    expect((await s.loop().update(s.db, s.id, two, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    const run = `Run git rebase --onto ${release.slice(0, 12)} ${newer.slice(0, 12)} in the folder`;
    expect(blockedOf(s)?.text).toContain(run);
    // The main PR merges now, so only the text of the PR click is left.
    s.db.query("UPDATE task SET blocked_json = NULL WHERE id = $id").run({ id: s.id });
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    expect(await openTools(s, two)).toContain(run);
    await g("rebase", "--onto", release, newer);
    expect(await openTools(s, two)).toContain("because the main PR merged. Push the branch, and open its PR in Bitbucket.");
    expect((await g("log", "--format=%s", `${release}..HEAD`)).split("\n")).toHaveLength(1);
  },
  2 * SLOW,
);

test(
  "AC-WAR50 and AC-WAR51: after an update of another part, the reason of the PR click is back before the next part starts",
  async () => {
    const s = await setup("self_reviewed", { seq: { "implement:build": [makes("two"), makes("three", false)] } });
    const [one, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    await s.build();
    s.third();
    const start = s.db.query("UPDATE task_part SET start_mode = $mode, after_part = $after WHERE id = $three");
    start.run({ mode: "merge", after: two, three });
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    start.run({ mode: "base", after: null, three });
    await remoteCommit(s.m.app, "main", { "base.txt": "base\n" });
    expect((await s.loop().update(s.db, s.id, one, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([blockedOf(s), s.part(three).state]).toEqual([{ ...goneAt(s, "tools"), part: two }, "planned"]);
    const { status } = shownView(taskDto(s.db, s.t()), three, { runner: "Claude" } as Parameters<typeof shownView>[2]).view;
    expect(status).toBe("K-13 (3 of 3): Waits until you act on K-12 (2 of 3).");
  },
  2 * SLOW,
);

test(
  "AC-WAR47: a part that started on an update which its part undid keeps that start",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }],
      },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'merge', after_part = $one WHERE id = $two").run({ one, two });
    await say(s, one, "Change the tool.");
    const next = await moveTools(s, "next");
    await update(s, one);
    s.db.query("UPDATE task_part SET start_mode = 'base', after_part = NULL WHERE id = $two").run({ two });
    await s.build();
    expect(startIn(s, two)).toBe(next);
    await undo(s, one);
    expect(toolsRow(s).base_commit).toBe(s.tools.base);
    s.db.query("DELETE FROM task_part_start").run();
    await say(s, two, "Change only the app.");
    expect(toolsPr(s, two)).toBeNull();
  },
  2 * SLOW,
);

// ---------- Two built parts ----------

const steps = (s: S, p: number, after = 0) =>
  (
    s.db.query("SELECT id, kind, item, state FROM task_step WHERE part = $p AND id > $after ORDER BY id").all({ p, after }) as {
      id: number;
      kind: string;
      item: string;
      state: string;
    }[]
  ).map((x) => `${x.kind}:${x.item}:${x.state}`);
const lastStep = (s: S) => (s.db.query("SELECT MAX(id) AS id FROM task_step").get() as { id: number }).id;
const say = async (s: S, p: number, text: string) => {
  const r = await s.loop().instruct(s.db, s.id, { version: s.t().version, part: p, text });
  expect(r.status).toBe(202);
  await s.loop().idle(s.id);
};
const update = async (s: S, p: number) => {
  const r = await s.loop().update(s.db, s.id, p, { version: s.t().version });
  expect(r.status).toBe(202);
  await s.loop().idle(s.id);
  expect(s.t().blocked_json).toBeNull();
};
const pointsOf = (s: S, p: number) => taskDto(s.db, s.t()).parts.find((x) => x.id === p)?.points ?? [];
// The files of a worktree of a part: part 1 holds src/one.ts.
const partFile = (s: S, path: string) => {
  const f = [...new Glob(`**/part-1/${path}`).scanSync({ cwd: s.dataDir, dot: true })][0];
  return f ? readFileSync(join(s.dataDir, f), "utf8") : null;
};

test(
  "Fix all: the points of part 2 are not the points of part 1, and the fix runs in part 2",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        review: [{ review: review([{ ...point("minor"), path: "src/two.ts", anchorText: "export const two = 1;" }]) }],
        "implement:fix": [{ writes: [{ path: "repo/src/two.ts", text: "export const two = 2;\n" }] }],
      },
    });
    await s.build();
    const [one, two] = s.parts;
    expect([s.part(one).state, s.part(two).state]).toEqual(["self_reviewed", "self_reviewed"]);
    const head = s.part(one).head;
    const after = lastStep(s);
    // Part 1 has no own review, so it has no point. A point of part 2 does not run there.
    expect(s.loop().fixPoints(s.db, s.id, one, { version: s.t().version })).toMatchObject({
      status: 409,
      error: "No point waits for a fix.",
    });
    const [id] = (s.db.query("SELECT id FROM review_item WHERE kind = 'finding'").all() as { id: number }[]).map((x) => x.id);
    expect(s.loop().fixPoints(s.db, s.id, one, { version: s.t().version, points: [id as number] }).status).toBe(409);
    await s.loop().idle(s.id);
    expect([steps(s, one, after), s.part(one).head]).toEqual([[], head]);
    expect([pointsOf(s, one), pointsOf(s, two).map((p) => p.id)]).toEqual([[], [id as number]]);

    const two0 = s.part(two).head;
    expect(s.loop().fixPoints(s.db, s.id, two, { version: s.t().version }).status).toBe(202);
    await s.loop().idle(s.id);
    expect(steps(s, one, after)).toEqual([]);
    expect(steps(s, two, after)).toEqual(["fix:points:ok", "check:checks:ok", "commit:points:ok", "review:review:ok"]);
    expect(s.part(one).head).toBe(head);
    expect(s.part(two).head).not.toBe(two0);
  },
  SLOW,
);

for (const libWritable of [true, false])
  test(
    `an update of part 2 past a moved gitlink leaves the submodule of part 1, lib writable ${libWritable}`,
    async () => {
      const s = await setup("self_reviewed", {
        libWritable,
        seq: { "implement:instruct": [{ writes: [{ path: "repo/src/one.ts", text: "export const one = 1;\n" }] }] },
      });
      await s.build();
      const [one, two] = s.parts;
      const to = await s.move();
      await update(s, two);
      expect(await s.link("app", s.part(two).head, "lib")).toBe(to.lib2);
      const after = lastStep(s);
      await say(s, one, "Add one.");
      expect(s.t().blocked_json).toBeNull();
      // One own review: the submodule did not change in part 1.
      expect(steps(s, one, after)).toEqual(["instruct:I1:ok", "check:I1:ok", "commit:I1:ok", "review:review:ok"]);
      expect(await s.link("app", s.part(one).head, "lib")).toBe(s.m.lib.base);
      expect(s.db.query("SELECT 1 FROM task_pr WHERE part = $one").all({ one })).toEqual([]);
      // Only src/one.ts, and nothing of the submodule.
      expect(s.db.query("SELECT files, lines FROM task_part WHERE id = $one").get({ one })).toEqual({ files: 1, lines: 1 });
    },
    SLOW,
  );

test(
  "a reset of part 1 after an update of part 2 keeps the gitlink of part 1 in a read-only submodule, and saves the work first",
  async () => {
    const s = await setup("self_reviewed", {
      libWritable: false,
      seq: {
        "implement:instruct": [
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 9;\n" }] },
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 8;\n" }], hang: true },
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 7;\n" }] },
        ],
      },
    });
    await s.build();
    const [one, two] = s.parts;
    await say(s, one, "One.");
    await s.move();
    await update(s, two);
    expect((await s.loop().instruct(s.db, s.id, { version: s.t().version, part: one, text: "Two." })).status).toBe(202);
    await until(() => partFile(s, "repo/src/one.ts")?.includes("= 8") === true);
    expect(s.loop().stop(s.db, s.id, { version: s.t().version }).status).toBe(200);
    await s.loop().idle(s.id);
    expect(partFile(s, "repo/src/one.ts")).toBe("export const one = 9;\n");
    // The reset of the locked submodule goes to the gitlink of part 1.
    expect(partFile(s, "repo/lib/lib.c")).toBe("int lib;\n");
    const saved = [...new Glob("**/*.patch").scanSync({ cwd: s.dataDir, dot: true })].map((f) => readFileSync(join(s.dataDir, f), "utf8"));
    expect(saved.some((x) => x.includes("+export const one = 8;"))).toBe(true);
    await say(s, one, "Three.");
    expect(s.t().blocked_json).toBeNull();
    expect(partFile(s, "repo/src/one.ts")).toBe("export const one = 7;\n");
    expect(await s.link("app", s.part(one).head, "lib")).toBe(s.m.lib.base);
  },
  SLOW,
);

test(
  "an update of part 2 keeps the start commit of lib in part 1: Undo of a red update of part 1 restores it, and Start again uses it",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:instruct": [{ writes: [{ path: "repo/lib/one.c", text: "int one;\n" }] }] },
    });
    await s.build();
    const [one, two] = s.parts;
    await say(s, one, "Change lib.");
    const lib = () => s.db.query("SELECT base_commit, head FROM task_pr WHERE part = $one").get({ one });
    const before = lib();
    expect(before).toMatchObject({ base_commit: s.m.lib.base });
    const to = await s.move();
    await update(s, two);
    expect([s.row("lib").base_commit, lib()]).toEqual([to.lib2, before]);

    const check = join(dirs[0] as string, "check.ts");
    writeFileSync(check, 'console.log("(fail) one");\nprocess.exit(1);\n');
    expect((await s.loop().update(s.db, s.id, one, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([JSON.parse(s.t().blocked_json ?? "null")?.kind, lib()]).toMatchObject(["red", { base_commit: to.lib2 }]);
    expect(await s.loop().undoUpdate(s.db, s.id, one, { version: s.t().version })).toMatchObject({ status: 200 });
    expect(lib()).toEqual(before);

    writeFileSync(check, 'console.log("1 pass");\n');
    // Only a part that is not on the server can start again.
    s.db.query("UPDATE task_part SET pushed = NULL WHERE id = $one").run({ one });
    expect(await s.loop().restart(s.db, s.id, one, { version: s.t().version })).toMatchObject({ status: 200 });
    expect([partFile(s, "repo/lib/lib.c"), partFile(s, "repo/lib/one.c")]).toEqual(["int lib;\n", null]);
    await s.loop().idle(s.id);
  },
  2 * SLOW,
);
