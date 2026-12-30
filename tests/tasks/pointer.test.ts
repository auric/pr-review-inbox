// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.16.8 and 6.16.10 (WP-MR2, AC-B41): "Point <parent> at the merged commit" after the submodule PR
// merged. The merge commit comes from the MERGED activity (Gate G17), else from properties.mergeCommit, else the user confirms the newest
// base commit. Temp bare remotes and the fake Bitbucket. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { createSyncEngine } from "../../src/server/sync/engine";
import { endsDue, syncParts } from "../../src/server/tasks/gates";
import { endStep, insertStep, recordGo } from "../../src/server/tasks/implement";
import { commitGitlink, leaveOf, pointerTarget } from "../../src/server/tasks/pointer";
import { createPrOpener, STOPPED_FIRST, STOPPED_OPENING, stoppedPush, strayText } from "../../src/server/tasks/pr";
import { OPENING, rowDto, taskDto } from "../../src/server/tasks/tasks";
import { commitStep, gitlinkAt, headOf, type Worktree } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import { pushNeedsYou, staleText } from "../../src/shared/task";
import { closeConfirm, taskView } from "../../src/web/tasks/model";
import { key } from "../support/fake-bitbucket";
import { BRANCH, cleanup, ignoresCase, implement, KEY, multiTask, remoteCommit, SLOW, until, WHO } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/pointer", "tasks/update", "tasks/repos", "sync/engine", "bitbucket/provider"])
  console.log(`pointer.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>>;
const dto = (s: S): TaskDto => taskDto(s.db, s.t());
const rowOf = (t: TaskDto, repo: string) => t.prs.find((r) => r.repo === repo) as TaskDto["prs"][number];

// Both PRs open. checked: the loop ran the checks of the part before that.
async function opened({ checked, ...o }: { other?: boolean | "late"; appBase?: string; checked?: boolean } = {}) {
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

// Bitbucket merges the PR of a submodule as a squash and deletes its source branch. Returns the merge.
async function squashAway(s: S, repo: "lib" | "other") {
  const row = rowOf(dto(s), repo);
  const g = (...args: string[]) => git(["--git-dir", s.m.remotes[repo] as string, ...args], { env: s.m.lib.env }).then((x) => x.trim());
  const merge = await g("commit-tree", `${row.head}^{tree}`, "-p", await g("rev-parse", "refs/heads/main"), "-m", "Squash");
  await g("update-ref", "refs/heads/main", merge);
  await g("update-ref", "-d", `refs/heads/${BRANCH}`);
  const forge = s.m.forges[repo];
  const pr = forge?.prs.get(row.remotePr as number);
  if (pr) pr.fromRef.latestCommit = row.head as string;
  forge?.merge(row.remotePr as number, { activity: merge });
  s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: row.id });
  return merge;
}

// Both PRs open, then Bitbucket merges the lib PR, and the row is merged as after the next sync cycle.
async function merged({ other, checked, ...o }: Parameters<typeof mergeLib>[1] & { other?: boolean | "late"; checked?: boolean } = {}) {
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

// The real routes, so the loop and the PR part share the lock as in the app. The checks of the pointer click wait for the forge until go().
// first: the first read of the forge waits, which is in the pre-flight of an opening.
function gated(s: S, first = false) {
  let asked = 0;
  let go = () => {};
  const gate = new Promise<void>((r) => {
    go = r;
  });
  const provider = async () => {
    const p = await s.settings.provider();
    if (!p) return null;
    if (first) {
      asked++;
      await gate;
    }
    return {
      ...p,
      mergeCommit: async (...a: Parameters<typeof p.mergeCommit>) => {
        asked++;
        await gate;
        return p.mergeCommit(...a);
      },
    };
  };
  const app = createApp({ port: 7317, token: "session", live: s.live, settings: { ...s.settings, provider }, review: s.jobs });
  const origin = "http://127.0.0.1:7317";
  const headers = { host: "127.0.0.1:7317", origin, "x-rl-session": "session", "content-type": "application/json" };
  const post = async (path: string, input = {}) => {
    const body = JSON.stringify({ version: s.t().version, ...input });
    const r = await app.request(`${origin}/api/tasks/${s.task}${path}`, { method: "POST", headers, body });
    return [r.status, ((await r.json()) as { error?: string }).error];
  };
  return { post, asked: () => asked > 0, go };
}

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
    "AC-PRG215: the target has the pointer to the task branch commit, so the part waits for the pointer, and its commit gets a late main PR",
    async () => {
      const s = await multiTask({ forge: true });
      const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
      const click = async (repo: string) => {
        const rows = [{ taskRepo: rowOf(dto(s), repo).taskRepo, reviewers: [] }];
        expect((await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
        await op.idle(s.task);
      };
      const waits = () => rowDto(s.db, s.t(), null).progress.waits.map((w) => w.kind);
      await click("lib");
      // A colleague merged the change of the main repository by hand, as a squash of its branch.
      const wt = await s.wt();
      const { remote, env } = s.m.app;
      const g = async (...args: string[]) => (await git(["--git-dir", remote, ...args], { env })).trim();
      await git([`--git-dir=${wt.admin}`, "push", remote, `${s.part().head}:refs/heads/${BRANCH}`], { env: wt.env });
      s.db.query("UPDATE task_part SET pushed = head").run();
      await g("update-ref", "refs/heads/main", await g("commit-tree", `${BRANCH}^{tree}`, "-p", "main", "-m", "Squash"));
      await click("app");
      expect(rowOf(dto(s), "app")).toMatchObject({ same: true, landed: true, remotePr: null });
      const merge = await mergeLib(s, { squash: true });
      s.db.query("UPDATE task_pr SET state = 'merged'").run();
      const cycle = async () => {
        syncParts(s.db, []);
        if (endsDue(s.db).length) await s.loop.checkBases(s.db, s.task);
        syncParts(s.db, []);
      };
      await cycle();
      expect([s.part().state, s.t().state, waits()]).toEqual(["pr_open", "ready", ["pointer"]]);
      expect(primaryOf(s)).toBe(POINT);
      expect((await op.pointer(s.db, s.task, rowOf(dto(s), "lib").id as number, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(merge);
      await cycle();
      expect([s.part().state, waits()]).toEqual(["pr_open", ["late-pr"]]);
      await click("app");
      expect(rowOf(dto(s), "app").remotePr).not.toBeNull();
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
        error: `The merge commit ${"f".repeat(12)} is not on main of PROJ/lib, for example because somebody rewrote main. Merge that commit into main, then try again.`,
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
  async function clicked(o: { fresh?: string; checked?: true } = {}) {
    const { s, op } = await opened({ checked: o.checked });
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
    return { s, op, wt, merge, inRepo, click, put, text, heads, done };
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
        `PROJ/app has staged changes, and the pointer commit would take them: s1.txt, s2.txt, s3.txt and 1 more. Unstage them with git -C "${wt.repo}" restore --staged . and then try again.`,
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

  const patchesOf = async (s: S) => {
    const dir = join(dirname((await s.wt()).dir), "patches");
    return existsSync(dir) ? readdirSync(dir).map((f) => ({ f, text: readFileSync(join(dir, f), "utf8") })) : [];
  };
  const pointerNotes = (s: S) => s.steps().findLast((x) => x.item === "pointer")?.detail.notes ?? [];

  test(
    "AC-PRG67: the files that changed while a command ran go to a patch before the move, and the step names it",
    async () => {
      const { s, wt, click, put, text, done } = await clicked();
      put("lib/lib.c", "int lib = 3; // mine\n");
      put("lib/report.cfg", "mine\n");
      put("lib/same.cfg", "of the check\n");
      const check = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      endStep(s.db, check, "ok", { made: ["lib/lib.c"], madeNew: ["lib/report.cfg", "lib/same.cfg"] });
      // The mark of the commands (loop.ts markMade) names the content of same.cfg, which the user can have written.
      const at = { "lib/same.cfg": Bun.hash("of the check\n").toString(36) };
      writeFileSync(join(wt.admin, "rl-made"), JSON.stringify({ at, changed: [] }));
      await click();
      await done();
      expect(text("lib/lib.c")).toBe("int lib = 2;\n");
      expect(existsSync(join(wt.repo, "lib/report.cfg"))).toBe(false);
      const [patch, ...more] = await patchesOf(s);
      expect(more).toEqual([]);
      expect([patch?.text.includes("+int lib = 3; // mine"), patch?.text.includes("+mine"), patch?.text.includes("same.cfg")]).toEqual([
        true,
        true,
        true,
      ]);
      expect(pointerNotes(s)[1]).toBe(`The work that was not committed is in the patch ${patch?.f}.`);
    },
    SLOW,
  );

  test(
    "a link in the place of a file that git tracks goes before the move, and its target stays",
    async () => {
      const { s, wt, click, done, text } = await clicked();
      const own = join(s.root, "own");
      mkdirSync(own);
      writeFileSync(join(own, "lib.c"), "mine\n");
      rmSync(join(wt.repo, "lib", "lib.c"));
      symlinkSync(own, join(wt.repo, "lib", "lib.c"), "junction");
      await click();
      await done();
      expect(text("lib/lib.c")).toBe("int lib = 2;\n");
      expect(readFileSync(join(own, "lib.c"), "utf8")).toBe("mine\n");
      expect(pointerNotes(s).join()).toContain("The app removed the link lib.c from the folder");
    },
    SLOW,
  );

  test.skipIf(!ignoresCase)(
    "AC-PRG300: the merged commit has a second name in another case for a tracked file: the click names both, and a rename on the server helps",
    async () => {
      const { s, inRepo, click, text, heads } = await clicked({ fresh: "LIB.c", checked: true });
      const before = await heads();
      const mine = text("lib/lib.c");
      expect((await click()).error).toBe(
        "lib/LIB.c and lib/lib.c differ only in upper and lower case, and this disk can hold only one of them. Rename one of them in a new commit on the server, point lib at that commit, then try again.",
      );
      expect([await heads(), text("lib/lib.c"), await inRepo("-C", "lib", "status", "--porcelain")]).toEqual([before, mine, ""]);

      const newer = await remoteCommit(s.m.lib, "main", { "LIB.c": null, "other.c": "int colleague;\n" });
      const by = ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid"];
      await inRepo("-C", "lib", "fetch", "-q", s.m.lib.remote, "main");
      await inRepo("-C", "lib", ...by, "merge", "-q", "FETCH_HEAD");
      await inRepo(...by, "commit", "-q", "-m", "point lib by hand", "--", "lib");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(await click()).toMatchObject({ pointer: "merged_commit", head: newer, error: null });
    },
    SLOW,
  );

  test(
    "AC-PRG67: a folder of the submodule that becomes a file: each file in it that no commit holds stops the move",
    async () => {
      const { s, op } = await opened();
      await s.commitMore({ "lib/conf/a.txt": "a\n" });
      const t = dto(s);
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: t.version })).status).toBe(202);
      await mergeLib(s);
      const g = async (args: string[], stdin?: string) =>
        (await git(["--git-dir", s.m.lib.remote, ...args], { env: s.m.lib.env, ...(stdin && { stdin }) })).trim();
      const parent = await g(["rev-parse", "refs/heads/main"]);
      const blob = await g(["hash-object", "-w", "--stdin"], "now a file\n");
      await g(["read-tree", parent]);
      await g(["update-index", "--index-info"], `0 ${"0".repeat(40)}\tconf/a.txt\n100644 ${blob}\tconf\n`);
      const merge = await g(["commit-tree", await g(["write-tree"]), "-p", parent, "-m", "conf is a file now"]);
      await g(["update-ref", "refs/heads/main", merge]);
      s.m.forges.lib?.merge(101, { activity: merge });
      const lib = rowOf(dto(s), "lib");
      s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
      const { repo } = await s.wt();
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
        return rowOf(dto(s), "lib");
      };
      writeFileSync(join(repo, "lib", ".gitignore"), "*.log\n");
      for (const f of ["mine.txt", "mine.log"]) writeFileSync(join(repo, "lib", "conf", f), "only copy\n");
      expect((await click()).error).toBe(
        `lib has files that no commit holds, and the merged commit would replace them: conf/mine.log, conf/mine.txt. Move them out of the folder ${join(repo, "lib")}, then try again.`,
      );
      expect(readFileSync(join(repo, "lib", "conf", "mine.txt"), "utf8")).toBe("only copy\n");
      for (const f of ["mine.txt", "mine.log"]) rmSync(join(repo, "lib", "conf", f));
      expect(await click()).toMatchObject({ pointer: "merged_commit", error: null });
      expect(readFileSync(join(repo, "lib", "conf"), "utf8")).toBe("now a file\n");
    },
    SLOW,
  );

  // The user moves lib to a commit on top of the merge and commits the pointer; the checks then take it. local: that commit is on no server.
  async function ahead(o: { local?: true }) {
    const x = await merged({ checked: true });
    const { s, op, lib } = x;
    const newer = await remoteCommit(s.m.lib, "main", { "later.c": "int later;\n" });
    const wt = await s.wt();
    const sub = (await s.tree("lib")).wt as Worktree;
    const g = async (w: Worktree, ...a: string[]) =>
      (await git(["-C", w.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", ...a], { env: w.env })).trim();
    await g(sub, "fetch", "-q", s.m.lib.remote, "main");
    await g(sub, "merge", "-q", "--ff-only", "FETCH_HEAD");
    if (o.local) await g(sub, "commit", "-q", "--allow-empty", "-m", "by hand");
    await g(wt, "commit", "-q", "-m", "point lib by hand", "--", "lib");
    expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
    await s.loop.idle(s.task);
    const before = await headOf(wt);
    const click = async (leave?: string) => {
      const r = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version, ...(leave !== undefined && { leave }) });
      await op.idle(s.task);
      return r;
    };
    return { ...x, wt, sub, g, newer, before, click, at: (await gitlinkAt(wt, "HEAD", "lib")) as string };
  }

  test(
    "AC-PRG70: a pointer that already holds the merged commit stays: no commit, the state of a move, and a sentence",
    async () => {
      const { s, wt, sub, newer, before, click, at } = await ahead({});
      expect(at).toBe(newer);
      expect((await click()).status).toBe(202);
      expect([await headOf(wt), await gitlinkAt(wt, "HEAD", "lib"), await headOf(sub)]).toEqual([before, newer, newer]);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "merged_commit", head: newer, error: null });
      expect((await appRemoteHead(s)).trim()).toBe(before);
      expect(pointerNotes(s)).toEqual([`The app kept the pointer of lib at ${newer}, because it already holds the merged commit.`]);
    },
    SLOW,
  );

  test(
    "AC-PRG70: a newer pointer that only this computer has stops the click, also when the app cannot read the server; the task branch is no safe place",
    async () => {
      const { s, wt, sub, g, newer, before, click, at, appHead } = await ahead({ local: true });
      // No base check read the commit yet. After it, a round starts, or the pointer goes to main (library-rounds.test.ts AC-LG56).
      s.db.query("UPDATE task_pr SET base_commit = $newer WHERE state = 'merged'").run({ newer });
      const same = async () => {
        expect([await headOf(wt), await headOf(sub), (await appRemoteHead(s)).trim()]).toEqual([before, at, appHead]);
        expect(rowOf(dto(s), "lib").pointer).toBe("task_branch");
      };
      await click();
      expect(rowOf(dto(s), "lib").error).toBe(
        `PROJ/app points lib at ${at.slice(0, 12)}, which already holds the merged commit. No branch or tag of PROJ/lib on the server has it. Push that commit to PROJ/lib, then try again.`,
      );
      await same();
      const remote = s.m.remotes.lib as string;
      s.m.remotes.lib = `${remote}-gone`;
      const r = await click();
      expect([r.status, "error" in r ? r.error : rowOf(dto(s), "lib").error]).toEqual([
        expect.any(Number),
        expect.stringMatching(/PROJ\/lib/),
      ]);
      await same();
      s.m.remotes.lib = remote;
      // The forge can delete the branch of a merged PR, so the pointer goes to the newest commit of the base branch that it holds.
      await g(sub, "push", "-q", s.m.lib.remote, `HEAD:refs/heads/${BRANCH}`);
      expect(await click()).toMatchObject({ status: 409, leave: { head: at, count: 1 } });
      expect((await click(at)).status).toBe(202);
      expect([await gitlinkAt(wt, "HEAD", "lib"), rowOf(dto(s), "lib").pointer]).toEqual([newer, "merged_commit"]);
    },
    SLOW,
  );

  test(
    "AC-PRG71: a read-only submodule inside the submodule follows the merged commit, then the update from the base goes on",
    async () => {
      const { s, op } = await opened();
      const deep = await remoteCommit(s.m.deep, "main", { "deep.txt": "deep 2\n" });
      const lost = await remoteCommit(s.m.deep, "main", { "deep.txt": "deep 3\n" });
      await git(["--git-dir", s.m.deep.remote, "update-ref", "refs/heads/main", deep], { env: s.m.deep.env });
      await mergeLib(s);
      const lib = rowOf(dto(s), "lib");
      s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
      const wt = await s.wt();
      const click = async (gitlink: string) => {
        const activity = await remoteCommit(s.m.lib, "main", { deep: { gitlink } });
        s.m.forges.lib?.merge(101, { activity });
        await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
        await op.idle(s.task);
        return rowOf(dto(s), "lib");
      };
      writeFileSync(join(wt.repo, "lib", "deep", "mine.txt"), "draft\n");
      // A commit that no branch of the server has stops the click before the first change.
      const before = [await headOf(wt), await headOf((await s.tree("lib")).wt as Worktree)];
      expect((await click(lost)).error).toStartWith(`The merged commit points lib/deep at ${lost.slice(0, 12)}, which is on no branch`);
      expect([await headOf(wt), await headOf((await s.tree("lib")).wt as Worktree)]).toEqual(before);
      expect(await click(deep)).toMatchObject({ pointer: "merged_commit", error: null });
      const at = await s.tree("lib/deep");
      expect([await headOf(at.wt as Worktree), at.row.pinned]).toEqual([deep, deep]);
      expect(readFileSync(join(wt.repo, "lib", "deep", "mine.txt"), "utf8")).toBe("draft\n");
      await remoteCommit(s.m.app, "main", { "docs/other.md": "other\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.steps().findLast((x) => x.kind === "update")?.state, s.blocked()]).toEqual(["ok", null]);
    },
    SLOW,
  );

  test(
    "AC-PRG92: a cut move of an older version, with the branch before the files: the next click finishes it, and a file of the user still stops it",
    async () => {
      const { s, merge, inRepo, click, put, text, done } = await clicked({ fresh: "colleague.c" });
      const sub = (await s.tree("lib")).wt as Worktree;
      const old = await headOf(sub);
      // The older version kept the old head in the ref, and the branch is at the new one.
      await git([`--git-dir=${sub.cache}`, "fetch", "-q", s.m.lib.remote, "main"], { env: sub.env });
      const id = rowOf(dto(s), "lib").taskRepo;
      await git([`--git-dir=${sub.cache}`, "update-ref", `refs/rl/task/${s.task}/backup/moving-${id}`, old], { env: sub.env });
      await git([`--git-dir=${sub.cache}`, "update-ref", `refs/heads/${BRANCH}`, merge], { env: sub.env });
      put("lib/lib.c", "int mine;\n");
      expect((await click()).error).toStartWith("lib has changes that are not committed, and the move would lose them: lib.c. ");
      put("lib/lib.c", "int lib = 2;\n");
      await click();
      await done();
      expect(text("lib/colleague.c")).toBe("int colleague;\n");
      expect(await inRepo("-C", "lib", "status", "--porcelain")).toBe("");
      expect(await inRepo("-C", "lib", "for-each-ref", "refs/rl/task/*/backup/moving-*")).toBe("");
    },
    SLOW,
  );

  const IDS = { GIT_AUTHOR_NAME: "u", GIT_AUTHOR_EMAIL: "u@example.com", GIT_COMMITTER_NAME: "u", GIT_COMMITTER_EMAIL: "u@example.com" };
  // Runs act right before the first git command that matches, as a program or an app stop between two steps of the move.
  const beforeGit = (match: RegExp, act: () => void) => {
    const { spawn } = Bun;
    const g = Bun as unknown as { spawn: unknown };
    let armed = true;
    g.spawn = (cmd: string[], o: Parameters<typeof spawn>[1]) => {
      if (armed && match.test(cmd.join(" "))) {
        armed = false;
        act();
      }
      return spawn(cmd, o);
    };
    return () => {
      g.spawn = spawn;
      expect(armed).toBe(false);
    };
  };
  const FILES = /(reset -q --hard|read-tree -m -u)( --no-sparse-checkout)? [0-9a-f]{40}/;

  test(
    "AC-PRG90: a git repository that a check made in the submodule moves to the patches folder with its commits and files",
    async () => {
      const { s, wt, click, done } = await clicked();
      const nested = join(wt.repo, "lib", "tool");
      const g = (...a: string[]) => git(["-C", nested, ...a], { env: { ...wt.env, ...IDS } });
      mkdirSync(nested);
      await git(["init", "-q", nested], { env: wt.env });
      writeFileSync(join(nested, "a.txt"), "one\n");
      await g("add", "-A");
      await g("commit", "-q", "-m", "mine");
      const commit = (await g("rev-parse", "HEAD")).trim();
      writeFileSync(join(nested, "a.txt"), "two\n");
      writeFileSync(join(nested, "new.txt"), "new\n");
      const check = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      endStep(s.db, check, "ok", { made: [], madeNew: ["lib/tool/"] });
      writeFileSync(join(wt.admin, "rl-made"), JSON.stringify({ at: { "lib/tool/": "other" }, changed: [] }));
      await click();
      await done();
      const patches = join(dirname(wt.dir), "patches");
      const folder = readdirSync(patches).find((f) => f.endsWith(".files")) as string;
      const kept = join(patches, folder, "tool");
      expect([readFileSync(join(kept, "a.txt"), "utf8"), readFileSync(join(kept, "new.txt"), "utf8")]).toEqual(["two\n", "new\n"]);
      expect((await git(["-C", kept, "rev-parse", "HEAD"], { env: wt.env })).trim()).toBe(commit);
      expect(pointerNotes(s)).toContain(
        `The app moved tool/ to ${folder} in the patches folder, because it is a git repository of its own.`,
      );
    },
    SLOW,
  );

  for (const by of ["add", "commit"])
    test(
      `AC-PRG91: a git ${by} in the main repository during the move does not get into the pointer commit or its push`,
      async () => {
        const { s, wt, inRepo, click, put } = await clicked();
        const run = (...a: string[]) => {
          const r = Bun.spawnSync(["git", "-C", wt.repo, ...a], { env: { ...wt.env, ...IDS } });
          expect([r.exitCode, r.stderr.toString()]).toEqual([0, ""]);
        };
        const sent = await appRemoteHead(s);
        const end = beforeGit(FILES, () => {
          put("src/app.ts", "export const app = 9;\n");
          put("mine.txt", "mine\n");
          run("add", "--", "src/app.ts", "mine.txt");
          if (by === "commit") run("commit", "-q", "-m", "by hand");
        });
        const row = await click();
        end();
        const branch = `refs/heads/${BRANCH}`;
        const g = (args: string[]) => git(["--git-dir", s.m.app.remote, ...args], { env: s.m.app.env });
        if (by === "commit") {
          expect(row.error).toBe(
            `The app could not move the pointer of lib: ${BRANCH} changed while the app moved the pointer of lib. Click "Run the checks again" in More, then try again.`,
          );
          expect(await appRemoteHead(s)).toBe(sent);
          expect((await inRepo("log", "-1", "--format=%s")).trim()).toBe("by hand");
          return;
        }
        expect(row).toMatchObject({ pointer: "merged_commit", error: null });
        expect((await g(["diff", "--name-only", `${branch}~1`, branch])).trim()).toBe("lib");
        expect((await inRepo("status", "--porcelain")).trimEnd().split("\n")).toEqual(["A  mine.txt", "M  src/app.ts"]);
      },
      SLOW,
    );

  for (const [when, match] of [
    ["before its files", FILES],
    ["in the middle of its files", FILES],
    ["between its files and its branch", /update-ref refs\/heads\//],
  ] as const)
    test(
      `AC-PRG92: after an app stop in the move of the submodule, ${when}, a message to Claude commits no part of the merged work`,
      async () => {
        const { s, merge, inRepo, click, put, done } = await clicked({ fresh: "colleague.c" });
        const own = rowOf(dto(s), "lib").head as string;
        const { spawn } = Bun;
        const dead = () => {
          if (when.includes("middle")) put("lib/colleague.c", "int colleague;\n");
          (Bun as unknown as { spawn: unknown }).spawn = () => {
            throw new Error("The app stopped.");
          };
          throw new Error("The app stopped.");
        };
        beforeGit(match, dead);
        await click().catch(() => {});
        (Bun as unknown as { spawn: unknown }).spawn = spawn;
        s.scenario({
          "implement:instruct": [{ writes: [{ path: "repo/src/app.ts", text: "export const app = 2;\n" }], implement: implement() }],
        });
        expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Change the app." }).status).toBe(202);
        await s.loop.idle(s.task);
        // No commit of the app in lib, and its files are those of its head.
        const head = (await inRepo("-C", "lib", "rev-parse", "HEAD")).trim();
        expect([own, merge]).toContain(head);
        expect(await inRepo("-C", "lib", "status", "--porcelain")).toBe("");
        expect(s.blocked()).toBeNull();
        await click();
        await done();
      },
      SLOW,
    );

  test(
    "AC-PRG93: a file that somebody saves in the submodule right before the move stays, and the click names it",
    async () => {
      const { s, wt, merge, inRepo, click, put, text, heads } = await clicked({ fresh: "colleague.c" });
      const before = await heads();
      let end = beforeGit(FILES, () => put("lib/colleague.c", "mine\n"));
      const refused = (file: string) =>
        `The app could not move the pointer of lib: lib has files that no commit holds, and the move would replace them: ${file}. Move them out of the folder ${join(wt.repo, "lib")}, then try again.`;
      const row = await click();
      end();
      expect(row.error).toBe(refused("colleague.c"));
      expect([await heads(), text("lib/colleague.c")]).toEqual([before, "mine\n"]);
      rmSync(join(wt.repo, "lib", "colleague.c"));
      // The merged commit changes lib.c too.
      const next = await remoteCommit(s.m.lib, "main", { "lib.c": "int lib = 7;\n" });
      s.m.forges.lib?.merge(101, { activity: next });
      end = beforeGit(FILES, () => put("lib/lib.c", "int mine;\n"));
      expect((await click()).error).toBe(refused("lib.c"));
      end();
      expect([await heads(), text("lib/lib.c")]).toEqual([before, "int mine;\n"]);
      expect(await inRepo("-C", "lib", "status", "--porcelain")).toBe(" M lib.c\n");
      // A file that the merged commit holds loses nothing.
      put("lib/lib.c", "int lib = 7;\n");
      put("lib/colleague.c", "int colleague;\n");
      await click();
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(next);
      expect(next).not.toBe(merge);
      expect(await inRepo("status", "--porcelain")).toBe("");
    },
    SLOW,
  );

  test(
    "AC-PRG94: a submodule in the submodule that the merged commit makes a folder: the files take its place, and a file of the user stops the click",
    async () => {
      const { s, op } = await opened();
      await mergeLib(s);
      const g = (args: string[], stdin?: string) =>
        git(["--git-dir", s.m.lib.remote, ...args], { env: s.m.lib.env, stdin }).then((x) => x.trim());
      const parent = await g(["rev-parse", "refs/heads/main"]);
      await g(["read-tree", parent]);
      const blob = await g(["hash-object", "-w", "--stdin"], "int deep;\n");
      await g(["update-index", "--index-info"], `0 ${"0".repeat(40)}\tdeep\n100644 ${blob}\tdeep/deep.c\n`);
      const activity = await g(["commit-tree", await g(["write-tree"]), "-p", parent, "-m", "deep is a folder"]);
      await g(["update-ref", "refs/heads/main", activity]);
      s.m.forges.lib?.merge(101, { activity });
      const lib = rowOf(dto(s), "lib");
      s.db.query("UPDATE task_pr SET state = 'merged' WHERE id = $id").run({ id: lib.id });
      const wt = await s.wt();
      const click = async () => {
        expect((await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version })).status).toBe(202);
        await op.idle(s.task);
        return rowOf(dto(s), "lib");
      };
      const deep = join(wt.repo, "lib", "deep");
      writeFileSync(join(deep, "mine.txt"), "draft\n");
      expect((await click()).error).toStartWith(
        "lib/deep has files that no commit holds, and the merged commit would replace them: mine.txt. ",
      );
      // One more appears right before the move.
      rmSync(join(deep, "mine.txt"));
      const end = beforeGit(/read-tree -m -u|reset -q --hard/, () => writeFileSync(join(deep, "deep.c"), "draft\n"));
      const late = await click();
      end();
      expect(late.error).toContain("lib has files that no commit holds, and the move would replace them: deep/deep.c. ");
      expect(readFileSync(join(deep, "deep.c"), "utf8")).toBe("draft\n");
      rmSync(join(deep, "deep.c"));
      expect(await click()).toMatchObject({ pointer: "merged_commit", error: null });
      expect([readdirSync(deep), await git(["-C", join(wt.repo, "lib"), "status", "--porcelain"], { env: wt.env })]).toEqual([
        ["deep.c"],
        "",
      ]);
      s.scenario({
        "implement:instruct": [{ writes: [{ path: "repo/src/app.ts", text: "export const app = 2;\n" }], implement: implement() }],
      });
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Change the app." }).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.steps().at(-1)?.state, s.blocked()]).toEqual(["ok", null]);
    },
    SLOW,
  );

  test(
    "AC-PRG95: a lock file that a stopped git left: the sentence names the file to delete, and the click works after that",
    async () => {
      const { wt, click, heads, done } = await clicked();
      const sub = (await git(["-C", join(wt.repo, "lib"), "rev-parse", "--absolute-git-dir"], { env: wt.env })).trim();
      const before = await heads();
      writeFileSync(join(sub, "index.lock"), "");
      const { error } = await click();
      const file = / left the lock file (.+index\.lock)\. When no git command runs in lib, delete that file, then try again\.$/.exec(
        error ?? "",
      )?.[1];
      expect([error, existsSync(file ?? "")]).toEqual([error, true]);
      expect(await heads()).toEqual(before);
      rmSync(file as string);
      await click();
      await done();
    },
    SLOW,
  );

  test(
    "AC-PRG96: a commit of somebody on the merged submodule branch does not stop the click; one on the main branch does, and the text names it",
    async () => {
      const { s, op, click, done } = await clicked();
      await remoteCommit(s.m.lib, BRANCH, { "late.c": "int late;\n" });
      const sent = (await appRemoteHead(s)).trim();
      await remoteCommit(s.m.app, BRANCH, { "late.c": "int late;\n" });
      const r = await op.pointer(s.db, s.task, rowOf(dto(s), "lib").id as number, { version: s.t().version });
      const error = `Someone else pushed to ${BRANCH} of PROJ/app. The status of the task says what to do.`;
      expect(r).toMatchObject({ status: 409, error });
      expect(pushNeedsYou(error, BRANCH)).toBe(true);
      await git(["--git-dir", s.m.app.remote, "update-ref", `refs/heads/${BRANCH}`, sent], { env: s.m.app.env });
      await click();
      await done();
    },
    SLOW,
  );

  test(
    "AC-PRG231: a stopped Get their commits after the submodule PR merged names a way that the server takes, not the refused Point",
    async () => {
      const { s, op, lib } = await merged();
      const g = (r: typeof s.m.lib, ...a: string[]) => git(["--git-dir", r.remote, ...a], { env: r.env }).then((x) => x.trim());
      await g(s.m.lib, "update-ref", "refs/heads/side", s.m.lib.base);
      const side = await remoteCommit(s.m.lib, "side", { "side.c": "int side;\n" });
      await remoteCommit(s.m.app, BRANCH, { lib: { gitlink: side } }, "Point lib at side");
      const get = async () => {
        expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, "branch")).status).toBe(202);
        await s.loop.idle(s.task);
        return s.blocked()?.text ?? null;
      };
      const text = await get();
      const reason = s.t().blocked_json;
      s.db.query("UPDATE task SET blocked_json = NULL").run();
      const point = await op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      // The retry below runs while the reason still shows.
      s.db.query("UPDATE task SET blocked_json = $reason").run({ reason });
      expect(point).toMatchObject({ status: 409, error: staleText(BRANCH, "PROJ/app") });
      expect(text).toContain("points lib at a commit that the PROJ/lib task branch does not contain.");
      expect(text).not.toContain(POINT);
      const head = lib.head as string;
      expect(text).toContain(
        `In PROJ/lib, merge that commit with commit ${head.slice(0, 12)}, and point lib in ${BRANCH} of PROJ/app at the merge.`,
      );
      // The way of the sentence.
      const tree = (await g(s.m.lib, "merge-tree", "--write-tree", side, head)).split("\n")[0] as string;
      const join = await g(s.m.lib, "commit-tree", tree, "-p", side, "-p", head, "-m", "Join");
      await g(s.m.lib, "update-ref", "refs/heads/side", join);
      await remoteCommit(s.m.app, BRANCH, { lib: { gitlink: join } }, "Point lib at the join");
      expect(await get()).toBeNull();
      expect((await git(["-C", (await s.wt()).repo, "rev-parse", "HEAD:lib"], { env: (await s.wt()).env })).trim()).toBe(join);
    },
    SLOW,
  );

  test(
    "AC-PRG232: a commit of somebody on the branch of another open submodule stops the click, so the page offers Get their commits first",
    async () => {
      const { s, op, lib, merge } = await merged({ other: true });
      const o = s.other as NonNullable<typeof s.other>;
      const theirs = await remoteCommit(o, BRANCH, { "late.c": "int late;\n" });
      await s.loop.checkBases(s.db, s.task);
      expect(dto(s).bases.map((b) => b.theirs?.count ?? 0)).toContain(1);
      const click = () => op.pointer(s.db, s.task, lib.id as number, { version: s.t().version });
      const steps = s.flow();
      expect(await click()).toMatchObject({ status: 409, error: staleText(BRANCH, "PROJ/other") });
      expect(s.flow()).toEqual(steps);
      expect(primaryOf(s)).toBe("Get their commits");
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, "branch")).status).toBe(202);
      await s.loop.idle(s.task);
      expect(primaryOf(s)).toBe(POINT);
      expect((await click()).status).toBe(202);
      await op.idle(s.task);
      expect(rowOf(dto(s), "lib")).toMatchObject({ pointer: "merged_commit", error: null, head: merge });
      expect((await appRemoteHead(s)).trim()).toBe(rowOf(dto(s), "app").head as string);
      expect((await git(["--git-dir", o.remote, "rev-parse", `refs/heads/${BRANCH}`], { env: o.env })).trim()).toBe(theirs);
    },
    SLOW,
  );

  test(
    "one lock for the task: while the checks of the click wait for the forge, a second click and an update get 409",
    async () => {
      const { s, lib } = await merged();
      await remoteCommit(s.m.app, "main", { "docs/other.md": "other\n" });
      const { post, asked, go } = gated(s);
      const click = () => post(`/prs/${lib.id}/pointer`);
      const one = click();
      await until(asked);
      const update = `/parts/${s.part().id}/update`;
      expect([await click(), await post(update)]).toEqual([
        [409, OPENING],
        [409, OPENING],
      ]);
      go();
      expect((await one)[0]).toBe(202);
      // The work after the 202 holds the lock too.
      expect(await post(update)).toEqual([409, OPENING]);
      await until(() => rowOf(dto(s), "lib").pointer === "merged_commit");
      expect(s.flow().filter((x) => x.startsWith("commit:pointer"))).toEqual(["commit:pointer:ok"]);
      expect(s.steps().some((x) => x.kind === "update")).toBe(false);
    },
    SLOW,
  );

  test(
    "AC-PRG72: while the click works, no click starts Claude or git work in the task folder; the line limit and Stop still work",
    async () => {
      const { s, lib } = await merged();
      const { post, asked, go } = gated(s);
      const one = post(`/prs/${lib.id}/pointer`);
      await until(asked);
      const rows = s.steps().length;
      const part = `/parts/${s.part().id}`;
      const refused = [409, OPENING];
      expect(await post("/instructions", { text: "Rename the flag." })).toEqual(refused);
      expect(await post(`${part}/update/undo`)).toEqual(refused);
      expect(await post("/resume", { option: "checks", part: s.part().id })).toEqual(refused);
      expect(await post("/limit", { lineBudget: 500 })).toEqual([200, undefined]);
      expect(await post("/stop")).toEqual([200, undefined]);
      expect(await post("/resume")).toEqual(refused);
      expect([s.steps().length, s.t().state, s.runCalls().length]).toEqual([rows, "stopped", 0]);
      go();
      // The Stop during the checks ends the move before it starts.
      expect((await one)[0]).toBe(409);
      expect((await post("/resume"))[0]).toBe(200);
    },
    SLOW,
  );

  const writes = (s: S) => s.fake.requests.filter((r) => !r.startsWith("GET "));
  const rowsIn = (s: S) => dto(s).prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
  const all = (s: S) => dto(s).prs.map((r) => r.state);
  // Stops the task at the first change notice for which at holds.
  const stopAt = (s: S, at: () => boolean) => {
    const got: number[] = [];
    let done = false;
    s.live.onTasks(() => {
      if (done || !at()) return;
      // The Stop sends a change notice too.
      done = true;
      got.push(s.loop.stop(s.db, s.task, { version: s.t().version }).status);
    });
    return got;
  };
  const pushed = (s: S, repo: string) => () => s.steps().some((x) => x.kind === "push" && x.item === `PROJ/${repo}` && x.state === "ok");
  // The lock ends after the last step, and the driver of a Continue ends after its answer, so a click can be early.
  const free = async (f: () => Promise<unknown[]>) => {
    let r = await f();
    for (let i = 0; i < 400 && (r[1] === OPENING || `${r[1]}`.startsWith("Claude is still working")); i++) {
      await Bun.sleep(25);
      r = await f();
    }
    return r;
  };

  test(
    "AC-PRG36, AC-PRG72: a Stop in the pre-flight of a clicked opening sends nothing; Continue and Close wait for its end",
    async () => {
      const s = await multiTask({ forge: true });
      const { post, asked, go } = gated(s, true);
      const before = [writes(s).length, s.steps().length];
      const click = () => post(`/parts/${s.part().id}/prs`, { rows: rowsIn(s) });
      const one = click();
      await until(asked);
      expect(await post("/close", { as: "finished" })).toEqual([409, OPENING]);
      expect(await post("/stop")).toEqual([200, undefined]);
      expect([await post("/resume"), await post("/close", { as: "finished" })]).toEqual([
        [409, OPENING],
        [409, OPENING],
      ]);
      go();
      expect(await one).toEqual([409, STOPPED_FIRST]);
      expect([writes(s).length, s.steps().length]).toEqual(before);
      expect((await git(["--git-dir", s.m.app.remote, "branch", "--list", BRANCH], { env: s.m.app.env })).trim()).toBe("");
      expect(await post("/close", { as: "finished" })).toEqual([200, undefined]);
      expect(await post("/reopen")).toEqual([200, undefined]);
      expect(await post("/resume")).toEqual([200, undefined]);
      expect(await free(click)).toEqual([202, undefined]);
      await until(() => all(s).every((x) => x === "pr_open"));
      expect(await free(() => post("/close", { as: "finished" }))).toEqual([200, undefined]);
      expect(s.t().state).toBe("done");
    },
    SLOW,
  );

  test(
    "AC-PRG36: a Stop between two pushes of a click sends no push and no PR more; the row says so, and the click works after Continue",
    async () => {
      const s = await multiTask({ forge: true });
      const { post } = gated(s);
      const got = stopAt(s, pushed(s, "lib"));
      const click = () => post(`/parts/${s.part().id}/prs`, { rows: rowsIn(s) });
      expect((await click())[0]).toBe(202);
      await until(() => got.length > 0);
      expect(await free(() => post("/resume"))).toEqual([200, undefined]);
      expect([got, writes(s), pushed(s, "app")(), all(s).includes("pr_open")]).toEqual([[200], [], false, false]);
      expect(JSON.stringify(dto(s).prs)).toContain(STOPPED_OPENING);
      expect((await free(click))[0]).toBe(202);
      await until(() => all(s).every((x) => x === "pr_open"));
    },
    SLOW,
  );

  test(
    "AC-PRG36: a Stop ends Push before it sends, and Open the PR between its push and its create",
    async () => {
      const s = await multiTask({ forge: true });
      const { post } = gated(s);
      const part = `/parts/${s.part().id}`;
      const lib = rowsIn(s).filter((r) => r.taskRepo === rowOf(dto(s), "lib").taskRepo);
      expect((await post(`${part}/prs`, { rows: lib }))[0]).toBe(202);
      await until(() => rowOf(dto(s), "lib").state === "pr_open");
      const n = writes(s).length;
      const got = stopAt(s, () => s.steps().some((x) => x.kind === "push" && x.item === BRANCH && x.state === "ok"));
      const open = await free(() => post(`${part}/pr`, { reviewers: [] }));
      expect([got, open]).toEqual([[200], [409, `You stopped the task. ${BRANCH} is on the server, but the app did not open its PR.`]]);
      expect(writes(s).length).toBe(n);
      expect(await free(() => post("/resume"))).toEqual([200, undefined]);
      expect((await free(() => post(`${part}/pr`, { reviewers: [] })))[0]).toBe(200);
      // Push: the Stop comes while its pre-flight reads the server.
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      const w = gated(s, true);
      const one = w.post(`${part}/push`);
      await until(w.asked);
      expect(await w.post("/stop")).toEqual([200, undefined]);
      w.go();
      expect(await one).toEqual([409, stoppedPush("PROJ/app")]);
      expect(s.part().pushed).not.toBe(s.part().head);
    },
    SLOW,
  );

  test(
    "AC-PRG36: a Stop before the push of Point sends nothing, and Point works after Continue",
    async () => {
      const { s, lib, appHead } = await merged();
      const { post, go } = gated(s);
      go();
      const click = () => post(`/prs/${lib.id}/pointer`);
      const n = s.steps().length;
      const got = stopAt(s, () =>
        s
          .steps()
          .slice(n)
          .some((x) => x.kind === "push" && x.item === "PROJ/app" && x.state === "running"),
      );
      expect(await click()).toEqual([202, undefined]);
      await until(() => got.length > 0);
      expect(await free(() => post("/resume"))).toEqual([200, undefined]);
      expect([got, s.part().pushed]).toEqual([[200], appHead]);
      expect(JSON.stringify(dto(s).prs)).toContain(stoppedPush("PROJ/app"));
      expect((await free(click))[0]).toBe(202);
      await until(() => s.part().pushed === s.part().head);
      expect(s.part().pushed).not.toBe(appHead);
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
        "PROJ/app waits, because the PR of PROJ/other is declined and its new commits are not on the server. Open that PR again, or tell Claude to take the change of PROJ/other back. Then try again.",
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

  for (const alone of [false, true])
    test(
      `two submodules squash merged, and the server deleted both branches: ${alone ? "a change of app alone goes out, then " : ""}one click for each (spec.md AC-PRG46)`,
      async () => {
        const { s, op } = await opened({ other: true });
        const old = rowOf(dto(s), "lib").head as string;
        const [lib, other] = [await squashAway(s, "lib"), await squashAway(s, "other")];
        const pins = async () => {
          const g = (path: string) => git(["--git-dir", s.m.app.remote, "rev-parse", `${BRANCH}:${path}`], { env: s.m.app.env });
          return [(await g("lib")).trim(), (await g("other")).trim()];
        };
        const [, was = ""] = await pins();
        if (alone) {
          await s.commitMore({ "src/app.ts": "export const app = 5;\n" });
          expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
          expect([(await appRemoteHead(s)).trim(), await pins()]).toEqual([s.part().head as string, [old, was]]);
        }
        for (const [repo, now] of [
          ["lib", [lib, was]],
          ["other", [lib, other]],
        ] as const) {
          const { id } = rowOf(dto(s), repo);
          expect((await op.pointer(s.db, s.task, id as number, { version: s.t().version })).status).toBe(202);
          await op.idle(s.task);
          expect(await pins()).toEqual([...now]);
          expect(dto(s).prs.map((r) => r.error)).toEqual([null, null, null]);
        }
        expect(s.steps().filter((x) => x.state === "failed")).toEqual([]);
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
        error: strayText("PROJ/app", "PROJ/other", other.head as string, recordGo(s.db, s.task)),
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
        error: 'PROJ/app has a commit that the app did not check. Click "Run the checks again" in More, then try again.',
      });
      // "Run the checks again" is not in More without a check command.
      const had = s.db.query("SELECT commands_json FROM task WHERE id = $id").get({ id: s.task }) as { commands_json: string };
      const setup = [{ id: "s1", name: "Setup", kind: "setup", argv: ["git", "--version"], timeoutSec: 60 }];
      for (const [commands, go] of [
        [setup, 'Click "Run setup again" in More, then try again.'],
        [[], 'Add a check command with "Commands of this task" in More, then click "Run the checks again" in More, then try again.'],
      ] as const) {
        s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify(commands) });
        await click();
        expect(rowOf(dto(s), "lib").error).toBe(`PROJ/app has a commit that the app did not check. ${go}`);
      }
      s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: had.commands_json });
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
      const close = () => closeConfirm(dto(s), "finished", { runner: "Claude", forge: "Bitbucket", live: false })?.text;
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
      const close = () => closeConfirm(dto(s), "finished", { runner: "Claude", forge: "Bitbucket", live: false })?.text;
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
      const close = () => closeConfirm(dto(s), "finished", { runner: "Claude", forge: "Bitbucket", live: false })?.text;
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
      const close = () => closeConfirm(dto(s), "finished", { runner: "Claude", forge: "Bitbucket", live: false })?.text;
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
      const close = () => closeConfirm(dto(s), "finished", { runner: "Claude", forge: "Bitbucket", live: false })?.text;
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
      // The branch took a newer base: the commits of the base are on the server, and the merge has no edit of its own.
      const at = { id: lib.taskRepo, project: "PROJ", repo: "lib", base: "main" };
      const newer = await remoteCommit(s.m.lib, "main", { "new.c": "int fresh;\n" });
      await pointerTarget(s.dataDir, s.task, at, await s.m.remote("PROJ", "lib"), null);
      expect(await pointerTarget(s.dataDir, s.task, { ...at, base: "gone" }, await s.m.remote("PROJ", "lib"), null)).toEqual({
        error: "gone no longer exists in PROJ/lib. Create gone on the server again, then try again.",
      });
      const wt = (await s.tree("lib")).wt as Worktree;
      const g = (args: string[]) => git([`--git-dir=${wt.cache}`, ...args], { env: { ...wt.env, ...s.m.lib.env } }).then((x) => x.trim());
      const up = await g(["commit-tree", `${newer}^{tree}`, "-p", lib.head as string, "-p", newer, "-m", "K: merge main"]);
      await g(["update-ref", `refs/heads/${BRANCH}`, up]);
      expect(await leaveOf(s.dataDir, s.task, at, BRANCH, lib.head as string)).toEqual({
        head: up,
        count: 0,
        commits: [],
        merges: 1,
      });
      const leave = async (head: string) => {
        await g(["update-ref", `refs/heads/${BRANCH}`, head]);
        const { count, commits, merges } = await leaveOf(s.dataDir, s.task, at, BRANCH, lib.head as string);
        return [count, commits.map((c) => c.subject), merges];
      };
      const commit = (tree: string, parents: string[], subject: string) =>
        g(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", subject]);
      const file = async (from: string, name: string, text: string) => {
        const blob = (await git([`--git-dir=${wt.cache}`, "hash-object", "-w", "--stdin"], { env: wt.env, stdin: text })).trim();
        const old = (await g(["ls-tree", from])).split("\n").filter((l) => !l.endsWith(`\t${name}`));
        const stdin = `${[...old, `100644 blob ${blob}\t${name}`].join("\n")}\n`;
        return (await git([`--git-dir=${wt.cache}`, "mktree"], { env: wt.env, stdin })).trim();
      };
      // A clean merge with one more edit in it.
      const edit = await commit(await file(newer, "new.c", "int edited;\n"), [lib.head as string, newer], "K: merge and edit");
      expect(await leave(edit)).toEqual([1, ["K: merge and edit"], 0]);
      // A conflict, and its edit.
      const late = await commit(await file(lib.head as string, "new.c", "int mine;\n"), [lib.head as string], "K: my new.c");
      const solved = await commit(await file(newer, "new.c", "int both;\n"), [late, newer], "K: merge with a conflict");
      expect(await leave(solved)).toEqual([2, ["K: merge with a conflict", "K: my new.c"], 0]);
      // A clean merge of a branch that is not the base branch, and one with three parents.
      const theirs = await commit(await file(newer, "their.c", "int their;\n"), [newer], "Their work");
      const other = await commit(`${theirs}^{tree}`, [up, theirs], "K: merge their branch");
      expect(await leave(other)).toEqual([2, ["K: merge their branch", "Their work"], 1]);
      const three = await commit(`${theirs}^{tree}`, [lib.head as string, newer, theirs], "K: merge three");
      expect(await leave(three)).toEqual([2, ["K: merge three", "Their work"], 0]);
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
          step: 1,
          notes: [],
          remote: s.m.remote,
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

const APART = "points lib at a commit that the PROJ/lib task branch does not contain.";
const STOP = (clear = '"Leave it" in More') => `${APART} Click ${clear}, then "${POINT}". Then update again. The branch is as it was.`;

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
        // Another part of the task still builds.
        const builds = mode === "rebase";
        if (builds) s.db.query("UPDATE task SET state = 'implementing'").run();
        expect((await update())?.result).toBe("aborted");
        expect(s.blocked()?.text).toEndWith(STOP(builds ? '"Stop" in More, then "Continue"' : undefined));
        expect([s.part().head, ...(await heads())]).toEqual([pre, own, own]);
        const v = () => ({ version: s.t().version });
        if (builds) expect(s.loop.stop(s.db, s.task, v()).status).toBe(200);
        expect(s.loop.resume(s.db, s.task, { ...v(), ...(!builds && { option: "leave" as const }) }).status).toBe(200);
        await s.loop.idle(s.task);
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
    "after the pointer move, a base that points at a side branch stops the update, and the text says which merge ends that",
    async () => {
      const { s, merge, update, heads } = await moved({ mode: "merge", clicked: true, squash: true });
      const g = (args: string[]) => git(["--git-dir", s.m.lib.remote, ...args], { env: s.m.lib.env }).then((x) => x.trim());
      await g(["update-ref", "refs/heads/side", s.m.lib.base]);
      const side = await remoteCommit(s.m.lib, "side", { "side.c": "int side;\n" });
      await remoteCommit(s.m.app, "develop", { lib: { gitlink: side } });
      const pre = s.part().head;
      const text = `The update from develop stopped: The new develop of PROJ/app ${APART} In PROJ/lib, merge that commit with commit ${merge.slice(0, 12)}, and point lib in develop of PROJ/app at the merge. Then update again. The branch is as it was.`;
      expect((await update())?.result).toBe("aborted");
      expect([s.blocked()?.text, s.part().head, ...(await heads())]).toEqual([text, pre, merge, merge]);
      const tree = await g(["merge-tree", "--write-tree", merge, side]);
      const both = await g(["commit-tree", tree, "-p", merge, "-p", side, "-m", "both"]);
      await g(["update-ref", "refs/heads/main", both]);
      await remoteCommit(s.m.app, "develop", { lib: { gitlink: both } });
      expect((await update())?.result).toBe("green");
      expect(await heads()).toEqual([both, both]);
    },
    SLOW,
  );

  test(
    "after the pointer move, an update that takes a newer pointer has Undo, and Undo gives the pointer and the submodule back",
    async () => {
      const { s, merge, to, update, heads } = await moved({ mode: "merge", later: true, clicked: true });
      const rowNow = () => ({ ...rowOf(dto(s), "lib"), lines: null, files: null });
      const [part, row, repo] = [s.part().head, rowNow(), s.db.query("SELECT * FROM task_repo ORDER BY id").all()];
      expect((await update())?.result).toBe("green");
      expect([rowNow().head, dto(s).canUndoUpdate]).toEqual([to, true]);
      expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      expect([s.part().head, ...(await heads())]).toEqual([part, merge, merge]);
      expect([rowNow(), s.db.query("SELECT * FROM task_repo ORDER BY id").all()]).toEqual([row, repo]);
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
      expect(s.blocked()?.text).toEndWith(STOP());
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
      expect(s.blocked()?.text).toEndWith(STOP());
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
