// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md AC-PRG174, AC-PRG179, AC-PRG180, AC-PRG183 to AC-PRG185, and AC-PRG187: the ways by hand of "Get their commits" and "Update from <base>" end in a state
// that the app knows. Temp bare remotes stand in for the server.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { taskDto } from "../../src/server/tasks/tasks";
import { type Worktree, wtGit } from "../../src/server/tasks/worktree";
import {
  commitHand,
  commitMine,
  get,
  lib,
  libTree,
  MINE,
  offers,
  pushedMulti,
  pushedTask,
  refused,
  THEIRS,
  version,
} from "./get-commits-fixture";
import { allRows, remoteHead, wire } from "./grant-fixture";
import { BRANCH, builtTask, cleanup, headOf, remoteCommit, SLOW, until, WHO, write } from "./update-fixture";

console.log(`get-commits-hand.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/loop", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof builtTask>>;
type Any = Pick<S, "loop" | "db" | "task" | "part" | "t">;
const ids = ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`];
const nothing = { "implement:resolve": [{ writes: [] }] } as never;
// The clicks that each way by hand names: "Stop" in More, "Continue", and "Run the checks again" in More.
const record = async (s: Any, stopped = true) => {
  if (stopped) {
    expect(s.loop.stop(s.db, s.task, version(s)).status).toBe(200);
    await s.loop.idle(s.task);
    expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
    await s.loop.idle(s.task);
  }
  expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part: s.part().id }).status).toBe(202);
  await s.loop.idle(s.task);
};
const fromBase = async (s: Any) => {
  const r = await s.loop.update(s.db, s.task, s.part().id, version(s));
  await s.loop.idle(s.task);
  return "error" in r ? [r.status, r.error] : [r.status];
};
// "Run the checks again" needs a part with a check row, as each real build gives it.
const checked = async (s: S) => {
  await remoteCommit(s.r, BRANCH, { "first.txt": "1\n" });
  expect(await get(s)).toEqual([202]);
};
const merge = (w: Worktree, commit: string) => wtGit(w, [...ids, "merge", "-q", "--no-ff", "-m", "Merge by hand", commit]).catch(() => "");
const push = async (s: Awaited<ReturnType<typeof pushedMulti>>) => {
  const { prs } = wire(s);
  const r = await prs.openRows(s.db, s.task, s.part().id, { ...version(s), rows: allRows(s) });
  await prs.idle(s.task);
  return "error" in r ? [r.status, r.error] : [r.status];
};
const changed = async (s: S, base: string) => {
  const rows = (await wtGit(await s.wt(), ["diff", "--numstat", base, "HEAD"])).trim().split("\n");
  return rows.reduce((n, l) => n + Number(l.split("\t")[0]) + Number(l.split("\t")[1]), 0);
};

test(
  "AC-PRG179: after a merge by hand of a branch into which the colleague merged the base, the base commit moves and the size counts the task only",
  async () => {
    const s = await pushedTask({ seq: nothing });
    await checked(s);
    await commitMine(s, MINE);
    const base = await remoteCommit(s.r, "main", { "base.txt": "line\n".repeat(300) }, "Base 1");
    const tip = await s.r.g(["rev-parse", `refs/heads/${BRANCH}`]);
    const tree = (await s.r.g(["merge-tree", "--write-tree", tip, base])).split("\n")[0] as string;
    await s.r.g(["update-ref", `refs/heads/${BRANCH}`, await s.r.g(["commit-tree", tree, "-p", tip, "-p", base, "-m", "Sync branch"])]);
    const server = await remoteCommit(s.r, BRANCH, THEIRS);
    expect(await get(s)).toEqual([202]);
    expect(s.blocked()?.text).toContain(`run git merge ${server.slice(0, 12)} in the folder`);
    const w = await s.wt();
    await wtGit(w, [...ids, "merge", server.slice(0, 12)]).catch(() => "");
    await commitHand(w, { "src/feature.ts": "export const feature = 'works for both';\n" });
    await record(s);
    expect([s.blocked(), s.part().head, offers(s)]).toEqual([null, await headOf(w), [0]]);
    expect([s.t().base_commit, s.part().lines]).toEqual([base, await changed(s, base)]);
    expect(await fromBase(s)).toEqual([409, "main has no new commits."]);
  },
  SLOW,
);

test(
  "AC-PRG174: the way by hand of a stopped update from the base works too, and that update then has nothing to do",
  async () => {
    const s = await pushedTask({ seq: nothing });
    await checked(s);
    await commitMine(s, { "README.md": "my text\n" });
    const base = await remoteCommit(s.r, "main", { "README.md": null, "base.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    expect(s.blocked()?.text).toContain(`main deleted it. To merge by hand, run git merge ${base.slice(0, 12)} in the folder`);
    const w = await s.wt();
    await wtGit(w, [...ids, "merge", base.slice(0, 12)]).catch(() => "");
    await write(w, { "README.md": null });
    await commitHand(w, {});
    await record(s);
    expect([s.blocked(), s.t().base_commit, s.part().head]).toEqual([null, base, await headOf(w)]);
    expect(existsSync(join(w.repo, "README.md"))).toBe(false);
    expect(await fromBase(s)).toEqual([409, "main has no new commits."]);
  },
  SLOW,
);

test(
  "AC-PRG180: the user merged the commits in the folder already: the reason says how the app takes them, and that way works",
  async () => {
    const s = await pushedTask();
    await checked(s);
    const server = await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" });
    await s.loop.checkBases(s.db, s.task);
    const w = await s.wt();
    await wtGit(w, ["merge", "--ff-only", server]);
    expect([offers(s), await get(s)]).toEqual([[1], [202]]);
    const way = 'Click "Stop" in More, then "Continue", then "Run the checks again" in More';
    expect(s.blocked()?.text).toBe(refused(`the task folder has them already. ${way}`));
    expect(await headOf(w)).toBe(server);
    await record(s);
    expect([s.blocked(), s.part().head, offers(s)]).toEqual([null, server, [0]]);
  },
  SLOW,
);

test(
  "AC-PRG183: the checks are red, a colleague pushes a fix, and Undo with a second get takes all their commits",
  async () => {
    const s = await pushedTask();
    await remoteCommit(s.r, BRANCH, { "src/feature.ts": "broken\n" });
    expect(await get(s)).toEqual([202]);
    expect(s.blocked()?.kind).toBe("red");
    const fix = await remoteCommit(s.r, BRANCH, { "src/feature.ts": "works again\n" });
    expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, version(s))).status).toBe(200);
    await until(() => offers(s)[0] === 2);
    expect(await get(s)).toEqual([202]);
    expect([s.blocked(), s.part().head, s.part().pushed, offers(s)]).toEqual([null, fix, fix, [0]]);
  },
  SLOW,
);

test(
  "AC-PRG184: before the first push, an update from the base keeps the merge commits that the user made, with every edit in them",
  async () => {
    const s = await builtTask({ seq: nothing });
    await remoteCommit(s.r, "main", { "first.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    await commitMine(s, { "README.md": "my text\n" });
    const base = await remoteCommit(s.r, "main", { "README.md": null, "base.txt": "line\n".repeat(300) });
    expect(await fromBase(s)).toEqual([202]);
    expect(s.blocked()?.text).toContain(`run git merge ${base.slice(0, 12)} in the folder`);
    const w = await s.wt();
    await merge(w, base.slice(0, 12));
    // The user gives the file another name and adds a file. Only the merge commit has these edits.
    await commitHand(w, { "README.md": null, "docs/readme.md": "my text\n", "src/fit.ts": "export const fit = 1;\n" });
    const mine = await headOf(w);
    await record(s);
    const next = await remoteCommit(s.r, "main", { "other.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    expect([s.blocked(), s.t().base_commit, s.part().lines]).toEqual([null, next, await changed(s, next)]);
    expect(["src/fit.ts", "docs/readme.md", "README.md", "other.txt"].map((p) => existsSync(join(w.repo, p)))).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect((await wtGit(w, ["rev-list", "--parents", "-n", "1", "HEAD"])).trim().split(" ").slice(1)).toEqual([mine, next]);
  },
  SLOW,
);

test(
  "AC-PRG185: an amend of a pushed commit: the reason names the lost commits and the way by hand, and that way ends in a push",
  async () => {
    const s = await pushedMulti({ forge: true });
    await remoteCommit(s.m.app, BRANCH, { "first.txt": "1\n" });
    expect(await get(s)).toEqual([202]);
    const server = await remoteCommit(s.m.app, BRANCH, { "theirs.txt": "1\n" });
    await s.loop.checkBases(s.db, s.task);
    const w = await s.wt();
    await wtGit(w, [...ids, "commit", "-q", "--amend", "-m", "Better title"]);
    expect(await get(s)).toEqual([202]);
    const why = `the folder ${w.repo} no longer has 2 commits of ${BRANCH} of PROJ/app on the server. To bring them back, run git merge ${server.slice(0, 12)} in that folder, solve the conflicts, and commit.`;
    const clicks = 'Then click "Stop" in More, then "Continue", then "Run the checks again" in More';
    expect(s.blocked()?.text).toBe(refused(`${why} ${clicks}`));
    await merge(w, server.slice(0, 12));
    await record(s);
    const head = await headOf(w);
    expect([s.blocked(), s.part().head, taskDto(s.db, s.t()).bases.some((b) => b.theirs || b.rewrote)]).toEqual([null, head, false]);
    expect(await push(s)).toEqual([202]);
    expect(await remoteHead(s.m.app)).toBe(head);
  },
  SLOW,
);

test(
  "AC-PRG185: a reset by hand that drops commits of a colleague: the page and the push say what to do, and the server keeps them",
  async () => {
    const s = await pushedMulti({ forge: true });
    const mine = s.part().head;
    const server = await remoteCommit(s.m.app, BRANCH, { "theirs.txt": "1\n" });
    expect(await get(s)).toEqual([202]);
    const w = await s.wt();
    await wtGit(w, ["reset", "-q", "--hard", mine]);
    await commitHand(w, { "src/mine.ts": "1\n" });
    await record(s, false);
    const text = `The folder ${w.repo} no longer has 1 commit of ${BRANCH} of PROJ/app on the server. To bring it back, run git merge ${server.slice(0, 12)} in that folder, solve the conflicts, and commit. Then click "Run the checks again" in More.`;
    const page = () => taskDto(s.db, s.t()).bases.flatMap((b) => b.rewrote ?? []);
    expect(page()).toEqual([text]);
    // A click on an old page.
    await push(s);
    await s.loop.checkBases(s.db, s.task);
    expect([await remoteHead(s.m.app), page()]).toEqual([server, [text]]);
    await merge(w, server.slice(0, 12));
    await record(s, false);
    expect(await push(s)).toEqual([202]);
    expect(await remoteHead(s.m.app)).toBe(await headOf(w));
  },
  SLOW,
);

test(
  "AC-PRG187: the base commit follows a merge by hand of a base that the app had not fetched",
  async () => {
    const s = await builtTask();
    await remoteCommit(s.r, "main", { "first.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    const w = await s.wt();
    const base = await remoteCommit(s.r, "main", { "base.txt": "line\n".repeat(300) });
    await wtGit(w, ["fetch", "-q", s.r.remote, "main"]);
    await merge(w, "FETCH_HEAD");
    await record(s, false);
    expect([s.part().head, s.t().base_commit, s.part().lines]).toEqual([await headOf(w), base, await changed(s, base)]);
    expect(await fromBase(s)).toEqual([409, "main has no new commits."]);
  },
  SLOW,
);

test(
  "AC-PRG187: the base commit of a submodule follows a merge by hand there, and a base that holds the task commits moves nothing",
  async () => {
    const s = await pushedMulti();
    const base = await remoteCommit(s.m.lib, "main", { "base.h": "line\n".repeat(300) });
    await s.loop.checkBases(s.db, s.task);
    await merge(await libTree(s), base);
    await remoteCommit(s.m.app, BRANCH, { "theirs.txt": "1\n" });
    const old = s.t().base_commit;
    expect(await get(s)).toEqual([202]);
    expect([s.blocked(), lib(s).base_commit]).toEqual([null, base]);
    // The PR of the task merged with a fast-forward, and the sync has not seen it.
    await s.m.app.g(["update-ref", "refs/heads/main", s.part().pushed as string]);
    await s.loop.checkBases(s.db, s.task);
    expect(s.t().base_commit).toBe(old);
  },
  SLOW,
);
