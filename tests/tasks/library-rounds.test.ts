// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/library-again.md, packages LA1 and LA2: a new round of a library after its PR merged, and its pushes. Temp bare remotes,
// the fake Bitbucket, the fake CLI, and the real sync engine and routes. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { cachePath } from "../../src/server/review/workspace";
import { createSyncEngine } from "../../src/server/sync/engine";
import { roundsDue } from "../../src/server/tasks/gates";
import { endStep, insertStep, patchStep } from "../../src/server/tasks/implement";
import { createPrOpener } from "../../src/server/tasks/pr";
import { buildRecord } from "../../src/server/tasks/record";
import { sentBranches } from "../../src/server/tasks/repos";
import { liveTaskPart, taskSorts } from "../../src/server/tasks/task-pr";
import { recoverTasks, rowDto, taskDto } from "../../src/server/tasks/tasks";
import { openWorktree, type Worktree } from "../../src/server/tasks/worktree";
import { otherState, repoHold } from "../../src/shared/task-status";
import { shownView } from "../../src/web/tasks/model";
import { forgeMerge, key } from "../support/fake-bitbucket";
import { setGrant, wire } from "./grant-fixture";
import { addedTask, BRANCH, cleanup, implement, multiTask, remoteCommit, SLOW } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/repos", "tasks/gates", "tasks/implement", "tasks/pr", "tasks/preflight", "sync/engine"])
  console.log(`library-rounds.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const f of stops.splice(0)) f();
  await cleanup();
});

type Kind = false | true | "rebase";
const KINDS: [string, Kind][] = [
  ["a merge commit", false],
  ["a squash", true],
  ["a rebase merge", "rebase"],
];
type Place = "submodule" | "added" | "alone";

// A part with commits in PROJ/app and in PROJ/lib, and its PRs open. submodule: lib is a submodule of app. added: an added repository. alone:
// an added repository, and app has no change, so the part has no main PR.
async function opened(place: Place, seq?: NonNullable<Parameters<typeof multiTask>[0]>["seq"]) {
  const s =
    place === "submodule"
      ? await multiTask({ forge: true, seq }).then((x) => ({
          ...x,
          bare: x.m,
          forge: x.m.forges.lib as NonNullable<typeof x.m.forges.lib>,
          appForge: x.m.forges.app as NonNullable<typeof x.m.forges.app>,
          more: (text: Record<string, string>, app: Record<string, string> = {}) =>
            x.commitMore({ ...app, ...Object.fromEntries(Object.entries(text).map(([p, t]) => [`lib/${p}`, t])) }),
        }))
      : await addedTask({ built: place === "alone" ? "lib" : true, seq }).then((x) => ({
          ...x,
          bare: { app: x.appRepo, lib: x.lib },
          forge: x.forges.lib,
          appForge: x.forges.app,
          more: (lib: Record<string, string>, app?: Record<string, string>) => x.commitMore({ lib, ...(app && { app }) }),
        }));
  const { db, task } = s;
  const libId = (db.query("SELECT id FROM task_repo WHERE repo = 'lib'").get() as { id: number }).id;
  const libWt = async () => (await s.trees()).find((x) => x.row.id === libId)?.wt as Worktree;
  const inLib = async (...a: string[]) => {
    const wt = await libWt();
    return (await git(["-C", wt.repo, "-c", "user.name=U", "-c", "user.email=u@example.invalid", ...a], { env: wt.env })).trim();
  };
  const remote = async (...a: string[]) => (await git(["--git-dir", s.bare.lib.remote, ...a], { env: s.bare.lib.env })).trim();
  const row = () =>
    db.query("SELECT * FROM task_pr WHERE task_repo = $id").get({ id: libId }) as {
      id: number;
      state: string;
      branch: string;
      base_commit: string;
      head: string;
      pushed: string | null;
      pr: number | null;
      remote_pr: number | null;
      pointer_state: string | null;
      earlier_json: string | null;
    };
  const dto = () => taskDto(db, s.t());
  const lib = () => dto().prs.find((r) => r.repo === "lib") as ReturnType<typeof dto>["prs"][number];
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
  const rows = dto().prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
  expect((await op.openRows(db, task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
  await op.idle(task);
  expect(row().state).toBe("pr_open");
  s.fake.routes[key("GET", "/rest/api/1.0/dashboard/pull-requests")] = {
    status: 200,
    body: { size: 0, limit: 100, start: 0, isLastPage: true, values: [] },
  };
  // The routes and the sync engine of one app run. cycle: one sync cycle, with the base check that it starts.
  let web: ReturnType<typeof createApp>;
  const start = () => {
    const sync = createSyncEngine({ settings: s.settings, live: s.live });
    web = createApp({ port: 7317, token: "session", live: s.live, settings: s.settings, review: s.jobs, sync });
    stops.push(() => sync.stop());
    return () => sync.syncNow();
  };
  const cycle = start();
  // A click on the page of that app run. Its driver is not the one of s.loop.
  const post = async (path: string, input = {}) => {
    const at = "http://127.0.0.1:7317";
    const headers = { host: "127.0.0.1:7317", origin: at, "x-rl-session": "session", "content-type": "application/json" };
    const body = JSON.stringify({ version: s.t().version, ...input });
    return (await web.request(`${at}/api/tasks/${task}${path}`, { method: "POST", headers, body })).status;
  };
  const until = async (f: () => boolean, what: string) => {
    for (const end = Date.now() + 60_000; !f(); await Bun.sleep(25))
      if (Date.now() > end) throw new Error(`Timed out: ${what}. ${JSON.stringify([row(), s.part(), s.t().state, s.blocked()])}`);
  };
  // library-again.md: the round starts in the cycle, not by another click.
  // One sync cycle after the other, until f holds.
  const cycleUntil = async (f: () => boolean, what: string, go = cycle) => {
    for (const end = Date.now() + 60_000; !f(); await Bun.sleep(25)) {
      if (Date.now() > end) throw new Error(`Timed out: ${what}.`);
      await go();
    }
  };
  const round = async (go = cycle) => {
    await go();
    await until(() => row().state === "changed", "no round");
    // The end of that base check.
    await s.loop.checkBases(db, task);
  };
  const merge = async (kind: Kind, branch = row().branch) => {
    const pr = s.forge.prs.get(row().remote_pr as number);
    if (!pr) throw new Error("No open PR.");
    pr.fromRef.latestCommit = await remote("rev-parse", branch);
    const m = await forgeMerge(s.bare.lib, { target: "main", source: branch, squash: kind });
    s.forge.merge(pr.id, { activity: m.commit, parents: m.parents });
    return m.commit;
  };
  const picked = () => db.query("SELECT 1 FROM task_base_change WHERE task_repo = $id").get({ id: libId }) !== null;
  // Every branch of the servers and of the caches of the app, and the PRs.
  const refs = async () => {
    const all: string[] = [];
    for (const [repo, r] of [
      ["app", s.bare.app],
      ["lib", s.bare.lib],
    ] as const) {
      const cache = cachePath(s.dataDir, { project: "PROJ", repo, id: task });
      for (const dir of [r.remote, cache])
        all.push(await git([`--git-dir=${dir}`, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"], { env: r.env }));
    }
    return [all, s.forge.prs.size];
  };
  // What a reviewer of the next PR sees: its commits and its changes against the server branch main, as the server compares them.
  const review = async () => {
    const wt = await libWt();
    await git([`--git-dir=${wt.admin}`, "push", "-q", "-f", s.bare.lib.remote, `${row().head}:refs/probe/next`], { env: wt.env });
    const commits = await remote("log", "--format=%s", "main..refs/probe/next");
    return { commits: commits.split("\n").filter(Boolean), diff: await remote("diff", "-U0", "--format=", "main...refs/probe/next") };
  };
  // The commits of the row as the app counts and reviews them.
  const own = async () =>
    (await inLib("log", "--no-merges", "--format=%s", `${row().base_commit}..${row().head}`)).split("\n").filter(Boolean);
  const point = async () => {
    expect((await op.pointer(db, task, row().id, { version: s.t().version })).status).toBe(202);
    await op.idle(task);
    expect(row()).toMatchObject({ state: "merged", pointer_state: "merged_commit" });
  };
  const checks = async () => {
    expect(s.loop.resume(db, task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
    await s.loop.idle(task);
    expect(s.blocked()).toBeNull();
  };
  const checked = () => endStep(db, insertStep(db, { task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
  const update = async () => {
    expect((await s.loop.update(db, task, s.part().id, { version: s.t().version })).status).toBe(202);
    await s.loop.idle(task);
    expect(s.blocked()).toBeNull();
  };
  // The click on "Push and open the PR for PROJ/lib".
  const click = async () => {
    const r = await op.openRows(db, task, s.part().id, { version: s.t().version, rows: [{ taskRepo: libId, reviewers: [] }] });
    await op.idle(task);
    return "error" in r ? [r.status, r.error] : [r.status];
  };
  const round2 = async () => {
    expect(await click()).toEqual([202]);
    expect(row()).toMatchObject({ state: "pr_open", pushed: row().head });
  };
  // A new commit of a colleague on a branch of a server, without a checkout.
  const at = async (repo: "app" | "lib", ref: string) =>
    (await git(["--git-dir", s.bare[repo].remote, "rev-parse", "--verify", "-q", ref], { env: s.bare[repo].env }).catch(() => "")).trim() ||
    null;
  const needs = () => rowDto(db, s.t(), null).progress.waits.map((w) => w.kind);
  return {
    ...s,
    ...{
      libId,
      libWt,
      inLib,
      remote,
      row,
      dto,
      lib,
      op,
      start,
      cycle,
      until,
      round,
      merge,
      picked,
      refs,
      review,
      own,
      point,
      checks,
      checked,
      update,
    },
    ...{ round2, needs, click, at, post, cycleUntil },
  };
}
type S = Awaited<ReturnType<typeof opened>>;
const THREE = "int lib = 3;\n";
const MORE = "TU-1: more";
// The diff of the new change alone.
const CHANGE = (from: string, to: string) => expect.stringMatching(new RegExp(`@@\\n-${from}\\n\\+${to}$`));

describe("a new round of a library (library-again.md sections 3 to 5)", () => {
  for (const place of ["submodule", "added"] as const)
    for (const [name, kind] of KINDS)
      test(
        `AC-LG32 to AC-LG35: ${place}, ${name} while a commit waits for its push: the round starts in the same cycle from the right commit`,
        async () => {
          const s = await opened(place);
          const old = s.row();
          // Main moved, so no kind of merge gives the commits of the branch.
          await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
          await s.more({ "lib.c": THREE });
          const merged = await s.merge(kind);
          const before = await s.refs();
          await s.round();
          expect(s.row()).toMatchObject({
            ...{
              state: "changed",
              branch: `${BRANCH}-2`,
              base_commit: old.pushed,
              pr: null,
              remote_pr: null,
              pushed: null,
              pointer_state: null,
            },
          });
          const entry = { pr: old.pr, remotePr: old.remote_pr, branch: BRANCH, pushed: old.pushed, base: "main", step: expect.any(Number) };
          expect(JSON.parse(s.row().earlier_json as string)).toEqual([entry]);
          expect(s.lib()).toMatchObject({ remotePr: null, earlier: [{ pr: old.pr, remotePr: old.remote_pr }] });
          expect(otherState(s.lib())).toBe("late");
          // Nothing went out, and no branch moved.
          expect([await s.refs(), s.steps().filter((x) => x.kind === "push").length]).toEqual([before, 2]);
          expect([await s.own(), s.lib().lines]).toEqual([[MORE], 2]);

          // Without the mark, PR 2 is right now. With it, the page asks for the update first.
          expect([s.picked(), s.needs()]).toEqual(kind === false ? [false, ["late-pr"]] : [true, ["base"]]);
          if (kind !== false) {
            await s.update();
            expect([s.picked(), s.needs(), s.row().base_commit]).toEqual([false, ["late-pr"], merged]);
            expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-2`, pushed: null });
            expect(await s.own()).toEqual([MORE]);
          }
          expect(await s.review()).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
          if (place === "submodule") {
            const wt = await s.wt();
            const pin = await git([`--git-dir=${wt.admin}`, "rev-parse", "HEAD:lib"], { env: wt.env });
            expect(pin.trim()).toBe(s.row().head);
          }
        },
        SLOW,
      );

  for (const [name, kind] of KINDS)
    test(
      `library-again.md section 4: pointed at ${name}: the round starts from the merged commit, without the mark`,
      async () => {
        const s = await opened("submodule");
        await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
        const merged = await s.merge(kind);
        await s.cycle();
        await s.until(() => s.row().state === "merged", "no merge");
        await s.point();
        await s.more({ "lib.c": THREE });
        await s.round();
        expect([s.row().base_commit, s.picked(), await s.own()]).toEqual([merged, false, [MORE]]);
        expect(await s.review()).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
      },
      SLOW,
    );

  // The base commit in the cases that one merge does not show. Each entry: what happened, the merge, the new commits of the round (null: no
  // round, and the row stays merged), and the start of the round.
  type Case = {
    kind: Kind;
    // Before the merge.
    first?: (s: S) => Promise<unknown>;
    // After the merge, before the sync.
    after: (s: S, merged: string) => Promise<unknown>;
    own: string[] | null;
    base?: (s: S, old: string, merged: string) => Promise<string> | string;
    picked?: boolean;
  };
  const atOnce = async () => {};
  const theirs = (s: S) => remoteCommit(s.bare.lib, BRANCH, { "theirs.c": "int theirs;\n" }, "By a colleague");
  // The server deletes the branch, and Bitbucket keeps the source of the PR.
  const gone = async (s: S) => {
    await s.remote("update-ref", "refs/pull-requests/101/from", BRANCH);
    await s.remote("update-ref", "-d", `refs/heads/${BRANCH}`);
  };
  const cases: Record<string, Case> = {
    "a colleague pushed to the merged PR, and the app never read that commit": {
      ...{ kind: true, own: [MORE], picked: true, base: (_: S, old: string) => old },
      first: theirs,
      after: (s) => s.more({ "lib.c": THREE }),
    },
    "a colleague pushed to the merged PR, and the task has no new commit": { kind: true, own: null, first: theirs, after: atOnce },
    "the user pushed the new commit by hand before the merge, and a colleague pushed one more": {
      ...{ kind: true, own: null },
      first: async (s) => {
        await s.more({ "lib.c": THREE });
        await s.inLib("push", "-q", s.bare.lib.remote, `HEAD:refs/heads/${BRANCH}`);
        await remoteCommit(s.bare.lib, BRANCH, { "lib.c": "int lib = 4;\n" }, "By a colleague");
      },
      after: gone,
    },
    "the user pushed the new commit to a branch of their own": {
      ...{ kind: true, own: null },
      after: async (s) => {
        await s.more({ "lib.c": THREE });
        await s.inLib("push", "-q", s.bare.lib.remote, "HEAD:refs/heads/by-hand");
      },
    },
    "a part on top has the new commit on its branch on the server": {
      ...{ kind: true, own: [MORE], picked: true, base: (_: S, old: string) => old },
      after: async (s) => {
        await s.more({ "lib.c": THREE });
        await s.inLib("push", "-q", s.bare.lib.remote, "HEAD:refs/heads/feature/TU-1-top");
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, created_at, updated_at)
            SELECT task, 2, kind, 'Top', 'feature/TU-1-top', base_branch, 'planned', '[]', 1, 1 FROM task_part`,
          )
          .run();
      },
    },
    "the base branch has the new change already": {
      ...{ kind: true, own: null },
      after: async (s) => {
        await s.more({ "lib.c": THREE });
        await remoteCommit(s.bare.lib, "main", { "lib.c": THREE }, "By hand");
      },
    },
    "the new commits cancel each other out": {
      ...{ kind: false, own: null },
      after: async (s) => {
        await s.more({ "lib.c": THREE });
        await s.more({ "lib.c": "int lib = 2;\n" });
      },
    },
    "a commit takes the merged change back": {
      ...{ kind: true, own: [MORE], picked: true, base: (_: S, old: string) => old },
      after: (s) => s.more({ "lib.c": "int lib;\n" }),
    },
    "the user merged main by hand after a squash": {
      // A squash keeps no commit of the branch, so the server lists the old one too. Its diff holds only the new change.
      ...{ kind: true, own: [MORE, "TU-1: Add the plan"], picked: false, base: (_: S, __: string, merged: string) => merged },
      after: async (s) => {
        await s.inLib("fetch", "-q", s.bare.lib.remote, "refs/heads/main");
        await s.inLib("merge", "-q", "--no-edit", "FETCH_HEAD");
        await s.more({ "lib.c": THREE });
      },
    },
    "somebody merged the PR into another branch, so main has nothing of it": {
      ...{ kind: false, own: [MORE, "TU-1: Add the plan"], picked: false },
      ...{ base: (s: S) => s.bare.lib.base },
      first: async (s) => {
        await s.remote("update-ref", "refs/heads/release", "main");
        const pr = s.forge.prs.get(101);
        if (pr) pr.toRef = { ...pr.toRef, id: "refs/heads/release", displayId: "release" };
      },
      after: async (s, merged) => {
        await s.remote("update-ref", "refs/heads/main", `${merged}^1`);
        await s.more({ "lib.c": THREE });
      },
    },
  };
  for (const [name, c] of Object.entries(cases))
    test(
      `library-again.md section 4, the base commit: ${name}`,
      async () => {
        const s = await opened("added");
        const old = s.row();
        await c.first?.(s);
        const merged = await s.merge(c.kind);
        await c.after(s, merged);
        if (c.own) {
          await s.round();
          expect([await s.own(), s.picked(), s.row().base_commit]).toEqual([
            c.own,
            c.picked as boolean,
            (await c.base?.(s, old.head, merged)) as string,
          ]);
          // Without the mark, the app and the server show the same change.
          if (!c.picked) expect(await s.inLib("diff", "-U0", s.row().base_commit, s.row().head)).toBe((await s.review()).diff);
          return;
        }
        const { head } = s.row();
        await s.cycle();
        await s.until(() => s.row().state === "merged" && !s.lib().again, "the row still has new work");
        await s.loop.checkBases(s.db, s.task);
        expect(s.row()).toMatchObject({ state: "merged", branch: BRANCH, remote_pr: 101, head, earlier_json: null });
        expect([roundsDue(s.db), s.picked()]).toEqual([[], false]);
      },
      SLOW,
    );

  test(
    "AC-LG44: Undo gives the mark back; the new branch name is a branch of the task; a reset by hand gives the merged row back",
    async () => {
      const s = await opened("submodule");
      s.checked();
      const old = s.row();
      await s.more({ "lib.c": THREE });
      await s.merge(true);
      await s.round();
      const late = s.row();
      // AC-PRG133: a push of the round without an answer can have made this branch.
      const lost = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" });
      const sent = () => sentBranches(s.db, s.task, { project: "PROJ", repo: "lib" }, false);
      // Without the name, it is a push of round 1, which says nothing about the branch of round 2.
      endStep(s.db, lost, "failed", { sent: late.head, lost: true });
      expect(sent()).toEqual([]);
      patchStep(s.db, lost, { branch: `${BRANCH}-2` });
      endStep(s.db, lost, "failed", { notes: ["The app got no answer."] });
      expect(sent()).toEqual([`${BRANCH}-2`]);
      s.db.query("DELETE FROM task_step WHERE id = $id").run({ id: lost });
      await s.update();
      expect([s.picked(), s.row().head === late.head]).toEqual([false, false]);
      expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      await s.loop.checkBases(s.db, s.task);
      expect([s.picked(), s.needs()]).toEqual([true, ["base"]]);
      expect(s.row()).toEqual(late);

      await s.inLib("reset", "-q", "--hard", late.base_commit);
      await s.checks();
      expect([s.picked(), s.row()]).toMatchObject([
        false,
        {
          id: old.id,
          state: "merged",
          branch: BRANCH,
          base_commit: old.head,
          head: old.head,
          pr: old.pr,
          pushed: old.pushed,
          earlier_json: null,
        },
      ]);
      // The pointer button is back.
      expect(s.needs()).toEqual(["pointer"]);
      await s.point();
    },
    SLOW,
  );

  test(
    "AC-LG45: after a Stop, a failed read, an app restart, and beside a running step, the next cycle starts the round once",
    async () => {
      const s = await opened("alone");
      await s.more({ "lib.c": THREE });
      await s.merge(true);
      const before = await s.refs();
      const waits = () => {
        expect([s.row().state, otherState(s.lib()), s.part().state, s.t().state]).toEqual([
          "merged",
          "again",
          "pr_open",
          expect.any(String),
        ]);
        expect(roundsDue(s.db)).toEqual(s.t().state === "stopped" ? [] : [s.task]);
      };
      // A stopped task takes no check.
      s.db.query("UPDATE task SET stopped_from = state, state = 'stopped'").run();
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      waits();
      s.db.query("UPDATE task SET state = stopped_from, stopped_from = NULL").run();
      // The server of the library is away.
      renameSync(s.bare.lib.remote, `${s.bare.lib.remote}-away`);
      await s.cycle();
      await s.until(() => s.dto().parts[0]?.hold !== undefined, "no hold");
      await s.loop.checkBases(s.db, s.task);
      waits();
      expect(s.dto().parts[0]?.hold).toEqual({
        kind: "unread",
        text: "The app could not read main of PROJ/lib. It tries again after each sync. If you have no access any more, finish the task.",
      });
      renameSync(`${s.bare.lib.remote}-away`, s.bare.lib.remote);
      const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "commit", item: "pointer", state: "running" });
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      waits();
      endStep(s.db, step, "ok", {});
      // A new app run, and overlapping cycles of both.
      const again = s.start();
      await Promise.all([s.round(again), again(), s.cycle(), s.loop.checkBases(s.db, s.task)]);
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-2` });
      expect(JSON.parse(s.row().earlier_json as string)).toHaveLength(1);
      expect([await s.refs(), s.dto().parts[0]?.hold]).toEqual([before, undefined]);
    },
    SLOW,
  );

  // The rows as 6079f0d5 leaves them: it pushed a commit after the merge to the old branch, and no PR has it.
  for (const next of [false, true])
    test(
      `AC-LG46: a stored commit that went out without a PR starts its round${next ? ", also below a commit that did not go out" : ""}`,
      async () => {
        const s = await opened("submodule");
        const old = s.row().head;
        await s.merge(false);
        await s.cycle();
        await s.until(() => s.row().state === "merged", "no merge");
        s.db.query("UPDATE task SET state = 'stopped', stopped_from = 'ready'").run();
        await s.more({ "lib.c": THREE });
        const { head } = s.row();
        const push = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" });
        endStep(s.db, push, "ok", { sent: head });
        s.db.query("UPDATE task_pr SET pushed = head").run();
        if (next) await s.more({ "lib.c": "int lib = 4;\n" });
        s.db.query("UPDATE task SET state = 'ready', stopped_from = NULL").run();
        await s.round(s.start());
        expect([s.row().base_commit, await s.own()]).toEqual([old, next ? [MORE, MORE] : [MORE]]);
        expect(JSON.parse(s.row().earlier_json as string)[0]).toMatchObject({ remotePr: 101, pushed: head });
      },
      SLOW,
    );

  test(
    "library-again.md section 5: old rows wake no part: a done task, a commit of a colleague, and a pointer at a newer commit of main",
    async () => {
      const s = await opened("submodule");
      await theirs(s);
      await s.merge(false);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      const quiet = async () => {
        await s.cycle();
        await s.loop.checkBases(s.db, s.task);
        expect([s.row().state, s.row().earlier_json, s.lib().again, roundsDue(s.db)]).toEqual(["merged", null, undefined, []]);
      };
      await quiet();
      await s.point();
      await quiet();
      // The pointer goes to a newer commit of main by hand. The old version could not read the server then, so it kept the base commit.
      const newer = await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
      await s.inLib("fetch", "-q", s.bare.lib.remote, "refs/heads/main");
      await s.inLib("merge", "-q", "--ff-only", "FETCH_HEAD");
      s.db.query("UPDATE task_pr SET head = $newer").run({ newer });
      expect(s.lib().again).toBe(true);
      await s.cycle();
      await s.until(() => s.row().base_commit === newer, "the row keeps its base commit");
      await quiet();
      // A done task with a commit that is in no PR.
      await s.more({ "lib.c": THREE });
      s.db.query("UPDATE task SET state = 'done'").run();
      s.db.query("UPDATE task_part SET state = 'merged'").run();
      await quiet();
      expect([s.t().state, rowDto(s.db, s.t(), null).progress.merged]).toEqual(["done", true]);
    },
    SLOW,
  );

  // The move of the pointer to a commit of a colleague is no new work of the part (AC-LG24).
  test(
    "AC-LG53: a commit by hand points the merged library at a commit of another branch: no round, until that branch is gone",
    async () => {
      const s = await opened("submodule");
      s.checked();
      const merged = await s.merge(true);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      await s.remote("update-ref", "refs/heads/release", "main");
      const theirs = await remoteCommit(s.bare.lib, "release", { "n.c": "int n;\n" }, "By a colleague");
      await s.inLib("fetch", "-q", s.bare.lib.remote, theirs);
      await s.inLib("merge", "-q", "--ff-only", "FETCH_HEAD");
      await s.checks();
      const same = async () => {
        await s.cycle();
        await s.loop.checkBases(s.db, s.task);
        expect(s.row()).toMatchObject({
          state: "merged",
          branch: BRANCH,
          base_commit: merged,
          head: theirs,
          remote_pr: 101,
          earlier_json: null,
        });
        // No sync cycle asks the server again, and the page offers no PR of lib. The push is the one of app.
        expect([s.lib().again, roundsDue(s.db), s.needs()]).toEqual([undefined, [], ["push"]]);
      };
      await same();
      // The part above waits, as before the rounds.
      expect(repoHold("approved", s.dto().prs)).toEqual({ kind: "open", repo: "PROJ/lib" });
      expect(repoHold("merged", s.dto().prs)).toBeNull();
      await same();
      // Nobody else brings the commit any more, so the part does.
      await s.remote("update-ref", "-d", "refs/heads/release");
      await s.loop.checkBases(s.db, s.task);
      expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-2`, base_commit: merged });
    },
    SLOW,
  );

  test(
    "AC-PRG247: a part without a main PR, whose new commit is on a branch of the user, stays open until the base branch has the commit",
    async () => {
      const s = await opened("alone");
      const { head } = s.row();
      await s.more({ "lib.c": THREE });
      await s.inLib("push", "-q", s.bare.lib.remote, "HEAD:refs/heads/by-hand");
      await s.merge(false);
      await s.cycle();
      await s.until(() => s.dto().parts[0]?.hold !== undefined, "no hold");
      await s.loop.checkBases(s.db, s.task);
      const { repo } = await s.libWt();
      const text = `The PR of PROJ/lib merged without the newest commits in its folder, so the task cannot send them. If you need them, push them with git and open a new PR on Bitbucket. To go on without them, run git reset --keep ${head.slice(0, 12)} in ${repo}, then click "Run the checks again" in More.`;
      expect([s.row().state, s.part().state, s.dto().parts[0]?.hold]).toEqual(["merged", "pr_open", { kind: "uncommitted", text }]);
      await remoteCommit(s.bare.lib, "main", { "lib.c": THREE }, "The squash of by-hand");
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the part does not end");
    },
    SLOW,
  );

  test(
    "AC-LG43, AC-LG48, AC-LG51: a part without a main PR waits for PR 2; it cannot start again; a declined PR 2 ends it as merged",
    async () => {
      const s = await opened("alone");
      await s.more({ "lib.c": THREE });
      await s.merge(false);
      await s.round();
      expect([s.part().state, s.t().state, s.needs()]).toEqual(["pr_open", "ready", ["late-pr"]]);
      s.db.query("UPDATE task SET state = 'implementing'").run();
      expect(await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({
        status: 409,
        error: expect.stringContaining("is on the server. It cannot start again."),
      });
      s.db.query("UPDATE task SET state = 'ready'").run();
      await s.round2();
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      expect([s.part().state, s.t().state, s.lib().state]).toEqual(["pr_open", "ready", "pr_open"]);
      const pr = s.forge.prs.get(s.row().remote_pr as number);
      if (!pr) throw new Error("No PR 2.");
      Object.assign(pr, { state: "DECLINED", open: false, closed: true, updatedDate: pr.updatedDate + 1 });
      await s.cycle();
      await s.until(() => s.t().state === "done", "the task does not end");
      expect([s.row().state, s.t().state]).toEqual(["declined", "done"]);
    },
    SLOW,
  );

  test(
    "library-again.md section 3: PR 2 merges, and the next change starts round 3 from it; then the end of PR 3 ends the task",
    async () => {
      const s = await opened("alone");
      await s.more({ "lib.c": THREE });
      await s.merge(false);
      await s.round();
      await s.round2();
      await s.more({ "lib.c": "int lib = 4;\n" });
      const two = s.row();
      await s.merge(false);
      await s.round();
      expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-3`, base_commit: two.pushed });
      expect(JSON.parse(s.row().earlier_json as string).map((x: { branch: string }) => x.branch)).toEqual([BRANCH, `${BRANCH}-2`]);
      expect(await s.review()).toEqual({ commits: [MORE], diff: CHANGE("int lib = 3;", "int lib = 4;") });
      await s.round2();
      await s.merge(true);
      await s.cycle();
      await s.until(() => s.t().state === "done", "the task does not end");
      expect(s.t().state).toBe("done");
    },
    SLOW,
  );

  test(
    "AC-LG44, AC-LG49: a commit by hand in the merged library starts a round after the checks; Claude takes it back, and the merged row is back",
    async () => {
      const back = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 2;\n" }], implement: implement() };
      const s = await opened("submodule", { "implement:instruct": [back] });
      s.checked();
      const merged = await s.merge(true);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      const wt = await s.libWt();
      writeFileSync(join(wt.repo, "lib.c"), THREE);
      await s.inLib("commit", "-qam", "By hand");
      await s.checks();
      expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-2`, base_commit: merged });
      expect(await s.own()).toEqual(["By hand"]);
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, part: s.part().id, text: "Take the lib change back." }).status).toBe(
        202,
      );
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(s.row()).toMatchObject({
        ...{
          state: "merged",
          branch: BRANCH,
          head: merged,
          base_commit: merged,
          remote_pr: 101,
          pointer_state: "merged_commit",
          earlier_json: null,
        },
      });
      expect(await s.inLib("rev-parse", "HEAD")).toBe(merged);
      // The library was pointed before the round, so the page asks for no pointer click.
      expect(s.needs()).not.toContain("pointer");
    },
    SLOW,
  );

  for (const late of [false, true])
    test(
      `add-repo.md section 12.2: the main PR merged too; ${late ? "a new commit starts a round, and the part stays merged" : "a commit of a colleague in the library PR lets the task end"}`,
      async () => {
        const s = await opened("submodule");
        await (late ? s.more({ "lib.c": THREE }) : theirs(s));
        await s.merge(false);
        const { remote_pr } = s.db.query("SELECT remote_pr FROM task_part").get() as { remote_pr: number };
        const app = s.appForge.prs.get(remote_pr);
        if (!app) throw new Error("No main PR.");
        const m = await forgeMerge(s.bare.app, { target: "main", source: BRANCH, squash: false });
        s.appForge.merge(app.id, { activity: m.commit, parents: m.parents });
        if (late) {
          await s.round();
          expect(s.row()).toMatchObject({ state: "changed", branch: `${BRANCH}-2` });
          expect(await s.review()).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
        } else {
          await s.cycle();
          await s.until(() => s.row().state === "merged", "no merge");
        }
        await s.cycle();
        await s.loop.checkBases(s.db, s.task);
        if (!late) await s.until(() => s.t().state === "done", "the task does not end");
        expect([s.part().state, s.t().state]).toEqual(["merged", late ? "ready" : "done"]);
        expect(roundsDue(s.db)).toEqual([]);
      },
      SLOW,
    );

  test(
    "AC-LG44: after the update of a squash, a taken back change gives the merged row back, and app takes the merged commit",
    async () => {
      const back = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 2;\n" }], implement: implement() };
      const s = await opened("submodule", { "implement:instruct": [back] });
      s.checked();
      const old = s.row();
      await s.more({ "lib.c": THREE });
      const merged = await s.merge(true);
      await s.round();
      // The user confirmed to leave the new commits, and the round started during the checks of that click.
      const put = ({ id: _, ...o }: ReturnType<S["row"]>) =>
        s.db
          .query(
            `UPDATE task_pr SET state = $state, branch = $branch, base_commit = $base_commit, pushed = $pushed, pr = $pr, remote_pr = $remote_pr,
              pointer_state = $pointer_state, earlier_json = $earlier_json`,
          )
          .run({
            ...{ state: o.state, branch: o.branch, base_commit: o.base_commit, pushed: o.pushed, pr: o.pr, remote_pr: o.remote_pr },
            ...{ pointer_state: o.pointer_state, earlier_json: o.earlier_json },
          });
      const now = s.row();
      put({ ...old, state: "merged" });
      const taskRemote: typeof s.jobs.taskRemote = (...a) => {
        put(now);
        return s.jobs.taskRemote(...a);
      };
      const review = { ...s.jobs, taskRemote };
      const op = createPrOpener({ review, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
      const click = await op.pointer(s.db, s.task, s.row().id, { version: s.t().version, leave: s.row().head });
      expect(s.row()).toEqual(now);
      expect(click).toMatchObject({
        status: 409,
        error: "This repository has new commits for another PR. The pointer moves after that PR merged.",
      });
      await s.update();
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, part: s.part().id, text: "Take the lib change back." }).status).toBe(
        202,
      );
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(s.row()).toMatchObject({
        state: "merged",
        branch: BRANCH,
        head: merged,
        base_commit: merged,
        remote_pr: 101,
        earlier_json: null,
      });
      const wt = await s.wt();
      const pin = async () => (await git([`--git-dir=${wt.admin}`, "rev-parse", "HEAD:lib"], { env: wt.env })).trim();
      expect(await pin()).toBe(merged);
      // main of the library has that commit, so app needs no pointer click before its push.
      expect([s.row().pointer_state, s.needs()]).toEqual(["merged_commit", ["push"]]);
      expect((await s.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.op.idle(s.task);
      expect(await s.at("app", `${BRANCH}:lib`)).toBe(merged);
    },
    SLOW,
  );
});

// Each push of the app while a test runs, without the git options that every push has. hook: runs before the push starts.
function spyPushes(hook: (ref: string) => void = () => {}) {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    const a = Array.isArray(cmd) ? cmd.map(String) : [];
    if (a[0] === "git" && a[1]?.startsWith("--git-dir=") && a[2] === "push" && a.includes("--no-verify")) {
      calls.push(a.slice(3));
      hook(a.at(-1) as string);
    }
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  stops.unshift(() => {
    (Bun as { spawn: unknown }).spawn = spawn;
  });
  return calls;
}
const pushOf = (s: S, repo: "app" | "lib", branch: string, lease: string | null, commit: string) => [
  "--no-verify",
  `--force-with-lease=refs/heads/${branch}:${lease ?? ""}`,
  "--end-of-options",
  s.bare[repo].remote,
  `${commit}:refs/heads/${branch}`,
];
const NEXT = `${BRANCH}-2`;
// What Bitbucket shows for the PR from branch into main: its commits and its diff.
const shown = async (s: S, branch: string) => ({
  commits: (await s.remote("log", "--no-merges", "--format=%s", `main..${branch}`)).split("\n").filter(Boolean),
  diff: await s.remote("diff", "-U0", "--format=", `main...${branch}`),
});
const creates = (s: S) => s.forge.writes.filter((w) => w.method === "POST" && w.path.endsWith("/pull-requests")).map((w) => w.body);
const REFUSE = "#!/bin/sh\nexit 1\n";
const hook = (s: S, repo: "app" | "lib", text: string) => {
  const dir = join(s.bare[repo].remote, "hooks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pre-receive"), text);
  chmodSync(join(dir, "pre-receive"), 0o755);
};
const APP = { "more.ts": "export const more = 1;\n" };
// PR 1 merged, the pointer is at the merge, and the next change of the library waits for its PR.
async function late(place: Place, kind: Kind, seq?: Parameters<typeof opened>[1]) {
  const s = await opened(place, seq);
  await s.merge(kind);
  await s.cycle();
  if (place === "submodule") {
    await s.until(() => s.row().state === "merged", "no merge");
    await s.point();
  }
  await s.more({ "lib.c": THREE }, place === "alone" ? undefined : APP);
  await s.round();
  return s;
}

describe("the pushes of a round (library-again.md section 4)", () => {
  for (const [name, kind] of KINDS)
    test(
      `AC-LG30, AC-LG31, AC-LG40, AC-LG50: submodule, pointed, ${name}: one click pushes the library, then app, and opens PR 2 with only the new commits`,
      async () => {
        const s = await late("submodule", kind);
        const sent = s.part().pushed;
        const pushes = spyPushes();
        await s.round2();
        const [lib, app] = [s.row().head, s.part().head as string];
        expect(pushes).toEqual([pushOf(s, "lib", NEXT, null, lib), pushOf(s, "app", BRANCH, sent, app)]);
        expect([s.row().branch, s.part().pushed]).toEqual([NEXT, app]);
        expect(await shown(s, NEXT)).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
        expect(creates(s).at(-1)).toMatchObject({ fromRef: { id: `refs/heads/${NEXT}` }, toRef: { id: "refs/heads/main" } });
        // The library server can give the commit of the pointer to everybody.
        const pointer = (await git(["--git-dir", s.bare.app.remote, "rev-parse", `${BRANCH}:lib`], { env: s.bare.app.env })).trim();
        expect([pointer, await s.at("lib", NEXT)]).toEqual([lib, lib]);
        const base = `${s.fake.url}/projects/PROJ/repos`;
        const main = `- [PROJ/app #101](${base}/app/pull-requests/101)`;
        const [one = "", two = ""] = [101, 102].map((n) => `- [PROJ/lib #${n}](${base}/lib/pull-requests/${n})`);
        const related = (pr?: { description?: string | undefined }) => pr?.description?.split("Related PRs:\n")[1]?.split("\n");
        expect(related(s.forge.prs.get(102))).toEqual([one, main]);
        expect(related(s.appForge.prs.get(101))).toEqual([one, two]);
      },
      SLOW,
    );

  for (const place of ["submodule", "added"] as const)
    for (const [name, kind] of KINDS.slice(1))
      test(
        `AC-LG31, AC-LG33: ${place}, not pointed, ${name}: the click asks for the update, and after it PR 2 has only the new commits`,
        async () => {
          const s = await opened(place);
          await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
          await s.more({ "lib.c": THREE }, APP);
          await s.merge(kind);
          await s.round();
          const before = await s.refs();
          expect(await s.click()).toEqual([
            409,
            "PR #101 of PROJ/lib merged. Update from main first. The new PR then has only the new commits.",
          ]);
          expect(await s.refs()).toEqual(before);
          await s.update();
          const sent = s.part().pushed;
          const pushes = spyPushes();
          await s.round2();
          expect(pushes).toEqual([pushOf(s, "lib", NEXT, null, s.row().head), pushOf(s, "app", BRANCH, sent, s.part().head as string)]);
          expect(await shown(s, NEXT)).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
        },
        SLOW,
      );

  test(
    "AC-LG36, AC-LG37: PR 1 deleted its branch; a third change goes into the open PR 2, also after commits of a colleague; the next one gets the name -3",
    async () => {
      const s = await opened("alone");
      await s.merge(false);
      await s.remote("update-ref", "-d", `refs/heads/${BRANCH}`);
      await s.more({ "lib.c": THREE });
      await s.round();
      const pushes = spyPushes();
      await s.round2();
      const two = s.row().head;
      await s.more({ "lib.c": "int lib = 4;\n" });
      const push = () => s.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      expect(await push()).toMatchObject({ status: 202 });
      const three = s.row().head;
      expect(pushes).toEqual([pushOf(s, "lib", NEXT, null, two), pushOf(s, "lib", NEXT, two, three)]);
      expect([await s.at("lib", NEXT), s.row().pushed, s.forge.prs.size]).toEqual([three, three, 2]);
      // Nothing takes the commits of a colleague away.
      const theirs = await remoteCommit(s.bare.lib, NEXT, { "ada.c": "int ada;\n" }, "By a colleague");
      await s.more({ "lib.c": "int lib = 5;\n" });
      expect(await push()).toMatchObject({ status: 409, error: expect.stringContaining(`Someone else pushed to ${NEXT} of PROJ/lib.`) });
      expect([await s.at("lib", NEXT), pushes.length]).toEqual([theirs, 2]);
      await s.loop.checkBases(s.db, s.task);
      const get = await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, "branch");
      expect(get).toMatchObject({ status: 202 });
      await s.loop.idle(s.task);
      expect(await push()).toMatchObject({ status: 202 });
      expect(pushes.at(-1)).toEqual(pushOf(s, "lib", NEXT, theirs, s.row().head));
      await s.merge(false);
      await s.more({ "lib.c": "int lib = 6;\n" });
      await s.round();
      await s.round2();
      expect(pushes.at(-1)).toEqual(pushOf(s, "lib", `${BRANCH}-3`, null, s.row().head));
      expect(await shown(s, `${BRANCH}-3`)).toEqual({ commits: [MORE], diff: CHANGE("int lib = 5;", "int lib = 6;") });
      const lines = s.forge.prs.get(103)?.description?.split("Related PRs:\n")[1] ?? "";
      expect(lines.match(/PROJ\/lib #\d+/g)).toEqual(["PROJ/lib #101", "PROJ/lib #102"]);
    },
    SLOW,
  );

  for (const when of ["before the click", "between the pre-flight and the push"])
    test(
      `AC-LG38: the name of the round is taken ${when}: no repository gets a push; after its deletion the click works`,
      async () => {
        const s = await late("submodule", false);
        const app = await s.at("app", BRANCH);
        const take = () =>
          void Bun.spawnSync(["git", "--git-dir", s.bare.lib.remote, "update-ref", `refs/heads/${NEXT}`, "refs/heads/main"]);
        let race = when !== "before the click";
        if (!race) take();
        const pushes = spyPushes((ref) => {
          if (race && ref.endsWith(NEXT)) take();
          race = false;
        });
        const why = `Needs you: ${NEXT} of PROJ/lib already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again.`;
        const first = await s.click();
        if (when === "before the click") expect([first, pushes]).toEqual([[409, why], []]);
        else {
          expect([first, pushes.length]).toEqual([[202], 1]);
          expect(s.lib()).toMatchObject({
            state: "failed",
            error: `Someone else pushed to ${NEXT} of PROJ/lib. The status of the task says what to do.`,
          });
          expect(await s.click()).toEqual([409, why]);
        }
        expect([await s.at("app", BRANCH), await s.at("lib", NEXT), s.forge.prs.size]).toEqual([app, await s.at("lib", "main"), 1]);
        await s.remote("update-ref", "-d", `refs/heads/${NEXT}`);
        await s.round2();
        expect([await s.at("lib", NEXT), await s.at("app", BRANCH)]).toEqual([s.row().head, s.part().head]);
      },
      SLOW,
    );

  test(
    "AC-LG61: the name of the round belongs to a branch of somebody else: the round takes the next number, and so does round 3",
    async () => {
      const s = await opened("submodule");
      const theirs = await remoteCommit(s.bare.lib, "main", { "ada.c": "int ada;\n" }, "By a colleague");
      await s.remote("update-ref", `refs/heads/${NEXT}`, theirs);
      await s.merge(true);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      await s.more({ "lib.c": THREE }, APP);
      await s.round();
      expect(s.row().branch).toBe(`${BRANCH}-3`);
      await s.round2();
      expect([await s.at("lib", NEXT), await s.at("lib", `${BRANCH}-3`)]).toEqual([theirs, s.row().head]);
      await s.merge(true);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge of PR 2");
      await s.point();
      await s.more({ "lib.c": "int lib = 4;\n" });
      await s.round();
      expect([s.row().branch, await s.own()]).toEqual([`${BRANCH}-4`, [MORE]]);
      await s.round2();
      expect([await s.at("lib", NEXT), await s.at("lib", `${BRANCH}-4`)]).toEqual([theirs, s.row().head]);
    },
    SLOW,
  );

  test(
    "AC-LG61: another task has the name of the round for the library, and nothing of it is on the server",
    async () => {
      const s = await opened("submodule");
      const copy = (table: string, id: number, set: Record<string, string | number>) => {
        const row = s.db.query(`SELECT * FROM ${table} WHERE id = $id`).get({ id }) as Record<string, string | number | null>;
        const { id: _, ...cols } = { ...row, ...set };
        const names = Object.keys(cols);
        return (
          s.db
            .query(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((n) => `$${n}`).join(", ")}) RETURNING id`)
            .get(cols) as { id: number }
        ).id;
      };
      const task = copy("task", s.task, { state: "done" });
      copy("task_repo", s.libId, { task, parent: null as never });
      copy("task_part", s.part().id, { task, branch: NEXT, pr: null as never, remote_pr: null as never });
      await s.merge(true);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      await s.more({ "lib.c": THREE });
      await s.round();
      expect(s.row().branch).toBe(`${BRANCH}-3`);
    },
    SLOW,
  );

  test(
    "AC-LG39: a part on Continue on <branch> with a name that the app would not make pushes that name with -2, and no other part name",
    async () => {
      const s = await opened("alone");
      const odd = "feature/TU-1-Old_Work.v2";
      // As the plan approval of "Continue on" leaves the part, with its branch in both folders.
      s.db.query("UPDATE task_part SET branch = $odd").run({ odd });
      s.db.query("UPDATE task_pr SET branch = $odd").run({ odd });
      await s.inLib("branch", "-m", odd);
      const wt = await s.wt();
      await git(["-C", wt.repo, "branch", "-m", odd], { env: wt.env }).catch(() => "");
      await s.remote("branch", "-m", BRANCH, odd);
      await s.merge(false);
      const pr = s.forge.prs.get(101);
      if (pr) pr.fromRef.id = `refs/heads/${odd}`;
      // The fixture opens only folders with its own branch name.
      writeFileSync(join((await s.libWt()).repo, "lib.c"), THREE);
      await s.inLib("commit", "-qam", MORE);
      s.db.query("UPDATE task_pr SET head = $head").run({ head: await s.inLib("rev-parse", "HEAD") });
      await s.round();
      expect(s.row().branch).toBe(`${odd}-2`);
      expect(await s.click()).toEqual([202]);
      expect(s.lib()).toMatchObject({ state: "failed", error: `${odd}-2 is not a task branch name.` });
      expect(await s.at("lib", `${odd}-2`)).toBeNull();
      s.db.query("UPDATE task SET subtasks = 1").run();
      s.db
        .query(
          `INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, found_json, read_at, status_at)
          VALUES ($task, 'TU-1', 1, 's', 'Open', 'new', '{}', '[]', $found, 1, 1)`,
        )
        .run({ task: s.task, found: JSON.stringify([{ kind: "branch", name: odd, error: null }]) });
      const pushes = spyPushes();
      await s.round2();
      expect(pushes).toEqual([pushOf(s, "lib", `${odd}-2`, null, s.row().head)]);
    },
    SLOW,
  );

  for (const place of ["submodule", "added"] as const)
    test(
      `AC-LG40: ${place}: the server refuses the library, so nothing of app goes out; "Try again" then sends both`,
      async () => {
        const s = await late(place, false);
        const app = await s.at("app", BRANCH);
        hook(s, "lib", REFUSE);
        const pushes = spyPushes();
        expect(await s.click()).toEqual([202]);
        expect(s.lib()).toMatchObject({ state: "failed", error: expect.stringContaining(`The push of ${NEXT} failed.`) });
        const last = s.steps().findLast((x) => x.kind === "push" && x.item === "PROJ/lib");
        expect(last).toMatchObject({ state: "failed", detail: { branch: NEXT } });
        expect([pushes.length, await s.at("app", BRANCH), await s.at("lib", NEXT), s.forge.prs.size]).toEqual([1, app, null, 1]);
        hook(s, "lib", "#!/bin/sh\nexit 0\n");
        await s.round2();
        expect([await s.at("lib", NEXT), await s.at("app", BRANCH)]).toEqual([s.row().head, s.part().head]);
      },
      SLOW,
    );

  test(
    "AC-LG40: the server refuses app, or a pointer of app is in no repository: PR 2 opens, and the push button of app stays",
    async () => {
      const s = await late("submodule", false);
      const app = await s.at("app", BRANCH);
      hook(s, "app", REFUSE);
      await s.round2();
      expect([await s.at("app", BRANCH), s.needs()]).toEqual([app, ["push"]]);
      hook(s, "app", "#!/bin/sh\nexit 0\n");
      expect(await s.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 202 });
      expect(await s.at("app", BRANCH)).toBe(s.part().head);
    },
    SLOW,
  );

  test(
    "AC-LG40: a colleague pushed to the branch of app: the pre-flight refuses the click, so the library gets no push either",
    async () => {
      const s = await late("submodule", false);
      const theirs = await remoteCommit(s.bare.app, BRANCH, { "ada.ts": "export const ada = 1;\n" }, "By a colleague");
      const pushes = spyPushes();
      expect(await s.click()).toEqual([409, expect.stringContaining(`Someone else pushed to ${BRANCH} of PROJ/app.`)]);
      expect([pushes, await s.at("app", BRANCH), await s.at("lib", NEXT)]).toEqual([[], theirs, null]);
    },
    SLOW,
  );

  for (const when of ["the pre-flight", "the line end repair"])
    test(
      `library-again.md section 3: main of the library gets the new commits during ${when} of the click: the merged row is back, and nothing goes out`,
      async () => {
        const s = await late("submodule", false);
        const wt = await s.libWt();
        let done = false;
        const arrive = async (now: string) => {
          if (done || now !== when) return;
          done = true;
          await git([`--git-dir=${wt.admin}`, "push", "-q", s.bare.lib.remote, `${s.row().head}:refs/heads/main`], { env: wt.env });
          await s.loop.checkBases(s.db, s.task);
        };
        const taskRemote: typeof s.jobs.taskRemote = async (...a) => {
          if (a[1] === "lib") await arrive("the pre-flight");
          return s.jobs.taskRemote(...a);
        };
        const op = createPrOpener({
          review: { ...s.jobs, taskRemote },
          settings: s.settings,
          live: s.live,
          working: s.loop.running,
          matchBase: () => arrive("the line end repair"),
          syncNow: () => {},
        });
        const pushes = spyPushes();
        const rows = [{ taskRepo: s.libId, reviewers: [] }];
        await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows });
        await op.idle(s.task);
        expect([done, s.row().state, s.row().branch, s.row().remote_pr]).toEqual([true, "merged", BRANCH, 101]);
        expect([pushes, s.forge.prs.size]).toEqual([[], 1]);
      },
      SLOW,
    );

  test(
    "library-again.md section 3: the app ends between the pushes and the PR; the next click sends the rest once and opens one PR",
    async () => {
      const s = await late("submodule", false);
      const pushes = spyPushes();
      // The server took the library push, and the app ended before it stored that. The restart ends the step as failed.
      const wt = await s.libWt();
      await git([`--git-dir=${wt.admin}`, "push", "-q", s.bare.lib.remote, `${s.row().head}:refs/heads/${NEXT}`], { env: wt.env });
      const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" });
      endStep(s.db, step, "failed", { sent: s.row().head, lost: true, branch: NEXT });
      const sent = s.part().pushed;
      hook(s, "app", REFUSE);
      const route = key("POST", `${s.forge.path}/pull-requests`);
      const create = s.fake.routes[route] as (r: Request) => Promise<unknown>;
      s.fake.routes[route] = { status: 400, body: { errors: [{ message: "No." }] } };
      expect(await s.click()).toEqual([202]);
      expect([s.row().state, s.row().pushed, s.forge.prs.size]).toEqual(["failed", s.row().head, 1]);
      // The server made the PR of a later try, and the app ended before the answer.
      const body = { title: "PR 2", fromRef: { id: `refs/heads/${NEXT}` }, toRef: { id: "refs/heads/main" } };
      await create(new Request(`${s.fake.url}${s.forge.path}/pull-requests`, { method: "POST", body: JSON.stringify(body) }));
      s.fake.routes[route] = create as never;
      hook(s, "app", "#!/bin/sh\nexit 0\n");
      await s.round2();
      const app = pushOf(s, "app", BRANCH, sent, s.part().head as string);
      expect(pushes).toEqual([app, app]);
      expect([s.row().remote_pr, s.forge.prs.size, await s.at("app", BRANCH)]).toEqual([102, 2, s.part().head]);
    },
    SLOW,
  );

  test(
    "two clicks at the same time open one PR 2; a base check beside the click starts nothing more",
    async () => {
      const s = await late("submodule", false);
      // AC-PRG84: a line of the last push of round 1 is not of PR 2.
      const old = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" });
      endStep(s.db, old, "ok", { movedBack: "Somebody took a commit back." });
      const pushes = spyPushes();
      const ends = await Promise.all([s.click(), s.click(), s.loop.checkBases(s.db, s.task)]);
      expect(ends.slice(0, 2)).toEqual([[202], [409, "The app works on the PRs of this task now. Wait until it is done, then try again."]]);
      expect([pushes.length, creates(s).length, s.row().state, s.row().branch]).toEqual([2, 2, "pr_open", NEXT]);
      expect(s.lib().movedBack).toBeUndefined();
      // A click that comes later finds the open PR.
      expect(await s.click()).toEqual([200]);
    },
    SLOW,
  );

  test(
    "a colleague pushes to the branch of the round between the pushes: app goes out, PR 2 opens, and no commit of the colleague is lost",
    async () => {
      const s = await late("submodule", false);
      const { remote, env } = s.bare.lib;
      const g = (...a: string[]) =>
        Bun.spawnSync(["git", "--git-dir", remote, ...a], { env })
          .stdout.toString()
          .trim();
      let theirs = "";
      spyPushes((ref) => {
        if (theirs || !ref.endsWith(BRANCH)) return;
        const who = ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid"];
        theirs = g(...who, "commit-tree", `${NEXT}^{tree}`, "-p", NEXT, "-m", "By a colleague");
        g("update-ref", `refs/heads/${NEXT}`, theirs);
      });
      await s.round2();
      expect([await s.at("lib", NEXT), await s.at("app", BRANCH), s.forge.prs.size]).toEqual([theirs, s.part().head, 2]);
      expect(theirs).toHaveLength(40);
      await s.loop.checkBases(s.db, s.task);
      // AC-LG54: the commit is on the branch of the round, so "Get their commits" brings it.
      const theirsOf = () => s.dto().bases.find((b) => b.taskRepo === s.libId)?.theirs;
      expect(theirsOf()).toMatchObject({ count: 1, newest: [{ title: "By a colleague" }] });
      expect(await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, "branch")).toMatchObject({ status: 202 });
      await s.loop.idle(s.task);
      expect([s.blocked(), s.row().head, s.row().pushed]).toEqual([null, theirs, theirs]);
      await s.loop.checkBases(s.db, s.task);
      expect(theirsOf()).toBeUndefined();
    },
    SLOW,
  );

  for (const files of [[], ["src/ada.ts"]])
    test(
      `AC-LG63, AC-LG65: a colleague points app at a newer commit of main of the library${files.length ? " and changes a file" : ""}: Get their commits comes before the click, and its stop names the two clicks that work`,
      async () => {
        const s = await late("submodule", true);
        const newer = await remoteCommit(s.bare.lib, "main", { "z.c": "int z;\n" }, "By a colleague");
        const texts = Object.fromEntries(files.map((f) => [f, "export const ada = 1;\n"]));
        await remoteCommit(s.bare.app, BRANCH, { lib: { gitlink: newer }, ...texts }, "Take the new library");
        await s.loop.checkBases(s.db, s.task);
        const main = () => shownView(s.dto(), null, { runner: "Claude", forge: "Bitbucket", tracker: "Jira", now: 1 }).view;
        expect([s.needs(), main().primary?.label]).toEqual([["theirs"], "Get their commits"]);
        const run = async (from?: "branch") => {
          expect(await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, from)).toMatchObject({ status: 202 });
          await s.loop.idle(s.task);
          return s.blocked()?.text;
        };
        const clicks = 'Click "Leave it" in More, then "Update from main", then "Get their commits".';
        expect(await run("branch")).toEndWith(
          `points lib at a commit that the PROJ/lib task branch does not contain. ${clicks} The branch is as it was.`,
        );
        expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "leave" }).status).toBe(200);
        await s.loop.checkBases(s.db, s.task);
        expect(main().more.map((x) => x.label)).toContain("Update from main");
        expect([await run(), await run("branch")]).toEqual([undefined, undefined]);
        await s.loop.checkBases(s.db, s.task);
        expect([s.needs(), main().primary?.kind]).toEqual([["late-pr"], "open-pr"]);
        await s.round2();
        // The library of the pushed app has the commit of the colleague and the new change.
        const lib = await s.at("lib", NEXT);
        expect((await git(["--git-dir", s.bare.app.remote, "rev-parse", `${BRANCH}:lib`], { env: s.bare.app.env })).trim()).toBe(
          lib as string,
        );
        expect((await shown(s, NEXT)).diff).toEqual(CHANGE("int lib = 2;", "int lib = 3;"));
        const names = await git(["--git-dir", s.bare.lib.remote, "ls-tree", "--name-only", NEXT], { env: s.bare.lib.env });
        expect(names.split("\n")).toContain("z.c");
      },
      SLOW,
    );

  test(
    "AC-LG41: the main PR merged first, also only on the server: app gets no push, PR 2 opens, and its merge ends the task",
    async () => {
      const s = await late("submodule", false);
      const app = await s.at("app", BRANCH);
      s.appForge.merge(101, { activity: app as string });
      const pushes = spyPushes();
      await s.round2();
      expect(pushes).toEqual([pushOf(s, "lib", NEXT, null, s.row().head)]);
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
      expect([s.t().state, await s.at("app", BRANCH)]).toEqual(["ready", app]);
      await s.merge(true);
      await s.cycle();
      await s.until(() => s.t().state === "done", "the task does not end");
      expect(pushes).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "AC-LG62: the last open PR merges while Claude changes the library: the task stays open, its next PR opens, and the merge ends the task",
    async () => {
      const s = await opened("submodule", { "implement:instruct": [{ writes: [{ path: "repo/lib/lib.c", text: THREE }] }] });
      await s.merge(false);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      const running = () => s.steps().some((x) => x.state === "running" || x.state === "waiting");
      expect(await s.post("/instructions", { part: s.part().id, text: "Change lib." })).toBe(202);
      s.appForge.merge(101, { activity: (await s.at("app", BRANCH)) as string });
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
      expect(s.t().state).toBe("ready");
      await s.until(() => s.row().state === "changed" && !running(), "no round");
      expect([s.t().state, s.needs(), s.row().branch]).toEqual(["ready", ["late-pr"], NEXT]);
      await s.round2();
      await s.merge(true);
      await s.cycleUntil(() => s.t().state === "done", "the task does not end");
    },
    SLOW,
  );

  test(
    "AC-LG62: work without a commit in the folder of a merged part keeps the task open, also after the last checklist row; without it, the task ends by itself",
    async () => {
      const s = await opened("submodule");
      await s.merge(false);
      await s.cycle();
      await s.until(() => s.row().state === "merged", "no merge");
      await s.point();
      const file = join((await s.libWt()).repo, "lib.c");
      const old = readFileSync(file, "utf8");
      writeFileSync(file, THREE);
      const item = s.db
        .query("INSERT INTO task_external (task, ord, kind, title, created_at) VALUES ($t, 1, 'other', 'Tell the team.', 1) RETURNING id")
        .get({ t: s.task }) as { id: number };
      s.appForge.merge(101, { activity: s.part().pushed as string });
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
      expect(await s.post(`/external/${item.id}`, { action: "done" })).toBe(200);
      const hold = () => s.dto().parts[0]?.hold?.text;
      await s.cycleUntil(() => hold() !== undefined, "no reason");
      const { view } = shownView(s.dto(), null, { runner: "Claude", forge: "Bitbucket", tracker: "Jira", now: 1 });
      expect([s.t().state, s.needs()]).toEqual(["ready", ["uncommitted"]]);
      expect(view.status).toEndWith(
        `has changes in the folder ${dirname(dirname(file))} that no commit holds. Undo them, or finish the task.`,
      );
      writeFileSync(file, old);
      // An app stop loses no end: the open step of before belongs to no driver.
      insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      expect(s.t().state).toBe("ready");
      recoverTasks(s.db);
      const next = s.start();
      await s.cycleUntil(() => s.t().state === "done", "the task does not end", next);
    },
    SLOW,
  );

  // The library PR merged, and the main repository points at it. hand: a commit by hand in the folder of the main repository.
  const ending = async () => {
    const s = await opened("submodule");
    await s.merge(false);
    await s.cycle();
    await s.until(() => s.row().state === "merged", "no merge");
    await s.point();
    const wt = await s.wt();
    const g = async (...a: string[]) =>
      (await git(["-C", wt.repo, "-c", "user.name=U", "-c", "user.email=u@example.invalid", ...a], { env: wt.env })).trim();
    const hand = async (file = "hand.txt") => {
      writeFileSync(join(wt.repo, file), "by hand\n");
      await g("add", file);
      await g("commit", "-q", "-m", "By hand");
    };
    const mainMerged = async (activity = s.part().pushed as string) => {
      s.appForge.merge(101, { activity });
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
    };
    const hold = () => s.dto().parts[0]?.hold?.text;
    return { ...s, folder: wt.repo, g, hand, mainMerged, hold };
  };
  const LOST = "If you need them, push them with git to a new branch. Then finish the task.";

  test(
    "AC-PRG334: the merge of the last part asks for the folder of an earlier part again",
    async () => {
      const s = await opened("alone");
      const { base_commit: base } = s.t() as { base_commit: string };
      const o = { dataDir: s.dataDir, db: s.db, project: "PROJ", repo: "app", task: s.task, ord: 0, branch: "feature/zero", base };
      const w = await openWorktree(o);
      writeFileSync(join(w.repo, "mine.txt"), "the only copy\n");
      s.db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, head, pushed, base_commit, created_at, updated_at)
          VALUES ($t, 0, 'part', 'Zero', 'feature/zero', 'main', 'merged', $b, $b, $b, 1, 1)`)
        .run({ t: s.task, b: base });
      await s.merge(false);
      await s.cycleUntil(() => s.dto().parts.every((p) => p.state === "merged"), "the second part does not end");
      await s.loop.checkBases(s.db, s.task);
      expect([s.t().state, s.dto().parts[0]?.hold?.text]).toEqual([
        "ready",
        `PROJ/app has changes in the folder ${w.repo} that no commit holds. Undo them, or finish the task.`,
      ]);
      rmSync(join(w.repo, "mine.txt"));
      await s.cycleUntil(() => s.t().state === "done", "the task does not end");
    },
    SLOW,
  );

  test(
    "AC-PRG338: a base check that still reads the server changes no part of a task that the user ends, so Undo works",
    async () => {
      const s = await opened("alone");
      // The PR has a commit by hand, so the check compares the folder with the server.
      writeFileSync(join((await s.libWt()).repo, "hand.c"), "int hand;\n");
      await s.inLib("add", "hand.c");
      await s.inLib("commit", "-q", "-m", "By hand");
      await s.inLib("push", "-q", s.bare.lib.remote, `HEAD:refs/heads/${s.row().branch}`);
      await s.merge(false);
      const { taskRemote } = s.jobs;
      let go = () => {};
      let reads = 0;
      const gate = new Promise<void>((r) => {
        go = r;
      });
      s.jobs.taskRemote = async (...a) => {
        reads++;
        await gate;
        return taskRemote(...a);
      };
      await s.cycle();
      await s.until(() => reads > 0 && s.row().state === "merged", "no base check");
      const before = s.part().state;
      expect(await s.post("/close", { as: "finished" })).toBe(200);
      const { version } = s.t();
      go();
      expect(await s.post("/base-check")).toBe(200);
      expect([s.t().version, s.part().state]).toEqual([version, before]);
      expect(await s.post("/reopen")).toBe(200);
    },
    SLOW,
  );

  test(
    "AC-PRG335: a commit by hand in the folder of a merged part keeps the task open, and Finish ends it",
    async () => {
      const s = await ending();
      await s.hand();
      await s.mainMerged();
      await s.cycleUntil(() => s.hold() !== undefined, "no reason");
      expect([s.t().state, s.hold()]).toEqual(["ready", `PROJ/app has commits in the folder ${s.folder} that main does not have. ${LOST}`]);
      expect(await s.post("/close", { as: "finished" })).toBe(200);
      expect(s.t().state).toBe("done");
    },
    SLOW,
  );

  test.each(["a commit", "a change"])(
    "AC-PRG335: a folder with a detached HEAD and %s keeps the task open, until the folder is on its branch without it",
    async (what) => {
      const s = await ending();
      await s.g("switch", "-q", "--detach");
      if (what === "a commit") await s.hand();
      else writeFileSync(join(s.folder, "hand.txt"), "by hand\n");
      await s.mainMerged();
      await s.cycleUntil(() => s.hold() !== undefined, "no reason");
      const has = what === "a commit" ? "commits that main does not have" : "changes that no commit holds";
      expect([s.t().state, s.hold()]).toEqual([
        "ready",
        `The folder of PROJ/app is not on the branch ${BRANCH}. The folder ${s.folder} has ${has}. ${LOST}`,
      ]);
      if (what === "a change") rmSync(join(s.folder, "hand.txt"));
      await s.g("switch", "-q", BRANCH);
      await s.cycleUntil(() => s.t().state === "done", "the task does not end");
    },
    SLOW,
  );

  // later: main then changes the same lines, so a comparison of the files does not show the commit.
  test.each([
    ["merge", false, false],
    ["squash", true, false],
    ["rebase", "rebase", false],
    ["squash, then a new change of the same file", true, true],
  ] as const)(
    "AC-PRG335: a commit by hand that the target branch got with the PR holds no task (%s)",
    async (_, squash, later) => {
      const s = await ending();
      await s.hand();
      const head = await s.g("rev-parse", "HEAD");
      await s.g("push", "-q", s.bare.app.remote, `HEAD:refs/heads/${BRANCH}`);
      const m = await forgeMerge(s.bare.app, { target: "main", source: BRANCH, squash });
      if (later) await remoteCommit(s.bare.app, "main", { "hand.txt": "a colleague\n" });
      const pr = s.appForge.prs.get(101);
      if (!pr) throw new Error("No open PR.");
      pr.fromRef.latestCommit = head;
      await s.mainMerged(m.commit);
      expect(s.part().head).not.toBe(head);
      await s.cycleUntil(() => s.t().state === "done", "the task does not end");
    },
    SLOW,
  );

  test(
    "AC-PRG335: a commit by hand that came to the target branch without the PR holds no task",
    async () => {
      const s = await ending();
      await s.hand();
      await s.mainMerged();
      await s.cycleUntil(() => s.hold() !== undefined, "no reason");
      await s.g("push", "-q", s.bare.app.remote, "HEAD:refs/heads/by-hand");
      await forgeMerge(s.bare.app, { target: "main", source: "by-hand", squash: true });
      await s.cycleUntil(() => s.t().state === "done", "the task does not end");
    },
    SLOW,
  );

  test(
    "AC-LG41: the main PR merged, and the library after a squash still has the merged commits: the text gives the commands, and the pushed branch has only the new change",
    async () => {
      const s = await opened("added");
      await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
      await s.more({ "lib.c": THREE });
      await s.merge(true);
      await s.round();
      s.appForge.merge(101, { activity: (await s.at("app", BRANCH)) as string });
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
      const [status, text] = await s.click();
      const wt = await s.libWt();
      const m =
        /^(.+) of PROJ\/lib has commits that its next PR must not show\. The app cannot update \1, because the main PR merged\. Run git (rebase --onto \w+ \w+) in the folder of PROJ\/lib\. Then push HEAD to a new branch (\S+), and open its PR in Bitbucket\. Then finish the task\.$/.exec(
          String(text),
        );
      expect([status, m?.[1], m?.[3], text]).toEqual([409, BRANCH, NEXT, expect.any(String)]);
      await s.inLib(...(m?.[2] ?? "").split(" "));
      await s.inLib("push", "-q", s.bare.lib.remote, `HEAD:refs/heads/${m?.[3]}`);
      expect(await shown(s, NEXT)).toEqual({ commits: [MORE], diff: CHANGE("int lib = 2;", "int lib = 3;") });
      expect((await git(["-C", wt.repo, "branch", "--show-current"], { env: wt.env })).trim()).toBe(BRANCH);
    },
    SLOW,
  );

  test(
    "AC-WAR39 in a round: the main PR merged, and a colleague pushed to the branch of PR 2: after a merge by hand the push goes on",
    async () => {
      const s = await late("submodule", false);
      await s.round2();
      s.appForge.merge(101, { activity: (await s.at("app", BRANCH)) as string });
      await s.cycle();
      await s.until(() => s.part().state === "merged", "the main PR does not end");
      const pr = s.row();
      // As after a declined PR that somebody removed: the row has its commits on the server and no PR.
      s.db.query("UPDATE task_pr SET pr = NULL, remote_pr = NULL, state = 'pushed' WHERE id = $id").run({ id: pr.id });
      const theirs = await remoteCommit(s.bare.lib, NEXT, { "ada.c": "int ada;\n" }, "By a colleague");
      expect(await s.click()).toEqual([409, expect.stringContaining(`Someone else pushed to ${NEXT} of PROJ/lib.`)]);
      await s.inLib("fetch", "-q", s.bare.lib.remote, theirs);
      await s.inLib("merge", "-q", "--ff-only", theirs);
      expect(await s.click()).toEqual([202]);
      expect([s.row().remote_pr, await s.at("lib", NEXT)]).toEqual([102, theirs]);
    },
    SLOW,
  );

  test(
    "AC-LG55: the verdicts on the comments of PR 1 stay with the task when the round starts",
    async () => {
      const s = await opened("alone");
      const { pr } = s.row();
      const { id: run } = s.db
        .query(
          `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
          VALUES ($pr, 'reply', 'general', '', '7', 'a', 'b', 'completed', 1, 1) RETURNING id`,
        )
        .get({ pr }) as { id: number };
      const payload = { action: "reply", body: "b", reason: "r", evidenceStatus: "code", replyTo: 7, thread: 7, judgement: "valid" };
      s.db.query("INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'b', 'new', 7)").run({
        run,
        p: JSON.stringify(payload),
      });
      const task = () => [taskSorts(s.db, s.task), liveTaskPart(s.db, pr as number), buildRecord(s.db, s.part().id).text];
      const before = task();
      expect(before).toMatchObject([[{ run }], { task: s.task }, expect.stringContaining("### Sort of PR #101 of PROJ/lib")]);
      await s.more({ "lib.c": THREE });
      await s.merge(false);
      await s.round();
      expect(task()).toEqual(before);
    },
    SLOW,
  );

  test(
    "AC-LG23, AC-LG25 in a round: PR 2 is declined, Claude takes its change back, the PR opens again, and the next change goes into it",
    async () => {
      const lib = (n: number) => ({ writes: [{ path: "repo/lib/lib.c", text: `int lib = ${n};\n` }], implement: implement() });
      const s = await late("submodule", false, { "implement:instruct": [lib(2), lib(5)] });
      const { base_commit: merged } = s.row();
      const pushes = spyPushes();
      await s.round2();
      const two = s.row().head;
      const set = async (state: "OPEN" | "DECLINED") => {
        const pr = s.forge.prs.get(102);
        if (!pr) throw new Error("No PR 2.");
        Object.assign(pr, { state, open: state === "OPEN", closed: state !== "OPEN", updatedDate: pr.updatedDate + 1 });
        // A new engine reads a closed PR again at once.
        await s.start()();
        await s.until(() => s.row().state === (state === "OPEN" ? "pr_open" : "declined"), `PR 2 is not ${state}`);
      };
      const tell = async (text: string) => {
        expect(s.loop.instruct(s.db, s.task, { version: s.t().version, part: s.part().id, text }).status).toBe(202);
        await s.loop.idle(s.task);
        expect(s.blocked()).toBeNull();
      };
      const push = () => s.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      await set("DECLINED");
      await tell("Take the lib change back.");
      // The branch goes back to the start of the round, and PR 2 stays the PR of the round.
      expect(s.row()).toMatchObject({ state: "declined", branch: NEXT, head: merged, pushed: two, remote_pr: 102 });
      expect(await push()).toMatchObject({ status: 202 });
      await set("OPEN");
      await tell("Change lib in another way.");
      expect(await push()).toMatchObject({ status: 202 });
      const { head } = s.row();
      expect(pushes.filter((a) => a.includes(s.bare.lib.remote))).toEqual([
        pushOf(s, "lib", NEXT, null, two),
        pushOf(s, "lib", NEXT, two, head),
      ]);
      expect([await s.at("lib", NEXT), await s.at("app", BRANCH)]).toEqual([head, s.part().head]);
      expect((await shown(s, NEXT)).diff).toEqual(CHANGE("int lib = 2;", "int lib = 5;"));
    },
    SLOW,
  );

  test(
    "AC-LG47: the PR grant pushes nothing and opens no PR of a round, also while the main PR is not open",
    async () => {
      const s = await late("submodule", false);
      const w = wire(s as never);
      setGrant(s as never, true);
      const pushes = spyPushes();
      const grant = async () => {
        w.grant.check(s.task);
        await w.rest();
        return [pushes, creates(s).length];
      };
      expect(await grant()).toEqual([[], 1]);
      s.db.query("UPDATE task_part SET state = 'self_reviewed', pr = NULL, remote_pr = NULL").run();
      s.db.query("UPDATE task SET state = 'implementing'").run();
      expect(await grant()).toEqual([[], 1]);
    },
    SLOW,
  );

  // The branches of the library server that have the commit that app points at, on the server and in the folder. "" for a missing commit.
  const linked = async (s: S) => {
    const link = await s.at("app", `${BRANCH}:lib`);
    return [link === (await s.libWt().then(() => s.row().head)), await s.remote("branch", "--contains", link as string).catch(() => "")];
  };
  const pushNow = async (s: S) => {
    const r = await s.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
    await s.op.idle(s.task);
    return [r.status, "error" in r ? r.error : null];
  };
  const missing = (s: S) =>
    `Nothing was pushed. PROJ/app points at commit ${s.row().head?.slice(0, 12)} of PROJ/lib, which is not on the server. Click "Point PROJ/app at the merged commit".`;
  // The click on "Point PROJ/app at the merged commit", and the confirm of the commits that it leaves out.
  const pointAt = async (s: S) => {
    const old = s.row().head;
    const first = await s.op.pointer(s.db, s.task, s.row().id, { version: s.t().version });
    const leave = "leave" in first ? first.leave : undefined;
    if (first.status === 409)
      expect((await s.op.pointer(s.db, s.task, s.row().id, { version: s.t().version, leave: leave?.head })).status).toBe(202);
    await s.op.idle(s.task);
    const notes = s
      .steps()
      .findLast((x) => x.item === "pointer")
      ?.detail.notes.join(" ");
    expect(notes).toContain(`The task left out 1 commit of lib. The old head ${old} is at refs/rl/task/`);
    expect([s.row().state, s.row().pointer_state, s.lib().error, s.needs()]).toEqual(["merged", "merged_commit", null, []]);
    expect(await linked(s)).toEqual([true, expect.stringContaining("main")]);
    // The commits that the click asked for.
    return leave?.count ?? 0;
  };

  test(
    "AC-LG56: Update from main, the library PR merges before the push: app does not go out before the pointer moved",
    async () => {
      const s = await opened("submodule");
      await remoteCommit(s.bare.lib, "main", { "other.c": "int other;\n" }, "By a colleague");
      s.checked();
      await s.update();
      const merge = await s.merge(false);
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      expect([s.row().state, s.row().pointer_state, s.needs()]).toEqual(["merged", "task_branch", ["pointer"]]);
      const pushes = spyPushes();
      expect([await pushNow(s), pushes]).toEqual([[409, missing(s)], []]);
      // The merge of main has no edit of its own, so the click asks nothing.
      expect([await pointAt(s), s.row().head]).toEqual([0, merge]);
    },
    SLOW,
  );

  // round: the new change started its round before main got it.
  for (const round of [false, true])
    test(
      `AC-LG56: main of the library gets the new change as another commit${round ? " during the round, also with a failed read and two checks at once" : ""}: app does not go out before the pointer moved`,
      async () => {
        const s = await opened("submodule");
        await s.merge(true);
        await s.cycle();
        await s.until(() => s.row().state === "merged", "no merge");
        await s.point();
        await s.more({ "lib.c": THREE });
        // library-again.md section 3: the next base check comes first, so no push of app is on offer.
        expect([otherState(s.lib()), s.needs()]).toEqual(["again", []]);
        if (round) await s.round();
        const tip = await remoteCommit(s.bare.lib, "main", { "lib.c": THREE }, "By hand");
        if (round) {
          const { state, head, earlier_json } = s.row();
          renameSync(s.bare.lib.remote, `${s.bare.lib.remote}-away`);
          await s.loop.checkBases(s.db, s.task);
          expect(s.row()).toMatchObject({ state, head, earlier_json });
          renameSync(`${s.bare.lib.remote}-away`, s.bare.lib.remote);
          await Promise.all([s.start()(), s.cycle(), s.loop.checkBases(s.db, s.task)]);
        } else await s.cycle();
        await s.loop.checkBases(s.db, s.task);
        expect(s.row()).toMatchObject({
          state: "merged",
          branch: BRANCH,
          remote_pr: 101,
          pointer_state: "task_branch",
          earlier_json: null,
        });
        expect(s.needs()).toEqual(["pointer"]);
        const pushes = spyPushes();
        expect([await pushNow(s), pushes]).toEqual([[409, missing(s)], []]);
        const w = wire(s as never);
        setGrant(s as never, true);
        w.grant.check(s.task);
        await w.rest();
        setGrant(s as never, false);
        expect(pushes).toEqual([]);
        // The base branch has the change only from this commit on.
        expect([await pointAt(s), s.row().head]).toEqual([1, tip]);
      },
      SLOW,
    );

  test(
    "AC-LG57: the server of the library loses the branch between the pushes, or the app cannot read it: app does not go out",
    async () => {
      const s = await late("submodule", false);
      const app = await s.at("app", BRANCH);
      let lost = false;
      const taskRemote: typeof s.jobs.taskRemote = async (...a) => {
        if (a[1] === "app" && !lost && (await s.at("lib", NEXT))) {
          lost = true;
          await s.remote("update-ref", "-d", `refs/heads/${NEXT}`);
        }
        return s.jobs.taskRemote(...a);
      };
      const opener = (review: typeof s.jobs) =>
        createPrOpener({ review, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
      const op = opener({ ...s.jobs, taskRemote });
      await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: [{ taskRepo: s.libId, reviewers: [] }] });
      await op.idle(s.task);
      expect([lost, await s.at("app", BRANCH)]).toEqual([true, app]);
      const text = (x: string) => [409, expect.stringContaining(x)];
      expect(await pushNow({ ...s, op })).toEqual(text("which is not on the server"));
      const away = opener({
        ...s.jobs,
        taskRemote: async (...a) => {
          if (a[1] === "lib") throw new Error("No access.");
          return s.jobs.taskRemote(...a);
        },
      });
      expect((await pushNow({ ...s, op: away }))[0]).toBe(409);
      expect(await s.at("app", BRANCH)).toBe(app);
    },
    SLOW,
  );

  test(
    "AC-LG58: the squash merge before the update, and the round after it: Undo is refused, and PR 2 has only the new change",
    async () => {
      const s = await opened("submodule");
      s.checked();
      await s.more({ "n.c": "int n;\n" });
      s.checked();
      await s.merge(true);
      await s.update();
      await s.round();
      expect(s.dto().canUndoUpdate).toBe(false);
      expect(await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({
        status: 409,
        error: "The PR of PROJ/lib merged after the update, and its next PR started. Undo works only before that.",
      });
      await s.loop.checkBases(s.db, s.task);
      // The update merged main, so the old commit stays in the list, and the change of the PR does not have it.
      await s.round2();
      const files = await s.remote("diff", "--name-only", `main...${NEXT}`);
      expect([files, await s.remote("show", `${NEXT}:lib.c`)]).toEqual(["n.c", "int lib = 2;"]);
    },
    SLOW,
  );

  // back: Claude or the user takes the change back. main: the new base branch gets it as another commit, with or without the merge of PR 1.
  for (const [how, has] of [
    ["back", false],
    ["main", true],
    ["main", false],
    ["early", false],
  ] as const)
    test(
      `AC-LG60: the base branch changes ${how === "early" ? "before" : "during"} a round, ${how === "back" ? "and the change is taken back" : `then the new one gets the change, ${has ? "with" : "without"} the merge of PR 1`}: the merged row is back, and app can go out`,
      async () => {
        const back = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 2;\n" }], implement: implement() };
        const s = await opened("submodule", { "implement:instruct": [back] });
        const release = await s.remote("rev-parse", "main");
        await s.merge(false);
        await s.cycle();
        await s.until(() => s.row().state === "merged", "no merge");
        await s.point();
        const { base_commit: merged } = s.row();
        await s.more({ "lib.c": THREE }, APP);
        if (how !== "early") await s.round();
        await s.remote("update-ref", "refs/heads/release", has ? merged : release);
        // The writes of the click on another base branch (loop.ts repoBranch and prBranch).
        s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id: s.libId });
        s.db.query("UPDATE task_pr SET base_branch = 'release' WHERE state <> 'merged'").run();
        if (how === "back") {
          const v = { version: s.t().version, part: s.part().id };
          expect(s.loop.instruct(s.db, s.task, { ...v, text: "Take the lib change back." }).status).toBe(202);
          await s.loop.idle(s.task);
        } else await remoteCommit(s.bare.lib, "release", { "lib.c": THREE }, "By hand");
        await s.cycle();
        await s.loop.checkBases(s.db, s.task);
        expect(s.row()).toMatchObject({ state: "merged", branch: BRANCH, remote_pr: 101, earlier_json: null });
        if (how === "back") {
          // main has that commit, so app needs no click.
          expect([s.row().pointer_state, s.lib().baseBranch, s.needs()]).toEqual(["merged_commit", "main", ["push"]]);
          expect(await pushNow(s)).toEqual([202, null]);
          expect(await s.at("app", `${BRANCH}:lib`)).toBe(merged);
          return;
        }
        expect([s.row().pointer_state, s.needs()]).toEqual(["task_branch", ["pointer"]]);
        if (!has) {
          // Without the change in release, the click never points app at its head.
          const tip = (await s.at("lib", "release")) as string;
          await s.remote("update-ref", "refs/heads/release", release);
          await s.op.pointer(s.db, s.task, s.row().id, { version: s.t().version });
          await s.op.idle(s.task);
          expect([s.lib().error, s.row().pointer_state]).toEqual([expect.stringContaining("is not on release of PROJ/lib"), "task_branch"]);
          expect(await s.at("app", `${BRANCH}:lib`)).toBe(merged);
          await s.remote("update-ref", "refs/heads/release", tip);
        }
        const first = await s.op.pointer(s.db, s.task, s.row().id, { version: s.t().version });
        const leave = "leave" in first ? first.leave?.head : undefined;
        expect((await s.op.pointer(s.db, s.task, s.row().id, { version: s.t().version, leave })).status).toBe(202);
        await s.op.idle(s.task);
        expect([s.lib().error, s.row().pointer_state]).toEqual([null, "merged_commit"]);
        expect(await s.at("app", `${BRANCH}:lib`)).toBe(await s.at("lib", "release"));
      },
      SLOW,
    );

  test(
    "AC-LG59: the user picked another base branch after PR 1 merged into main: PR 2 brings both changes into it",
    async () => {
      const s = await opened("submodule");
      await s.remote("update-ref", "refs/heads/release", "main");
      await s.merge(true);
      await s.cycle();
      await s.loop.checkBases(s.db, s.task);
      s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id: s.libId });
      await s.more({ "n.c": "int n;\n" });
      await s.round();
      expect([s.picked(), s.lib().baseBranch]).toEqual([false, "release"]);
      await s.round2();
      expect(await s.remote("show", `${NEXT}:lib.c`)).toBe("int lib = 2;");
      expect((await s.remote("log", "--format=%s", `release..${NEXT}`)).split("\n")).toHaveLength(2);
    },
    SLOW,
  );
});
