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
import { cachePath, gitSetup } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { createLoop } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { partDiff } from "../../src/server/tasks/pr";
import { resolveTaskRepos, type TaskRepoRow, taskRepos } from "../../src/server/tasks/repos";
import { advancePart, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { type PartState, specResult } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { point, review, until } from "./loop-fixture";
import { depsOf, gitmodules, type MultiOptions, mainCache, multiRepo, OTHER_URL } from "./repos-fixture";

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
// 3 (K-12, K-13) are planned from main. seq: the runs of the fake CLI, over the default ones.
async function setup(one: PartState, o: MultiOptions & { seq?: FakeScenario["seq"] } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-pin-")));
  dirs.push(root);
  const fake = startFakeBitbucket();
  const m = await multiRepo(root, fake, o);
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
    db,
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
