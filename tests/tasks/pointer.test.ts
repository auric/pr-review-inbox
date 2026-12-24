// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.16.8 and 6.16.10 (WP-MR2, AC-B41): "Point <parent> at the merged commit" after the submodule PR
// merged. The merge commit comes from the MERGED activity (Gate G17), else from properties.mergeCommit, else the user confirms the newest
// base commit. Temp bare remotes and the fake Bitbucket. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../../src/server/review/git";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { commitGitlink, leaveOf, pointerTarget } from "../../src/server/tasks/pointer";
import { createPrOpener } from "../../src/server/tasks/pr";
import { taskDto } from "../../src/server/tasks/tasks";
import { gitlinkAt } from "../../src/server/tasks/update";
import { headOf, type Worktree } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import { closeConfirm, taskView } from "../../src/web/tasks/model";
import { BRANCH, cleanup, KEY, multiTask, remoteCommit, SLOW, WHO } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/pointer", "tasks/update", "bitbucket/provider"])
  console.log(`pointer.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>>;
const dto = (s: S): TaskDto => taskDto(s.db, s.t());
const rowOf = (t: TaskDto, repo: string) => t.prs.find((r) => r.repo === repo) as TaskDto["prs"][number];

// Both PRs open, then Bitbucket merges the lib PR into main with a merge commit, and the sync marks the row merged.
async function merged(o: { activity?: "merge" | null; property?: "merge" | "bogus"; other?: "late"; squash?: true } = {}) {
  const s = await multiTask({ forge: true, ...(o.other && { other: o.other }) });
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
  const t = dto(s);
  const rows = t.prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
  expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
  await op.idle(s.task);
  const open = dto(s);
  const lib = rowOf(open, "lib");
  expect(lib.state).toBe("pr_open");
  const g = (args: string[]) => git(["--git-dir", s.m.lib.remote, ...args], { env: s.m.lib.env }).then((x) => x.trim());
  const main = await g(["rev-parse", "refs/heads/main"]);
  const tree = await g(["rev-parse", `${lib.head}^{tree}`]);
  // squash: the merge commit has one parent, so only the source head of the PR names the merged commits.
  const second = o.squash ? [] : ["-p", lib.head as string];
  const merge = await g(["commit-tree", tree, "-p", main, ...second, "-m", "Merge pull request #101"]);
  const pr = s.m.forges.lib?.prs.get(101);
  if (pr) pr.fromRef.latestCommit = lib.head as string;
  await g(["update-ref", "refs/heads/main", merge]);
  const pick = (x: "merge" | "bogus" | null | undefined) => (x === "merge" ? merge : x === "bogus" ? "f".repeat(40) : x);
  s.m.forges.lib?.merge(101, { activity: o.activity === undefined ? merge : pick(o.activity), property: pick(o.property) ?? undefined });
  // The sync engine does this on its next cycle (tests/sync/engine.test.ts covers it).
  s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
  return { s, op, lib, merge, appHead: rowOf(open, "app").head as string };
}

const appRemoteHead = (s: S) => git(["--git-dir", s.m.app.remote, "rev-parse", `refs/heads/${BRANCH}`], { env: s.m.app.env });

describe("Point the parent at the merged commit (spec.md section 6.16.8)", () => {
  test(
    "AC-B41: the MERGED activity names the commit; the click commits the gitlink at it and pushes the parent with its lease",
    async () => {
      // properties.mergeCommit names a commit that is on no branch: the activity must win.
      const { s, op, lib, merge, appHead } = await merged({ property: "bogus" });
      expect(dto(s).prs.find((r) => r.repo === "lib")).toMatchObject({ state: "merged", pointer: "task_branch" });
      // Nothing moves before the click.
      expect((await appRemoteHead(s)).trim()).toBe(appHead);

      const r = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      expect(r.status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      const after = dto(s);
      const app = rowOf(after, "app");
      expect(rowOf(after, "lib")).toMatchObject({ state: "merged", pointer: "merged_commit", head: merge, error: null });
      expect(app.head).not.toBe(appHead);
      expect([app.pushed, (await appRemoteHead(s)).trim()]).toEqual([app.head, app.head]);
      const wt = await s.wt();
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(merge);
      const log = (await git([`--git-dir=${wt.admin}`, "log", "-1", "--format=%s|%P"], { env: wt.env })).trim();
      expect(log).toBe(`${KEY}: point lib at the merged commit|${appHead}`);
      // The submodule worktree follows, so the parent has no change left.
      expect(await git([`--git-dir=${wt.admin}`, `--work-tree=${wt.repo}`, "status", "--porcelain"], { env: wt.env })).toBe("");
      expect(s.db.query("SELECT pinned, base_commit FROM task_repo WHERE id = $id").get({ id: lib.taskRepo })).toEqual({
        pinned: merge,
        base_commit: merge,
      });
      // A second click changes nothing.
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(200);
    },
    SLOW,
  );

  test(
    "with only properties.mergeCommit, the click points the parent at that commit",
    async () => {
      const { s, op, lib, merge } = await merged({ activity: null, property: "merge" });
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(rowOf(dto(s), "lib").pointer).toBe("merged_commit");
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(merge);
    },
    SLOW,
  );

  test(
    "with no merge commit, 409 asks for the newest base commit; the confirm points the parent at the newest lib main",
    async () => {
      const { s, op, lib, merge } = await merged({ activity: null });
      const r = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      expect([r.status, "error" in r && r.error]).toEqual([
        409,
        "Bitbucket did not name the merge commit. Point PROJ/app at the newest main commit of PROJ/lib?",
      ]);
      expect(s.flow().slice(-1)).toEqual(["pr:PROJ/app:ok"]);
      const ok = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version, newest: true });
      expect(ok.status).toBe(202);
      await op.idle(s.task);
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(merge);
      expect(rowOf(dto(s), "lib").pointer).toBe("merged_commit");
    },
    SLOW,
  );

  test(
    "a merge commit that is not on the base branch fails the step with its sentence, and nothing is pushed",
    async () => {
      const { s, op, lib, appHead } = await merged({ activity: null, property: "bogus" });
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-1)).toEqual(["commit:pointer:failed"]);
      expect(rowOf(dto(s), "lib")).toMatchObject({
        pointer: "task_branch",
        error: `The merge commit ${"f".repeat(12)} is not on main of PROJ/lib.`,
      });
      expect((await appRemoteHead(s)).trim()).toBe(appHead);
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: a dirty path of the command-made set does not refuse the pointer, and it stays on disk out of the commit",
    async () => {
      const { s, op, lib, merge } = await merged();
      const wt = await s.wt();
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
      };
      // A change that no check made still refuses the pointer.
      writeFileSync(join(wt.repo, "src", "app.ts"), "export const app = 2;\n");
      await click();
      expect(s.flow().slice(-1)).toEqual(["commit:pointer:failed"]);
      expect(rowOf(dto(s), "lib").error).toBe("PROJ/app has changes that are not committed.");
      writeFileSync(join(wt.repo, "src", "app.ts"), "export const app = 1;\n");
      // A check rewrote README.md, so it is in the command-made set of the part.
      writeFileSync(join(wt.repo, "README.md"), "built 1\n");
      const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      endStep(s.db, step, "ok", { made: ["README.md"] });
      await click();
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(merge);
      const shown = await git([`--git-dir=${wt.admin}`, "show", "--name-status", "--format=", "HEAD"], { env: wt.env });
      expect(shown.trim()).toBe("M\tlib");
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe("built 1\n");
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: the new untracked files of a check do not refuse the pointer; a new file that Claude wrote still does",
    async () => {
      const { s, op, lib, merge } = await merged();
      const wt = await s.wt();
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
      };
      const put = (p: string) => {
        mkdirSync(dirname(join(wt.repo, p)), { recursive: true });
        writeFileSync(join(wt.repo, p), "obj\n");
      };
      for (const p of ["out/app.obj", "lib/out/lib.obj", "src/claude.ts"]) put(p);
      const check = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      endStep(s.db, check, "ok", { madeNew: ["out/app.obj", "lib/out/lib.obj", "src/claude.ts"] });
      const run = insertStep(s.db, { task: s.task, part: s.part().id, kind: "fix", item: "checks", state: "running" });
      endStep(s.db, run, "ok", { written: ["repo/src/claude.ts"] });
      await click();
      expect(s.flow().slice(-1)).toEqual(["commit:pointer:failed"]);
      expect(rowOf(dto(s), "lib").error).toBe("PROJ/app has changes that are not committed.");
      rmSync(join(wt.repo, "src", "claude.ts"));
      await click();
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(merge);
      const shown = await git([`--git-dir=${wt.admin}`, "show", "--name-status", "--format=", "HEAD"], { env: wt.env });
      expect(shown.trim()).toBe("M\tlib");
      expect(existsSync(join(wt.repo, "out", "app.obj"))).toBe(true);
      // The submodule worktree moves to the merge commit with `git clean -ffd`, as it resets the tracked command-made paths there.
      expect(existsSync(join(wt.repo, "lib", "out", "lib.obj"))).toBe(false);
    },
    SLOW,
  );

  test(
    "add-repo.md WAR-4: the push of the parent sends the commits of another submodule first; a failed one stops it",
    async () => {
      const { s, op, lib, appHead } = await merged({ other: "late" });
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
      };
      expect(taskView(dto(s), { runner: "Claude", forge: "Bitbucket", now: 1 }).status).toEndWith(
        "The button pushes PROJ/other and PROJ/app.",
      );
      // A declined PR takes no push, so the parent does not move.
      const other = rowOf(dto(s), "other").id as number;
      s.db.query("UPDATE task_pr SET state = 'declined', remote_pr = 7 WHERE id = $other").run({ other });
      const flow = s.flow();
      const refused = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      expect([refused.status, "error" in refused && refused.error]).toEqual([
        409,
        "PROJ/app waits, because the PR of PROJ/other is declined and its new commits are not on the server. Open that PR again, then try again.",
      ]);
      expect(s.flow()).toEqual(flow);
      s.db.query("UPDATE task_pr SET state = 'changed', remote_pr = NULL WHERE id = $other").run({ other });
      const hooks = join(s.m.remotes.other as string, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-receive"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(hooks, "pre-receive"), 0o755);
      await click();
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/other:failed"]);
      expect((await appRemoteHead(s)).trim()).toBe(appHead);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "task_branch", error: rowOf(dto(s), "other").error });
      rmSync(join(hooks, "pre-receive"));
      await click();
      expect(s.flow().slice(-2)).toEqual(["push:PROJ/other:ok", "push:PROJ/app:ok"]);
      expect(rowOf(dto(s), "lib").pointer).toBe("merged_commit");
      expect(rowOf(dto(s), "other")).toMatchObject({ state: "pushed", remotePr: null });
    },
    SLOW,
  );

  test(
    "after the pointer moved, the merge commit is no work of the task: Close does not name it, and the next push leaves the merged branch alone",
    async () => {
      const { s, op, lib, merge } = await merged();
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      const close = () => closeConfirm(dto(s), { runner: "Claude", forge: "Bitbucket" })?.text;
      expect(rowOf(dto(s), "lib")).toMatchObject({ head: merge, pushed: lib.head });
      expect(close()).not.toContain("is not on the server");
      // Another part moved the stored base commit of lib on. The commit of this part is still on the server.
      const row = { id: lib.taskRepo };
      s.db.query("UPDATE task_repo SET base_commit = 'x' WHERE id = $id").run(row);
      expect(close()).not.toContain("is not on the server");
      s.db.query("UPDATE task_repo SET base_commit = $merge WHERE id = $id").run({ ...row, merge });

      // A new commit of the main repository only. The merged PR of lib takes no push and stays merged.
      await s.commitMore({ "src/feature.ts": "export const feature = 'works well';\n" });
      expect(close()).toContain(`The work on ${BRANCH} is not on the server.`);
      const flow = s.flow().length;
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      expect(s.flow().slice(flow)).toEqual(["push:PROJ/app:ok"]);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", pushed: lib.head });
      expect(close()).not.toContain("is not on the server");

      // A commit in lib after the merge is in no PR, so Close names it.
      await s.commitMore({ "lib/lib.c": "int lib = 9;\n" });
      s.db.query("UPDATE task_part SET pushed = head").run();
      expect(close()).toContain(`The work on ${BRANCH} is not on the server.`);
    },
    SLOW,
  );

  test(
    "a commit in the submodule after its PR merged: the click refuses and names it, and only a confirm of that head leaves it out and keeps it",
    async () => {
      const { s, op, lib, merge, appHead } = await merged();
      const click = (leave?: string) =>
        op.pointer(s.db, s.task, lib.id as number, { version: s.t().version, ...(leave !== undefined && { leave }) });
      const head = async () => headOf((await s.tree("lib")).wt as Worktree);
      const close = () => closeConfirm(dto(s), { runner: "Claude", forge: "Bitbucket" })?.text;
      await s.commitMore({ "lib/lib.c": "int lib = 9;\n" }, "K: the first late change");
      const first = await head();
      const flow = s.flow();
      const r = await click();
      expect(r).toMatchObject({
        status: 409,
        error: "PROJ/lib has 1 commit that is not in its merged PR.",
        leave: { head: first, count: 1, commits: [{ hash: first, subject: "K: the first late change" }] },
      });
      expect([await head(), s.flow()]).toEqual([first, flow]);

      // A commit after the dialog opened: the confirm of the old head refuses with the new list.
      await s.commitMore({ "lib/lib.c": "int lib = 10;\n" }, "K: the second late change");
      const second = await head();
      expect(await click(first)).toMatchObject({ status: 409, leave: { head: second, count: 2 } });
      expect([await head(), s.flow().slice(flow.length)]).toEqual([second, ["commit:T1.1:ok"]]);
      expect(close()).toContain(`The work on ${BRANCH} is not on the server.`);

      expect((await click(second)).status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      expect(await head()).toBe(merge);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "merged_commit", head: merge, error: null });
      expect((await appRemoteHead(s)).trim()).not.toBe(appHead);
      const wt = (await s.tree("lib")).wt as Worktree;
      const ref = `refs/rl/task/${s.task}/backup/pointer-${second.slice(0, 12)}`;
      expect((await git([`--git-dir=${wt.cache}`, "rev-parse", ref], { env: wt.env })).trim()).toBe(second);
      const step = s.db.query("SELECT detail_json FROM task_step WHERE item = 'pointer' ORDER BY id DESC LIMIT 1").get();
      expect(JSON.parse((step as { detail_json: string }).detail_json).notes).toEqual([
        `Pointed lib at ${merge}.`,
        `The task left out 2 commits of lib. The old head ${second} is at ${ref} in the app copy of PROJ/lib.`,
      ]);
      // The user left the commits out, so no push and no Close waits for them.
      expect(close()).not.toContain("is not on the server");
    },
    SLOW,
  );

  test(
    "a squash merge: the commits of the merged PR are no lost work, and a later commit is",
    async () => {
      const { s, op, lib } = await merged({ squash: true });
      await s.commitMore({ "lib/lib.c": "int lib = 9;\n" }, "K: late");
      const refused = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      expect(refused).toMatchObject({ status: 409, leave: { count: 1, commits: [{ subject: "K: late" }] } });
      // The branch took a newer base: the commits of the base are on the server, so only the merge commit is at stake.
      const at = { id: lib.taskRepo, project: "PROJ", repo: "lib", base: "main" };
      const newer = await remoteCommit(s.m.lib, "main", { "new.c": "int fresh;\n" });
      await pointerTarget(s.dataDir, s.task, at, await s.m.remote("PROJ", "lib"), null);
      const wt = (await s.tree("lib")).wt as Worktree;
      const g = (args: string[]) => git([`--git-dir=${wt.cache}`, ...args], { env: { ...wt.env, ...s.m.lib.env } }).then((x) => x.trim());
      const up = await g(["commit-tree", `${newer}^{tree}`, "-p", lib.head as string, "-p", newer, "-m", "K: merge main"]);
      await g(["update-ref", `refs/heads/${BRANCH}`, up]);
      expect(await leaveOf(s.dataDir, s.task, at, BRANCH, lib.head as string)).toEqual({
        head: up,
        count: 1,
        commits: [{ hash: up, subject: "K: merge main" }],
      });
      const t = await merged({ squash: true });
      expect((await t.op.pointer(t.s.db, t.s.task, t.lib.id as number, { version: t.s.t().version })).status).toBe(202);
      await t.op.idle(t.s.task);
      expect(rowOf(dto(t.s), "lib")).toMatchObject({ pointer: "merged_commit", head: t.merge });
    },
    SLOW,
  );

  test(
    "the move refuses a head that changed after the check, and a file of the submodule that is not committed",
    async () => {
      const { s, lib, merge } = await merged();
      const head = async () => headOf((await s.tree("lib")).wt as Worktree);
      const from = await head();
      await s.commitMore({ "lib/lib.c": "int lib = 9;\n" }, "K: late");
      const late = await head();
      const parent = await headOf(await s.wt());
      const at = { id: lib.taskRepo, project: "PROJ", repo: "lib", base: "main" };
      expect(await pointerTarget(s.dataDir, s.task, at, await s.m.remote("PROJ", "lib"), merge)).toEqual({ commit: merge });
      const sub = (await s.tree("lib")).row;
      expect(
        await commitGitlink({
          dataDir: s.dataDir,
          db: s.db,
          t: s.t(),
          part: { id: s.part().id, ord: 1, branch: BRANCH },
          sub,
          from,
          commit: merge,
          who: WHO,
        }),
      ).toEqual({
        error: `${BRANCH} of lib changed after the check. Try again.`,
      });
      expect([await head(), await headOf(await s.wt())]).toEqual([late, parent]);

      const t = await merged();
      const file = join((await t.s.wt()).repo, "lib", "lib.c");
      writeFileSync(file, "int lib = 77;\n");
      expect((await t.op.pointer(t.s.db, t.s.task, t.lib.id as number, { version: t.s.t().version })).status).toBe(202);
      await t.op.idle(t.s.task);
      expect(rowOf(dto(t.s), "lib").error).toBe("lib has changes that are not committed.");
      expect(readFileSync(file, "utf8")).toBe("int lib = 77;\n");
    },
    SLOW,
  );

  test(
    "a PR that is not merged yet gets 409",
    async () => {
      const { s, op, lib } = await merged();
      s.db.query("UPDATE task_pr SET state = 'pr_open' WHERE id = $id").run({ id: lib.id });
      const r = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      expect([r.status, "error" in r && r.error]).toEqual([409, "The PROJ/lib PR is not merged yet."]);
    },
    SLOW,
  );
});
