// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md AC-PRG174, AC-PRG179, AC-PRG180, and AC-PRG183: the ways by hand of "Get their commits" and "Update from <base>" end in a state
// that the app knows. Temp bare remotes stand in for the server.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { wtGit } from "../../src/server/tasks/worktree";
import { commitHand, commitMine, get, MINE, offers, pushedTask, refused, THEIRS, version } from "./get-commits-fixture";
import { BRANCH, type builtTask, cleanup, headOf, remoteCommit, SLOW, until, WHO, write } from "./update-fixture";

console.log(`get-commits-hand.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/loop", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof builtTask>>;
const ids = ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`];
const nothing = { "implement:resolve": [{ writes: [] }] } as never;
// The clicks that each way by hand names: "Stop" in More, "Continue", and "Run the checks again" in More.
const record = async (s: S) => {
  expect(s.loop.stop(s.db, s.task, version(s)).status).toBe(200);
  await s.loop.idle(s.task);
  expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
  await s.loop.idle(s.task);
  expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part: s.part().id }).status).toBe(202);
  await s.loop.idle(s.task);
};
const fromBase = async (s: S) => {
  const r = await s.loop.update(s.db, s.task, s.part().id, version(s));
  await s.loop.idle(s.task);
  return "error" in r ? [r.status, r.error] : [r.status];
};
// "Run the checks again" needs a part with a check row, as each real build gives it.
const checked = async (s: S) => {
  await remoteCommit(s.r, BRANCH, { "first.txt": "1\n" });
  expect(await get(s)).toEqual([202]);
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
