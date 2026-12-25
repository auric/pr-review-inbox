// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.16.8 and 6.16.10 (WP-MR2, AC-B41): "Point <parent> at the merged commit" after the submodule PR
// merged. The merge commit comes from the MERGED activity (Gate G17), else from properties.mergeCommit, else the user confirms the newest
// base commit. Temp bare remotes and the fake Bitbucket. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../../src/server/review/git";
import { createSyncEngine } from "../../src/server/sync/engine";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { commitGitlink, leaveOf, pointerTarget } from "../../src/server/tasks/pointer";
import { createPrOpener, strayText } from "../../src/server/tasks/pr";
import { taskDto } from "../../src/server/tasks/tasks";
import { commitStep, gitlinkAt, headOf, type Worktree } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import { closeConfirm, taskView } from "../../src/web/tasks/model";
import { key } from "../support/fake-bitbucket";
import { BRANCH, cleanup, KEY, multiTask, remoteCommit, SLOW, WHO } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/pointer", "tasks/update", "tasks/repos", "sync/engine", "bitbucket/provider"])
  console.log(`pointer.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>>;
const dto = (s: S): TaskDto => taskDto(s.db, s.t());
const rowOf = (t: TaskDto, repo: string) => t.prs.find((r) => r.repo === repo) as TaskDto["prs"][number];

// Both PRs open. checked: the loop ran the checks of the part before that.
async function opened({ checked, ...o }: { other?: "late"; appBase?: string; checked?: boolean } = {}) {
  const s = await multiTask({ forge: true, ...o });
  if (checked) {
    s.db.query("UPDATE task_part SET state = 'implementing'").run();
    s.loop.build(s.db, s.task);
    await s.loop.idle(s.task);
    expect(s.part().state).toBe("self_reviewed");
  }
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
  const t = dto(s);
  const rows = t.prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
  expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
  await op.idle(s.task);
  expect(rowOf(dto(s), "lib").state).toBe("pr_open");
  return { s, op };
}

// Bitbucket merges the lib PR into main with a merge commit. Returns it.
async function mergeLib(s: S, o: { activity?: "merge" | null; property?: "merge" | "bogus"; squash?: true } = {}) {
  const lib = rowOf(dto(s), "lib");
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
  return merge;
}

// Both PRs open, then Bitbucket merges the lib PR, and the row is merged as after the next sync cycle.
async function merged({ other, checked, ...o }: Parameters<typeof mergeLib>[1] & { other?: "late"; checked?: boolean } = {}) {
  const { s, op } = await opened({ other, checked });
  const open = dto(s);
  const lib = rowOf(open, "lib");
  const merge = await mergeLib(s, o);
  s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
  return { s, op, lib, merge, appHead: rowOf(open, "app").head as string };
}

// The real sync engine on the fake Bitbucket. tasks: the tasks that its change notices name.
function syncOf(s: S) {
  s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = {
    status: 200,
    body: { size: 0, limit: 100, start: 0, isLastPage: true, values: [] },
  };
  const tasks: number[] = [];
  const live = {
    ...s.live,
    broadcast: (event: string, data: unknown) => {
      if (event === "changed") tasks.push(...((data as { tasks?: number[] }).tasks ?? []));
    },
  } as typeof s.live;
  return { sync: createSyncEngine({ settings: s.settings, live }), tasks };
}
const primaryOf = (s: S) => taskView(dto(s), { runner: "Claude", forge: "Bitbucket", now: 1 }).primary?.label;
const POINT = "Point PROJ/app at the merged commit";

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
    "fix-setup-checks.md section 4.2: the new untracked files of a check and of Claude do not refuse the pointer, and only those of the check go in the submodule",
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
      for (const p of ["out/app.obj", "lib/out/lib.obj", "src/claude.ts", "lib/claude.c"]) put(p);
      const check = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      endStep(s.db, check, "ok", { madeNew: ["out/app.obj", "lib/out/lib.obj", "src/claude.ts", "lib/claude.c"] });
      const run = insertStep(s.db, { task: s.task, part: s.part().id, kind: "fix", item: "checks", state: "running" });
      endStep(s.db, run, "ok", { written: ["repo/src/claude.ts", "repo/lib/claude.c"] });
      await click();
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(merge);
      const shown = await git([`--git-dir=${wt.admin}`, "show", "--name-status", "--format=", "HEAD"], { env: wt.env });
      expect(shown.trim()).toBe("M\tlib");
      const left = ["out/app.obj", "src/claude.ts", "lib/claude.c", "lib/out/lib.obj"];
      expect(left.map((p) => existsSync(join(wt.repo, p)))).toEqual([true, true, true, false]);
    },
    SLOW,
  );

  // spec.md AC-PRG67. The merge brings also a new file of a colleague into lib.
  async function clicked(o: { fresh?: string } = {}) {
    const { s, op } = await opened();
    if (o.fresh) await remoteCommit(s.m.lib, "main", { [o.fresh]: "int colleague;\n" });
    const lib = rowOf(dto(s), "lib");
    const g = (args: string[]) => git(["--git-dir", s.m.lib.remote, ...args], { env: s.m.lib.env }).then((x) => x.trim());
    const base = await g(["rev-parse", "refs/heads/main"]);
    const tree = (await g(["merge-tree", "--write-tree", base, lib.head as string])).split("\n")[0] as string;
    const merge = await g(["commit-tree", tree, "-p", base, "-p", lib.head as string, "-m", "Merge pull request #101"]);
    await g(["update-ref", "refs/heads/main", merge]);
    const pr = s.m.forges.lib?.prs.get(101);
    if (pr) pr.fromRef.latestCommit = lib.head as string;
    s.m.forges.lib?.merge(101, { activity: merge });
    s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
    const wt = await s.wt();
    const inRepo = (...a: string[]) => git(["-C", wt.repo, ...a], { env: wt.env });
    const click = async () => {
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      return rowOf(dto(s), "lib");
    };
    const put = (p: string, text: string) => writeFileSync(join(wt.repo, ...p.split("/")), text);
    const text = (p: string) => readFileSync(join(wt.repo, ...p.split("/")), "utf8");
    const heads = async () => [await headOf(wt), (await inRepo("-C", "lib", "rev-parse", "HEAD")).trim(), (await appRemoteHead(s)).trim()];
    // The pointer commit holds the gitlink only, and it is on the server.
    const done = async () => {
      expect(s.flow().slice(-2)).toEqual(["commit:pointer:ok", "push:PROJ/app:ok"]);
      expect((await inRepo("show", "--name-status", "--format=", "HEAD")).trim()).toBe("M\tlib");
      const at = await headOf(wt);
      expect(await heads()).toEqual([at, merge, at]);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "merged_commit", error: null });
    };
    return { s, wt, merge, inRepo, click, put, text, heads, done };
  }

  test(
    "AC-PRG67: an untracked file and an unstaged change in the main repository stay as they are, then the update goes on",
    async () => {
      const { s, inRepo, click, put, text, done } = await clicked({ fresh: "colleague.c" });
      put("notes.txt", "mine\n");
      put("src/app.ts", "export const app = 2;\n");
      await click();
      await done();
      expect([text("notes.txt"), text("src/app.ts"), text("lib/colleague.c")]).toEqual([
        "mine\n",
        "export const app = 2;\n",
        "int colleague;\n",
      ]);
      expect((await inRepo("status", "--porcelain")).trimEnd().split("\n")).toEqual([" M src/app.ts", "?? notes.txt"]);
      // The end of the flow: "Update from main" in the same folder. It keeps the work in a patch, as each reset of a part.
      await remoteCommit(s.m.app, "main", { "docs/other.md": "other\n" });
      const u = await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version });
      expect("error" in u ? u.error : u.status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.steps().findLast((x) => x.kind === "update")?.state).toBe("ok");
      const patches = join(dirname((await s.wt()).dir), "patches");
      const kept = existsSync(patches) ? readdirSync(patches).map((f) => readFileSync(join(patches, f), "utf8")) : [];
      expect(kept.some((x) => x.includes("+++ b/notes.txt") && x.includes("+export const app = 2;"))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-PRG67: a staged file of the main repository stops the move before it starts; after the unstage, the same button works",
    async () => {
      const { wt, inRepo, click, put, heads, done } = await clicked();
      for (const n of [1, 2, 3, 4]) put(`s${n}.txt`, "mine\n");
      await inRepo("add", "s1.txt", "s2.txt", "s3.txt", "s4.txt");
      const before = await heads();
      expect((await click()).error).toBe(
        `PROJ/app has staged changes, and the pointer commit would take them: s1.txt, s2.txt, s3.txt and 1 more. Unstage them with git restore --staged in the folder ${wt.repo}, then try again.`,
      );
      expect(await heads()).toEqual(before);
      await inRepo("restore", "--staged", ".");
      await click();
      await done();
      expect([1, 2, 3, 4].map((n) => existsSync(join(wt.repo, `s${n}.txt`)))).toEqual([true, true, true, true]);
    },
    SLOW,
  );

  test(
    "AC-PRG67: an untracked file in the submodule stays; one at a path of the merged commit stops the move, also when git ignores it",
    async () => {
      const { wt, click, put, text, heads, done } = await clicked({ fresh: "colleague.c" });
      put("lib/mine.c", "int mine;\n");
      put("lib/colleague.c", "int my_draft;\n");
      const before = await heads();
      const sentence = `lib has files that no commit holds, and the merged commit would replace them: colleague.c. Move them out of the folder ${join(wt.repo, "lib")}, then try again.`;
      expect((await click()).error).toBe(sentence);
      put("lib/.gitignore", "colleague.c\n");
      expect((await click()).error).toBe(sentence);
      expect(await heads()).toEqual(before);
      expect(text("lib/colleague.c")).toBe("int my_draft;\n");
      for (const f of ["colleague.c", ".gitignore"]) rmSync(join(wt.repo, "lib", f));
      await click();
      await done();
      expect([text("lib/mine.c"), text("lib/colleague.c")]).toEqual(["int mine;\n", "int colleague;\n"]);
    },
    SLOW,
  );

  test(
    "AC-PRG67: a changed tracked file in the submodule stops the move, and the sentence names it",
    async () => {
      const { wt, click, put, text, heads, done } = await clicked();
      const file = "lib.c";
      const old = text(`lib/${file}`);
      put(`lib/${file}`, "int mine;\n");
      const before = await heads();
      expect((await click()).error).toBe(
        `lib has changes that are not committed, and the move would lose them: ${file}. Commit or undo them in the folder ${join(wt.repo, "lib")}, then try again.`,
      );
      expect([await heads(), text(`lib/${file}`)]).toEqual([before, "int mine;\n"]);
      put(`lib/${file}`, old);
      await click();
      await done();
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
    "the pointer move pushes nothing while the parent names a commit of another submodule that is on no server (spec.md AC-PRG46)",
    async () => {
      const { s, op, lib, appHead } = await merged({ other: "late" });
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      const other = rowOf(dto(s), "other");
      // The row of that commit was lost.
      s.db.query("UPDATE task_pr SET head = base_commit WHERE id = $id").run({ id: other.id as number });
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect((await appRemoteHead(s)).trim()).toBe(appHead);
      expect(rowOf(dto(s), "lib")).toMatchObject({
        pointer: "task_branch",
        error: strayText("PROJ/app", "PROJ/other", other.head as string),
      });
    },
    SLOW,
  );

  test(
    "the pointer move sends no commit of the main repository that no check saw; after Run the checks again it works (spec.md AC-PRG57)",
    async () => {
      const { s, op, lib, merge, appHead } = await merged({ checked: true });
      const wt = await s.wt();
      writeFileSync(join(wt.repo, "src", "app.ts"), "export const app = 77;\n");
      const g = (...a: string[]) =>
        git(["-C", wt.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", ...a], { env: wt.env });
      await g("commit", "-q", "-am", "by hand");
      const mine = await headOf(wt);
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
      };
      await click();
      expect(rowOf(dto(s), "lib")).toMatchObject({
        pointer: "task_branch",
        error: "PROJ/app has a commit that the app did not check. Click Run the checks again in More, then try again.",
      });
      expect([await headOf(wt), (await appRemoteHead(s)).trim()]).toEqual([mine, appHead]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      await click();
      expect([rowOf(dto(s), "lib").pointer, await gitlinkAt(wt, "HEAD", "lib")]).toEqual(["merged_commit", merge]);
      expect((await appRemoteHead(s)).trim()).toBe(await headOf(wt));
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
      expect(close()).toContain(`The work on ${BRANCH} in PROJ/app is not on the server.`);
      const flow = s.flow().length;
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      expect(s.flow().slice(flow)).toEqual(["push:PROJ/app:ok"]);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", pushed: lib.head });
      expect(close()).not.toContain("is not on the server");

      // A commit in lib after the merge is in no PR, so Close names it.
      await s.commitMore({ "lib/lib.c": "int lib = 9;\n" });
      s.db.query("UPDATE task_part SET pushed = head").run();
      expect(close()).toContain(`The work on ${BRANCH} in PROJ/lib is not on the server.`);
    },
    SLOW,
  );

  test(
    "a pointer move of an older version kept the old base commit; migration 077 repairs its row, so Close does not name the merge commit",
    async () => {
      const { s, op, lib } = await merged();
      const { base } = s.db.query("SELECT base_commit AS base FROM task_pr WHERE id = $id").get({ id: lib.id }) as { base: string };
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      s.db.query("UPDATE task_pr SET base_commit = $base WHERE id = $id").run({ id: lib.id, base });
      const close = () => closeConfirm(dto(s), { runner: "Claude", forge: "Bitbucket" })?.text;
      const repair = () =>
        s.db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/077_pointer_base.sql"), "utf8"));
      expect(close()).toContain("in PROJ/lib is not on the server");
      repair();
      expect(close()).not.toContain("is not on the server");
      // A commit by hand after the move is in no PR.
      s.db.query("UPDATE task_pr SET head = $head, base_commit = $base WHERE id = $id").run({ id: lib.id, base, head: "e".repeat(40) });
      repair();
      expect(close()).toContain("in PROJ/lib is not on the server");
    },
    SLOW,
  );

  test(
    "after the pointer moved, a pull of the submodule by hand brings only commits of its base branch, so Close and Push do not count them",
    async () => {
      const { s, op, lib } = await merged({ checked: true });
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      const newer = await remoteCommit(s.m.lib, "main", { "new.c": "int fresh;\n" });
      const wt = (await s.tree("lib")).wt as Worktree;
      await git(["-C", wt.repo, "fetch", "-q", s.m.lib.remote, "main"], { env: wt.env });
      await git(["-C", wt.repo, "reset", "-q", "--hard", "FETCH_HEAD"], { env: wt.env });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(rowOf(dto(s), "lib")).toMatchObject({ head: newer, state: "merged", same: true });
      const close = () => closeConfirm(dto(s), { runner: "Claude", forge: "Bitbucket" })?.text;
      expect(close()).toContain(`The work on ${BRANCH} in PROJ/app is not on the server.`);
      const flow = s.flow().length;
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      expect(s.flow().slice(flow)).toEqual(["push:PROJ/app:ok"]);
      expect(close()).not.toContain("is not on the server");
    },
    SLOW,
  );

  test(
    "a commit that the user pushed by hand into the PR before its merge is in the merge; a later one is not",
    async () => {
      const { s } = await opened();
      const { sync } = syncOf(s);
      await sync.syncNow();
      const { pushed } = rowOf(dto(s), "lib");
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      const head = rowOf(dto(s), "lib").head as string;
      const wt = (await s.tree("lib")).wt as Worktree;
      await git(["-C", wt.repo, "push", "-q", s.m.lib.remote, `${head}:refs/heads/${BRANCH}`], { env: wt.env });
      await mergeLib(s);
      await sync.syncNow();
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", head, pushed, same: true });
      s.db.query("UPDATE task_part SET pushed = head").run();
      const close = () => closeConfirm(dto(s), { runner: "Claude", forge: "Bitbucket" })?.text;
      expect(close()).not.toContain("is not on the server");
      await s.commitMore({ "lib/lib.c": "int lib = 4;\n" });
      s.db.query("UPDATE task_part SET pushed = head").run();
      expect(close()).toContain(`The work on ${BRANCH} in PROJ/lib is not on the server.`);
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
      expect(close()).toContain(`The work on ${BRANCH} in PROJ/lib and PROJ/app is not on the server.`);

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
      expect(rowOf(dto(t.s), "lib").error).toStartWith("lib has changes that are not committed, and the move would lose them: lib.c. ");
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

describe("The code PR rows follow their PRs (spec.md section 6.16.8)", () => {
  test(
    "a push of a fix keeps the submodule row at its open PR, so the merge after it offers the pointer move, and the click moves it",
    async () => {
      const { s, op } = await opened();
      const { sync, tasks } = syncOf(s);
      await sync.syncNow();
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      const pushed = rowOf(dto(s), "lib");
      expect(pushed).toMatchObject({ state: "pr_open", pushed: pushed.head, error: null });
      const merge = await mergeLib(s);
      tasks.length = 0;
      await sync.syncNow();
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", pointer: "task_branch" });
      expect(tasks).toEqual([s.task]);
      expect(primaryOf(s)).toBe(POINT);
      expect((await op.pointer(s.db, s.task, pushed.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", pointer: "merged_commit", head: merge });
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(merge);
      expect((await appRemoteHead(s)).trim()).toBe(rowOf(dto(s), "app").head as string);
      expect(primaryOf(s)).not.toBe(POINT);
    },
    SLOW,
  );

  test(
    "a row with an old state follows the stored state of its PR at the start of a cycle, before any answer about the PR",
    async () => {
      const { s } = await opened();
      const { sync, tasks } = syncOf(s);
      await sync.syncNow();
      const row = rowOf(dto(s), "lib");
      // The cycle ends at the dashboard, so only the stored state can move the row.
      s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = { status: 503, body: {} };
      for (const [stored, old, state] of [
        ["OPEN", "pushed", "pr_open"],
        ["DECLINED", "failed", "declined"],
        ["MERGED", "pushed", "merged"],
        // Merged is final.
        ["OPEN", "merged", "merged"],
      ] as const) {
        s.db.query("UPDATE pull_request SET state = $stored WHERE id = $pr").run({ stored, pr: row.pr });
        s.db.query("UPDATE task_pr SET state = $old WHERE id = $id").run({ old, id: row.id });
        tasks.length = 0;
        const from = s.fake.requests.length;
        await sync.syncNow();
        expect(rowOf(dto(s), "lib").state).toBe(state);
        expect(tasks).toEqual(old === "merged" ? [] : [s.task]);
        expect(s.fake.requests.slice(from).filter((r) => r.includes("/repos/"))).toEqual([]);
        expect(primaryOf(s) === POINT).toBe(state === "merged");
      }
    },
    SLOW,
  );

  test(
    "a failed push keeps the open PR of the row and its error, and a decline after it shows",
    async () => {
      const { s, op } = await opened();
      const { sync } = syncOf(s);
      await sync.syncNow();
      const hooks = join(s.m.lib.remote, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-receive"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(hooks, "pre-receive"), 0o755);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(502);
      const error = expect.stringContaining(`The push of ${BRANCH} failed.`);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "pr_open", error });
      const pr = s.m.forges.lib?.prs.get(101);
      if (pr) pr.state = "DECLINED";
      await sync.syncNow();
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "declined", error });
    },
    SLOW,
  );

  test(
    "a commit by hand in a merged submodule neither stops the update nor gets lost in it, and the parent does not point at it",
    async () => {
      const { s } = await opened({ appBase: "develop" });
      const pointer = rowOf(dto(s), "lib").head as string;
      const { sync } = syncOf(s);
      await mergeLib(s);
      await sync.syncNow();
      const lib = (await s.tree("lib")).wt as Worktree;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 9;\n");
      const head = await commitStep(lib, "by hand", WHO, ["lib.c"]);
      await remoteCommit(s.m.app, "develop", { "base.txt": "base\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(s.steps().findLast((x) => x.kind === "update")?.detail.update?.result).toBe("green");
      expect(await headOf(lib)).toBe(head as string);
      // The commit is only on this computer, so nobody else could check out a parent that points at it.
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(pointer);
    },
    SLOW,
  );

  test(
    "a merge by hand in a merged submodule does not move the pointer, and a fast-forward to the merge commit on the server does",
    async () => {
      const { s } = await opened({ appBase: "develop" });
      const { sync } = syncOf(s);
      const pointer = rowOf(dto(s), "lib").head as string;
      const merge = await mergeLib(s);
      await sync.syncNow();
      const lib = (await s.tree("lib")).wt as Worktree;
      const libGit = (...args: string[]) =>
        git(["-C", lib.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", ...args], { env: lib.env });
      const linkOf = async () => gitlinkAt(await s.wt(), "HEAD", "lib");
      const update = async () => {
        expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
        await s.loop.idle(s.task);
      };
      await libGit("fetch", "-q", s.m.lib.remote, "main");
      await libGit("merge", "-q", "--no-ff", "-m", "by hand", merge);
      const mine = await headOf(lib);
      expect(mine).not.toBe(merge);
      await remoteCommit(s.m.app, "develop", { "base.txt": "base\n" });
      await update();
      expect(s.blocked()).toBeNull();
      expect([await headOf(lib), await linkOf()]).toEqual([mine, pointer]);

      await libGit("reset", "-q", "--hard", merge);
      await remoteCommit(s.m.app, "develop", { "base.txt": "newer\n" });
      await update();
      expect(s.blocked()).toBeNull();
      expect([await headOf(lib), await linkOf()]).toEqual([merge, merge]);
    },
    SLOW,
  );

  test(
    "the update leaves a merged submodule out until the pointer move: its branch and its pointer keep their commit",
    async () => {
      const { s, op } = await opened({ appBase: "develop" });
      const { sync } = syncOf(s);
      const merge = await mergeLib(s);
      await sync.syncNow();
      const lib = rowOf(dto(s), "lib");
      await remoteCommit(s.m.app, "develop", { "base.txt": "base\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(dto(s).bases.map((b) => b.branch)).toEqual(["develop"]);
      const step = s.steps().findLast((x) => x.kind === "update");
      expect(step?.detail.update).toMatchObject({ result: "green", repos: [{ base: "develop" }] });
      expect(step?.detail.update?.repos).toHaveLength(1);
      const libHead = async () => headOf((await s.tree("lib")).wt as Worktree);
      expect([rowOf(dto(s), "lib").head, await libHead(), await gitlinkAt(await s.wt(), "HEAD", "lib")]).toEqual([
        lib.head,
        lib.head,
        lib.head,
      ]);
      expect(primaryOf(s)).toBe(POINT);
      expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(merge);
    },
    SLOW,
  );
});

const STOP = "points lib at a commit that the PROJ/lib task branch does not contain. The branch is as it was.";

describe("Update from the base after the submodule PR merged (spec.md section 6.18.3)", () => {
  // The lib PR merged, and develop of app points at a commit of lib main. later: a commit after the merge commit. mode rebase: app was
  // never pushed. clicked: "Point PROJ/app at the merged commit" ran first. fetched: the app copy of lib has the commit already.
  async function moved(o: { mode: "merge" | "rebase"; squash?: true; later?: boolean; clicked?: true; fetched?: true }) {
    const { s, op } = await opened({ appBase: "develop" });
    const { sync } = syncOf(s);
    const own = rowOf(dto(s), "lib").head as string;
    const merge = await mergeLib(s, { squash: o.squash });
    await sync.syncNow();
    const row = rowOf(dto(s), "lib");
    if (o.clicked) {
      expect((await op.pointer(s.db, s.task, row.id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "merged_commit", head: merge, error: null });
    }
    const to = o.later ? await remoteCommit(s.m.lib, "main", { "later.c": "int later;\n" }) : merge;
    if (o.fetched) {
      const at = { id: row.taskRepo, project: "PROJ", repo: "lib", base: "main" };
      expect(await pointerTarget(s.dataDir, s.task, at, await s.m.remote("PROJ", "lib"), null)).toEqual({ commit: to });
    }
    await remoteCommit(s.m.app, "develop", { "base.txt": "base\n", lib: { gitlink: to } });
    if (o.mode === "rebase") s.db.query("UPDATE task_part SET pushed = NULL").run();
    // The check also writes the lib commit of its files.
    const check = join(s.root, "check.ts");
    const seen = join(s.root, "lib-head.txt");
    writeFileSync(
      check,
      readFileSync(check, "utf8").replace(
        "process.exit(ok",
        () =>
          `require("node:fs").writeFileSync(${JSON.stringify(seen)}, require("node:child_process").execFileSync("git", ["-C", "lib", "rev-parse", "HEAD"]));\nprocess.exit(ok`,
      ),
    );
    const lib = (await s.tree("lib")).wt as Worktree;
    const update = async () => {
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      return s.steps().findLast((x) => x.kind === "update")?.detail.update;
    };
    const heads = async () => [await gitlinkAt(await s.wt(), "HEAD", "lib"), await headOf(lib)];
    return { s, op, own, merge, to, lib, update, heads, checked: () => readFileSync(seen, "utf8").trim() };
  }

  for (const o of [
    { mode: "merge" },
    { mode: "merge", fetched: true },
    { mode: "merge", later: true },
    { mode: "merge", later: true, fetched: true },
    { mode: "rebase" },
    { mode: "rebase", later: true, fetched: true },
    { mode: "merge", later: true, clicked: true },
    { mode: "merge", later: true, clicked: true, squash: true },
    { mode: "rebase", later: true, clicked: true },
    { mode: "rebase", later: true, clicked: true, squash: true },
  ] as const)
    test(
      `the parent takes the newer pointer of its base, and the submodule follows before the checks: ${JSON.stringify(o)}`,
      async () => {
        const { s, to, update, heads, checked } = await moved(o);
        const u = await update();
        expect(s.blocked()).toBeNull();
        expect([u?.result, u?.repos.map((r) => r.mode)]).toEqual(["green", [o.mode]]);
        expect([...(await heads()), checked()]).toEqual([to, to, to]);
        const wt = await s.wt();
        expect(await git([`--git-dir=${wt.admin}`, `--work-tree=${wt.repo}`, "status", "--porcelain"], { env: wt.env })).toBe("");
        expect(rowOf(dto(s), "lib")).toMatchObject({ state: "merged", pointer: "merged_commit", error: null });
        expect(primaryOf(s)).not.toBe(POINT);
      },
      SLOW,
    );

  for (const mode of ["merge", "rebase"] as const)
    test(
      `after a squash merge without the pointer move, the update stops, and the click works: ${mode}`,
      async () => {
        const { s, op, own, to, update, heads } = await moved({ mode, squash: true, fetched: true });
        const pre = s.part().head;
        expect((await update())?.result).toBe("aborted");
        expect(s.blocked()?.text).toEndWith(STOP);
        expect([s.part().head, ...(await heads())]).toEqual([pre, own, own]);
        s.db.query("UPDATE task SET blocked_json = NULL").run();
        expect(primaryOf(s)).toBe(POINT);
        const row = rowOf(dto(s), "lib");
        expect((await op.pointer(s.db, s.task, row.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
        expect((await update())?.result).toBe("green");
        expect(await heads()).toEqual([to, to]);
      },
      SLOW,
    );

  test(
    "Undo the update gives the pointer, the submodule, and the button back",
    async () => {
      const { s, own, update, heads } = await moved({ mode: "merge", later: true });
      // The update counts the lines, which the fixture did not.
      const rowNow = () => ({ ...rowOf(dto(s), "lib"), lines: null, files: null });
      const [part, row, repo] = [s.part().head, rowNow(), s.db.query("SELECT * FROM task_repo ORDER BY id").all()];
      expect((await update())?.result).toBe("green");
      expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      expect([s.part().head, ...(await heads())]).toEqual([part, own, own]);
      expect([rowNow(), s.db.query("SELECT * FROM task_repo ORDER BY id").all()]).toEqual([row, repo]);
    },
    SLOW,
  );

  test(
    "a commit by hand in the submodule stops the update; a merge by hand of the base commit stays, and the parent takes the base commit",
    async () => {
      const { s, own, to, lib, update, heads } = await moved({ mode: "merge", fetched: true });
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 9;\n");
      const mine = (await commitStep(lib, "by hand", WHO, ["lib.c"])) as string;
      expect((await update())?.result).toBe("aborted");
      expect(s.blocked()?.text).toEndWith(STOP);
      expect(await heads()).toEqual([own, mine]);
      s.db.query("UPDATE task SET blocked_json = NULL").run();
      await git(["-C", lib.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "merge", "-q", "-m", "by hand", to], {
        env: lib.env,
      });
      const both = await headOf(lib);
      expect((await update())?.result).toBe("green");
      expect(await heads()).toEqual([to, both]);
    },
    SLOW,
  );

  test(
    "the submodule went by hand to the merge commit, and the base points at another line of commits: the update stops",
    async () => {
      const { s, own, merge, lib, update, heads } = await moved({ mode: "merge", fetched: true });
      await git(["-C", lib.repo, "merge", "-q", "--ff-only", merge], { env: lib.env });
      await git(["--git-dir", s.m.lib.remote, "update-ref", "refs/heads/release", own], { env: s.m.lib.env });
      const side = await remoteCommit(s.m.lib, "release", { "side.c": "int side;\n" });
      await remoteCommit(s.m.app, "develop", { lib: { gitlink: side } });
      expect((await update())?.result).toBe("aborted");
      expect(s.blocked()?.text).toEndWith(STOP);
      expect(await heads()).toEqual([own, merge]);
    },
    SLOW,
  );

  test(
    "after a fast-forward merge of the submodule PR, a base that points at it leaves no button",
    async () => {
      const { s } = await opened({ appBase: "develop" });
      const { sync } = syncOf(s);
      const own = rowOf(dto(s), "lib").head as string;
      await git(["--git-dir", s.m.lib.remote, "update-ref", "refs/heads/main", own], { env: s.m.lib.env });
      const pr = s.m.forges.lib?.prs.get(101);
      if (pr) pr.fromRef.latestCommit = own;
      s.m.forges.lib?.merge(101, { activity: own });
      await sync.syncNow();
      expect(primaryOf(s)).toBe(POINT);
      await remoteCommit(s.m.app, "develop", { lib: { gitlink: own } });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(own);
      expect(rowOf(dto(s), "lib").pointer).toBe("merged_commit");
      expect(primaryOf(s)).not.toBe(POINT);
    },
    SLOW,
  );
});

describe("the pointer move after the main PR ended", () => {
  const ends = async (state: string) => {
    const m = await merged();
    const app = rowOf(dto(m.s), "app");
    const end = () => {
      const pr = m.s.m.forges.app?.prs.get(app.remotePr as number);
      if (!pr) throw new Error("no main PR");
      pr.state = state;
    };
    const click = () => m.op.pointer(m.s.db, m.s.task, m.lib.id as number, { version: m.s.t().version });
    const heads = async () => [m.s.part().head, await headOf(await m.s.wt()), await headOf((await m.s.tree("lib")).wt as Worktree)];
    return { ...m, end, click, heads };
  };
  const text = (state: string) => `The PR of PROJ/app is ${state}, so its branch takes no new commit.`;

  for (const state of ["MERGED", "DECLINED"])
    test(
      `409 before any git change, from the server or from the row: ${state}`,
      async () => {
        const { s, end, click, heads } = await ends(state);
        const [before, remote] = [await heads(), await appRemoteHead(s)];
        s.db.query("UPDATE task_part SET state = $state").run({ state: state.toLowerCase() });
        expect(await click()).toMatchObject({ status: 409, error: text(state.toLowerCase()) });
        s.db.query("UPDATE task_part SET state = 'pr_open'").run();
        end();
        expect(await click()).toMatchObject({ status: 409, error: text(state.toLowerCase()) });
        expect([await heads(), await appRemoteHead(s)]).toEqual([before, remote]);
      },
      SLOW,
    );

  test(
    "the main PR merges after the click and the commit: no push, and the row says why",
    async () => {
      const { s, op, end, click } = await ends("MERGED");
      const remote = await appRemoteHead(s);
      const broadcast = s.live.broadcast.bind(s.live);
      s.live.broadcast = (...a: Parameters<typeof broadcast>) => {
        if (s.steps().some((x) => x.kind === "commit" && x.item === "pointer" && x.state === "ok")) end();
        return broadcast(...a);
      };
      expect((await click()).status).toBe(202);
      await op.idle(s.task);
      expect(await appRemoteHead(s)).toBe(remote);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "task_branch", error: text("merged") });
      expect(s.steps().some((x) => x.kind === "commit" && x.item === "pointer" && x.state === "ok")).toBe(true);
    },
    SLOW,
  );
});
