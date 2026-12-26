// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md (WP-GC2, spec.md AC-PRG101 to AC-PRG105): "Get their commits" in a task with a submodule. Temp bare
// remotes stand in for the server. get-commits.test.ts holds the tests of one repository.
import { afterEach, describe, expect, test } from "bun:test";
import { gitlinkAt, status, wtGit } from "../../src/server/tasks/worktree";
import { commitHand, get, land, lib, libTree, offers, pushedMulti, refused, updates, version } from "./get-commits-fixture";
import { BRANCH, cleanup, headOf, KEY, remoteCommit, SLOW, WHO } from "./update-fixture";

for (const m of ["loop", "update", "repos", "tasks"])
  console.log(`get-commits-repos.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

describe("several repositories", () => {
  test(
    "AC-PRG103: a new commit on the submodule branch gives one pointer commit in the parent; a pointer that is already right gives none",
    async () => {
      const s = await pushedMulti();
      const app = s.part().head;
      const one = await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int one;\n" }, "Theirs 1");
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()).toBeNull();
      expect([lib(s).head, lib(s).pushed, await headOf(await libTree(s))]).toEqual([one, one, one]);
      expect((await s.log())[0]).toBe(`${KEY}: point lib at the updated task branch|${app}`);
      expect([await gitlinkAt(await s.wt(), "HEAD", "lib"), s.part().pushed]).toEqual([one, app]);
      expect(updates(s)[0]?.detail.foreign).toEqual(["PROJ/lib"]);
      // The colleague pushes the submodule commit and the pointer.
      await land(s.dataDir, s.m.app, "app", s.part().head);
      s.db.query("UPDATE task_part SET pushed = head").run();
      const two = await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int two;\n" }, "Theirs 2");
      const pointed = await remoteCommit(s.m.app, BRANCH, { lib: { gitlink: two } }, "Point lib");
      expect(await get(s)).toEqual([202]);
      expect([s.blocked(), s.part().head, s.part().pushed, lib(s).head]).toEqual([null, pointed, pointed, two]);
    },
    SLOW,
  );

  test(
    "AC-PRG101: a conflict in the parent puts the submodule back too; the reason names the files, and the way by hand works",
    async () => {
      const s = await pushedMulti();
      const heads = async () => [s.part().head, s.part().pushed, lib(s).head, lib(s).pushed, await headOf(await libTree(s))];
      await s.commitMore({ "src/feature.ts": "export const feature = 'works for me';\n", "src/two.ts": "export const two = 'mine';\n" });
      const before = await heads();
      await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int theirs;\n" });
      const server = await remoteCommit(s.m.app, BRANCH, {
        "src/feature.ts": "export const feature = 'works for them';\n",
        "src/two.ts": "export const two = 'theirs';\n",
      });
      expect(await get(s)).toEqual([202]);
      const w = await s.wt();
      expect(s.blocked()).toMatchObject({
        kind: "update",
        text: refused(
          `these files conflict: src/feature.ts, src/two.ts. In the folder ${w.repo}, run git merge ${server.slice(0, 12)}, solve the conflicts, and commit. Then click "Stop" in More, then "Continue", then "Run the checks again" in More`,
        ),
      });
      expect([await heads(), await headOf(w), await status(w)]).toEqual([before, before[0] as string, []]);
      expect(offers(s)).toEqual([1, 1]);
      expect(s.runCalls()).toEqual([]);
      const ids = ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`];
      await wtGit(w, [...ids, "merge", server.slice(0, 12)]).catch(() => "");
      const mine = await commitHand(w, { "src/feature.ts": "export const feature = 'works for both';\n", "src/two.ts": "export {};\n" });
      // A second click takes the rest: the commit of the submodule.
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()).toBeNull();
      expect((await s.log())[0]).toBe(`${KEY}: point lib at the updated task branch|${mine}`);
      expect(updates(s).at(-1)?.detail.foreign).toEqual(["PROJ/app", "PROJ/lib"]);
    },
    SLOW,
  );

  test(
    "AC-PRG101: a conflict in the submodule names the file from the main folder",
    async () => {
      const s = await pushedMulti();
      await s.commitMore({ "lib/lib.c": "int lib = 5;\n" });
      await remoteCommit(s.m.lib, BRANCH, { "lib.c": "int lib = 6;\n" });
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()?.text).toContain(`these files conflict: lib/lib.c. In the folder ${(await libTree(s)).repo}, run git merge `);
    },
    SLOW,
  );

  for (const [name, branch] of [
    ["another branch of the submodule", "side"],
    ["no branch of the submodule", null],
  ] as const)
    test(
      `AC-PRG104: a pointer of a colleague to a commit on ${name} stops the action, and the app does not take it back`,
      async () => {
        const s = await pushedMulti();
        await s.m.lib.g(["update-ref", "refs/heads/side", s.m.lib.base]);
        const side = await remoteCommit(s.m.lib, "side", { "side.c": "int side;\n" });
        if (!branch) await s.m.lib.g(["update-ref", "-d", "refs/heads/side"]);
        await remoteCommit(s.m.app, BRANCH, { lib: { gitlink: side } }, "Point lib at side");
        const before = [s.part().head, s.part().pushed, lib(s).head, await headOf(await libTree(s))];
        expect(await get(s)).toEqual([202]);
        const text = s.blocked()?.text ?? "";
        expect(text).toStartWith(`The app did not get the commits of ${BRANCH}: `);
        const go = branch
          ? `In the folder ${(await libTree(s)).repo}, merge commit ${side.slice(0, 12)}, then try again.`
          : `No branch of PROJ/lib on the server has commit ${side.slice(0, 12)}. Ask its author to push it, then try again.`;
        expect(text).toContain(go);
        expect([s.part().head, s.part().pushed, lib(s).head, await headOf(await libTree(s))]).toEqual(before);
        if (!branch) return;
        const w = await libTree(s);
        await wtGit(w, ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`, "merge", "-q", "-m", "by hand", side]);
        const joined = await headOf(w);
        expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
        await s.loop.idle(s.task);
        expect([s.blocked(), await gitlinkAt(await s.wt(), "HEAD", "lib"), lib(s).head]).toEqual([null, joined, joined]);
      },
      SLOW,
    );

  test(
    "AC-PRG105: after the PR of the submodule merged, the action takes the pointer of a colleague at the merged commit",
    async () => {
      const s = await pushedMulti({ forge: true });
      const { head } = lib(s);
      const main = await s.m.lib.g(["rev-parse", "refs/heads/main"]);
      const merge = await s.m.lib.g(["commit-tree", `${head}^{tree}`, "-p", main, "-p", head, "-m", "Merge pull request #101"]);
      await s.m.lib.g(["update-ref", "refs/heads/main", merge]);
      s.db.query("UPDATE task_pr SET state = 'merged', pointer_state = 'task_branch'").run();
      const server = await remoteCommit(s.m.app, BRANCH, { lib: { gitlink: merge } }, "Point lib at the merge");
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()).toBeNull();
      expect([s.part().head, s.part().pushed]).toEqual([server, server]);
      expect(lib(s)).toMatchObject({ head: merge, pointer_state: "merged_commit" });
      expect(await headOf(await libTree(s))).toBe(merge);
    },
    SLOW,
  );
});
