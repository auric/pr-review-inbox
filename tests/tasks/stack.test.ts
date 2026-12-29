// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.20.10 (WP-ST4, AC-B15, AC-B79 to AC-B82): the push of a part, the update of a part on top of
// another part, and the move after the lower part merged with a merge commit, a squash, or another way. Part A (ABC-11) is open into main,
// part B (ABC-12) builds on A and is open into A's branch, part C (ABC-13) waits for B. A temp bare remote, the fake Bitbucket, and the fake
// CLI. No test starts the real CLI or reaches a forge or Jira. Each push and PR write runs only on the call of a route method, which stands
// for the user's click.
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
import { startable, syncParts } from "../../src/server/tasks/gates";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { createLoop } from "../../src/server/tasks/loop";
import { claimTaskEvents } from "../../src/server/tasks/notify";
import { partStepFile, renderDocs, toPlan } from "../../src/server/tasks/plan";
import { createPrOpener } from "../../src/server/tasks/pr";
import { pushRefusal } from "../../src/server/tasks/push";
import { approveSubtasks } from "../../src/server/tasks/subtasks";
import { ADOPTED, advancePart, partDocsOf, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { commitStep, openWorktree } from "../../src/server/tasks/worktree";
import type { ApiError, TaskDiffDto, TaskPrDto } from "../../src/shared/dto";
import { specResult, stepDetail, type TaskBlocked } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, forgeMerge, key, type Reply, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";
import { commitHand } from "./get-commits-fixture";
import { implement, remoteCommit, WHO, write } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/loop", "tasks/update", "tasks/push", "tasks/tasks", "tasks/subtasks", "tasks/plan"])
  console.log(`stack.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 240_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const PARENT = "ABC-10";
const A = "feature/ABC-11-a";
const B = "feature/ABC-12-b";
const C = "feature/ABC-13-c";
const NAMES = ["one", "two", "three"];
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const CLEAN = { summary: "Fine.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] };
// A adds src/a.txt with line 3 "a3". B changes line 3 to "b3".
const lines = (third: string) => `${[1, 2, third, 4, 5, 6].map((x) => (typeof x === "number" ? `line ${x}` : x)).join("\n")}\n`;
const RESOLVED = { path: "repo/src/a.txt", text: lines("b3") };
const NOT_MATCHED = "Bitbucket merged ABC-11 in a way that the app cannot match. The update merges main, and conflicts can come up.";
const NO_TEST = "Needs you: add a test command in More, Commands of this task. The build needs it to see red and green tests.";

// The test command: green while no file under src/ holds a conflict marker.
const CHECK = `import { existsSync, readdirSync, readFileSync } from "node:fs";
const bad = existsSync("src") && readdirSync("src").some((f) => readFileSync("src/" + f, "utf8").includes("<<<<<<<"));
console.log(bad ? "FAIL conflict marker" : "1 pass");
process.exit(bad ? 1 : 0);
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
  title: "Build the sub-tasks",
  map: NAMES.map((name) => ({ path: `src/${name}.ts`, line: null, symbol: "", kind: "change", what: `The ${name}.` })),
  parts: NAMES.map((name, i) => planPart(i + 1, name)),
  // task-builder-v2.md section 5.2: the plan file of a part lists the steps of the whole task and of that part.
  external: [
    { id: "E1", kind: "jira_move", title: "Move the task to review", after: null, host: "", why: "" },
    { id: "E2", kind: "merge", title: "Merge part one", after: 1, host: "", why: "A person merges PRs." },
    { id: "E3", kind: "manual_verify", title: "Check part two by hand", after: 2, host: "", why: "" },
  ],
});

type Part = {
  id: number;
  branch: string;
  base_branch: string;
  base_commit: string | null;
  state: string;
  head: string | null;
  pushed: string | null;
  pr: number | null;
  remote_pr: number | null;
  override: number;
};

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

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

// AC-B82: no push argv has a force flag or a "+" refspec, and each push after the first push of a branch leases the commit of the push
// before it. pushTaskBranch checks the fast-forward before each push with a lease.
function noForce(pushes: string[][], before: Map<string, string> = new Map()) {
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

// A task ABC-10 with built parts A (ord 1, open into main) and B (ord 2, on top of A). openB: B has its PR into A's branch. C (ord 3)
// waits for B.
// openA: false: part A waits for its PR, and part B is planned.
async function setup(o: { openA?: boolean; openB?: boolean; seq?: Record<string, unknown[]> } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-st4-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  runner.write({
    fixture: claudeStream(root, "st4", "claude-synthetic/review-flat.jsonl"),
    seq: { review: [{ review: CLEAN }], ...o.seq },
  });
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo", { remote: r });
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
  const syncs: (number | undefined)[] = [];
  const prs = createPrOpener({ review: jobs, settings, live, working: loop.running, syncNow: (pr) => syncs.push(pr) });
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
  const docs = { ...renderDocs(PARENT, "Speed up the cache", "small", plan), version: 1, parsed: plan, approved: true };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          settings_json, subtasks, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, 'Speed up the cache', 'implementing', 'small', 'rule', 'main', $base, $dir, $docs, $estimate,
          $settings, 1, 1, 1)
        RETURNING id`,
      )
      .get({
        key: PARENT,
        base,
        dir: `specs/${PARENT}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
        settings: JSON.stringify({ branchPrefix: "feature/", existing: "continue", maxOpen: 3 }),
      }) as { id: number }
  ).id;
  for (const [i, k] of ["ABC-11", "ABC-12", "ABC-13"].entries())
    db.query(
      `INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, found_json, read_at, status_at)
      VALUES ($task, $key, $ord, $summary, 'To Do', 'new', NULL, '[]', '[]', 1, 1)`,
    ).run({ task, key: k, ord: i + 1, summary: `Do ${k}` });
  const insert = (ord: number, branch: string, baseBranch: string, start: string, after: number | null) =>
    (
      db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, after_part, spec_dir, created_at,
            updated_at)
          VALUES ($task, $ord, 'single', $title, $branch, $base, 'planned', $keys, $start, $after, $dir, 1, 1) RETURNING id`,
        )
        .get({
          task,
          ord,
          title: `Part ${NAMES[ord - 1]}`,
          branch,
          base: baseBranch,
          keys: JSON.stringify([`ABC-1${ord}`]),
          start,
          after,
          dir: `specs/ABC-1${ord}/`,
        }) as { id: number }
    ).id;
  const pA = insert(1, A, "main", "base", null);
  const pB = insert(2, B, A, "stack", pA);
  const pC = insert(3, C, B, "stack", pB);

  const t = () => taskRow(db, task) as TaskRow;
  const part = (id: number) => db.query("SELECT * FROM task_part WHERE id = $id").get({ id }) as Part;
  const wt = (ord: number, branch: string, from: string) =>
    openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task, ord, branch, base: from });
  const built = (id: number, head: string, commit: string) =>
    db.query("UPDATE task_part SET head = $head, base_commit = $commit, state = 'self_reviewed' WHERE id = $id").run({ id, head, commit });
  const open = async (id: number) => {
    const res = await prs.open(db, task, id, { version: t().version, reviewers: [] });
    if (res.status !== 200) throw new Error(`The PR of part ${id} did not open: ${JSON.stringify(res)}`);
  };

  // Part A adds src/a.txt and src/only-a.txt.
  const wa = await wt(1, A, base);
  // part-session.md section 2.19: a part of a part plan commits no plan file. Its card stays outside the repository.
  await write(wa, { "src/a.txt": lines("a3"), "src/only-a.txt": "a\n" });
  const aHead = (await commitStep(wa, "ABC-11: Add a", WHO, ["src/a.txt", "src/only-a.txt"])) as string;
  built(pA, aHead, base);
  if (o.openA !== false) await open(pA);
  // Part B starts from the pushed head of A, changes line 3 of src/a.txt, and adds src/b.txt.
  const wb = await wt(2, B, aHead);
  await write(wb, { "src/a.txt": lines("b3"), "src/b.txt": "b\n" });
  const bHead = (await commitStep(wb, "ABC-12: Add b", WHO, ["src/a.txt", "src/b.txt"])) as string;
  if (o.openA !== false) built(pB, bHead, aHead);
  if (o.openA !== false && o.openB !== false) await open(pB);

  const cache = cachePath(longPath(dataDir), { project: "PROJ", repo: "repo", id: task });
  const cacheGit = async (args: string[]) => (await git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env })).trim();
  const steps = () =>
    (
      db.query("SELECT kind, item, state, detail_json FROM task_step WHERE task = $id ORDER BY id").all({ id: task }) as {
        kind: string;
        item: string | null;
        state: string;
        detail_json: string;
      }[]
    ).map((s) => ({ ...s, detail: stepDetail.parse(JSON.parse(s.detail_json)) }));
  const flow = () =>
    steps()
      .filter((s) => !["push", "pr", "retarget"].includes(s.kind))
      .map((s) => `${s.kind}:${s.item ?? "-"}:${s.state}`);
  const blocked = () => {
    const b = t().blocked_json;
    return b === null ? null : (JSON.parse(b) as TaskBlocked);
  };
  const update = async (id: number) => {
    const res = await loop.update(db, task, id, { version: t().version });
    await loop.idle(task);
    return res;
  };
  const lowerOfPart = (id: number) => taskDto(db, t()).parts.find((p) => p.id === id)?.lower ?? null;
  const prOf = (id: number) => w.prs.get(part(id).remote_pr as number);
  const remoteHead = (branch: string) => r.g(["rev-parse", `refs/heads/${branch}`]);
  // The sync marks the merge of A (WP-ST5): the part state, else the synced PR state.
  const merged = (how: "part" | "pr") => {
    if (how === "pr") db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: part(pA).pr });
    else {
      const res = advancePart(db, { task, version: t().version, part: pA }, { type: "MERGED" });
      if (res.status !== 200) throw new Error(res.error);
    }
  };
  // Bitbucket merges the PR of A into main.
  const mergeA = async (m: { squash: boolean; edit?: Record<string, string> }) => {
    const res = await forgeMerge(r, { target: "main", source: A, ...m });
    w.merge(part(pA).remote_pr as number, { activity: res.commit, parents: res.parents });
    return res;
  };
  return {
    root,
    r,
    db,
    fake,
    w,
    jobs,
    settings,
    live,
    dataDir,
    loop,
    prs,
    syncs,
    base,
    task,
    pA,
    pB,
    pC,
    aHead,
    bHead,
    t,
    part,
    wt,
    cacheGit,
    steps,
    flow,
    blocked,
    update,
    lowerOfPart,
    prOf,
    remoteHead,
    merged,
    mergeA,
  };
}

type S = Awaited<ReturnType<typeof setup>>;
const version = (s: S) => ({ version: s.t().version });
// One more commit of a part, as Tell Claude leaves it: the head moves, and nothing is on the server yet.
async function newCommit(s: S, id: number, ord: number, branch: string, files: Record<string, string>) {
  const w = await s.wt(ord, branch, s.part(id).base_commit as string);
  await write(w, files);
  const head = (await commitStep(w, "more work", WHO, Object.keys(files))) as string;
  s.db.query("UPDATE task_part SET head = $head WHERE id = $id").run({ id, head });
  return head;
}

describe("changes in a lower part before its merge (spec.md section 6.20.10)", () => {
  test(
    "AC-B79: Push to A is a fast-forward with the lease; B's base check shows A's new commits; the update merges them; Push to B needs no force",
    async () => {
      const s = await setup();
      const spy = spyGit();
      const a2 = await newCommit(s, s.pA, 1, A, { "src/only-a.txt": "a2\n" });
      const pushed = await s.prs.pushNow(s.db, s.task, s.pA, version(s));
      expect(pushed.status).toBe(202);
      expect([s.part(s.pA).pushed, await s.remoteHead(A)]).toEqual([a2, a2]);
      expect((await s.prs.pushNow(s.db, s.task, s.pA, version(s))) as ApiError).toMatchObject({ error: `${A} has no new commits.` });

      await s.loop.checkBases(s.db, s.task);
      expect(
        taskDto(s.db, s.t())
          .parts.find((p) => p.id === s.pB)
          ?.bases.map((b) => [b.branch, b.newCommits]),
      ).toEqual([[A, 1]]);
      expect((await s.update(s.pB)).status).toBe(202);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      expect(s.steps().find((x) => x.kind === "update")?.detail.update?.repos).toEqual([
        { taskRepo: expect.any(Number), base: A, mode: "merge", newBaseHead: a2 },
      ]);
      // The update writes the base commit of the part, never the base commit of the task.
      expect([s.part(s.pB).base_commit, s.t().base_commit]).toEqual([a2, s.base]);
      expect((await s.prs.pushNow(s.db, s.task, s.pB, version(s))).status).toBe(202);
      expect(await s.remoteHead(B)).toBe(s.part(s.pB).head as string);
      // Each push after the first push of a branch is a fast-forward with the lease and no "+".
      const pushes = spy.pushes();
      expect(pushes).toHaveLength(2);
      noForce(
        pushes,
        new Map([
          [A, s.aHead],
          [B, s.bHead],
        ]),
      );
      await s.r.g(["merge-base", "--is-ancestor", s.bHead, s.part(s.pB).head as string]);
    },
    SLOW,
  );
});

describe("the commits of a colleague on the branches of a stack (get-commits.md, WP-GC1)", () => {
  test(
    "AC-PRG97, AC-PRG98: each part shows only the commits of its own branch, never those of the part below; one ls-remote serves all parts",
    async () => {
      const s = await setup();
      const theirs = async () => {
        await s.loop.checkBases(s.db, s.task);
        const parts = taskDto(s.db, s.t()).parts;
        return [s.pA, s.pB].map((id) => parts.find((p) => p.id === id)?.bases[0]?.theirs?.newest.map((c) => c.title) ?? null);
      };
      const a2 = await newCommit(s, s.pA, 1, A, { "src/only-a.txt": "a2\n" });
      expect((await s.prs.pushNow(s.db, s.task, s.pA, version(s))).status).toBe(202);
      const spy = spyGit();
      expect(await theirs()).toEqual([null, null]);
      expect(spy.calls.filter((a) => a.includes("ls-remote"))).toHaveLength(1);
      // A colleague merges the newer lower branch into the branch of B.
      const tree = await s.r.g(["rev-parse", `${s.bHead}^{tree}`]);
      const merge = await s.r.g(["commit-tree", tree, "-p", s.bHead, "-p", a2, "-m", "Merge A"]);
      await s.r.g(["update-ref", `refs/heads/${B}`, merge]);
      expect(await theirs()).toEqual([null, ["Merge A"]]);
      const onA = await remoteCommit(s.r, A, { "src/only-a.txt": "a3\n" }, "Theirs on A");
      expect(await theirs()).toEqual([["Theirs on A"], ["Merge A"]]);
      // B takes the lower branch with that commit and goes to the server. A still does not have the commit.
      const b2 = await s.r.g(["commit-tree", tree, "-p", merge, "-p", onA, "-m", "Update B"]);
      await s.r.g(["update-ref", `refs/heads/${B}`, b2]);
      s.db.query("UPDATE task_part SET head = $c, pushed = $c WHERE id = $id").run({ id: s.pB, c: b2 });
      expect(await theirs()).toEqual([["Theirs on A"], null]);
      // A PR that the app only tracks gets no offer.
      s.db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: s.pA });
      expect(await theirs()).toEqual([null, null]);
    },
    SLOW,
  );

  test(
    "AC-PRG106, AC-PRG109: a colleague merged the newer lower branch into part B; the action moves the base commit of B only, and Undo restores it",
    async () => {
      const s = await setup();
      const a2 = await newCommit(s, s.pA, 1, A, { "src/only-a.txt": "a2\n" });
      expect((await s.prs.pushNow(s.db, s.task, s.pA, version(s))).status).toBe(202);
      const tree = (await s.r.g(["merge-tree", "--write-tree", s.bHead, a2])).split("\n")[0] as string;
      const merge = await s.r.g(["commit-tree", tree, "-p", s.bHead, "-p", a2, "-m", "Merge A"]);
      await s.r.g(["update-ref", `refs/heads/${B}`, merge]);
      const row = (id: number) => [s.part(id).head, s.part(id).pushed, s.part(id).base_commit];
      const now = () => ({ a: row(s.pA), b: row(s.pB), base: s.t().base_commit });
      const before = now();
      expect((await s.loop.update(s.db, s.task, s.pB, version(s), "branch")).status).toBe(202);
      await s.loop.idle(s.task);
      expect(now()).toEqual({ ...before, b: [merge, merge, a2] });
      expect((await s.loop.undoUpdate(s.db, s.task, s.pB, version(s))).status).toBe(200);
      expect(now()).toEqual(before);
    },
    SLOW,
  );
});

describe("the move after the lower part merged (spec.md section 6.20.10)", () => {
  test(
    "AC-B80: A merged with a merge commit gives one PUT to main and no git merge; the base commit of B becomes the merge base",
    async () => {
      const s = await setup();
      const m = await s.mergeA({ squash: false });
      s.merged("pr");
      expect(s.lowerOfPart(s.pB)).toBeNull();
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: "ABC-11", how: "merge" });
      // AC-WAR38: the target branch is gone.
      s.db.query("UPDATE task SET target_branch = 'gone'").run();
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: expect.stringMatching(/^gone no longer exists in \S+\. Create gone on the server again, then try again\.$/),
      });
      s.db.query("UPDATE task SET target_branch = 'main'").run();
      const writes = s.w.writes.length;
      const spy = spyGit();
      const r = await s.prs.move(s.db, s.task, s.pB, version(s));
      expect(r.status).toBe(202);
      const puts = s.w.writes.slice(writes);
      expect(puts.map((x) => [x.method, x.body.toRef?.id])).toEqual([["PUT", "refs/heads/main"]]);
      expect(spy.calls.filter((a) => a.includes("merge") || a.includes("push") || a.includes("rebase"))).toEqual([]);
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
      const b = s.part(s.pB);
      expect([b.base_branch, b.base_commit]).toEqual(["main", await s.cacheGit(["merge-base", s.bHead, m.commit])]);
      expect(b.base_commit).toBe(s.aHead);
      expect(s.lowerOfPart(s.pB)).toBeNull();
      expect(s.steps().find((x) => x.kind === "retarget")?.detail.notes).toEqual([`Moved PR #${b.remote_pr} from ${A} to main.`]);
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))) as ApiError).toMatchObject({
        status: 409,
        error: "The part below this one did not merge.",
      });
    },
    SLOW,
  );

  test(
    "AC-B81, AC-B82: a squash gives the three merges, the PR diff lists only B's files; Push and move keeps the push after a failed PUT, and Try again moves",
    async () => {
      const s = await setup();
      const d1 = await remoteCommit(s.r, "main", { "dev1.txt": "d1\n" }, "Develop one");
      const sq = await s.mergeA({ squash: true });
      expect(sq.parents).toEqual([d1]);
      const m1 = await remoteCommit(s.r, "main", { "dev2.txt": "d2\n" }, "Develop two");
      s.merged("part");
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: "ABC-11", how: "squash" });
      expect(
        taskDto(s.db, s.t())
          .parts.find((p) => p.id === s.pB)
          ?.bases.map((b) => [b.branch, b.newCommits]),
      ).toEqual([["main", 3]]);
      // The PR of B opens no second time, and a plain push waits for the move.
      expect(((await s.prs.pushNow(s.db, s.task, s.pB, version(s))) as ApiError).error).toBe(
        "ABC-11 merged. Move this part to main first.",
      );

      const spy = spyGit();
      expect((await s.update(s.pB)).status).toBe(202);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      // B holds A_final, so step a is skipped. Then the base before S, S with -s ours, and the rest of the base.
      expect(spy.merges().map((a) => [a.includes("ours"), a.at(-1)])).toEqual([
        [false, d1],
        [true, sq.commit],
        [false, m1],
      ]);
      const b = s.part(s.pB);
      expect([b.base_commit, b.base_branch, s.t().base_commit]).toEqual([m1, A, s.base]);
      expect(await s.cacheGit(["log", "--first-parent", "-3", "--format=%s", b.head as string])).toBe(
        [`ABC-12: merge main into ${B}`, `ABC-12: record the squash merge of ${A}`, `ABC-12: merge main into ${B}`].join("\n"),
      );
      // After the merges, main is in B: the PR diff against main holds only the files of B.
      expect((await s.cacheGit(["diff", "--name-only", `${m1}...${b.head}`])).split("\n")).toEqual(["src/a.txt", "src/b.txt"]);
      expect((await s.cacheGit(["show", `${b.head}:src/a.txt`])).split("\n")[2]).toBe("b3");

      // Push and move: the push passes, the PUT fails, and the PR still points at A's branch.
      const route = `PUT ${s.w.path}/pull-requests/${b.remote_pr}`;
      const put = s.fake.routes[route] as (req: Request) => Reply | Promise<Reply>;
      let fail = true;
      s.fake.routes[route] = (req) => {
        if (!fail) return put(req);
        fail = false;
        return { status: 500, body: { errors: [{ message: "Down." }] } };
      };
      const first = await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true });
      expect(first).toEqual({ status: 502, error: `The PR still points at ${A}.` });
      expect([s.part(s.pB).pushed, await s.remoteHead(B)]).toEqual([b.head, b.head]);
      expect(s.part(s.pB).base_branch).toBe(A);
      // Try again: the PUT only.
      const pushes = spy.pushes().length;
      const again = await s.prs.move(s.db, s.task, s.pB, version(s));
      expect(again.status).toBe(202);
      expect(spy.pushes()).toHaveLength(pushes);
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
      expect([s.part(s.pB).base_branch, s.part(s.pB).base_commit]).toEqual(["main", m1]);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "retarget")
          .map((x) => [x.state, x.detail.notes[0]]),
      ).toEqual([
        ["failed", `The PR still points at ${A}.`],
        ["ok", `Moved PR #${b.remote_pr} from ${A} to main.`],
      ]);
      await s.loop.checkBases(s.db, s.task);
      const after = taskDto(s.db, s.t()).parts.find((p) => p.id === s.pB);
      expect([after?.lower, after?.bases.map((x) => [x.branch, x.newCommits])]).toEqual([null, [["main", 0]]]);
      // No push needed force, and the remote head of B moved as a fast-forward.
      noForce(spy.pushes(), new Map([[B, s.bHead]]));
      await s.r.g(["merge-base", "--is-ancestor", s.bHead, b.head as string]);
    },
    SLOW,
  );

  test(
    "AC-B81: an edited squash fails the tree check and takes the plain merge with a resolve step",
    async () => {
      const s = await setup({ seq: { "implement:resolve": [{ writes: [RESOLVED] }] } });
      const sq = await s.mergeA({ squash: true, edit: { "squash-note.txt": "the merger added this\n" } });
      s.merged("part");
      const spy = spyGit();
      expect((await s.update(s.pB)).status).toBe(202);
      expect(s.blocked()).toBeNull();
      expect(s.flow()).toEqual(["update:U1:ok", "resolve:U1:ok", "check:U1:ok", "review:review:ok"]);
      expect(spy.merges().map((a) => [a.includes("ours"), a.at(-1)])).toEqual([[false, sq.commit]]);
      const u = s.steps().find((x) => x.kind === "update");
      expect(u?.detail.notes).toContain(NOT_MATCHED);
      expect(u?.detail.update).toMatchObject({ result: "green", resolved: true });
      expect(s.steps().find((x) => x.kind === "resolve")?.detail.resolve?.paths).toEqual(["src/a.txt"]);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: "ABC-11", how: "other" });
      expect(s.part(s.pB).base_commit).toBe(sq.commit);
    },
    SLOW,
  );

  test(
    "AC-B81: B not pushed takes rebase --onto; its PR waits for the move, and the move needs no PUT",
    async () => {
      const s = await setup({ openB: false });
      const sq = await s.mergeA({ squash: true });
      s.merged("part");
      expect(((await s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] })) as ApiError).error).toBe(
        "ABC-11 merged. Move this part to main first.",
      );
      const spy = spyGit();
      expect((await s.update(s.pB)).status).toBe(202);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      expect(spy.calls.some((a) => a.includes("rebase") && a.includes("--onto") && a.includes(sq.commit) && a.includes(s.aHead))).toBe(
        true,
      );
      expect(spy.merges()).toEqual([]);
      expect([s.part(s.pB).base_commit, s.part(s.pB).pushed]).toEqual([sq.commit, null]);
      const writes = s.w.writes.length;
      expect((await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).status).toBe(202);
      expect(s.w.writes.length).toBe(writes);
      expect(spy.pushes()).toEqual([]);
      expect([s.part(s.pB).base_branch, s.part(s.pB).base_commit]).toEqual(["main", sq.commit]);
      expect((await s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
      noForce(spy.pushes());
    },
    SLOW,
  );

  test(
    "A's branch deleted at the merge declined the PR of B: Push and move pushes, opens the PR again, and moves it",
    async () => {
      const s = await setup();
      await s.mergeA({ squash: false });
      s.merged("pr");
      await s.r.g(["update-ref", "-d", `refs/heads/${A}`]);
      const pr = s.prOf(s.pB) as NonNullable<ReturnType<S["prOf"]>>;
      pr.state = "DECLINED";
      s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pB });
      const head = await newCommit(s, s.pB, 2, B, { "src/b.txt": "b2\n" });
      const writes = s.w.writes.length;
      const spy = spyGit();
      const r = await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true });
      expect(r.status).toBe(202);
      expect(await s.remoteHead(B)).toBe(head);
      expect(s.w.writes.slice(writes).map((x) => `${x.method} ${x.path.replace(s.w.path, "")}`)).toEqual([
        `POST /pull-requests/${pr.id}/reopen`,
        `PUT /pull-requests/${pr.id}`,
      ]);
      expect([pr.state, pr.toRef.id]).toEqual(["OPEN", "refs/heads/main"]);
      expect([s.part(s.pB).state, s.part(s.pB).base_branch]).toEqual(["pr_open", "main"]);
      noForce(spy.pushes(), new Map([[B, s.bHead]]));
    },
    SLOW,
  );
});

// spec.md AC-PRG115 and AC-PRG117. The app says that the PR of B is declined.
test(
  "AC-PRG287: Claude drops a file that the lower part deleted, and a later merge of the move adds the name again: the note stays and says it",
  async () => {
    const file = "src/only-a.txt";
    const drop = { implement: implement({ deletedFiles: [{ path: file, action: "delete", why: "Dropped." }] }) };
    const s = await setup({ seq: { "implement:resolve": [drop] } });
    await newCommit(s, s.pB, 2, B, { [file]: "b changed\n" });
    const w = await s.wt(1, A, s.part(s.pA).base_commit as string);
    const head = await commitHand(w, { [file]: null });
    s.db.query("UPDATE task_part SET head = $head WHERE id = $id").run({ id: s.pA, head });
    expect((await s.prs.pushNow(s.db, s.task, s.pA, version(s))).status).toBe(202);
    await s.mergeA({ squash: true });
    await remoteCommit(s.r, "main", { [file]: "main again\n" }, "Develop two");
    s.merged("part");
    expect((await s.update(s.pB)).status).toBe(202);
    expect(s.blocked()).toBeNull();
    expect(await s.cacheGit(["show", `${s.part(s.pB).head}:${file}`])).toBe("main again");
    expect(s.steps().find((x) => x.kind === "update")?.detail.aside).toEqual([
      `${file} is a new file now: main deleted the old one, and this task had changed it. Check that no change of this task is missing. Claude: Dropped.`,
    ]);
  },
  SLOW,
);

describe("Push and move when the PR on the server is not as the app shows it", () => {
  type Pr = NonNullable<ReturnType<S["prOf"]>>;
  const declined = async () => {
    const s = await setup();
    await s.mergeA({ squash: false });
    s.merged("pr");
    const pr = s.prOf(s.pB) as Pr;
    pr.state = "DECLINED";
    s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pB });
    return { s, pr };
  };
  const ofB = (s: S) => [...s.w.prs.values()].filter((p) => p.fromRef.id === `refs/heads/${B}`).map((p) => [p.id, p.state, p.toRef.id]);

  for (const how of ["the answer of the reopen gets lost", "a colleague opened it again"])
    test(
      `AC-PRG115: ${how}: the app moves that PR and opens no second one`,
      async () => {
        const { s, pr } = await declined();
        if (how.startsWith("a colleague")) {
          pr.state = "OPEN";
          pr.version++;
        } else {
          const url = key("POST", `${s.w.path}/pull-requests/${pr.id}/reopen`);
          const real = s.fake.routes[url] as (req: Request) => Promise<Reply>;
          s.fake.routes[url] = async (req) => {
            await real(req);
            return { status: 502, body: { errors: [{ message: "Bad gateway" }] } };
          };
        }
        expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(202);
        expect(ofB(s)).toEqual([[pr.id, "OPEN", "refs/heads/main"]]);
        expect([s.part(s.pB).remote_pr, s.part(s.pB).state]).toEqual([pr.id, "pr_open"]);
      },
      SLOW,
    );

  test(
    "AC-PRG115: a colleague opened it again and merged it: the app pushes and opens nothing, and says where the change is",
    async () => {
      const { s, pr } = await declined();
      pr.state = "MERGED";
      pr.version++;
      await newCommit(s, s.pB, 2, B, { "src/b.txt": "b2\n" });
      const writes = s.w.writes.length;
      const spy = spyGit();
      expect(await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).toMatchObject({
        status: 409,
        error: `PR #${pr.id} is merged into ${A} already, so the app moved nothing. The app reads that PR now. If main does not have the change, move this part to main after that, then open a new PR.`,
      });
      expect([spy.pushes().length, s.w.writes.length - writes, ofB(s).length]).toEqual([0, 0, 1]);
      // release is the branch of no part, so the app cannot bring the change to main.
      Object.assign(pr.toRef, { id: "refs/heads/release", displayId: "release" });
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: `PR #${pr.id} is merged into release already, so the app moved nothing. If main does not have the change, open a PR from release to main on Bitbucket.`,
      });
      Object.assign(pr.toRef, { id: "refs/heads/main", displayId: "main" });
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: `PR #${pr.id} is merged into main already, so the app moved nothing.`,
      });
      // The app reads this PR at once, also when it read the closed PR some minutes ago.
      const id = s.part(s.pB).pr as number;
      expect(s.syncs.slice(-3)).toEqual([id, id, id]);
    },
    SLOW,
  );

  test(
    "AC-PRG115: a colleague declined the PR that the app shows as open: the click says it, and the next one opens the PR again",
    async () => {
      const { s, pr } = await declined();
      const show = (state: string) => s.db.query("UPDATE task_part SET state = $state WHERE id = $id").run({ id: s.pB, state });
      show("pr_open");
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: `PR #${pr.id} is declined on Bitbucket now. Click again to open it again and move it.`,
      });
      expect(pr.state).toBe("DECLINED");
      show("declined");
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(202);
      expect(ofB(s)).toEqual([[pr.id, "OPEN", "refs/heads/main"]]);
    },
    SLOW,
  );

  test(
    "AC-PRG128: the PR of a create whose answer got lost: the next click takes it and does not open the declined one",
    async () => {
      const { s, pr } = await declined();
      const url = `${s.w.path}/pull-requests`;
      const keys = [key("POST", `${url}/${pr.id}/reopen`), key("POST", url), key("GET", url)] as const;
      const real = keys.map((k) => s.fake.routes[k]);
      const busy = { status: 503, body: { errors: [{ message: "Busy" }] } };
      s.fake.routes[keys[0]] = busy;
      s.fake.routes[keys[1]] = async (req) => {
        await (real[1] as (req: Request) => Promise<Reply>)(req);
        s.fake.routes[keys[2]] = busy;
        return busy;
      };
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(502);
      keys.forEach((k, i) => {
        s.fake.routes[k] = real[i] as NonNullable<(typeof real)[number]>;
      });
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(202);
      const open = ofB(s).filter((x) => x[1] === "OPEN");
      expect(open).toEqual([[s.part(s.pB).remote_pr as number, "OPEN", "refs/heads/main"]]);
      expect([pr.state, s.part(s.pB).state]).toEqual(["DECLINED", "pr_open"]);
    },
    SLOW,
  );

  // A colleague opens a PR from the branch of a part by hand.
  const byHand = async (s: S, from: string, to: string) => {
    const url = `${s.w.path}/pull-requests`;
    const body = JSON.stringify({ title: "By hand", fromRef: { id: `refs/heads/${from}` }, toRef: { id: `refs/heads/${to}` } });
    await (s.fake.routes[key("POST", url)] as (r: Request) => Promise<Reply>)(new Request(`${s.fake.url}${url}`, { method: "POST", body }));
    return [...s.w.prs.values()].at(-1) as Pr;
  };

  for (const own of ["open", "declined"])
    test(
      `AC-PRG130: a colleague merged another PR of the branch into the target, and the PR of the app is ${own}: nothing moves, and a new commit goes on`,
      async () => {
        const { s, pr } = await declined();
        if (own === "open") {
          pr.state = "OPEN";
          s.db.query("UPDATE task_part SET state = 'pr_open' WHERE id = $id").run({ id: s.pB });
        }
        const hand = await byHand(s, B, "main");
        await forgeMerge(s.r, { target: "main", source: B, squash: own === "open" });
        hand.state = "MERGED";
        const before = ofB(s);
        const writes = s.w.writes.length;
        expect(await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).toMatchObject({
          status: 409,
          error: `PR #${hand.id} of PROJ/repo merged this commit already, so a new PR would be empty. If the change is complete, ${own === "declined" ? "drop this sub-task" : "close the task"}. If not, add a commit, then try again.`,
        });
        expect([ofB(s), s.w.writes.length]).toEqual([before, writes]);
        await newCommit(s, s.pB, 2, B, { "src/b.txt": "b2\n" });
        expect((await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).status).toBe(202);
        expect([pr.state, pr.toRef.id]).toEqual(["OPEN", "refs/heads/main"]);
      },
      SLOW,
    );

  test(
    "AC-PRG130: Bitbucket refuses to open the declined PR, and the branch has an open PR into another branch: no new PR opens",
    async () => {
      const { s, pr } = await declined();
      const hand = await byHand(s, B, "release");
      s.fake.routes[key("POST", `${s.w.path}/pull-requests/${pr.id}/reopen`)] = { status: 409, body: { errors: [{ message: "No." }] } };
      const before = ofB(s);
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: `PR #${hand.id} of PROJ/repo is open from the same branch into release, so the app opened no PR into main. Change its target to main on Bitbucket, or open a PR into main there. Then try again.`,
      });
      expect(ofB(s)).toEqual(before);
    },
    SLOW,
  );

  test(
    "AC-PRG135: the PR that merged the pushed commit wins over a newer declined PR of the same commit",
    async () => {
      const s = await setup({ openA: false });
      const url = key("POST", `${s.w.path}/pull-requests`);
      const list = key("GET", `${s.w.path}/pull-requests`);
      const post = s.fake.routes[url] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[url] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      expect((await s.prs.open(s.db, s.task, s.pA, { ...version(s), reviewers: [] })).status).toBe(502);
      s.fake.routes[url] = post;
      const one = await byHand(s, A, "main");
      const m = await forgeMerge(s.r, { target: "main", source: A, squash: true });
      s.w.merge(one.id, { activity: m.commit, parents: m.parents });
      (await byHand(s, A, "main")).state = "DECLINED";
      // The server lists the newest first.
      const get = s.fake.routes[list] as (req: Request) => { body: { values: unknown[] } };
      s.fake.routes[list] = (req) => {
        const r = get(req);
        r.body.values.reverse();
        return r as unknown as Reply;
      };
      expect((await s.prs.open(s.db, s.task, s.pA, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(s.part(s.pA).remote_pr).toBe(one.id);
    },
    SLOW,
  );

  test(
    "AC-PRG132: a part whose change is in main already opens no PR, and Skip this part ends it",
    async () => {
      const s = await setup({ openA: false });
      s.db.query("DELETE FROM task_part WHERE id IN ($b, $c)").run({ b: s.pB, c: s.pC });
      // A colleague merges the commit of the part by hand, without a PR of the task branch.
      await git([`--git-dir=${(await s.wt(1, A, s.base)).admin}`, "push", "-q", s.r.remote, `${s.aHead}:refs/heads/theirs`], {
        env: s.r.env,
      });
      const m = await forgeMerge(s.r, { target: "main", source: "theirs", squash: true });
      expect((await s.update(s.pA)).status).toBe(202);
      expect(s.part(s.pA).base_commit).toBe(m.commit);
      const n = s.w.prs.size;
      expect(await s.prs.open(s.db, s.task, s.pA, { ...version(s), reviewers: [] })).toMatchObject({
        status: 409,
        // AC-PRG212: the update dropped the change, so the branch is at main.
        error: `${A} has no change against main, so a new PR would be empty. If this is correct, skip this part. If not, tell Claude what to change.`,
      });
      expect(s.w.prs.size).toBe(n);
      expect((await s.loop.skip(s.db, s.task, s.pA, version(s))).status).toBe(200);
      expect(s.part(s.pA).state).toBe("abandoned");
    },
    SLOW,
  );

  for (const who of ["the app", "a person", "a person, who deleted the branch,"])
    test(
      `AC-PRG119: the PR that ${who} opened merged the pushed commit before the click: the click links it, the sync ends the part, and part 2 starts`,
      async () => {
        const s = await setup({ openA: false });
        const url = key("POST", `${s.w.path}/pull-requests`);
        const list = key("GET", `${s.w.path}/pull-requests`);
        const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
        const get = s.fake.routes[list] as NonNullable<(typeof s.fake.routes)[string]>;
        const row = () => taskDto(s.db, s.t()).prs.find((r) => r.part === s.pA) as TaskPrDto;
        const grant = { heads: new Map([[row().taskRepo, row().head as string]]), holds: () => true, stopped: () => false };
        const rows = [{ taskRepo: row().taskRepo, reviewers: [] as string[] }];
        // The answer of the create of the PR grant gets lost, or the server refuses the create of a click.
        s.fake.routes[url] = async (req) => {
          if (who !== "the app") return { status: 403, body: { errors: [{ message: "Forbidden" }] } };
          await post(req);
          s.fake.routes[list] = { status: 503, body: { errors: [{ message: "Busy" }] } };
          return { status: 503, body: { errors: [{ message: "Busy" }] } };
        };
        await s.prs.openRows(s.db, s.task, s.pA, { ...version(s), rows }, who === "the app" ? grant : undefined);
        await s.prs.idle(s.task);
        expect(row()).toMatchObject({ state: "failed", pushed: s.aHead, remotePr: null });
        s.fake.routes[url] = post;
        s.fake.routes[list] = get;
        const pr = who === "the app" ? ([...s.w.prs.values()].at(-1) as Pr) : await byHand(s, A, "main");
        const m = await forgeMerge(s.r, { target: "main", source: A, squash: false });
        s.w.merge(pr.id, { activity: m.commit, parents: m.parents });
        if (who.includes("deleted")) await s.r.g(["update-ref", "-d", `refs/heads/${A}`]);
        expect(startable(s.db, s.task)).toBe(false);

        const writes = s.w.writes.length;
        // For the PR of a person, the PR grant clicks. It does not claim that PR.
        // The last case clicks on the route of one PR.
        if (who.includes("deleted")) expect((await s.prs.open(s.db, s.task, s.pA, { ...version(s), reviewers: [] })).status).toBe(200);
        else await s.prs.openRows(s.db, s.task, s.pA, { ...version(s), rows }, who === "a person" ? grant : undefined);
        await s.prs.idle(s.task);
        expect([row().remotePr, s.w.writes.length]).toEqual([pr.id, writes]);
        expect(
          s
            .steps()
            .filter((x) => x.kind === "pr")
            .at(-1),
        ).toMatchObject({ state: "ok", detail: who === "the app" ? { byApp: true } : {} });
        if (who !== "the app") expect(s.steps().some((x) => x.kind === "pr" && x.detail.byApp)).toBe(false);
        // The sync reads this PR also when it knows it as merged.
        expect(s.syncs).toContain(s.part(s.pA).pr as number);

        s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = {
          status: 200,
          body: { values: [], size: 0, limit: 50, start: 0, isLastPage: true },
        };
        const sync = createSyncEngine({ settings: s.settings, live: s.live });
        sync.onTaskPrs((prs) => void syncParts(s.db, prs));
        await sync.syncNow(s.part(s.pA).pr as number);
        expect([s.part(s.pA).state, startable(s.db, s.task)]).toEqual(["merged", true]);
      },
      SLOW,
    );

  for (const how of ["open", "declined"])
    test(
      `AC-PRG117: a Stop while the app reads the ${how} PR writes nothing`,
      async () => {
        const { s, pr } = await declined();
        if (how === "open") {
          pr.state = "OPEN";
          s.db.query("UPDATE task_part SET state = 'pr_open' WHERE id = $id").run({ id: s.pB });
        }
        const url = key("GET", `${s.w.path}/pull-requests/${pr.id}`);
        const get = s.fake.routes[url] as (req: Request) => Promise<Reply>;
        let stop: number | undefined;
        s.fake.routes[url] = async (req) => {
          stop ??= s.loop.stop(s.db, s.task, version(s)).status;
          return get(req);
        };
        const writes = s.w.writes.length;
        const r = await s.prs.move(s.db, s.task, s.pB, version(s));
        expect([stop, s.w.writes.length - writes]).toEqual([200, 0]);
        expect(r).toMatchObject({ status: 409, error: `You stopped the task. The app did not move PR #${pr.id}.` });
      },
      SLOW,
    );
});

test(
  "AC-PRG69: Bitbucket refuses to open the PR of B again: the new PR at a commit of a colleague has its line",
  async () => {
    const s = await setup();
    await s.mergeA({ squash: false });
    s.merged("pr");
    const pr = s.prOf(s.pB) as NonNullable<ReturnType<S["prOf"]>>;
    pr.state = "DECLINED";
    s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pB });
    await newCommit(s, s.pB, 2, B, { "src/b.txt": "b2\n" });
    s.fake.routes[key("POST", `${s.w.path}/pull-requests/${pr.id}/reopen`)] = { status: 409, body: { errors: [{ message: "No." }] } };
    const url = key("POST", `${s.w.path}/pull-requests`);
    const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
    s.fake.routes[url] = async (req) => {
      const ref = `refs/heads/${B}`;
      await s.r.g(["update-ref", ref, await s.r.g(["commit-tree", `${ref}^{tree}`, "-p", ref, "-m", "A colleague"])]);
      return post(req);
    };
    expect((await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).status).toBe(202);
    const id = s.part(s.pB).remote_pr;
    expect(id).not.toBe(pr.id);
    const row = taskDto(s.db, taskRow(s.db, s.task) as NonNullable<ReturnType<typeof taskRow>>).prs.find((x) => x.part === s.pB);
    expect(row?.otherHead).toBe(
      `PR #${id} of PROJ/repo is not at the commit that the app pushed. Look at its commits before you merge it.`,
    );
  },
  SLOW,
);

test(
  "AC-PRG256: Bitbucket refuses to open the PR of B again, and a colleague pushed to B: no new PR, and the sentence names a way that works",
  async () => {
    const s = await setup();
    await s.mergeA({ squash: false });
    s.merged("pr");
    const pr = s.prOf(s.pB) as NonNullable<ReturnType<S["prOf"]>>;
    pr.state = "DECLINED";
    s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pB });
    const ref = `refs/heads/${B}`;
    const theirs = (await s.r.g(["commit-tree", `${ref}^{tree}`, "-p", ref, "-m", "A colleague"])).trim();
    await s.r.g(["update-ref", ref, theirs]);
    s.fake.routes[key("POST", `${s.w.path}/pull-requests/${pr.id}/reopen`)] = { status: 409, body: { errors: [{ message: "No." }] } };
    const count = s.w.prs.size;
    const click = () => s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true });
    expect(await click()).toMatchObject({
      status: 409,
      error: `Someone else pushed to ${B}. Open a PR from ${B} to main on Bitbucket, then click again.`,
    });
    expect([s.w.prs.size, s.part(s.pB).state, s.part(s.pB).remote_pr]).toEqual([count, "declined", pr.id]);

    const url = `${s.w.path}/pull-requests`;
    const body = JSON.stringify({ title: "By hand", fromRef: { id: ref }, toRef: { id: "refs/heads/main" } });
    await (s.fake.routes[key("POST", url)] as (r: Request) => Promise<Reply>)(new Request(`${s.fake.url}${url}`, { method: "POST", body }));
    expect((await click()).status).toBe(202);
    expect([s.w.prs.size, s.part(s.pB).state]).toEqual([count + 1, "pr_open"]);
    // The page then offers "Get their commits".
    await s.loop.checkBases(s.db, s.task);
    expect((await s.loop.update(s.db, s.task, s.pB, version(s), "branch")).status).toBe(202);
    await s.loop.idle(s.task);
    expect((await s.r.g(["merge-base", "--is-ancestor", theirs, ref]).then(() => true)) && s.part(s.pB).head).toBe(theirs);
  },
  SLOW,
);

describe("the target branch of an upper part (AC-PRG74, AC-PRG77)", () => {
  // The opening of the PR grant for part B, as grant.ts calls it.
  const granted = async (s: S) => {
    const row = taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB) as TaskPrDto;
    const grant = { heads: new Map([[row.taskRepo, row.head as string]]), holds: () => true, stopped: () => false };
    const r = await s.prs.openRows(s.db, s.task, s.pB, { ...version(s), rows: [{ taskRepo: row.taskRepo, reviewers: [] }] }, grant);
    expect(r.status).toBe(202);
    await s.prs.idle(s.task);
    const { error, state } = taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB) as TaskPrDto;
    return { error, state };
  };
  const OFF = `The change in PROJ/repo starts from a commit that the branch ${A} on the server does not have. The PR would show commits that are not part of the change. Look at the branch, then open the PR.`;
  const GONE = `The PR goes into the branch ${A} of PROJ/repo, but the server does not have that branch. Bring the branch back, then try again.`;

  test(
    "a rewritten lower branch stops the opening of the grant; new commits on it do not",
    async () => {
      const s = await setup({ openB: false });
      const old = await s.remoteHead(A);
      const move = async (...parent: string[]) =>
        s.r.g(["update-ref", `refs/heads/${A}`, await s.r.g(["commit-tree", `${old}^{tree}`, "-p", ...parent, "-m", "A colleague"])]);
      await move(`${old}^`);
      expect(await granted(s)).toEqual({ state: "failed", error: OFF });
      expect(s.part(s.pB).pushed).toBeNull();
      await move(old);
      expect((await granted(s)).state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "after a squash merge of the lower part, the update and the move, the grant opens the PR",
    async () => {
      const s = await setup({ openB: false });
      await s.mergeA({ squash: true });
      s.merged("part");
      expect((await s.update(s.pB)).status).toBe(202);
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(202);
      expect((await granted(s)).state).toBe("pr_open");
      expect(s.prOf(s.pB)?.toRef.id).toBe("refs/heads/main");
    },
    SLOW,
  );

  test(
    "a deleted lower branch: the grant pushes nothing, the click gives the reason, and the app does not push the lower branch",
    async () => {
      const s = await setup({ openB: false });
      await s.r.g(["update-ref", "-d", `refs/heads/${A}`]);
      expect(await granted(s)).toEqual({ state: "failed", error: GONE });
      expect(s.part(s.pB).pushed).toBeNull();
      const url = key("POST", `${s.w.path}/pull-requests`);
      const post = s.fake.routes[url] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[url] = { status: 404, body: { errors: [{ message: "The branch does not exist." }] } };
      const { taskRepo } = taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB) as TaskPrDto;
      const both = [
        () => s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] }),
        () => s.prs.openRows(s.db, s.task, s.pB, { ...version(s), rows: [{ taskRepo, reviewers: [] }] }),
      ];
      for (const click of both) {
        await click();
        await s.prs.idle(s.task);
        expect(taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB)?.error).toBe(GONE);
      }
      expect(await s.remoteHead(A).catch(() => null)).toBeNull();
      s.fake.routes[url] = post;
      // The way out: the branch is back.
      await s.r.g(["update-ref", `refs/heads/${A}`, s.aHead]);
      expect((await s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] })).status).toBe(200);
    },
    SLOW,
  );
  test(
    "the click of one PR pushes a deleted branch again",
    async () => {
      const s = await setup({ openB: false });
      const url = key("POST", `${s.w.path}/pull-requests`);
      const post = s.fake.routes[url] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[url] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      const click = () => s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] });
      expect((await click()).status).toBe(502);
      s.fake.routes[url] = post;
      await s.r.g(["update-ref", "-d", `refs/heads/${B}`]);
      expect((await click()).status).toBe(200);
      expect([s.part(s.pB).pushed, await s.remoteHead(B)]).toEqual([s.bHead, s.bHead]);
    },
    SLOW,
  );
});

describe("the push guard (spec.md sections 6.20.2 and 6.20.12)", () => {
  test(
    "AC-B76: a push and a move of a tracked PR are refused before git runs",
    async () => {
      const s = await setup();
      const tracked = (
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, head, keys_json, start_mode, adopted, created_at, updated_at)
          VALUES ($task, 4, 'single', 'Tracked', 'feature/ABC-14-x', 'main', 'pr_open', $head, '["ABC-14"]', 'base', 1, 1, 1) RETURNING id`,
          )
          .get({ task: s.task, head: s.bHead }) as { id: number }
      ).id;
      const spy = spyGit();
      expect((await s.prs.pushNow(s.db, s.task, tracked, version(s))) as ApiError).toMatchObject({ status: 409, error: ADOPTED });
      expect((await s.prs.move(s.db, s.task, tracked, { ...version(s), push: true })) as ApiError).toMatchObject({
        status: 409,
        error: ADOPTED,
      });
      expect(spy.calls).toEqual([]);
    },
    SLOW,
  );

  test("a found branch passes only for Continue on it, with the part key; every other rule stays", () => {
    const found = "feature/ABC-12-Old_Work";
    const task = { key: "ABC-12", prefix: "feature/", branches: [found], target: "main" };
    const commit = "a".repeat(40);
    expect(pushRefusal({ branch: found, commit, lease: null, task: { ...task, found: [found] } })).toBeNull();
    expect(pushRefusal({ branch: found, commit, lease: null, task })).toBe(`${found} is not a task branch name.`);
    const other = "feature/ABC-13-Old_Work";
    expect(pushRefusal({ branch: other, commit, lease: null, task: { ...task, branches: [other], found: [other] } })).toBe(
      `${other} is not a task branch name.`,
    );
    expect(pushRefusal({ branch: found, commit, lease: null, task: { ...task, branches: [], found: [found] } })).toBe(
      `${found} is not a branch of task ABC-12.`,
    );
    expect(
      pushRefusal({
        branch: "feature/ABC-12-",
        commit,
        lease: null,
        task: { ...task, branches: ["feature/ABC-12-"], found: ["feature/ABC-12-"] },
      }),
    ).toBe("feature/ABC-12- is not a task branch name.");
    const bad = "feature/ABC-12-x:refs/heads/main";
    expect(pushRefusal({ branch: bad, commit, lease: null, task: { ...task, branches: [bad], found: [bad] } })).toBe(
      `${bad} is not a task branch name.`,
    );
    expect(pushRefusal({ branch: "main", commit, lease: null, task: { ...task, target: "main", found: ["main"] } })).toBe(
      "The app never pushes to the target branch main.",
    );
  });

  test("Start a new branch never stores the name of a found branch, so the part start cannot continue on it", () => {
    const planned = "feature/ABC-3-do-abc-3";
    const row = {
      key: "ABC-3",
      ord: 1,
      summary: "Do ABC-3",
      status: "To Do",
      category: "new" as const,
      issue_json: "{}",
      links_json: "[]",
      found_json: JSON.stringify([{ kind: "branch", name: planned }]),
      read_at: 1,
      status_at: 1,
      added_at: null,
      removed_at: null,
    };
    const sub = {
      starts: [{ n: 1, keys: ["ABC-3"], start: "base" as const, after: null, reason: "", skip: false }],
      maxOpen: { value: 1, reason: "" },
      notes: [],
    };
    const approve = (existing: "continue" | "new") => {
      const r = approveSubtasks({
        t: { key: "ABC-1", title: "Parent", target_branch: "main" },
        plan: [{ n: 1, title: "One" }],
        sub,
        rows: [row],
        input: { parts: [{ n: 1, start: "base", after: null, existing }], track: [], maxOpen: 1 },
        prefix: "feature/",
        specDir: "specs/{key}/",
      });
      if (typeof r === "string" || "bad" in r) throw new Error(JSON.stringify(r));
      return r.parts[0]?.branch;
    };
    expect(approve("new")).toBe(`${planned}-2`);
    expect(approve("continue")).toBe(planned);
  });
});

describe("start now, drop, and the routes (spec.md sections 6.20.6, 6.20.7, and 6.20.12)", () => {
  test(
    "Start now overrides the review of the lower part and keeps the limit; Drop refuses while a started part builds on the part",
    async () => {
      const s = await setup();
      // A declined A cannot go while B builds on it. A built part is no drop.
      s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pA });
      expect(((await s.loop.drop(s.db, s.task, s.pA, version(s))) as ApiError).error).toBe(
        "ABC-12 builds on ABC-11. Decline the PR of ABC-12 on Bitbucket and drop ABC-12 first.",
      );
      s.db.query("UPDATE task_part SET state = 'pr_open' WHERE id = $id").run({ id: s.pA });
      expect(((await s.loop.drop(s.db, s.task, s.pB, version(s))) as ApiError).error).toBe(
        "Only a part that waits for its build or a declined PR can be dropped.",
      );
      // A planned part with nothing on top of it goes.
      const d = (
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, created_at, updated_at)
            VALUES ($task, 4, 'single', 'Part four', 'feature/ABC-14-d', 'main', 'planned', '["ABC-14"]', 'base', 1, 1) RETURNING id`,
          )
          .get({ task: s.task }) as { id: number }
      ).id;
      s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.maxOpen', 2) WHERE id = $id").run({ id: s.task });
      expect((await s.loop.drop(s.db, s.task, d, version(s))).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part(d).state).toBe("abandoned");
      expect(s.t().state).toBe("implementing");

      // At the limit of 2 open PRs, C cannot start. B itself does not wait for a review.
      expect((s.loop.startNow(s.db, s.task, s.pC, version(s)) as ApiError).error).toBe("Waits: 2 PRs of this task are open, your limit.");
      expect((s.loop.startNow(s.db, s.task, s.pB, version(s)) as ApiError).error).toBe("This part does not wait for a review.");
      expect(s.part(s.pC).override).toBe(0);
      // With room, C starts on the pushed head of B. No test command stops its build before any Claude step.
      s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.maxOpen', 3) WHERE id = $id").run({ id: s.task });
      s.db.query("UPDATE repo_task_settings SET commands_json = '[]'").run();
      expect(s.loop.startNow(s.db, s.task, s.pC, version(s)).status).toBe(202);
      await s.loop.idle(s.task);
      const c = s.part(s.pC);
      expect([c.state, c.override, c.base_branch, c.base_commit]).toEqual(["implementing", 1, B, s.bHead]);
      expect(s.blocked()?.text).toBe(NO_TEST);
    },
    SLOW,
  );

  test(
    "spec-pr-path.md SP-5: a started part with no PR still holds a declined lower part that is no spec part",
    async () => {
      const s = await setup({ openB: false });
      expect(s.part(s.pB).state).toBe("self_reviewed");
      s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pA });
      expect(((await s.loop.drop(s.db, s.task, s.pA, version(s))) as ApiError).error).toBe("ABC-12 builds on ABC-11. Skip ABC-12 first.");
      expect([s.part(s.pA).state, s.part(s.pB).base_branch]).toEqual(["declined", A]);
    },
    SLOW,
  );

  test(
    "the routes: zod inputs, the 409 sentences, and the Diff tab from the base commit of the part",
    async () => {
      const s = await setup();
      const app = createApp({ port: PORT, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const post = async (path: string, body: unknown) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}${path}`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify(body),
        });
        return { status: res.status, error: ((await res.json()) as ApiError).error };
      };
      const v = () => s.t().version;
      expect(await post(`/parts/${s.pC}/start`, { version: v() })).toEqual({
        status: 400,
        error: "Give the task version and override true.",
      });
      expect(await post(`/parts/${s.pB}/start`, { version: v(), override: true })).toEqual({
        status: 409,
        error: "This part does not wait for a review.",
      });
      expect(await post(`/parts/${s.pB}/move`, { version: v(), push: false })).toMatchObject({ status: 400 });
      expect(await post(`/parts/${s.pB}/move`, { version: v(), push: true })).toEqual({
        status: 409,
        error: "The part below this one did not merge.",
      });
      expect(await post(`/parts/${s.pB}/push`, { version: v() })).toEqual({ status: 409, error: `${B} has no new commits.` });
      expect(await post(`/parts/${s.pB}/drop`, { version: v() })).toEqual({
        status: 409,
        error: "Only a part that waits for its build or a declined PR can be dropped.",
      });
      expect(await post(`/parts/${s.pC}/wait-merge`, { version: v() })).toEqual({ status: 409, error: "This part does not wait for you." });
      expect(await post(`/parts/${s.pB}/push`, { version: v() - 1 })).toMatchObject({
        status: 409,
        error: "The task changed on another page. Check it again.",
      });

      // The Diff tab of B diffs from the pushed head of A, so the files of A stay out.
      const res = await app.request(`${ORIGIN}/api/tasks/${s.task}/parts/${s.pB}/diff`, { headers: HEADERS });
      const diff = (await res.json()) as TaskDiffDto;
      expect([res.status, diff.base]).toEqual([200, s.aHead]);
      expect(diff.files.map((f) => f.path)).toEqual(["src/a.txt", "src/b.txt"]);

      // The step file of a part plan names the part count of the whole plan.
      const docs = partDocsOf(s.db, s.t(), { id: s.pB, ord: 2, kind: "single", keys_json: '["ABC-12"]', title: "" });
      const parsed = docs?.parsed as NonNullable<typeof docs>["parsed"];
      expect(parsed.parts.map((p) => p.n)).toEqual([2]);
      expect(parsed.external?.map((e) => e.id)).toEqual(["E1", "E3"]);
      expect(docs?.card).toContain(
        "## Outside Claude\n\n- E1 [app] Move the task to review (jira_move)\n- E3 [you] Check part two by hand (manual_verify, after part 2)",
      );
      expect(partStepFile(parsed, parsed.parts, "build", 1).text).toContain("- Part 2 of 3: Part two");
    },
    SLOW,
  );

  // spec.md sections 6.20.10 and 6.35: the sync skips a done task, so Reopen runs the base check that the sync would run after the merge.
  test(
    "Reopen of a closed ready task whose lower part merged meanwhile runs the base check, so the upper part tells how the lower part merged",
    async () => {
      const s = await setup();
      const app = createApp({ port: PORT, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const post = async (path: string) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}${path}`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify({ version: s.t().version }),
        });
        return { status: res.status, body: (await res.json()) as { state: string } };
      };
      s.db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: s.task });
      expect((await post("/close")).body.state).toBe("done");
      await s.mergeA({ squash: false });
      s.merged("pr");
      expect(s.lowerOfPart(s.pB)).toBeNull();
      expect((await post("/reopen")).status).toBe(200);
      const end = Date.now() + 60_000;
      while (s.lowerOfPart(s.pB) === null && Date.now() < end) await Bun.sleep(50);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: "ABC-11", how: "merge" });
    },
    SLOW,
  );
});

// merged-below.md: a person merges the PR of B into the branch of A. The real sync reads the fake Bitbucket, and each PR lists the commits
// that its source had over its target before the merge, as Bitbucket does.
describe("the PR of B merged into the branch of A (merged-below.md, ML-1 and ML-2)", () => {
  const WAIT = `Waits for ABC-12. Its PR merged into ${A}, and main does not have it yet.`;
  const page = (values: unknown[]): Reply => ({
    status: 200,
    body: { values, size: values.length, limit: 50, start: 0, isLastPage: true },
  });

  // routes: the hook of the app routes with its notices, else only the part events.
  function syncOf(s: S, routes = false) {
    s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = page([]);
    const lists = new Map<number, { id: string; message: string }[]>();
    let broken = false;
    // The heads and the commit list of each open PR, from the bare remote.
    const refresh = async () => {
      for (const pr of s.w.prs.values()) {
        const at = `${s.w.path}/pull-requests/${pr.id}`;
        if (pr.state === "OPEN") {
          pr.fromRef.latestCommit = await s.r.g(["rev-parse", pr.fromRef.id]);
          pr.toRef.latestCommit = await s.r.g(["rev-parse", pr.toRef.id]);
          const log = await s.r.g(["log", "--format=%H%x1f%B%x1e", `${pr.toRef.id}..${pr.fromRef.id}`]);
          const list = log.split("\x1e").flatMap((c) => (c.trim() ? [c.trim().split("\x1f")] : []));
          lists.set(
            pr.id,
            list.map(([id = "", message = ""]) => ({ id, message })),
          );
        }
        s.fake.routes[key("GET", `${at}/activities`)] ??= page([]);
        s.fake.routes[key("GET", `${at}/changes`)] = page([]);
        s.fake.routes[key("GET", `${at}/commits`)] = () =>
          broken
            ? { status: 500, body: { errors: [{ message: "Internal error." }] } }
            : page(
                (lists.get(pr.id) ?? []).map((c) => ({
                  ...c,
                  parents: [],
                  author: { name: "jdoe" },
                  authorTimestamp: 1,
                  committerTimestamp: 1,
                })),
              );
      }
    };
    const engine = () => {
      const sync = createSyncEngine({ settings: s.settings, live: s.live });
      if (routes) createApp({ port: PORT, token: SESSION, live: s.live, settings: s.settings, review: s.jobs, sync });
      else sync.onTaskPrs((prs) => void syncParts(s.db, prs));
      return sync;
    };
    let sync = engine();
    return {
      refresh,
      break: (on: boolean) => {
        broken = on;
      },
      cycle: async () => {
        await refresh();
        await sync.syncNow();
      },
      // A new engine reads each closed PR in its first cycle.
      restart: () => {
        sync.stop();
        sync = engine();
      },
      merge: async (id: number, squash: boolean | "rebase") => {
        await refresh();
        const pr = s.prOf(id) as NonNullable<ReturnType<S["prOf"]>>;
        const at = { target: pr.toRef.displayId, source: pr.fromRef.displayId };
        const m = squash === "rebase" ? await rebaseMerge(s, at) : await forgeMerge(s.r, { ...at, squash });
        s.w.merge(pr.id, { activity: m.commit, parents: m.parents });
      },
    };
  }
  // The rebase merge of Bitbucket: a copy of each commit of the source on top of the target. The last copy is the merge commit.
  async function rebaseMerge(s: S, o: { target: string; source: string }) {
    let tip = await s.remoteHead(o.target);
    let parent = tip;
    for (const c of (await s.r.g(["rev-list", "--reverse", `${tip}..refs/heads/${o.source}`])).split("\n")) {
      const tree = (await s.r.g(["merge-tree", "--write-tree", `--merge-base=${c}^`, tip, c])).split("\n")[0] as string;
      parent = tip;
      tip = await s.r.g(["commit-tree", tree, "-p", parent, "-m", "Rebased"]);
    }
    await s.r.g(["update-ref", `refs/heads/${o.target}`, tip]);
    return { commit: tip, parents: [parent] };
  }
  const states = (s: S) => [s.pA, s.pB, s.pC].map((id) => s.part(id).state);
  const dto = (s: S, id: number) => taskDto(s.db, s.t()).parts.find((p) => p.id === id);

  test.each([
    ["a merge commit", false],
    ["a squash", true],
  ])(
    "S1, AC-PRG151, AC-PRG152: %s into A keeps B and C until main has the code; a stop before the commit read loses nothing",
    async (_, squash) => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, squash);
      await y.cycle();
      expect(states(s)).toEqual(["pr_open", "pr_open", "planned"]);
      expect(dto(s, s.pB)?.away).toEqual({ pr: s.part(s.pB).remote_pr as number, into: A, lower: "ABC-11", state: "waits" });
      expect([dto(s, s.pC)?.wait, startable(s.db, s.task)]).toEqual([WAIT, false]);

      // A colleague pushes to A and merges it at once, and the commit read fails, so the stored list is older than the merged head.
      await remoteCommit(s.r, A, { "src/late.txt": "late\n" }, "Late");
      y.break(true);
      await y.merge(s.pA, true);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "pr_open", "planned"]);
      expect([dto(s, s.pB)?.away?.state, dto(s, s.pC)?.wait]).toEqual(["checks", WAIT]);
      y.break(false);
      y.restart();
      await y.cycle();
      expect(states(s)).toEqual(["merged", "merged", "planned"]);
      expect([dto(s, s.pB)?.away, startable(s.db, s.task)]).toEqual([undefined, true]);
      expect((await s.r.g(["ls-tree", "-r", "--name-only", "main"])).split("\n")).toContain("src/b.txt");
    },
    SLOW,
  );

  test(
    "S5, AC-PRG153, AC-PRG158: A merged before B went into it: one notice, then Move and Open PR bring B to main with only its own work",
    async () => {
      const s = await setup();
      const y = syncOf(s, true);
      await y.cycle();
      const old = s.part(s.pB).remote_pr;
      await y.merge(s.pA, false);
      await y.merge(s.pB, false);
      claimTaskEvents(s.db, Date.now(), null);
      // A push of B runs, so MISSED waits. In the next cycle no PR changed, so only syncParts names the task to the notices.
      const step = insertStep(s.db, { task: s.task, part: s.pB, kind: "push", item: B });
      await y.cycle();
      expect(states(s)).toEqual(["merged", "pr_open", "planned"]);
      expect(claimTaskEvents(s.db, Date.now(), null).filter((e) => e.kind === "needs_you")).toEqual([]);
      endStep(s.db, step, "ok", {});
      await y.cycle();
      expect(states(s)).toEqual(["merged", "self_reviewed", "planned"]);
      expect(s.part(s.pB)).toMatchObject({ pr: null, remote_pr: null, base_branch: A });
      expect(dto(s, s.pB)?.away).toEqual({ pr: old as number, into: A, lower: "ABC-11", state: "gone" });
      const asks = claimTaskEvents(s.db, Date.now(), null).filter((e) => e.kind === "needs_you");
      expect(asks.map((e) => e.text)).toEqual(["Needs you: move a part to its new base"]);
      expect([dto(s, s.pC)?.wait, startable(s.db, s.task)]).toEqual([WAIT, false]);

      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.pB)).toEqual({ key: "ABC-11", how: "merge" });
      expect((await s.prs.move(s.db, s.task, s.pB, version(s))).status).toBe(202);
      expect([s.part(s.pB).base_branch, dto(s, s.pB)?.away]).toEqual(["main", undefined]);
      expect((await s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(s.part(s.pB).state).toBe("pr_open");
      expect(s.part(s.pB).remote_pr).not.toBe(old);
      expect(s.prOf(s.pB)?.toRef.displayId).toBe("main");
      expect((await s.r.g(["rev-list", `main..${B}`])).split("\n")).toEqual([s.bHead]);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "pr_open", "planned"]);
      s.db.query("UPDATE task_part SET state = 'abandoned' WHERE id = $id").run({ id: s.pC });
      await y.merge(s.pB, true);
      await y.cycle();
      expect([states(s), s.t().state]).toEqual([["merged", "merged", "abandoned"], "done"]);
    },
    SLOW,
  );

  test(
    "S5: a squash of A: B updates from main first, then moves and opens its new PR",
    async () => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pA, true);
      await y.merge(s.pB, true);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "self_reviewed", "planned"]);
      expect(await s.prs.move(s.db, s.task, s.pB, version(s))).toMatchObject({ status: 409, error: "Update ABC-12 from main first." });
      expect((await s.update(s.pB)).status).toBe(202);
      expect(s.blocked()).toBeNull();
      expect((await s.prs.move(s.db, s.task, s.pB, { ...version(s), push: true })).status).toBe(202);
      expect((await s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] })).status).toBe(200);
      expect([s.part(s.pB).state, s.prOf(s.pB)?.toRef.displayId]).toEqual(["pr_open", "main"]);
    },
    SLOW,
  );

  test.each([
    ["with", ["merged", "merged", "planned"], true],
    ["without", ["merged", "self_reviewed", "planned"], false],
  ] as const)(
    "S6, AC-PRG157: a task whose part B an older version marked merged waits for A, which merges %s the code of B",
    async (how, after, starts) => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      if (how === "without") await y.merge(s.pA, false);
      await y.merge(s.pB, false);
      s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: s.pB });
      if (how === "with") {
        await y.cycle();
        expect(states(s)).toEqual(["pr_open", "merged", "planned"]);
        expect([dto(s, s.pB)?.away?.state, dto(s, s.pC)?.wait, startable(s.db, s.task)]).toEqual(["waits", WAIT, false]);
        await y.merge(s.pA, true);
      }
      await y.cycle();
      expect(states(s)).toEqual([...after]);
      expect(startable(s.db, s.task)).toBe(starts);
    },
    SLOW,
  );

  test(
    "AC-PRG156: C is built on a tracked PR that went into A too late: B ends as declined, and C updates from main, then moves",
    async () => {
      const s = await setup();
      s.db.query("UPDATE task_part SET adopted = 1, pushed = NULL WHERE id = $id").run({ id: s.pB });
      const w = await s.wt(3, C, s.bHead);
      await write(w, { "src/c.txt": "c\n" });
      const head = await commitStep(w, "ABC-13: Add c", WHO, ["src/c.txt"]);
      s.db
        .query("UPDATE task_part SET head = $head, base_commit = $base, state = 'self_reviewed' WHERE id = $id")
        .run({ id: s.pC, head, base: s.bHead });
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pA, true);
      await y.merge(s.pB, false);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "declined", "self_reviewed"]);
      expect((await s.prs.move(s.db, s.task, s.pC, version(s))).status).toBe(409);
      expect((await s.update(s.pC)).status).toBe(202);
      expect(s.blocked()).toBeNull();
      expect((await s.prs.move(s.db, s.task, s.pC, version(s))).status).toBe(202);
      expect(s.part(s.pC).base_branch).toBe("main");
    },
    SLOW,
  );

  // A merged without B, so B is back at its PR step (AC-PRG153). Its old PR is merged into the branch of A.
  // The rebase copies two commits of A, so the app cannot match it, and Claude resolves the conflicts of the update.
  const missed = async (kind: boolean | "rebase" = false) => {
    const writes = [RESOLVED, { path: "repo/src/only-a.txt", text: "a2\n" }];
    const s = await setup({ seq: { "implement:resolve": [{ writes }] } });
    const y = syncOf(s);
    await y.cycle();
    if (kind === "rebase") {
      await newCommit(s, s.pA, 1, A, { "src/only-a.txt": "a2\n" });
      expect((await s.prs.pushNow(s.db, s.task, s.pA, version(s))).status).toBe(202);
      await y.cycle();
    }
    const old = s.part(s.pB).remote_pr as number;
    await y.merge(s.pA, kind);
    await y.merge(s.pB, kind);
    await y.cycle();
    expect(states(s)).toEqual(["merged", "self_reviewed", "planned"]);
    return { s, y, old };
  };
  const drop = (s: S, branch: string) => s.r.g(["update-ref", "-d", `refs/heads/${branch}`]);
  const openB = (s: S) => s.prs.open(s.db, s.task, s.pB, { ...version(s), reviewers: [] });
  const moveB = (s: S) => s.prs.move(s.db, s.task, s.pB, version(s));
  const ofB = (s: S) => [...s.w.prs.values()].filter((p) => p.fromRef.id === `refs/heads/${B}`);
  // A colleague opens a PR of the branch of B by hand, and Bitbucket shows it in this state.
  const byHand = async (s: S, to: string, state: string) => {
    const url = `${s.w.path}/pull-requests`;
    const body = JSON.stringify({ title: "By hand", fromRef: { id: `refs/heads/${B}` }, toRef: { id: `refs/heads/${to}` } });
    await (s.fake.routes[key("POST", url)] as (r: Request) => Promise<Reply>)(new Request(`${s.fake.url}${url}`, { method: "POST", body }));
    const pr = [...s.w.prs.values()].at(-1) as NonNullable<ReturnType<S["prOf"]>>;
    pr.state = state;
    return pr;
  };

  test.each([
    ["a merge commit", false],
    ["a squash", true],
    ["a rebase", "rebase"],
  ] as const)(
    "AC-PRG160, AC-PRG161: %s for both PRs, and Bitbucket deleted both branches: B gets to main in a new PR with only its own work",
    async (_, kind) => {
      const { s, y, old } = await missed(kind);
      await drop(s, A);
      await drop(s, B);
      const spy = spyGit();
      if (kind !== false) {
        expect(await moveB(s)).toMatchObject({ status: 409, error: "Update ABC-12 from main first." });
        expect((await s.update(s.pB)).status).toBe(202);
        expect([s.blocked(), s.flow().includes("resolve:U1:ok")]).toEqual([null, kind === "rebase"]);
      }
      expect((await moveB(s)).status).toBe(202);
      expect((await openB(s)).status).toBe(200);
      const pr = s.part(s.pB).remote_pr as number;
      expect(pr).toBeGreaterThan(old);
      expect([s.part(s.pB).state, s.prOf(s.pB)?.toRef.displayId, ofB(s).length]).toEqual(["pr_open", "main", 2]);
      expect((await s.r.g(["diff", "--name-only", `main...${B}`])).split("\n")).toEqual(["src/a.txt", "src/b.txt"]);
      // The work was on the server before, so the update merges main. The branch is new, so its push has no lease.
      expect(spy.calls.some((a) => a.includes("rebase"))).toBe(false);
      await s.r.g(["merge-base", "--is-ancestor", s.bHead, `refs/heads/${B}`]);
      expect(spy.pushes()).toHaveLength(1);
      noForce(spy.pushes());

      await y.merge(s.pB, kind !== false);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "merged", "planned"]);
      expect(startable(s.db, s.task)).toBe(true);
      expect(await s.r.g(["show", "main:src/a.txt"])).toContain("b3");
    },
    SLOW,
  );

  test(
    "AC-PRG160: the app ended after the server took the push of B: the click opens the PR and pushes nothing again",
    async () => {
      const { s } = await missed(true);
      expect((await s.update(s.pB)).status).toBe(202);
      expect((await moveB(s)).status).toBe(202);
      const head = s.part(s.pB).head as string;
      const { admin } = await s.wt(2, B, s.aHead);
      await git([`--git-dir=${admin}`, "push", "-q", s.r.remote, `${head}:refs/heads/${B}`], { env: s.r.env });
      const spy = spyGit();
      // A declined PR of a colleague that the app tracks still stops it (AC-PRG76).
      const hand = await byHand(s, "release", "DECLINED");
      s.db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, state, source_branch, target_branch, source_head)
          VALUES ('PROJ', 'repo', $id, 'DECLINED', $b, 'release', $head)`,
        )
        .run({ id: hand.id, b: B, head });
      expect((await openB(s)).status).toBe(409);
      expect([s.part(s.pB).pushed, ofB(s).length]).toEqual([s.bHead, 2]);
      s.db.query("DELETE FROM pull_request WHERE pr_id = $id").run({ id: hand.id });
      expect((await openB(s)).status).toBe(200);
      expect([s.part(s.pB).pushed, s.prOf(s.pB)?.toRef.displayId, spy.pushes()]).toEqual([head, "main", []]);
    },
    SLOW,
  );

  const track = (s: S, pr: { id: number; state: string; toRef: { displayId: string } }) =>
    s.db
      .query(
        `INSERT INTO pull_request (project, repo, pr_id, state, source_branch, target_branch, source_head, target_head)
        VALUES ('PROJ', 'repo', $id, $state, $b, $to, $head, $head)`,
      )
      .run({ id: pr.id, state: pr.state, b: B, to: pr.toRef.displayId, head: s.bHead });
  const uses = (pr: { id: number }) =>
    `PR #${pr.id} uses the branch ${B} of PROJ/repo, but the server does not have that branch any more. Bring the branch back, then try again.`;
  const isMerged = (pr: { id: number }) =>
    `PR #${pr.id} from the branch ${B} of PROJ/repo is merged, and the server does not have that branch any more. If the change is complete, skip this part. If not, bring the branch back, then try again.`;
  test.each([
    ["merged into a branch of no part, and the app tracks it", "release", "MERGED", true],
    ["merged into a branch of no part, and the app does not track it", "release", "MERGED", false],
    ["merged into the branch of A, and the app did not read its commits", A, "MERGED", true],
    ["merged into the branch of A, and the app does not track it", A, "MERGED", false],
    ["declined into main", "main", "DECLINED", false],
    ["open into the branch of A", A, "OPEN", true],
  ])(
    "AC-PRG82, AC-PRG160: a second PR of the deleted branch is %s: the app pushes nothing and opens no PR",
    async (_, to, state, tracked) => {
      const { s } = await missed();
      expect((await moveB(s)).status).toBe(202);
      // Another head than the pushed one, so AC-PRG119 does not answer first.
      await remoteCommit(s.r, B, { "src/late.txt": "late\n" }, "Late");
      const pr = await byHand(s, to, state);
      if (tracked) track(s, pr);
      await drop(s, B);
      const spy = spyGit();
      expect(await openB(s)).toMatchObject({ status: 409, error: state === "MERGED" ? isMerged(pr) : uses(pr) });
      expect([spy.pushes(), ofB(s).length, s.part(s.pB).pushed]).toEqual([[], 2, s.bHead]);
    },
    SLOW,
  );

  test(
    "AC-PRG119, AC-PRG160: a colleague merged the commit of B into main: the click links that PR, not the one of the branch of A",
    async () => {
      const { s, y, old } = await missed();
      expect((await moveB(s)).status).toBe(202);
      const pr = await byHand(s, "main", "OPEN");
      const m = await forgeMerge(s.r, { target: "main", source: B, squash: true });
      s.w.merge(pr.id, { activity: m.commit, parents: m.parents });
      await drop(s, B);
      const spy = spyGit();
      expect((await openB(s)).status).toBe(200);
      expect(pr.id).not.toBe(old);
      expect([s.part(s.pB).remote_pr, spy.pushes(), ofB(s).length]).toEqual([pr.id, [], 2]);
      y.restart();
      await y.cycle();
      expect(states(s)).toEqual(["merged", "merged", "planned"]);
    },
    SLOW,
  );

  test(
    "AC-PRG162: a person merged the branch of A again: Move ends B as merged, and the started part C on top of it can move",
    async () => {
      const { s, y } = await missed();
      const w = await s.wt(3, C, s.bHead);
      await write(w, { "src/c.txt": "c\n" });
      const head = await commitStep(w, "ABC-13: Add c", WHO, ["src/c.txt"]);
      s.db
        .query("UPDATE task_part SET head = $head, base_commit = $base, state = 'self_reviewed' WHERE id = $id")
        .run({ id: s.pC, head, base: s.bHead });
      // Skip would leave C on a branch that no part owns.
      expect(await s.loop.skip(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: "ABC-13 builds on ABC-12. If main has ABC-12 already, move ABC-12 to main. If not, skip ABC-13 first.",
      });
      await forgeMerge(s.r, { target: "main", source: A, squash: false });
      const spy = spyGit();
      expect((await moveB(s)).status).toBe(202);
      expect(states(s)).toEqual(["merged", "merged", "self_reviewed"]);
      expect(s.part(s.pB)).toMatchObject({ base_branch: "main", pr: null, remote_pr: null });
      expect(s.steps().at(-1)).toMatchObject({
        kind: "retarget",
        state: "ok",
        detail: { notes: ["main already has ABC-12. The app marked it as merged."] },
      });
      expect(taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB)?.state).toBe("merged");
      expect([spy.pushes(), ofB(s).length, dto(s, s.pB)?.away]).toEqual([[], 1, undefined]);
      expect((await s.prs.move(s.db, s.task, s.pC, version(s))).status).toBe(202);
      expect(s.part(s.pC).base_branch).toBe("main");
      expect((await s.prs.open(s.db, s.task, s.pC, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(s.t().state).toBe("ready");
      await y.merge(s.pC, true);
      await y.cycle();
      expect([states(s), s.t().state]).toEqual([["merged", "merged", "merged"], "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG162: the route of Move starts the next part when B ends as merged, and the last part takes the task to ready and done",
    async () => {
      const { s, y } = await missed();
      s.db.query("UPDATE task_part SET state = 'abandoned' WHERE id = $id").run({ id: s.pC });
      await forgeMerge(s.r, { target: "main", source: A, squash: false });
      expect((await moveB(s)).status).toBe(202);
      expect(s.t().state).toBe("ready");
      await y.cycle();
      expect(s.t().state).toBe("done");

      const { s: s2 } = await missed();
      await forgeMerge(s2.r, { target: "main", source: A, squash: false });
      // No test command stops the build of C before any Claude step.
      s2.db.query("UPDATE repo_task_settings SET commands_json = '[]'").run();
      const app = createApp({ port: PORT, token: SESSION, live: s2.live, settings: s2.settings, review: s2.jobs });
      const res = await app.request(`${ORIGIN}/api/tasks/${s2.task}/parts/${s2.pB}/move`, {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify(version(s2)),
      });
      expect(res.status).toBe(202);
      const end = Date.now() + 60_000;
      while (s2.blocked() === null && Date.now() < end) await Bun.sleep(50);
      expect([s2.part(s2.pC).state, s2.part(s2.pC).base_branch, s2.blocked()?.text]).toEqual(["implementing", "main", NO_TEST]);
    },
    SLOW,
  );

  test(
    "AC-PRG164: main gets the change of B after its move: the click opens no empty PR, and Skip this part ends the part",
    async () => {
      const { s } = await missed();
      expect((await moveB(s)).status).toBe(202);
      await s.r.g(["update-ref", "refs/heads/theirs", s.bHead]);
      await forgeMerge(s.r, { target: "main", source: "theirs", squash: true });
      expect(await openB(s)).toMatchObject({
        status: 409,
        error: `main of PROJ/repo has the change of ${B} already, so a new PR would be empty. If the change is complete, skip this part. If not, add a commit, then try again.`,
      });
      // The page offers "Skip this part" for a failed row.
      expect(taskDto(s.db, s.t()).prs.find((r) => r.part === s.pB)?.state).toBe("failed");
      expect(ofB(s)).toHaveLength(1);
      expect((await s.loop.skip(s.db, s.task, s.pB, version(s))).status).toBe(200);
      expect(s.part(s.pB).state).toBe("abandoned");
      await s.loop.idle(s.task);
    },
    SLOW,
  );

  test(
    "AC-PRG166: the merge into the branch of A deleted the branch of B: the click of the built part C says to wait, then to move",
    async () => {
      const s = await setup();
      const w = await s.wt(3, C, s.bHead);
      await write(w, { "src/c.txt": "c\n" });
      const head = await commitStep(w, "ABC-13: Add c", WHO, ["src/c.txt"]);
      s.db
        .query("UPDATE task_part SET head = $head, base_commit = $base, state = 'self_reviewed' WHERE id = $id")
        .run({ id: s.pC, head, base: s.bHead });
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      await y.cycle();
      await drop(s, B);
      const url = key("POST", `${s.w.path}/pull-requests`);
      const post = s.fake.routes[url] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[url] = { status: 404, body: { errors: [{ message: "The branch does not exist." }] } };
      expect(await s.prs.open(s.db, s.task, s.pC, { ...version(s), reviewers: [] })).toMatchObject({
        status: 502,
        error: "The branch of ABC-12 is gone. Wait until main has ABC-12, then move ABC-13 to main.",
      });
      s.fake.routes[url] = post;
      await y.merge(s.pA, false);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "merged", "self_reviewed"]);
      expect((await s.prs.move(s.db, s.task, s.pC, version(s))).status).toBe(202);
      expect((await s.prs.open(s.db, s.task, s.pC, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(s.prOf(s.pC)?.toRef.displayId).toBe("main");
    },
    SLOW,
  );

  test(
    "AC-PRG163: the PR of B is in the branch of A, and the PR of A is declined: Drop of A says what to do, and B waits",
    async () => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      (s.prOf(s.pA) as NonNullable<ReturnType<S["prOf"]>>).state = "DECLINED";
      await y.cycle();
      expect(states(s)).toEqual(["declined", "pr_open", "planned"]);
      expect(dto(s, s.pB)?.away?.state).toBe("waits");
      const text = `ABC-12 merged into ${A}, but the PR of ABC-11 is declined. Open that PR again on Bitbucket, or close the task.`;
      expect(await s.loop.drop(s.db, s.task, s.pA, version(s))).toMatchObject({ status: 409, error: text });
      // An older version marked B as merged.
      s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: s.pB });
      expect(await s.loop.drop(s.db, s.task, s.pA, version(s))).toMatchObject({ status: 409, error: text });
      expect(s.part(s.pA).state).toBe("declined");
    },
    SLOW,
  );

  // The Revert button: a commit on branch that brings back the tree of commit to. what: the commit that it takes out.
  const revertTo = async (s: S, branch: string, to: string, what: string) => {
    const message = `Revert "Pull request"\n\nThis reverts commit ${what}, reversing\nchanges made to ${to}.`;
    const c = await s.r.g(["commit-tree", `${to}^{tree}`, "-p", await s.remoteHead(branch), "-m", message]);
    await s.r.g(["update-ref", `refs/heads/${branch}`, c]);
    return c;
  };
  const buildC = async (s: S) => {
    const w = await s.wt(3, C, s.bHead);
    await write(w, { "src/c.txt": "c\n" });
    const head = await commitStep(w, "ABC-13: Add c", WHO, ["src/c.txt"]);
    s.db
      .query("UPDATE task_part SET head = $head, base_commit = $base, state = 'self_reviewed' WHERE id = $id")
      .run({ id: s.pC, head, base: s.bHead });
  };
  const hasB = async (s: S) => (await s.r.g(["ls-tree", "-r", "--name-only", "main"])).split("\n").includes("src/b.txt");
  const dropC = (s: S) => s.db.query("UPDATE task_part SET state = 'abandoned' WHERE id = $id").run({ id: s.pC });

  test(
    "AC-PRG193: no new work starts on B while its PR is in the branch of A; Continue clears a reason of B and runs nothing",
    async () => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      await y.cycle();
      const step = insertStep(s.db, { task: s.task, part: s.pB, kind: "check", item: "test" });
      endStep(s.db, step, "failed", {});
      const steps = s.steps().length;
      const error = `PR #${s.part(s.pB).remote_pr} of ABC-12 merged into ${A}, so ABC-12 takes no new work. Tell Claude on ABC-11 instead, or wait until main has ABC-12.`;
      const no = { status: 409, error };
      expect([dto(s, s.pA)?.bases.length, dto(s, s.pB)?.bases]).toEqual([1, []]);
      const b = { ...version(s), part: s.pB };
      expect(s.loop.instruct(s.db, s.task, { ...b, text: "Fix it." })).toMatchObject(no);
      expect(await s.loop.update(s.db, s.task, s.pB, version(s))).toMatchObject(no);
      expect(await s.loop.update(s.db, s.task, s.pB, version(s), "branch")).toMatchObject(no);
      for (const option of ["checks", "setup"] as const) expect(s.loop.resume(s.db, s.task, { ...b, option })).toMatchObject(no);
      for (const reason of [
        { kind: "red", cause: "checks", step, part: s.pB, text: "Red." },
        { kind: "update", step: null, part: s.pB, text: "The update stopped." },
      ]) {
        s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(reason) });
        if (reason.kind === "red") expect(s.loop.resume(s.db, s.task, { ...b, option: "repair" })).toMatchObject(no);
        expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
      }
      expect([s.steps().length, s.part(s.pB).head]).toEqual([steps, s.bHead]);
      // The PR of A is declined, so nobody can tell Claude on A now.
      s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: s.pA });
      expect((s.loop.instruct(s.db, s.task, { ...version(s), part: s.pB, text: "Fix it." }) as ApiError).error).toEndWith(
        "Open the PR of ABC-11 again on Bitbucket, then tell Claude on ABC-11.",
      );
    },
    SLOW,
  );

  test(
    "AC-PRG194: B merged while its folder has commits that no server has: the done task says how many and where, once",
    async () => {
      const s = await setup();
      dropC(s);
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      await y.cycle();
      // A run that started before the merge ends after it.
      const head = await newCommit(s, s.pB, 2, B, { "src/late-fix.txt": "fix\n" });
      await y.merge(s.pA, false);
      await y.cycle();
      expect([states(s), s.t().state]).toEqual([["merged", "merged", "abandoned"], "done"]);
      await s.loop.noteUnsent(s.db);
      await s.loop.noteUnsent(s.db);
      const text = dto(s, s.pB)?.unsent;
      const folder = (await s.wt(2, B, s.part(s.pB).base_commit as string)).repo;
      expect(text).toStartWith("1 commit of ABC-12 is not on the server. The PR merged before the app pushed it.");
      expect(text).toContain(`The branch ${B} in the folder ${folder} has it.`);
      expect(s.steps().filter((x) => x.detail.unsent?.head === head)).toHaveLength(1);
      expect(s.steps().flatMap((x) => x.detail.notes.filter((n) => n === text))).toHaveLength(1);
      expect(dto(s, s.pA)?.unsent).toBeUndefined();
    },
    SLOW,
  );

  test(
    "AC-PRG195, AC-PRG196: somebody reverted B in the branch of A: B comes back, and Move says that a later commit took it out",
    async () => {
      const s = await setup();
      dropC(s);
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      const merge = await s.remoteHead(A);
      await y.cycle();
      const revert = await revertTo(s, A, s.aHead, merge);
      await y.cycle();
      expect(dto(s, s.pB)?.away).toMatchObject({ state: "waits", reverted: revert });
      await y.merge(s.pA, false);
      await y.cycle();
      expect([states(s)[1], s.t().state, await hasB(s)]).toEqual(["self_reviewed", "implementing", false]);
      expect(dto(s, s.pB)?.away).toMatchObject({ state: "gone", reverted: revert });
      const error =
        "The app cannot find the whole change of ABC-12 in main. A later commit can have taken it out again. Revert that commit on Bitbucket and click again, or tell Claude to make the change again. If nothing is missing in main, close the task.";
      expect(await moveB(s)).toMatchObject({ status: 409, error });
      expect(s.part(s.pB).base_branch).toBe(A);
      // The first way: the revert of the revert.
      await revertTo(s, "main", merge, revert);
      expect(await hasB(s)).toBe(true);
      expect((await moveB(s)).status).toBe(202);
      expect(states(s)[1]).toBe("merged");
      await y.cycle();
      expect(s.t().state).toBe("done");
    },
    SLOW,
  );

  test(
    "AC-PRG195: a squash of B that somebody reverted moves and gets a new PR; a revert that somebody took back holds nothing",
    async () => {
      const s = await setup();
      dropC(s);
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, true);
      await revertTo(s, A, s.aHead, await s.remoteHead(A));
      await y.merge(s.pA, false);
      await y.cycle();
      expect(states(s)[1]).toBe("self_reviewed");
      expect((await moveB(s)).status).toBe(202);
      expect((await openB(s)).status).toBe(200);
      expect((await s.r.g(["diff", "--name-only", `main...${B}`])).split("\n")).toEqual(["src/a.txt", "src/b.txt"]);

      const s2 = await setup();
      dropC(s2);
      const y2 = syncOf(s2);
      await y2.cycle();
      await y2.merge(s2.pB, false);
      const merge = await s2.remoteHead(A);
      const revert = await revertTo(s2, A, s2.aHead, merge);
      await revertTo(s2, A, merge, revert);
      await y2.merge(s2.pA, false);
      await y2.cycle();
      expect([states(s2)[1], await hasB(s2)]).toEqual(["merged", true]);
    },
    SLOW,
  );

  test(
    "AC-PRG196: a person merged the branch of A by hand and reverted that on main: Move does not end B, and new work of Claude can go out",
    async () => {
      const { s } = await missed();
      const before = await s.remoteHead("main");
      await forgeMerge(s.r, { target: "main", source: A, squash: false });
      await revertTo(s, "main", before, await s.remoteHead("main"));
      expect(((await moveB(s)) as ApiError).error).toContain("A later commit can have taken it out again.");
      expect([states(s)[1], await hasB(s)]).toEqual(["self_reviewed", false]);
      // The second way: Claude makes the change again.
      await newCommit(s, s.pB, 2, B, { "src/b.txt": "b again\n" });
      expect((await moveB(s)).status).toBe(202);
      expect((await openB(s)).status).toBe(200);
    },
    SLOW,
  );

  test.each(["self_reviewed", "pr_open"])(
    "AC-PRG197: B moved, a person brought it to main, and C (%s) stands on B: Move ends B, each sentence names a click that works",
    async (c) => {
      const { s } = await missed();
      await buildC(s);
      expect((await moveB(s)).status).toBe(202);
      if (c === "pr_open") expect((await s.prs.open(s.db, s.task, s.pC, { ...version(s), reviewers: [] })).status).toBe(200);
      expect(dto(s, s.pB)?.canSettle).toBe(true);
      expect(await moveB(s)).toMatchObject({ status: 409, error: "main does not have ABC-12 yet. Open its PR." });
      await forgeMerge(s.r, { target: "main", source: A, squash: false });
      const open = ((await openB(s)) as ApiError).error;
      expect(open).toContain("If the change is complete, move this part to main.");
      const off = c === "pr_open" ? "decline the PR of ABC-13 on Bitbucket and drop ABC-13" : "skip ABC-13";
      expect(await s.loop.skip(s.db, s.task, s.pB, version(s))).toMatchObject({
        status: 409,
        error: `ABC-13 builds on ABC-12. If main has ABC-12 already, move ABC-12 to main. If not, ${off} first.`,
      });
      expect((await moveB(s)).status).toBe(202);
      expect(states(s).slice(0, 2)).toEqual(["merged", "merged"]);
      expect((await s.prs.move(s.db, s.task, s.pC, version(s))).status).toBe(202);
      expect(s.part(s.pC).base_branch).toBe("main");
    },
    SLOW,
  );

  test(
    "AC-PRG198: A and B merged into each other: Move waits for main, then ends both, and the task is done",
    async () => {
      const s = await setup();
      dropC(s);
      const y = syncOf(s);
      await y.cycle();
      const a = s.prOf(s.pA) as NonNullable<ReturnType<S["prOf"]>>;
      a.toRef = { ...a.toRef, id: `refs/heads/${B}`, displayId: B };
      const m = await forgeMerge(s.r, { target: B, source: A, squash: false });
      s.w.merge(a.id, { activity: m.commit, parents: m.parents });
      const m2 = await forgeMerge(s.r, { target: A, source: B, squash: false });
      s.w.merge(s.part(s.pB).remote_pr as number, { activity: m2.commit, parents: m2.parents });
      await y.cycle();
      expect([dto(s, s.pA)?.away?.loop, dto(s, s.pB)?.away?.loop]).toEqual([true, true]);
      const moveA = () => s.prs.move(s.db, s.task, s.pA, version(s));
      expect(((await moveA()) as ApiError).error).toContain(`Merge ${A} into main on Bitbucket, then click again.`);
      expect((s.loop.instruct(s.db, s.task, { ...version(s), part: s.pB, text: "Fix it." }) as ApiError).error).toEndWith(
        `Merge ${A} into main on Bitbucket.`,
      );
      await forgeMerge(s.r, { target: "main", source: A, squash: false });
      expect((await moveA()).status).toBe(202);
      await y.cycle();
      expect(states(s)).toEqual(["merged", "self_reviewed", "abandoned"]);
      expect((await moveB(s)).status).toBe(202);
      await y.cycle();
      expect([states(s), s.t().state]).toEqual([["merged", "merged", "abandoned"], "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG199: the grant opens C on B whose PR the app knows as merged into the branch of A, and not on a B that is declined now",
    async () => {
      const s = await setup();
      const y = syncOf(s);
      await y.cycle();
      await y.merge(s.pB, false);
      await y.cycle();
      await buildC(s);
      const main = taskDto(s.db, s.t()).prs.find((r) => r.part === s.pC)?.taskRepo as number;
      const grant = { heads: new Map([[main, s.part(s.pC).head as string]]), holds: () => true, stopped: () => false };
      const openC = () => s.prs.openRows(s.db, s.task, s.pC, { ...version(s), rows: [{ taskRepo: main, reviewers: [] }] }, grant);
      const pr = s.prOf(s.pB) as NonNullable<ReturnType<S["prOf"]>>;
      pr.state = "DECLINED";
      expect(((await openC()) as ApiError).error).toBe(
        "The PR of ABC-12 is declined on Bitbucket now, and this part builds on it. Look at that part first, or open the PR.",
      );
      expect(s.part(s.pC).pushed).toBeNull();
      pr.state = "MERGED";
      expect((await openC()).status).toBe(202);
      await s.prs.idle(s.task);
      expect(s.part(s.pC).state).toBe("pr_open");
    },
    SLOW,
  );
});
