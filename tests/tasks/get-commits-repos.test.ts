// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md (WP-GC2, spec.md AC-PRG101 to AC-PRG105): "Get their commits" in a task with a submodule. Temp bare
// remotes stand in for the server. get-commits.test.ts holds the tests of one repository.
import { afterEach, describe, expect, test } from "bun:test";
import { rowDto, taskDto } from "../../src/server/tasks/tasks";
import { gitlinkAt, status, type Worktree, wtGit } from "../../src/server/tasks/worktree";
import { staleText } from "../../src/shared/task";
import { rowStatus } from "../../src/shared/task-status";
import {
  BOTH,
  byHand,
  commitHand,
  get,
  land,
  lib,
  libTree,
  MINE,
  offers,
  pushedMulti,
  refused,
  THEIRS,
  updates,
  version,
} from "./get-commits-fixture";
import { allRows, remoteHead, wire } from "./grant-fixture";
import { addedTask, BRANCH, cleanup, headOf, implement, KEY, remoteCommit, SLOW, WHO } from "./update-fixture";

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
    "AC-PRG279: a file of a submodule that a colleague deleted: the entry has the path from ./repo, and the parent points at the merge",
    async () => {
      const file = "lib.c";
      const s = await pushedMulti({
        seq: {
          "implement:resolve": [
            {
              implement: implement({
                deletedFiles: [
                  { path: file, action: "keep", why: "" },
                  { path: `lib/${file}`, action: "delete", why: "It moved." },
                ],
              }),
            },
          ],
        },
      });
      const sub = await libTree(s);
      await s.commitMore({ ...MINE, [`lib/${file}`]: "int lib = 5;\n" });
      await remoteCommit(s.m.lib, BRANCH, { [file]: null });
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()).toBeNull();
      expect(updates(s)[0]?.detail.aside).toEqual([
        "lib/lib.c is gone: a colleague deleted it, and this task had changed it. Check that no change of this task is missing. Claude: It moved.",
      ]);
      const head = await headOf(sub);
      expect(await wtGit(sub, ["ls-tree", "HEAD", file])).toBe("");
      expect([lib(s).head, await gitlinkAt(await s.wt(), "HEAD", "lib"), await status(sub)]).toEqual([head, head, []]);
    },
    SLOW,
  );

  test(
    "AC-PRG101: a conflict in the parent that Claude cannot resolve puts the submodule back too, and the way by hand of the reason works",
    async () => {
      const q = { text: "Which name wins?", why: "Both change the line.", options: [], recommended: null };
      const s = await pushedMulti({ seq: { "implement:resolve": [{ implement: implement({ question: q }) }] } });
      const heads = async () => [s.part().head, s.part().pushed, lib(s).head, lib(s).pushed, await headOf(await libTree(s))];
      await s.commitMore({ ...MINE, "src/two.ts": "export const two = 'mine';\n" });
      const before = await heads();
      await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int theirs;\n" });
      const server = await remoteCommit(s.m.app, BRANCH, { ...THEIRS, "src/two.ts": "export const two = 'theirs';\n" });
      expect(await get(s)).toEqual([202]);
      const w = await s.wt();
      expect(s.blocked()).toMatchObject({
        kind: "update",
        text: refused(`Claude could not resolve src/feature.ts: Which name wins? ${byHand(w.repo, server)}`),
      });
      expect([await heads(), await headOf(w), await status(w)]).toEqual([before, before[0] as string, []]);
      expect(offers(s)).toEqual([1, 1]);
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
    "AC-PRG101, AC-PRG171: Claude resolves a conflict in the submodule and one in the parent; when the second one fails, the submodule goes back too",
    async () => {
      const inLib = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 5;\nint more = 6;\n" }] };
      const s = await pushedMulti({ seq: { "implement:resolve": [inLib, { writes: [] }, inLib, { writes: [BOTH] }] } });
      await s.commitMore({ ...MINE, "lib/lib.c": "int lib = 5;\n" });
      const heads = async () => [s.part().head, s.part().pushed, lib(s).head, lib(s).pushed, await headOf(await libTree(s))];
      const before = await heads();
      const [mine, , mineLib] = before as string[];
      const theirLib = await remoteCommit(s.m.lib, BRANCH, { "lib.c": "int lib = 6;\n" }, "Their lib");
      const theirApp = await remoteCommit(s.m.app, BRANCH, THEIRS, "Their app");
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()?.text).toStartWith(
        `The app did not get the commits of ${BRANCH}: conflict markers remain in src/feature.ts. To merge by hand, `,
      );
      expect(await heads()).toEqual(before);
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()).toBeNull();
      const files = s.runCalls().flatMap((c) => c.context["conflicts.md"] ?? []);
      expect(files.map((f) => /at \.\/repo\S*/.exec(f)?.[0])).toEqual(["at ./repo/lib", "at ./repo", "at ./repo/lib", "at ./repo"]);
      expect([files[0]?.includes("Their lib"), files[0]?.includes("Their app"), files[1]?.includes("Their app")]).toEqual([
        true,
        false,
        true,
      ]);
      const w = await libTree(s);
      const parents = async (x: typeof w, at: string) => (await wtGit(x, ["log", "-1", "--format=%P", at])).trim();
      expect(await parents(w, "HEAD")).toBe(`${mineLib} ${theirLib}`);
      expect(await parents(await s.wt(), "HEAD^")).toBe(`${mine} ${theirApp}`);
      expect((await s.log())[0]).toStartWith(`${KEY}: point lib at the updated task branch|`);
      expect([s.part().pushed, lib(s).pushed, await gitlinkAt(await s.wt(), "HEAD", "lib")]).toEqual([theirApp, theirLib, lib(s).head]);
    },
    SLOW,
  );

  test(
    "AC-PRG104: a conflict in a submodule pointer stops with its reason, also beside a conflict in a file, and no Claude run starts",
    async () => {
      const s = await pushedMulti();
      await s.commitMore({ ...MINE, "lib/lib.c": "int lib = 5;\n" });
      await s.m.lib.g(["update-ref", "refs/heads/side", s.m.lib.base]);
      const side = await remoteCommit(s.m.lib, "side", { "side.c": "int side;\n" });
      await remoteCommit(s.m.app, BRANCH, { ...THEIRS, lib: { gitlink: side } }, "Point lib at side");
      const before = [s.part().head, s.part().pushed, lib(s).head, await headOf(await libTree(s))];
      expect(await get(s)).toEqual([202]);
      expect(s.blocked()?.text).toContain(`of PROJ/app points lib at a commit that the PROJ/lib task branch does not contain.`);
      expect([s.part().head, s.part().pushed, lib(s).head, await headOf(await libTree(s))]).toEqual(before);
      expect(s.runCalls()).toEqual([]);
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

describe("a push after commits of a colleague", () => {
  const open = async (s: Parameters<typeof wire>[0]) => {
    const w = wire(s);
    const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
    await w.prs.idle(s.task);
    return "error" in r ? [r.status, r.error] : [r.status];
  };
  // The colleague changed a submodule that the task did not change yet, and the parent points at that commit.
  const theirOther = async () => {
    const s = await pushedMulti({ forge: true, other: "late" });
    const o = s.other as NonNullable<typeof s.other>;
    await o.g(["update-ref", `refs/heads/${BRANCH}`, o.base]);
    const c = await remoteCommit(o, BRANCH, { "theirs.c": "int theirs;\n" });
    await remoteCommit(s.m.app, BRANCH, { other: { gitlink: c } });
    return { s, o, c };
  };

  test(
    "AC-PRG177: the first push of a submodule takes the commit of the server that the task got, and no other commit",
    async () => {
      const { s, o, c } = await theirOther();
      expect(await get(s)).toEqual([202]);
      expect([s.blocked(), await gitlinkAt(await s.wt(), "HEAD", "other")]).toEqual([null, c]);
      await s.commitMore({ "other/mine.c": "int mine;\n" });
      // A newer commit of the colleague is not in the task.
      const newer = await remoteCommit(o, BRANCH, { "more.c": "int more;\n" });
      expect(await open(s)).toEqual([409, expect.stringContaining(`${BRANCH} of PROJ/other already exists on the server`)]);
      expect(await remoteHead(o)).toBe(newer);
      await o.g(["update-ref", `refs/heads/${BRANCH}`, c]);
      expect(await open(s)).toEqual([202]);
      const row = taskDto(s.db, s.t()).prs.find((x) => x.repo === "other");
      expect([row?.pushed, await remoteHead(o)]).toEqual([row?.head as string, row?.head as string]);
      expect(await o.g(["merge-base", c, `refs/heads/${BRANCH}`])).toBe(c);
    },
    SLOW,
  );

  test(
    "AC-PRG177: a server commit that an undone get brought takes no push",
    async () => {
      const { s, o, c } = await theirOther();
      expect(await get(s)).toEqual([202]);
      s.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.update.undone', json('true')) WHERE kind = 'update'").run();
      await s.commitMore({ "other/mine.c": "int mine;\n" });
      expect(await open(s)).toEqual([409, expect.stringContaining(`${BRANCH} of PROJ/other already exists on the server`)]);
      expect(await remoteHead(o)).toBe(c);
    },
    SLOW,
  );

  test(
    "AC-PRG178: a branch that a colleague rewrote before any offer: the base check, the Tasks row, and the push say what to do",
    async () => {
      const s = await pushedMulti({ forge: true });
      await s.commitMore({ "src/mine.ts": "1\n" });
      await s.m.app.g(["update-ref", `refs/heads/${BRANCH}`, s.m.app.base]);
      const theirs = await remoteCommit(s.m.app, BRANCH, { "theirs.txt": "1\n" }, "Rebased");
      // Before the base check, the app does not know the rewrite, so the sentence names no button that can be refused.
      const first = await open(s);
      expect(first).toEqual([409, staleText(BRANCH, "PROJ/app")]);
      expect(first[1]).not.toContain("Get their commits");
      await s.loop.checkBases(s.db, s.task);
      const { repo } = await s.wt();
      const text = `Somebody rewrote ${BRANCH} of PROJ/app. It lost 1 commit that this task has. Open the folder ${repo} and choose which commits stay. Then click "Run the checks again" in More.`;
      const dto = taskDto(s.db, s.t());
      expect([dto.bases.at(-1)?.rewrote, dto.bases.at(-1)?.theirs]).toEqual([text, undefined]);
      expect(dto.progress.waits.map((x) => x.kind)).toEqual(["theirs"]);
      expect(rowStatus(rowDto(s.db, s.t(), null)).text).toBe("Needs you: commits of the branch are missing");
      expect(await open(s)).toEqual([409, text]);
      expect(await remoteHead(s.m.app)).toBe(theirs);
    },
    SLOW,
  );

  test(
    "AC-PRG181: after the main PR merged, the push of another repository says how to push by hand, and the app then knows that push",
    async () => {
      const s = await addedTask({ built: true });
      const w = wire(s as never);
      expect((await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s as never) })).status).toBe(202);
      await w.prs.idle(s.task);
      const tree = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as Worktree;
      const mine = await commitHand(tree, { "mine.c": "int mine;\n" });
      s.db.query("UPDATE task_pr SET head = $mine WHERE task_repo = $r").run({ mine, r: s.libRow });
      const theirs = await remoteCommit(s.lib, BRANCH, { "theirs.c": "int theirs;\n" });
      s.db.query("UPDATE task_part SET state = 'merged'").run();
      const push = async () => {
        const r = await w.prs.pushNow(s.db, s.task, s.part().id, version(s));
        return "error" in r ? [r.status, r.error] : [r.status];
      };
      expect(await push()).toEqual([
        409,
        `Someone else pushed to ${BRANCH} of PROJ/lib. The main PR merged, so the app cannot merge these commits. Open the folder ${tree.repo}, fetch and merge that branch, and push the result to it with git. Then click the push button again.`,
      ]);
      expect(await get(s)).toEqual([409, "The main PR of this part merged, so the app cannot merge new commits into it."]);
      expect(await remoteHead(s.lib)).toBe(theirs);
      const ids = ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`];
      await wtGit(tree, ["fetch", "-q", s.lib.remote, BRANCH]);
      await wtGit(tree, [...ids, "merge", "-q", "FETCH_HEAD", "-m", "Merge by hand"]);
      await wtGit(tree, ["push", "-q", s.lib.remote, `HEAD:refs/heads/${BRANCH}`]);
      expect(await push()).toEqual([202]);
      expect(await remoteHead(s.lib)).toBe(await headOf(tree));
      expect(taskDto(s.db, s.t()).prs.find((x) => x.repo === "lib")).toMatchObject({ head: mine, pushed: mine });
    },
    SLOW,
  );
});

test(
  "AC-PRG182: a colleague, or the base, removed a submodule that the task changed: the update stops with that sentence, and each repository goes back",
  async () => {
    for (const from of ["colleague", "base"] as const) {
      const s = await pushedMulti();
      const branch = from === "base" ? "main" : BRANCH;
      const heads = async () => [
        s.part().head,
        lib(s).head,
        await headOf(await s.wt()),
        await headOf(await libTree(s)),
        await status(await s.wt()),
      ];
      const before = await heads();
      const modules = (await s.m.app.g(["show", `refs/heads/${branch}:.gitmodules`]))
        .split(/(?=\[submodule)/)
        .filter((x) => !/path = lib$/m.test(x))
        .join("");
      await remoteCommit(s.m.app, branch, { lib: null, ".gitmodules": `${modules}\n` }, "Remove lib");
      if (from === "colleague") expect(await get(s)).toEqual([202]);
      else {
        expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
        await s.loop.idle(s.task);
      }
      const who = from === "base" ? "main" : "a colleague";
      const why = `${who} removed the submodule lib of PROJ/app, which this task changed. Decide with your team which of the two stays`;
      expect(s.blocked()?.text).toBe(from === "base" ? `The update from main stopped: ${why}. The branch is as it was.` : refused(why));
      expect(await heads()).toEqual(before);
    }
  },
  SLOW * 2,
);
