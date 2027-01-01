// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md section 6.41, AC-PRG318 to AC-PRG320: a new task continues on the branch that the folder of an ended task holds. The fake CLI
// writes real files, and temp bare remotes hold the repositories. No test starts the real CLI or reaches a forge.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../../src/server/review/git";
import { cachePath, pruneWorktrees } from "../../src/server/review/workspace";
import { taskRepos } from "../../src/server/tasks/repos";
import { createTaskService, REOPEN_AGAIN, REOPEN_OTHER, type TaskRow, taskRow } from "../../src/server/tasks/tasks";
import {
  headOf,
  openRepoTrees,
  openWorktree,
  status,
  takeLocalBranch,
  takeRemoteBranch,
  type Worktree,
  wtGit,
} from "../../src/server/tasks/worktree";
import type { TaskEnd } from "../../src/shared/task";
import { IDENTITY } from "./fixture";
import { CLEAN, cleanupAll, KEY, SLOW, setup, TEST_FILE, TICK, WORKS } from "./loop-fixture";
import { cleanupAll as cleanupParts, setup as partsTask } from "./start-commits-fixture";
import { remoteCommit } from "./update-fixture";

console.log(`branch-again.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/worktree", import.meta.dir)}`);

afterEach(async () => {
  await cleanupAll();
  await cleanupParts();
});

const TITLE = "Add the feature";
const MORE = { path: "repo/src/more.ts", text: "export const more = 1;\n" };
const attached = async (w: Worktree) => (await wtGit(w, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim();

// The first task is built, and its branch is on the server. The next build writes MORE.
async function first() {
  const s = await setup({ seq: { "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }] } });
  await s.build();
  expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
  const old = await s.wt();
  const branch = s.part().branch;
  const cache = cachePath(s.dataDir, { project: "PROJ", repo: "repo", id: s.task });
  const push = () => git([`--git-dir=${cache}`, "push", "-q", s.r.remote, `refs/heads/${branch}`], { env: s.r.env });
  await push();
  const tasks = createTaskService({ review: s.jobs, settings: s.settings, live: s.live });
  const end = async (id: number, as: TaskEnd = "abandoned") => {
    const r = await s.loop.endWork(s.db, id, { version: s.t(id).version, as }, (v) => tasks.close(s.db, id, { version: v, as }));
    expect("error" in r ? r.error : r.status).toBe(200);
  };
  const reopen = (id: number) => {
    const r = tasks.reopen(s.db, id, { version: s.t(id).version });
    return [r.status, "error" in r ? r.error : null];
  };
  // The new task has the step of its plan, which takes the notes before the first step of the part.
  const again = () => {
    const id = s.addTask(KEY, TITLE);
    s.db.query("INSERT INTO task_step (task, ord, kind, state, started_at) VALUES ($id, 1, 'spec', 'ok', 1)").run({ id });
    s.scenario({ seq: { "implement:build": [{ writes: [MORE], ticks: TICK }], review: [{ review: CLEAN }] } });
    return id;
  };
  const notes = (id: number) => s.steps(id).flatMap((x) => (JSON.parse(x.detail_json) as { notes?: string[] }).notes ?? []);
  return { ...s, old, branch, cache, push, end, reopen, again, notes };
}
type First = Awaited<ReturnType<typeof first>>;
const put = (w: Worktree, p: string, text: string) => {
  mkdirSync(dirname(join(w.repo, p)), { recursive: true });
  writeFileSync(join(w.repo, p), text);
};
const read = (w: Worktree, p: string) => (existsSync(join(w.repo, p)) ? readFileSync(join(w.repo, p), "utf8") : null);
const commitByHand = async (w: Worktree, message: string) => {
  await wtGit(w, ["add", "-A"]);
  await wtGit(w, ["commit", "-q", "-m", message], { extra: IDENTITY });
  return headOf(w);
};
// The build of a new task stops with this sentence, and Claude did not run.
async function stops(s: First, id: number, text: string) {
  const calls = s.runCalls().length;
  await s.build(id);
  expect([s.t(id).state, s.blocked(id)?.text ?? null]).toEqual(["stopped", `The build stopped: ${text}`]);
  expect(s.runCalls().length).toBe(calls);
}

describe("a branch that the folder of another task holds (spec.md section 6.41)", () => {
  test(
    "AC-PRG318, AC-PRG320: the new task builds on the branch, the old folder keeps every file, and the old task stays closed",
    async () => {
      const s = await first();
      const head = await headOf(s.old);
      put(s.old, "src/feature.ts", "export const feature = 'stash';\n");
      await wtGit(s.old, ["stash"], { extra: s.r.env });
      put(s.old, "src/feature.ts", "export const feature = 'by hand';\n");
      put(s.old, "src/new.ts", "new\n");
      put(s.old, "ignored/keep.txt", "keep\n");
      const before = await status(s.old);
      expect(before.length).toBe(2);
      await s.end(s.task);
      // The server branch has a newer commit, so the branch moves.
      const newer = await remoteCommit(s.r, s.branch, { "src/theirs.ts": "theirs\n" });
      const id = s.again();
      expect(s.reopen(s.task)).toEqual([409, REOPEN_OTHER(KEY)]);
      await s.build(id);
      expect([s.blocked(id), s.part(id).state, s.part(id).branch]).toEqual([null, "self_reviewed", s.branch]);
      const now = await s.wt(id);
      expect(read(now, "src/feature.ts")).toBe(WORKS.text);
      expect(read(now, "src/theirs.ts")).toBe("theirs\n");
      expect((await wtGit(now, ["rev-list", "--count", `${newer}..HEAD`])).trim()).not.toBe("0");
      // The old folder is as the user left it.
      expect([await attached(s.old), await headOf(s.old), await status(s.old)]).toEqual(["", head, before]);
      expect([read(s.old, "src/feature.ts"), read(s.old, "src/new.ts"), read(s.old, "ignored/keep.txt")]).toEqual([
        "export const feature = 'by hand';\n",
        "new\n",
        "keep\n",
      ]);
      expect(await wtGit(s.old, ["show", "stash@{0}:src/feature.ts"])).toBe("export const feature = 'stash';\n");
      expect(s.notes(id).filter((n) => n.includes("continues on"))).toEqual([
        `This task continues on ${s.branch}. The ended task ${KEY} had that branch in the folder ${s.old.repo}. The folder keeps all its files, but it is on no branch now.`,
      ]);
      // The new task ends too: the branch has its commits, so only the new task can open again.
      await s.end(id, "finished");
      expect(s.reopen(s.task)).toEqual([409, REOPEN_AGAIN(KEY, s.branch)]);
      expect(s.reopen(id)).toEqual([200, null]);
      expect(await attached(await s.wt(id))).toBe(`refs/heads/${s.branch}`);
    },
    SLOW,
  );

  test(
    "AC-PRG318: a paused rebase and a second folder give the branch away, and the commits of the rebase stay",
    async () => {
      const s = await first();
      const head = await headOf(s.old);
      // The rebase stops at the failed command, and the next commit is on no branch.
      await git(["-C", s.old.repo, "rebase", "-x", "false", "HEAD~1"], { env: s.old.env }).catch((e: Error) => console.log(e.message));
      expect(await attached(s.old)).toBe("");
      put(s.old, "src/rebase.ts", "rebase\n");
      const loose = await commitByHand(s.old, "In the rebase");
      put(s.old, "src/left.ts", "left\n");
      const second = join(s.old.repo, "..", "..", "..", "77", "part-1", "repo");
      await git([`--git-dir=${s.cache}`, "worktree", "add", "-q", "--force", second, s.branch], { env: s.old.env });
      await s.end(s.task);
      const id = s.again();
      await s.build(id);
      expect([s.blocked(id), s.part(id).branch]).toEqual([null, s.branch]);
      expect([await headOf(s.old), read(s.old, "src/left.ts")]).toEqual([loose, "left\n"]);
      expect((await git(["-C", second, "rev-parse", "HEAD"], { env: s.old.env })).trim()).toBe(head);
      expect(s.notes(id).filter((n) => n.includes("continues on")).length).toBe(2);
    },
    SLOW,
  );

  test(
    "AC-PRG318: a local commit, a foreign folder, and an open task stop the start before a run, and nothing moves",
    async () => {
      const s = await first();
      const ref = `refs/heads/${s.branch}`;
      put(s.old, "src/hand.ts", "hand\n");
      const hand = await commitByHand(s.old, "By hand");
      await s.end(s.task);
      const a = s.again();
      await stops(s, a, `The app copy of ${s.branch} has commits that the server does not have. Start a new branch.`);
      expect([await attached(s.old), await headOf(s.old)]).toEqual([ref, hand]);
      await s.end(a);

      // With the commit on the server, the branch is free for the next task.
      await s.push();
      const mine = join(s.root, "mine");
      await git([`--git-dir=${s.cache}`, "worktree", "add", "-q", "--force", mine, s.branch], { env: s.old.env });
      const b = s.again();
      await s.build(b);
      expect(s.blocked(b)?.text).toMatch(
        /^The build stopped: The folder \S+mine holds \S+, and no task made that folder\. Start a new branch, or put that folder on another branch\.$/,
      );
      expect((await git(["-C", mine, "symbolic-ref", "HEAD"], { env: s.old.env })).trim()).toBe(ref);
      expect(await attached(s.old)).toBe(ref);
      await git([`--git-dir=${s.cache}`, "worktree", "remove", "--force", mine], { env: s.old.env });
      await s.end(b);

      // The task of another main repository can change this repository too, and its key is open at the same time.
      s.db.query("UPDATE task SET repo = 'other', key = 'K-9', state = 'ready' WHERE id = $id").run({ id: s.task });
      await stops(s, s.again(), `The open task K-9 works on ${s.branch}. Finish or abandon K-9 first, or start a new branch.`);
      expect(await attached(s.old)).toBe(ref);
    },
    SLOW,
  );

  const away = async (s: First) => {
    rmSync(s.old.dir, { recursive: true, force: true, maxRetries: 3 });
    await pruneWorktrees(s.cache, s.old.env);
  };

  test.each([false, true])(
    "AC-PRG375: a new task continues on the branch of an ended task whose folder is gone, with a paused rebase: %p",
    async (paused) => {
      const s = await first();
      if (paused) await git(["-C", s.old.repo, "rebase", "-x", "false", "HEAD~1"], { env: s.old.env }).catch(() => {});
      expect(await attached(s.old)).toBe(paused ? "" : `refs/heads/${s.branch}`);
      put(s.old, "src/left.ts", "left\n");
      await wtGit(s.old, ["add", "src/left.ts"]);
      const head = await headOf(s.old);
      const index = readFileSync(join(s.old.admin, "index"));
      await s.end(s.task);
      await away(s);
      const id = s.again();
      await s.build(id);
      expect([s.blocked(id), s.part(id).state, s.part(id).branch]).toEqual([null, "self_reviewed", s.branch]);
      expect(readFileSync(join(s.old.admin, "HEAD"), "utf8").trim()).toBe(head);
      expect(readFileSync(join(s.old.admin, "index")).equals(index)).toBe(true);
      expect(existsSync(s.old.dir)).toBe(false);
      expect(s.notes(id).filter((n) => n.includes("continues on"))).toEqual([
        `This task continues on ${s.branch}. The ended task ${KEY} had that branch in the folder ${s.old.repo}. That folder is not there now. When it comes back, it is on no branch.`,
      ]);
    },
    SLOW,
  );

  test(
    "AC-PRG376: a new task stops when an open task has the branch in a folder that is gone",
    async () => {
      const s = await first();
      await away(s);
      s.db.query("UPDATE task SET repo = 'other', key = 'K-9', state = 'ready' WHERE id = $id").run({ id: s.task });
      await stops(s, s.again(), `The open task K-9 works on ${s.branch}. Finish or abandon K-9 first, or start a new branch.`);
      expect(readFileSync(join(s.old.admin, "HEAD"), "utf8").trim()).toBe(`ref: refs/heads/${s.branch}`);
    },
    SLOW,
  );

  test(
    "AC-PRG319: an app end after the branch moved leaves a start that works, and the old task can open again before that start",
    async () => {
      const s = await first();
      put(s.old, "src/feature.ts", "export const feature = 'by hand';\n");
      await s.end(s.task);
      const id = s.again();
      const cut = () => takeRemoteBranch({ dataDir: s.dataDir, db: s.db, task: id }, s.cache, { url: s.r.remote, config: [] }, s.branch);
      await cut();
      expect(await attached(s.old)).toBe("");
      // The new task has no part yet, so the old one can take its branch back. Its work goes to a patch.
      await s.end(id);
      expect(s.reopen(s.task)).toEqual([200, null]);
      expect(await attached(await s.wt())).toBe(`refs/heads/${s.branch}`);
      expect(await Bun.file(join(s.old.dir, "..", "patches", "part-1.patch")).text()).toContain("by hand");
      await s.end(s.task);
      const next = s.again();
      await cut();
      await s.build(next);
      expect([s.blocked(next), s.part(next).branch]).toEqual([null, s.branch]);
    },
    SLOW,
  );

  test(
    "AC-PRG318: each part takes its branch in the main repository, the submodule, and the added repository",
    async () => {
      const s = await partsTask("merged");
      s.joinTools();
      const two = s.parts[1];
      const name = s.part(two).branch;
      s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
        f: JSON.stringify([{ kind: "branch", name, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
      });
      // The ended task had the branch in each repository. Only app has it on the server.
      await s.m.app.g(["update-ref", `refs/heads/${name}`, s.base]);
      const ended = (
        s.db
          .query(
            `INSERT INTO task (project, repo, key, title, state, target_branch, base_commit, spec_dir, created_at, updated_at)
            VALUES ('PROJ', 'app', 'K-12', 'Two', 'done', 'main', $base, 'specs/K-12/', 1, 1) RETURNING id`,
          )
          .get({ base: s.base }) as { id: number }
      ).id;
      const at = { dataDir: s.dataDir, db: s.db, task: ended, ord: 1, branch: name };
      const main = await openWorktree({ ...at, project: "PROJ", repo: "app", base: s.base });
      await s.resolve(s.base);
      const rows = taskRepos(s.db, taskRow(s.db, s.id) as TaskRow);
      const tools = rows.find((r) => r.role === "added");
      const env = main.env;
      await git(
        [`--git-dir=${cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id })}`, "rev-parse", "--verify", s.tools.base],
        { env },
      ).catch(async () => {
        const cache = cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id });
        await git(["init", "-q", "--bare", "--template=", cache], { env });
        await git([`--git-dir=${cache}`, "fetch", "-q", s.tools.remote, "refs/heads/main"], { env });
      });
      expect(tools).toBeDefined();
      const trees = (await openRepoTrees({ ...at, main, rows })).flatMap((t) => (t.wt?.branch ? [t.wt] : []));
      expect(trees.length).toBe(3);
      for (const w of trees) put(w, "left.txt", "left\n");
      // A commit that only the copy of lib has holds the branch there.
      const lib = trees[1] as Worktree;
      const only = await commitByHand(lib, "By hand");
      const take = takeLocalBranch({ dataDir: s.dataDir, db: s.db, task: s.id }, lib.cache, name, s.m.lib.base);
      expect(await take.catch((e: Error) => e.message)).toBe(
        `The app copy of ${name} has commits that the server does not have. Start a new branch.`,
      );
      expect([await attached(lib), await headOf(lib)]).toEqual([`refs/heads/${name}`, only]);
      await wtGit(lib, ["reset", "-q", "--soft", "HEAD~1"]);
      await s.build();
      expect([s.t().blocked_json, s.part(two).state, s.part(two).branch]).toEqual([null, "self_reviewed", name]);
      for (const w of trees) expect([await attached(w), read(w, "left.txt")]).toEqual(["", "left\n"]);
    },
    SLOW,
  );
});
