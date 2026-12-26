// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md AC-PRG173 to AC-PRG176: a resolve step may not lose the change of one side without a word. "Get their commits" merges the server
// branch, and "Update from <base>" merges or rebases. A rebase swaps the index stages of the two sides.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inMerge, inRebase } from "../../src/server/tasks/update";
import { status, wtGit } from "../../src/server/tasks/worktree";
import { byHand, commitMine, get, pushedTask, updates, version } from "./get-commits-fixture";
import { BRANCH, builtTask, cleanup, headOf, remoteCommit, SLOW } from "./update-fixture";

console.log(`update-lost.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/update", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type Files = Record<string, string | null>;
type Write = { path: string; text?: string; remove?: true };
const KINDS = ["get", "merge", "rebase"] as const;
// The remote of the fixture has this file with this text.
const FILE = "README.md";
const TEXT = "README.md\n";
// kind: "Get their commits", or the update from the base after or before the first push. bits: the sides that make FILE executable.
async function conflict(kind: (typeof KINDS)[number], mine: Files, theirs: Files, writes: Write[], bits: ("mine" | "theirs")[] = []) {
  const seq = { "implement:resolve": [{ writes: writes.map((w) => ({ ...w, path: `repo/${w.path}` })) }] } as never;
  const s = await (kind === "rebase" ? builtTask : pushedTask)({ seq });
  const w = await s.wt();
  // git reads the bit from the disk where core.fileMode is true, else from the index.
  if (bits.includes("mine")) {
    chmodSync(join(w.repo, FILE), 0o755);
    await wtGit(w, ["update-index", "--chmod=+x", FILE]);
  }
  const head = await commitMine(s, mine);
  const target = kind === "get" ? BRANCH : "main";
  let server = await remoteCommit(s.r, target, theirs);
  if (bits.includes("theirs")) {
    const { g } = s.r;
    await g(["read-tree", server]);
    await g(["update-index", "--add", "--cacheinfo", `100755,${await g(["rev-parse", `${server}:${FILE}`])},${FILE}`]);
    server = await g(["commit-tree", await g(["write-tree"]), "-p", server, "-m", "Make it executable"]);
    await g(["update-ref", `refs/heads/${target}`, server]);
  }
  if (kind === "get") expect(await get(s)).toEqual([202]);
  else {
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
  }
  const asked = s.runCalls().find((c) => s.modeOf(c) === "resolve");
  const list = (asked?.context["conflicts.md"] ?? "").split("## Files with conflicts (paths from ./repo)\n\n")[1]?.trim().split("\n");
  // The branch is as it was, and the reason has the way by hand.
  const stopped = async (why: string) => {
    const start = kind === "get" ? `The app did not get the commits of ${BRANCH}: ` : "The update from main stopped: ";
    expect(s.blocked()).toMatchObject({ kind: "update", text: `${start}${why}. ${byHand(w.repo, server)}. The branch is as it was.` });
    expect([s.part().head, await headOf(w), await inMerge(w), await inRebase(w), await status(w)]).toEqual([head, head, false, false, []]);
  };
  const row = () => updates(s).at(-1)?.detail;
  return {
    s,
    w,
    asked,
    list,
    stopped,
    row,
    who: kind === "get" ? "a colleague" : "main",
    side: kind === "get" ? "server side" : "base side",
  };
}

describe.each([...KINDS])("%s: a resolve step that changes nothing", (kind) => {
  test(
    "AC-PRG173, AC-PRG174: a binary file never loses the version of the other side without a word",
    async () => {
      const c = await conflict(kind, { [FILE]: "\0mine" }, { [FILE]: "\0theirs" }, []);
      const disk = kind === "rebase" ? c.side : "task side";
      expect(c.list).toEqual([`- ${FILE} (binary: both sides changed it. The file on disk is the version of the ${disk})`]);
      expect(c.asked?.stdin).toContain("A file without conflict markers needs a decision too");
      if (kind !== "rebase") return c.stopped(`${FILE} is still as this task has it, but ${c.who} changed it`);
      // git leaves the version of the base on disk there. It is no loss of the other side, and a note names the change of the task.
      const note = `In ${FILE}, the result has the version of main. A change of this task is not in it.`;
      expect([c.s.blocked(), readFileSync(join(c.w.repo, FILE), "latin1"), c.row()?.aside]).toEqual([null, "\0theirs", [note]]);
    },
    SLOW,
  );

  test(
    "AC-PRG173, AC-PRG174: a file that the other side deleted, and a file with two new names",
    async () => {
      const gone = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: null }, []);
      expect(gone.list).toEqual([`- ${FILE} (changed or renamed on the task side, deleted on the ${gone.side})`]);
      await gone.stopped(`${FILE} is still as this task has it, but ${gone.who} deleted it`);

      const names = await conflict(kind, { [FILE]: null, "mine.md": TEXT }, { [FILE]: null, "theirs.md": TEXT }, []);
      expect(names.list?.toSorted()).toEqual([
        `- ${FILE} (renamed: each side gave this file another name)`,
        "- mine.md (a new name or a new file of the task side)",
        `- theirs.md (a new name or a new file of the ${names.side})`,
      ]);
      await names.stopped(`mine.md and theirs.md are one file with two new names, one from this task and one from ${names.who}`);
    },
    SLOW * 2,
  );
});

describe.each([...KINDS])("%s: a resolve step that decides", (kind) => {
  test(
    "AC-PRG174: a delete, one of two new names, and a file of the other side that the task deleted go on",
    async () => {
      const gone = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: null }, [{ path: FILE, remove: true }]);
      expect([gone.s.blocked(), existsSync(join(gone.w.repo, FILE)), gone.row()?.aside]).toEqual([null, false, []]);

      const name = await conflict(kind, { [FILE]: null, "mine.md": TEXT }, { [FILE]: null, "theirs.md": TEXT }, [
        { path: "theirs.md", remove: true },
      ]);
      expect([name.s.blocked(), existsSync(join(name.w.repo, "mine.md")), name.row()?.aside]).toEqual([null, true, []]);

      const back = await conflict(kind, { [FILE]: null }, { [FILE]: "their text\n" }, []);
      expect(back.list).toEqual([`- ${FILE} (changed or renamed on the ${back.side}, deleted on the task side)`]);
      expect([back.s.blocked(), readFileSync(join(back.w.repo, FILE), "utf8")]).toEqual([null, "their text\n"]);
    },
    SLOW * 3,
  );

  test(
    "AC-PRG175: a text file that ends with the version of the task goes on, and the Log and the Task view name it until the Undo",
    async () => {
      const c = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: "their text\n" }, [{ path: FILE, text: "my text\n" }]);
      expect(c.list).toEqual([`- ${FILE} (text with conflict markers)`]);
      const note = `In ${FILE}, the result has the version of this task. It has none of the changes of ${c.who}.`;
      expect([c.s.blocked(), c.row()?.aside, c.row()?.notes]).toEqual([null, [note], [note]]);
      if (kind !== "get") return;
      // A red check gives the Undo. The kept edit of the user stays in the Task view.
      const red = await conflict(kind, { "src/feature.ts": "my text\n" }, { "src/feature.ts": "their text\n" }, [
        { path: "src/feature.ts", text: "my text\n" },
      ]);
      expect([red.s.blocked()?.kind, red.row()?.aside.length]).toEqual(["red", 1]);
      expect((await red.s.loop.undoUpdate(red.s.db, red.s.task, red.s.part().id, version(red.s))).status).toBe(200);
      expect([red.row()?.aside, red.row()?.notes[0]]).toEqual([[], note.replace(FILE, "src/feature.ts")]);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG176: the commit keeps the executable bit that one side set, also where git does not read it from the disk",
    async () => {
      for (const bit of ["theirs", "mine"] as const) {
        const c = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: "their text\n" }, [{ path: FILE, text: "both\n" }], [bit]);
        expect(c.s.blocked()).toBeNull();
        expect([bit, (await wtGit(c.w, ["ls-tree", "HEAD", FILE])).slice(0, 6), await status(c.w)]).toEqual([bit, "100755", []]);
      }
    },
    SLOW * 2,
  );
});
