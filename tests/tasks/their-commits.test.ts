// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md (WP-GC1, spec.md AC-PRG97 and AC-PRG98): the base check finds the commits on the task branch of the
// server that the task does not have. Temp bare remotes stand in for the server. stack.test.ts holds the test of two parts that stack.
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { git } from "../../src/server/review/git";
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { taskDto } from "../../src/server/tasks/tasks";
import { commitStep } from "../../src/server/tasks/worktree";
import { BRANCH, builtTask, cleanup, multiTask, remoteCommit, SLOW, WHO, write } from "./update-fixture";

for (const m of ["loop", "update", "repos", "tasks"])
  console.log(`their-commits.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0)) f();
  await cleanup();
});

type S = Awaited<ReturnType<typeof builtTask>>;
type Remote = { remote: string; env: Record<string, string> };
const AUTHOR = "fixture";

// The commits of a repository go to its task branch on the server, as the push of the app leaves them there.
const land = (dataDir: string, r: Remote, repo: string, commit: string) =>
  git(
    [
      `--git-dir=${cachePath(longPath(dataDir), { project: "PROJ", repo, id: 1 })}`,
      "push",
      "-q",
      r.remote,
      `+${commit}:refs/heads/${BRANCH}`,
    ],
    { env: gitSetup(longPath(dataDir)).env },
  );
const setPushed = (s: S, commit: string | null) => s.db.query("UPDATE task_part SET pushed = $commit").run({ commit });
// A built task whose branch is on the server at its head. No push step names the commit, as after "Continue on <branch>".
async function pushedTask() {
  const s = await builtTask();
  await land(s.dataDir, s.r, "repo", s.part().head);
  setPushed(s, s.part().head);
  return s;
}
const commit = async (s: S, file: string) => {
  const w = await s.wt();
  await write(w, { [file]: "x\n" });
  const head = (await commitStep(w, `TU-1: add ${file}`, WHO, [file])) as string;
  s.db.query("UPDATE task_part SET head = $head").run({ head });
  return head;
};
const theirs = async (s: Pick<S, "loop" | "db" | "task" | "t">) => {
  expect((await s.loop.checkBases(s.db, s.task)).status).toBe(200);
  return taskDto(s.db, s.t()).bases.map((b) => b.theirs ?? null);
};
const by = (o: { name?: string; date?: number }, r: Remote): Remote => ({
  remote: r.remote,
  env: {
    ...r.env,
    ...(o.name && { GIT_AUTHOR_NAME: o.name }),
    ...(o.date && { GIT_AUTHOR_DATE: `@${o.date} +0000`, GIT_COMMITTER_DATE: `@${o.date} +0000` }),
  },
});
// The git calls of the app that reach the server.
const requests = () => {
  const spawn = Bun.spawn;
  const calls: string[] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git") calls.push(...cmd.filter((a) => a === "ls-remote" || a === "fetch"));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  undo.push(() => ((Bun as { spawn: unknown }).spawn = spawn));
  return () => calls.splice(0);
};

test(
  "AC-PRG97: a colleague's commits on the task branch show with count, author, hash, and title, the newest five; the task folder stays",
  async () => {
    const s = await pushedTask();
    const local = await commit(s, "mine.txt");
    const hashes: string[] = [];
    for (let i = 1; i <= 6; i++)
      hashes.push(
        await remoteCommit(
          by({ name: "Bo Example", date: 1_800_000_000 + i }, s.r),
          BRANCH,
          { "theirs.txt": `${i}\n` },
          `Fix ${i}\n\nBody`,
        ),
      );
    const w = await s.wt();
    const refs = () => git([`--git-dir=${w.admin}`, "for-each-ref", "refs/heads"], { env: w.env });
    const before = await refs();
    expect(await theirs(s)).toEqual([
      {
        count: 6,
        newest: [6, 5, 4, 3, 2].map((i) => ({ hash: hashes[i - 1]?.slice(0, 12) as string, author: "Bo Example", title: `Fix ${i}` })),
      },
    ]);
    expect(await refs()).toBe(before);
    expect(s.part().head).toBe(local);
    expect(s.blocked()).toBeNull();
    expect(s.steps()).toEqual([]);
  },
  SLOW,
);

test(
  "AC-PRG98: nothing shows when the server is at the pushed commit, moved back, was rewritten, or has no branch, and when nothing was pushed",
  async () => {
    const s = await builtTask();
    const first = s.part().head;
    await land(s.dataDir, s.r, "repo", first);
    // Nothing was pushed: a branch of somebody else has the name.
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" });
    expect(await theirs(s)).toEqual([null]);
    // The server is at the pushed commit, and the task has one more commit.
    const second = await commit(s, "mine.txt");
    await land(s.dataDir, s.r, "repo", second);
    setPushed(s, second);
    await commit(s, "more.txt");
    expect(await theirs(s)).toEqual([null]);
    // Back to the commit before the last push.
    await land(s.dataDir, s.r, "repo", first);
    expect(await theirs(s)).toEqual([null]);
    // Rewritten: another commit takes the place of the pushed one.
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "2\n" });
    expect(await theirs(s)).toEqual([null]);
    // The task no longer holds the pushed commit.
    await land(s.dataDir, s.r, "repo", second);
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "3\n" });
    s.db.query("UPDATE task_part SET head = $first").run({ first });
    expect(await theirs(s)).toEqual([null]);
    await s.r.g(["update-ref", "-d", `refs/heads/${BRANCH}`]);
    expect(await theirs(s)).toEqual([null]);
  },
  SLOW,
);

test(
  "the app's own commits never show, also after a lost push answer; only the commits on top of them do",
  async () => {
    const s = await pushedTask();
    const first = s.part().head;
    const sent = await commit(s, "mine.txt");
    await land(s.dataDir, s.r, "repo", sent);
    const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/repo" }, 1);
    // The app did not get the answer: pushed stays at the first commit. A push of a commit that the cache no longer has changes nothing.
    endStep(s.db, step, "failed", { sent }, 1);
    const gone = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/repo" }, 1);
    endStep(s.db, gone, "failed", { sent: "d".repeat(40) }, 1);
    expect(await theirs(s)).toEqual([null]);
    // The user took the commit back by hand, so the task no longer holds it.
    s.db.query("UPDATE task_part SET head = $first").run({ first });
    expect(await theirs(s)).toEqual([null]);
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" }, "Theirs");
    expect((await theirs(s))[0]).toMatchObject({ count: 1, newest: [{ title: "Theirs" }] });
  },
  SLOW,
);

test(
  "a name and a title with control characters, markup, or 10,000 characters are one short line of plain text",
  async () => {
    const s = await pushedTask();
    await remoteCommit(by({ name: "N".repeat(10_000), date: 1_800_000_001 }, s.r), BRANCH, { "a.txt": "1\n" }, "T".repeat(10_000));
    await remoteCommit(
      by({ name: "Bo\u001b[31m\tEx\u202eample", date: 1_800_000_002 }, s.r),
      BRANCH,
      { "a.txt": "2\n" },
      "<img src=x onerror=alert(1)>\u0007 **bold**\u2028end",
    );
    const [markup, long] = (await theirs(s))[0]?.newest ?? [];
    expect(markup).toMatchObject({ author: "Bo [31m Ex ample", title: "<img src=x onerror=alert(1)> **bold** end" });
    expect([long?.author, long?.title]).toEqual([`${"N".repeat(99)}…`, `${"T".repeat(199)}…`]);
  },
  SLOW,
);

for (const [name, moved] of [
  ["when the base moved", true],
  ["when the task base is still the head of the server", false],
] as const)
  test(
    `AC-PRG97: a colleague who merges the base into the task branch shows as the merge and the own commits only, ${name}`,
    async () => {
      const s = await pushedTask();
      const older = moved ? await remoteCommit(s.r, "main", { "base1.txt": "1\n" }, "Base 1") : s.base;
      for (let i = 2; moved && i <= 8; i++) await remoteCommit(s.r, "main", { [`base${i}.txt`]: "1\n" }, `Base ${i}`);
      const mergeOf = async (base: string) => {
        const tip = await s.r.g(["rev-parse", `refs/heads/${BRANCH}`]);
        const merge = await s.r.g(["commit-tree", `${tip}^{tree}`, "-p", tip, "-p", base, "-m", "Sync branch"]);
        await s.r.g(["update-ref", `refs/heads/${BRANCH}`, merge]);
      };
      await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" }, "Theirs");
      const titles = async () => {
        const t = (await theirs(s))[0];
        return [t?.count, t?.newest.map((c) => c.title).sort()];
      };
      // An older base head than the one on the server now.
      await mergeOf(older);
      expect(await titles()).toEqual([2, ["Sync branch", "Theirs"]]);
      if (!moved) return;
      await mergeOf(await s.r.g(["rev-parse", "refs/heads/main"]));
      expect(await titles()).toEqual([3, ["Sync branch", "Sync branch", "Theirs"]]);
      expect(taskDto(s.db, s.t()).bases[0]?.newCommits).toBe(8);
    },
    SLOW,
  );

test(
  "one check sends one ls-remote and at most one fetch per repository, and a check with nothing new sends no fetch",
  async () => {
    const s = await pushedTask();
    const sent = requests();
    await theirs(s);
    expect(sent()).toEqual(["ls-remote"]);
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" });
    await remoteCommit(s.r, "main", { "base.txt": "1\n" });
    expect((await theirs(s))[0]?.count).toBe(1);
    expect(sent()).toEqual(["ls-remote", "fetch"]);
    expect((await theirs(s))[0]?.count).toBe(1);
    expect(taskDto(s.db, s.t()).bases[0]?.newCommits).toBe(1);
    expect(sent()).toEqual(["ls-remote"]);
  },
  SLOW,
);

test(
  "a server that does not answer keeps the last result",
  async () => {
    const s = await pushedTask();
    await remoteCommit(s.r, BRANCH, { "theirs.txt": "1\n" });
    const last = await theirs(s);
    expect(last[0]?.count).toBe(1);
    const log = spyOn(console, "log").mockImplementation(() => {});
    undo.push(() => log.mockRestore());
    rmSync(s.r.remote, { recursive: true, force: true, maxRetries: 3 });
    expect(await theirs(s)).toEqual(last);
  },
  SLOW,
);

test(
  "a submodule shows its own commits; a merged repository and its next round show none of the old branch, and a declined one only while the task has commits to push",
  async () => {
    const s = await multiTask();
    const row = () =>
      s.db.query("SELECT head, pushed, state, branch FROM task_pr").get() as {
        head: string;
        pushed: string | null;
        state: string;
        branch: string;
      };
    const old = row().head;
    await land(s.dataDir, s.m.lib, "lib", old);
    await land(s.dataDir, s.m.app, "app", s.part().head);
    s.db.query("UPDATE task_pr SET pushed = head").run();
    setPushed(s as unknown as S, s.part().head);
    await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int theirs;\n" }, "Theirs");
    expect(await theirs(s)).toMatchObject([{ count: 1, newest: [{ author: AUTHOR, title: "Theirs" }] }, null]);
    s.db.query("UPDATE task_pr SET state = 'declined'").run();
    expect((await theirs(s))[0]).toBeNull();
    await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
    s.db.query("UPDATE task_pr SET state = 'declined'").run();
    expect(row().head).not.toBe(old);
    expect((await theirs(s))[0]).toMatchObject({ count: 1 });
    // A merged repository is not in the list, so only the main repository is left.
    const { head } = row();
    s.db.query("UPDATE task_pr SET state = 'merged', head = pushed").run();
    expect(await theirs(s)).toEqual([null]);
    expect(row()).toEqual({ head: old, pushed: old, state: "merged", branch: BRANCH });
    // library-again.md section 3: with a new commit, the base check starts the next round, so the repository is in the list again. The
    // commit of the colleague is on the branch of the merged PR, and the branch of the round is not on the server.
    s.db.query("UPDATE task_pr SET head = $head").run({ head });
    expect(await theirs(s)).toEqual([null, null]);
    expect(row()).toEqual({ head, pushed: null, state: "changed", branch: `${BRANCH}-2` });
    expect(await theirs(s)).toEqual([null, null]);
  },
  SLOW,
);
