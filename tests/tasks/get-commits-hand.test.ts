// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md AC-PRG174, AC-PRG179, AC-PRG180, AC-PRG183 to AC-PRG185, AC-PRG187, AC-PRG202, AC-PRG203, and AC-PRG205: the ways by hand of "Get their commits" and "Update from <base>" end in a state
// that the app knows. Temp bare remotes stand in for the server.
import { afterEach, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { gitSetup, longPath } from "../../src/server/review/workspace";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { taskDto } from "../../src/server/tasks/tasks";
import { partDir, type Worktree, wtGit } from "../../src/server/tasks/worktree";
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
import { endTest, KEY, partOf, planned, SPEC, SPEC_BRANCH, TITLE } from "./spec-fixture";
import { BRANCH, builtTask, cleanup, headOf, remoteCommit, SLOW, until, WHO, write } from "./update-fixture";

console.log(`get-commits-hand.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/loop", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(async () => {
  await cleanup();
  await endTest();
});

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
const FILE = "README.md";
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
  "AC-PRG180: the user merged the commits in the folder already: Get their commits records them, and nothing waits for an Undo",
  async () => {
    const s = await pushedTask();
    await checked(s);
    const server = await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" });
    await s.loop.checkBases(s.db, s.task);
    const w = await s.wt();
    await wtGit(w, ["merge", "--ff-only", server]);
    expect([offers(s), await get(s)]).toEqual([[1], [202]]);
    expect([s.blocked(), await headOf(w), s.part().head, s.part().pushed, offers(s)]).toEqual([null, server, server, server, [0]]);
    expect(taskDto(s.db, s.t()).canUndoUpdate).toBe(false);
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

const TASKS = `specs/${KEY}/tasks.md`;
const goal = (x: string) =>
  (renderDocs(KEY, TITLE, "large", toPlan(SPEC, "0".repeat(40), [false, false, false], [])).tasks as string).replace(
    "Goal: The two works.",
    `Goal: The two works ${x}.`,
  );
// A spec part with an open spec PR and a commit by hand.
async function specPart() {
  const s = await planned({ size: "large", seq: nothing });
  await s.approve({ size: "large", review: "spec-pr" });
  const { id } = partOf(await s.settle(), 0);
  await s.post(`/parts/${id}/pr`, { reviewers: [] });
  await s.settle();
  const dir = join(partDir(join(s.root, "data"), s.db, s.task, 0), "repo");
  const { env } = gitSetup(longPath(join(s.root, "data")));
  const g = async (...a: string[]) => (await git(["-C", dir, ...ids, ...a], { env })).trim();
  const act = async (path: string, body?: Record<string, unknown>) => {
    const { status } = await s.post(`/parts/${id}${path}`, body);
    await s.settle();
    return status;
  };
  const push = async () => [await act("/push"), await s.remote(["rev-parse", `refs/heads/${SPEC_BRANCH}`])];
  const edit = async (x: string) => {
    writeFileSync(join(dir, TASKS), goal(x));
    await g("commit", "-qam", "by hand");
  };
  return { s, g, act, push, edit, dir, text: async () => (await s.settle()).blocked?.text ?? null };
}

test(
  "AC-PRG202: a spec part after a conflict: Try again records the merge by hand, and the next push sends it",
  async () => {
    const { s, g, act, push, edit, dir, text } = await specPart();
    await edit("fast");
    const server = await remoteCommit(s.r, SPEC_BRANCH, { [TASKS]: goal("for all") });
    expect(await act("/their-commits")).toBe(202);
    const way = (commit: string) =>
      `run git merge ${commit.slice(0, 12)} in the folder ${dir}, solve the conflicts, and commit. Then click "Try again".`;
    expect(await text()).toContain(way(server));
    await g("merge", "--no-ff", server).catch(() => "");
    await g("add", "-A");
    await edit("fast for all");
    expect([await act("/update"), await text()]).toEqual([202, null]);
    expect(await push()).toEqual([202, await g("rev-parse", "HEAD")]);
  },
  SLOW,
);

test(
  "AC-PRG202: a spec part that lost commits of a colleague: the page names Get their commits, and that click records the merge by hand",
  async () => {
    const { s, g, act, push, dir, text } = await specPart();
    const mine = await g("rev-parse", "HEAD");
    const server = await remoteCommit(s.r, SPEC_BRANCH, { [TASKS]: goal("for all") });
    expect([await act("/their-commits"), await text()]).toEqual([202, null]);
    await g("reset", "-q", "--hard", mine);
    await remoteCommit(s.r, "main", { "m.txt": "1\n" });
    // The update from the base records the lost head.
    expect([await act("/update"), await text()]).toEqual([202, null]);
    const page = async () => (await s.settle()).bases.flatMap((b) => b.rewrote ?? []);
    expect(await page()).toEqual([
      `The folder ${dir} no longer has 1 commit of ${SPEC_BRANCH} of PROJ/repo on the server. To bring it back, run git merge ${server.slice(0, 12)} in that folder, solve the conflicts, and commit. Then click "Get their commits" in More.`,
    ]);
    await g("merge", "-q", "--no-ff", "-m", "by hand", server);
    expect([await act("/their-commits"), await text(), await page()]).toEqual([202, null, []]);
    expect(await push()).toEqual([202, await g("rev-parse", "HEAD")]);
  },
  SLOW,
);

const CRLF = "README.md\r\nmore\r\n";
const blob = async (w: Worktree, path: string) => wtGit(w, ["show", `HEAD:${path}`]);
test.each(["a fast-forward", "a merge commit", "a merge by hand"])(
  "AC-PRG203: the line ends of a colleague that came with %s stay after the next commit of the task, and the task gets the repair",
  async (how) => {
    const s = await pushedTask();
    await remoteCommit(s.r, "main", { "mine.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    await checked(s);
    const w = await s.wt();
    if (how !== "a fast-forward") await commitMine(s, MINE);
    const server = await remoteCommit(s.r, BRANCH, { [FILE]: CRLF });
    if (how === "a merge by hand") {
      await s.loop.checkBases(s.db, s.task);
      await merge(w, server);
      await record(s, false);
    } else expect(await get(s)).toEqual([202]);
    expect(await blob(w, FILE)).toBe(CRLF);
    // AC-B171: a commit of the task with other line ends gets the repair, and the file of the colleague does not.
    await commitHand(w, { "mine.txt": "1\r\n", "src/y.ts": "1\n" });
    await record(s, false);
    expect([await blob(w, FILE), await blob(w, "mine.txt")]).toEqual([CRLF, "1\n"]);
    expect((await wtGit(w, ["log", "-1", "--format=%s"])).trim()).toContain("Match the line endings of the base");
  },
  SLOW,
);

test(
  "AC-PRG205: after a rebase by hand onto a base with merge commits, the update still rebases and replays no commit of the base",
  async () => {
    const s = await builtTask();
    const side = await remoteCommit(s.r, "main", { "base.txt": "1\n" });
    const tree = await s.r.g(["rev-parse", `${side}^{tree}`]);
    const joined = await s.r.g(["commit-tree", tree, "-p", s.base, "-p", side, "-m", "Merged a PR"]);
    await s.r.g(["update-ref", "refs/heads/main", joined]);
    await s.loop.checkBases(s.db, s.task);
    const w = await s.wt();
    await wtGit(w, [...ids, "rebase", "-q", joined]);
    const base = await remoteCommit(s.r, "main", { "base.txt": "2\n" });
    expect(await fromBase(s)).toEqual([202]);
    expect([s.blocked(), s.t().base_commit]).toEqual([null, base]);
    expect((await wtGit(w, ["log", "--format=%P", `${base}..HEAD`])).trim()).toBe(base);
  },
  SLOW,
);

test.each(["at once", "after Run the checks again", "with a merge commit by hand"])(
  "AC-PRG205: a rebase by hand onto a picked base, %s: a commit that this base reverted later does not come back",
  async (how) => {
    const s = await builtTask({ base: "develop" });
    const old = await remoteCommit(s.r, "develop", { "develop.txt": "1\n" });
    expect(await fromBase(s)).toEqual([202]);
    const picked = await remoteCommit(s.r, "main", { "bad.txt": "bad\n" });
    await s.r.g(["update-ref", "-d", "refs/heads/develop"]);
    s.loop.build(s.db, s.task);
    await s.loop.idle(s.task);
    expect((await s.loop.base(s.db, s.task, { ...version(s), taskRepo: 0, branch: "main" })).status).toBe(200);
    await s.loop.idle(s.task);
    await s.loop.checkBases(s.db, s.task);
    const w = await s.wt();
    await wtGit(w, [...ids, "rebase", "-q", "--onto", picked, old]);
    if (how === "with a merge commit by hand") {
      const mine = await headOf(w);
      const side = (await wtGit(w, [...ids, "commit-tree", `${mine}^{tree}`, "-p", mine, "-m", "side"])).trim();
      await wtGit(w, [...ids, "merge", "-q", "--no-ff", "--no-commit", side]);
      await commitHand(w, { "src/fit.ts": "1\n" });
    }
    if (how === "after Run the checks again") {
      await record(s, false);
      expect(s.t().base_commit).toBe(picked);
    }
    const base = await remoteCommit(s.r, "main", { "bad.txt": null });
    expect(await fromBase(s)).toEqual([202]);
    expect([s.blocked(), s.t().base_commit]).toEqual([null, base]);
    expect(["bad.txt", "develop.txt", "src/fit.ts"].map((p) => existsSync(join(w.repo, p)))).toEqual([
      false,
      false,
      how === "with a merge commit by hand",
    ]);
  },
  SLOW,
);
