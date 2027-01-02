// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, AC-PRG59 to AC-PRG62 and AC-PRG64: no path of the app loses, undoes, or takes over a commit
// that the user made in a worktree of the part.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { taskRepos } from "../../src/server/tasks/repos";
import { taskRow } from "../../src/server/tasks/tasks";
import { headOf, openRepoTrees, openWorktree, type Worktree } from "../../src/server/tasks/worktree";
import { addedTask, BRANCH, cleanup, multiTask, remoteCommit, SLOW } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/update", "tasks/worktree"])
  console.log(`hand-commits.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanup);

type Part = Awaited<ReturnType<typeof multiTask>>;

const inTree = (w: Worktree, ...a: string[]) =>
  git(["-C", w.repo, "-c", "user.name=Ada Example", "-c", "user.email=ada@example.invalid", ...a], { env: w.env }).then((x) => x.trim());
async function byHand(w: Worktree, file: string, text: string) {
  writeFileSync(join(w.repo, file), text);
  await inTree(w, "commit", "-q", "-am", "by hand");
  return headOf(w);
}
// Runs f once, when the update first asks for a server address. Its row holds the heads by then.
function duringUpdate(s: Part, f: () => Promise<void>) {
  const old = s.jobs.taskRemote;
  let done = false;
  s.jobs.taskRemote = async (...a) => {
    const u = s.steps().find((x) => x.kind === "update" && x.state === "running");
    if (!done && u?.detail.update?.preHeads.length) {
      done = true;
      await f();
    }
    return old.apply(s.jobs, a);
  };
}
async function update(s: Part) {
  const r = await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version });
  expect("error" in r ? r.error : r.status).toBe(202);
  await s.loop.idle(s.task);
  return s.steps().findLast((x) => x.kind === "update");
}
const backups = async (w: Worktree, commit?: string) =>
  (
    await git(
      [
        `--git-dir=${w.cache}`,
        "for-each-ref",
        "--format=%(refname)",
        ...(commit ? [`--points-at=${commit}`] : []),
        "refs/rl/task/1/backup",
      ],
      { env: w.env },
    )
  )
    .split("\n")
    .filter(Boolean);
const keptText = (full: string, ref: string | undefined) =>
  `The app took a commit away in ${full}. It keeps the commit at ${ref} in its copy of the repository.`;

describe("a commit by hand while an update reads the servers", () => {
  test(
    "AC-PRG59: the row names the repository, and the commit stays in the branch",
    async () => {
      const s = await multiTask();
      await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
      const lib = (await s.tree("lib")).wt as Worktree;
      duringUpdate(s, async () => {
        await byHand(await s.wt(), "src/app.ts", "HAND\n");
        await byHand(lib, "lib.c", "int hand;\n");
      });
      const row = await update(s);
      expect(row?.detail.update).toMatchObject({ result: "green" });
      expect(row?.detail.foreign.toSorted()).toEqual(["PROJ/app", "PROJ/lib"]);
      expect((await s.log()).some((x) => x.startsWith("by hand|"))).toBe(true);
      expect(await inTree(lib, "log", "-1", "--format=%s")).toBe("by hand");
    },
    SLOW,
  );

  test(
    "AC-PRG59: an update that stops at a conflict goes back to the commit by hand",
    async () => {
      // The resolve run changes nothing, so the markers stay.
      const s = await multiTask({ seq: { "implement:resolve": [{}] } });
      await remoteCommit(s.m.app, "main", { "src/feature.ts": "export const feature = 'base';\n" });
      let hand = "";
      duringUpdate(s, async () => {
        hand = await byHand(await s.wt(), "src/app.ts", "HAND\n");
      });
      const row = await update(s);
      expect(row?.detail.update).toMatchObject({ result: "aborted" });
      expect(row?.detail.foreign).toEqual(["PROJ/app"]);
      const w = await s.wt();
      expect(await headOf(w)).toBe(hand);
      expect(await inTree(w, "status", "--porcelain")).toBe("");
    },
    SLOW,
  );

  test(
    "AC-PRG60: a commit in a submodule that the task did not change gets a ref, and the step names it",
    async () => {
      const s = await multiTask({ other: "late" });
      await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
      const other = (await s.tree("other")).wt as Worktree;
      let hand = "";
      duringUpdate(s, async () => {
        hand = await byHand(other, "other.c", "HAND\n");
      });
      const row = await update(s);
      const refs = await backups(other, hand);
      expect(refs).toHaveLength(1);
      expect(row?.detail.notes).toContain(keptText("other", refs[0]));
    },
    SLOW,
  );

  test(
    "AC-PRG62: a submodule pointer that the user commits then stops the update, and it stays",
    async () => {
      const s = await multiTask();
      const p = await release(s);
      await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
      const w = await s.wt();
      duringUpdate(s, () => pointAt(w, p));
      const row = await update(s);
      expect(row?.detail.update).toMatchObject({ result: "aborted" });
      expect(s.blocked()?.text).toContain(POINTER(p));
      expect(await inTree(w, "rev-parse", "HEAD:lib")).toBe(p);
    },
    SLOW,
  );
});

// A commit of lib that the folder lib of the part does not hold.
async function release(s: Part) {
  await git(["--git-dir", s.m.lib.remote, "update-ref", "refs/heads/release", s.m.lib.base], { env: s.m.lib.env });
  return remoteCommit(s.m.lib, "release", { "rel.c": "int rel = 1;\n" });
}
async function pointAt(w: Worktree, commit: string) {
  await inTree(w, "update-index", "--cacheinfo", `160000,${commit},lib`);
  await inTree(w, "commit", "-q", "-m", "use another lib by hand");
}
const POINTER = (p: string) =>
  `PROJ/app points at commit ${p.slice(0, 12)} of lib, but the folder lib does not hold that commit. The app did not take the pointer back.`;

test(
  "AC-PRG62: an update stops before any change when a commit by hand moved a submodule pointer",
  async () => {
    const s = await multiTask();
    const p = await release(s);
    await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
    const w = await s.wt();
    await pointAt(w, p);
    const hand = await headOf(w);
    await update(s);
    expect(s.blocked()).toMatchObject({ kind: "update" });
    expect(s.blocked()?.text).toBe(
      `The update from main stopped: ${POINTER(p)} Merge that commit in the folder lib, or commit the pointer that you want in PROJ/app. Then click Try again. The branch is as it was.`,
    );
    expect(await headOf(w)).toBe(hand);
  },
  SLOW,
);

describe("a commit by hand in a read-only submodule", () => {
  for (const how of ["an update", "Tell Claude"])
    test(
      `AC-PRG61: ${how} keeps it at a ref and names the ref`,
      async () => {
        const s = await multiTask({
          seq: { "implement:instruct": [{ writes: [{ path: "repo/src/feature.ts", text: "export const feature = 'works two';\n" }] }] },
        });
        const deep = (await s.tree("lib/deep")).wt as Worktree;
        const hand = await byHand(deep, "deep.txt", "by hand\n");
        if (how === "an update") {
          await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
          await update(s);
        } else {
          expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Do it." }).status).toBe(202);
          await s.loop.idle(s.task);
        }
        const refs = await backups(deep, hand);
        expect(refs).toHaveLength(1);
        expect(s.steps().flatMap((x) => x.detail.notes)).toContain(keptText("lib/deep", refs[0]));
      },
      SLOW,
    );

  test(
    "AC-PRG61: a submodule at a commit of its server gets no ref when the app moves it",
    async () => {
      const s = await multiTask();
      const deep = (await s.tree("lib/deep")).wt as Worktree;
      const before = await headOf(deep);
      // The new lib points at a new deep, so the update moves lib/deep.
      const d = await remoteCommit(s.m.deep, "main", { "deep.txt": "two\n" });
      const l = await remoteCommit(s.m.lib, "main", { deep: { gitlink: d } });
      await remoteCommit(s.m.app, "main", { lib: { gitlink: l } });
      await update(s);
      expect([before === d, await headOf(deep)]).toEqual([false, d]);
      // The user checks out the older commit of the server.
      await inTree(deep, "checkout", "-q", "--detach", before);
      await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
      await update(s);
      expect(await headOf(deep)).toBe(d);
      // The base of lib goes back to the older commit, which does not contain the head that the reset leaves.
      const back = await remoteCommit(s.m.lib, "main", { deep: { gitlink: before } });
      await remoteCommit(s.m.app, "main", { lib: { gitlink: back } });
      await update(s);
      expect(await headOf(deep)).toBe(before);
      expect(await backups(deep)).toEqual([]);
    },
    SLOW,
  );
});

test(
  "AC-PRG64: a look at the worktrees leaves out a repository that the task got later",
  async () => {
    const s = await addedTask({ built: true });
    const main = await openWorktree({
      ...{ dataDir: s.dataDir, db: s.db, project: "PROJ", repo: "app", task: s.task, ord: 1, branch: BRANCH, base: s.appRepo.base },
      look: true,
    });
    const look = () =>
      openRepoTrees({
        ...{ dataDir: s.dataDir, db: s.db, task: s.task, ord: 1, branch: BRANCH, main, look: "Go." },
        rows: taskRepos(s.db, taskRow(s.db, s.task) as NonNullable<ReturnType<typeof taskRow>>),
      });
    expect((await look()).map((t) => t.row.repo ?? "main")).toHaveLength(2);
    const at = join(main.dir, "repos", "PROJ", "lib");
    expect(existsSync(at)).toBe(true);
    rmSync(at, { recursive: true, force: true });
    // The part changed the repository, so a folder that is not there is not as the app left it.
    await expect(look()).rejects.toThrow();
    s.db.query("DELETE FROM task_pr").run();
    expect(await look()).toHaveLength(1);
    expect(existsSync(at)).toBe(false);
  },
  SLOW,
);
