// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/library-again.md, package LA1: the start of a new round of a library after its PR merged. Temp bare remotes, the fake
// Bitbucket, the fake CLI, and the real sync engine and routes. The clicks of PR 2 are package LA2, so round2 writes the rows of a PR 2 as
// the click will. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { cachePath } from "../../src/server/review/workspace";
import { createSyncEngine } from "../../src/server/sync/engine";
import { roundsDue } from "../../src/server/tasks/gates";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { createPrOpener } from "../../src/server/tasks/pr";
import { sentBranches } from "../../src/server/tasks/repos";
import { rowDto, taskDto } from "../../src/server/tasks/tasks";
import type { Worktree } from "../../src/server/tasks/worktree";
import { otherState, repoHold } from "../../src/shared/task-status";
import { forgeMerge, key } from "../support/fake-bitbucket";
import { addedTask, BRANCH, cleanup, implement, multiTask, openNextPr, remoteCommit, SLOW } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/repos", "tasks/gates", "tasks/implement", "sync/engine"])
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
          more: (text: Record<string, string>) => x.commitMore(Object.fromEntries(Object.entries(text).map(([p, t]) => [`lib/${p}`, t]))),
        }))
      : await addedTask({ built: place === "alone" ? "lib" : true, seq }).then((x) => ({
          ...x,
          bare: { app: x.appRepo, lib: x.lib },
          forge: x.forges.lib,
          appForge: x.forges.app,
          more: (lib: Record<string, string>) => x.commitMore({ lib }),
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
  const start = () => {
    const sync = createSyncEngine({ settings: s.settings, live: s.live });
    createApp({ port: 7317, token: "session", live: s.live, settings: s.settings, review: s.jobs, sync });
    stops.push(() => sync.stop());
    return () => sync.syncNow();
  };
  const cycle = start();
  const until = async (f: () => boolean, what: string) => {
    for (const end = Date.now() + 60_000; !f(); await Bun.sleep(25))
      if (Date.now() > end) throw new Error(`Timed out: ${what}. ${JSON.stringify([row(), s.part(), s.t().state, s.blocked()])}`);
  };
  // library-again.md: the round starts in the cycle, not by another click.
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
  const round2 = () => openNextPr(s, s.part().id, s.bare.lib, s.forge);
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
    ...{ round2, needs },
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
          const entry = { pr: old.pr, remotePr: old.remote_pr, branch: BRANCH, pushed: old.pushed, pointer: "task_branch" };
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
        expect(JSON.parse(s.row().earlier_json as string)[0].pointer).toBe("merged_commit");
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
      endStep(s.db, lost, "failed", { sent: late.head, lost: true });
      expect(sentBranches(s.db, s.task, { project: "PROJ", repo: "lib" }, false)).toEqual([`${BRANCH}-2`]);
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
        text: "The app could not read main of PROJ/lib. It tries again after each sync. If you have no access any more, close the task.",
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
      await s.until(() => s.part().state === "merged", "the part does not end");
      await s.cycle();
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
      await s.until(() => s.part().state === "merged", "the part does not end");
      await s.cycle();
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
      // The app does not know that pin, so the click for the pointer still comes.
      expect(s.needs()).toEqual(["pointer"]);
      await s.point();
      expect(await pin()).toBe(merged);
    },
    SLOW,
  );
});
