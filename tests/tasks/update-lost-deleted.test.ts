// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// delete-conflicts.md, AC-PRG285 to AC-PRG287: a file that one side deleted, when two names differ only in case, when the task deletes it
// too, and when a later commit makes a note false. update-lost.test.ts holds the rules of one stop, and stack.test.ts the merges after a
// squash of the lower part.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inMerge, inRebase } from "../../src/server/tasks/update";
import { status, wtGit } from "../../src/server/tasks/worktree";
import { isVersionNote } from "../../src/shared/task";
import { byHand, commitHand, commitMine, get, pushedTask, updates, version } from "./get-commits-fixture";
import { addedTask, BRANCH, builtTask, cleanup, headOf, implement, multiTask, remoteCommit, SLOW } from "./update-fixture";

console.log(`update-lost-deleted.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/update", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

// The disk of the temp folder decides, because macOS and Windows can have a folder of each kind.
const ignoresCase = (() => {
  const dir = mkdtempSync(join(tmpdir(), "rl-case-"));
  try {
    writeFileSync(join(dir, "Probe"), "");
    return existsSync(join(dir, "pROBE"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

type Files = Record<string, string | null>;
type Said = { path: string; action: "delete" | "keep"; why: string };
type Stop = { writes?: { path: string; text: string }[]; said?: Said[] };
const KINDS = ["get", "merge", "rebase"] as const;
const long = (x: string) => `${"some line of the document\n".repeat(12)}${x}\n`;
const said = (path: string, action: Said["action"], why = "") => [{ path, action, why }];
const answers = (stops: Stop[]) =>
  stops.map((x) => ({
    writes: (x.writes ?? []).map((w) => ({ ...w, path: `repo/${w.path}` })),
    implement: implement({ deletedFiles: x.said ?? [] }),
  }));

// base: the files that both sides have. mine: one commit per entry, the files or a git mv. stops: the answer of Claude at each stop.
async function run(kind: (typeof KINDS)[number], base: Files, mine: (Files | [string, string])[], theirs: Files, stops: Stop[] = [{}]) {
  const s = await (kind === "rebase" ? builtTask : pushedTask)({ seq: { "implement:resolve": answers(stops) } as never });
  const target = kind === "get" ? BRANCH : "main";
  const go = async () => {
    if (kind === "get") return expect(await get(s)).toEqual([202]);
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
  };
  await remoteCommit(s.r, target, base);
  await go();
  expect(s.blocked()).toBeNull();
  const w = await s.wt();
  let head = "";
  for (const x of mine) {
    if (Array.isArray(x)) await wtGit(w, ["mv", ...x]);
    // git add takes a second name in another case for the first one. So the index gets each file by itself.
    else
      for (const [path, text] of Object.entries(x)) {
        if (text === null) continue;
        const oid = (await wtGit(w, ["hash-object", "-w", "--stdin"], { stdin: text })).trim();
        await wtGit(w, ["update-index", "--add", "--cacheinfo", `100644,${oid},${path}`]);
      }
    head = await commitMine(s, Array.isArray(x) ? {} : x);
  }
  const server = await remoteCommit(s.r, target, theirs);
  await go();
  return {
    who: kind === "get" ? "a colleague" : "main",
    asked: s.runCalls().filter((c) => s.modeOf(c) === "resolve").length,
    blocked: s.blocked()?.text ?? null,
    aside: updates(s).at(-1)?.detail.aside ?? [],
    dirty: await status(w),
    file: (path: string) => wtGit(w, ["show", `HEAD:${path}`]).catch(() => null),
    disk: (path: string) => readFileSync(join(w.repo, path), "utf8"),
    // The branch is as it was, and the reason has the way by hand.
    stopped: async (why: string) => {
      const start = kind === "get" ? `The app did not get the commits of ${BRANCH}: ` : "The update from main stopped: ";
      expect(s.blocked()?.text).toBe(`${start}${why}. ${byHand(w.repo, server)}. The branch is as it was.`);
      expect([s.part().head, await headOf(w), await inMerge(w), await inRebase(w), await status(w)]).toEqual([
        head,
        head,
        false,
        false,
        [],
      ]);
    },
  };
}

describe.each([...KINDS])("%s: two names that differ only in case", (kind) => {
  const twins = (a: string, b: string) => `${a} and ${b} differ only in upper and lower case, and this disk can hold only one of them`;
  const [old, now] = ["docs/Guide.md", "docs/guide.md"];
  const base = { [old]: long("old") };

  test.skipIf(!ignoresCase)(
    "AC-PRG285: the update stops before a run of Claude, and no file gets lost",
    async () => {
      const added = await run(kind, base, [{ [old]: long("mine") }], { [old]: null, [now]: "their new text\n" }, [
        { said: said(old, "delete") },
      ]);
      expect(added.asked).toBe(0);
      await added.stopped(twins(old, now));
      expect(added.disk(old)).toBe(long("mine"));

      const mine = await run(kind, base, [{ [old]: null }, { [now]: "my new text\n" }], { [old]: long("theirs") });
      // The rebase stops for the delete, and its next commit adds the second name.
      expect(mine.asked).toBe(kind === "rebase" ? 1 : 0);
      await mine.stopped(twins(old, now));
      expect(mine.disk(now)).toBe("my new text\n");
    },
    SLOW * 2,
  );

  test.skipIf(ignoresCase)(
    "AC-PRG285: a disk that holds both names keeps the file of the other side",
    async () => {
      const c = await run(kind, base, [{ [old]: long("mine") }], { [old]: null, [now]: "their new text\n" }, [
        { said: said(old, "delete") },
      ]);
      expect([c.blocked, await c.file(old), await c.file(now), c.dirty]).toEqual([null, null, "their new text\n", []]);
    },
    SLOW,
  );

  test(
    "AC-PRG285: a conflict in a file that got a new name in another case goes on",
    async () => {
      const c = await run(kind, base, [{ [old]: long("mine") }, [old, now]], { [old]: long("theirs") }, [
        { writes: [{ path: kind === "rebase" ? old : now, text: long("both") }] },
      ]);
      expect([c.blocked, c.asked, await c.file(old), await c.file(now), c.dirty]).toEqual([null, 1, null, long("both"), []]);
    },
    SLOW,
  );
});

test.skipIf(!ignoresCase)(
  "AC-PRG285: the disk decides about letters outside ASCII too",
  async () => {
    const c = await run("merge", { "Öl.md": long("old") }, [{ "Öl.md": long("mine") }], { "Öl.md": null, "öl.md": "their new text\n" });
    expect(c.asked).toBe(0);
    expect(c.blocked).toContain("Öl.md and öl.md differ only in upper and lower case");
  },
  SLOW,
);

const F = "f.md";
const old = { [F]: long("old") };
describe.each([...KINDS])("%s: a second name in another case, and no conflict", (kind) => {
  const [mine, theirs] = ["docs/Guide.md", "docs/guide.md"];
  const why = `${mine} and ${theirs} differ only in upper and lower case, and this disk can hold only one of them`;

  test.skipIf(!ignoresCase)(
    "AC-PRG285: the update stops when each side adds one of the names, or the other side adds one to a file that the task changed",
    async () => {
      const both = await run(kind, { "a.md": "a\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      await both.stopped(why);
      expect(both.disk(mine)).toBe("my text\n");
      const changed = await run(kind, { [mine]: "old\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      // The check for files in the way of the update stops this one first.
      expect(changed.blocked).toContain("docs/guide.md");
      expect(changed.dirty).toEqual([]);
      expect(changed.disk(mine)).toBe("my text\n");
    },
    SLOW * 2,
  );

  test(
    "AC-PRG285: the update goes on when the pair is older than the update, or comes from the other side only",
    async () => {
      const given = await run(kind, { "a.md": "a\n" }, [{ "c.md": "c\n" }], { [mine]: "one\n", [theirs]: "two\n" });
      expect([given.blocked, await given.file(mine), await given.file(theirs)]).toEqual([null, "one\n", "two\n"]);
      // git starts no rebase in a folder with such a pair.
      if (kind === "rebase" && ignoresCase) return;
      const older = await run(kind, { [mine]: "same\n" }, [{ [theirs]: "same\n" }], { "b.md": "b\n" });
      expect([older.blocked, await older.file(mine), await older.file(theirs)]).toEqual([null, "same\n", "same\n"]);
    },
    SLOW * 2,
  );
});

test.skipIf(!ignoresCase)(
  "AC-PRG285: a submodule and an added repository stop too, and the reason names the path from the folder of the task",
  async () => {
    const why = (a: string, b: string) => `${a} and ${b} differ only in upper and lower case, and this disk can hold only one of them.`;
    const m = await multiTask();
    await m.commitMore({ "lib/New.h": "int mine;\n" });
    await remoteCommit(m.m.lib, "main", { "new.h": "int theirs;\n" });
    expect((await m.loop.update(m.db, m.task, m.part().id, version(m))).status).toBe(202);
    await m.loop.idle(m.task);
    expect(m.blocked()?.text).toContain(why("lib/New.h", "lib/new.h"));

    const s = await addedTask({ built: true });
    const tree = (await s.trees()).find((x) => x.row.id === s.libRow);
    const wt = tree?.wt as Awaited<ReturnType<typeof s.wt>>;
    const head = await commitHand(wt, { "New.h": "int mine;\n" });
    s.db.query("UPDATE task_pr SET head = $head WHERE task_repo = $r").run({ head, r: s.libRow });
    await remoteCommit(s.lib, "main", { "new.h": "int theirs;\n" });
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
    expect(s.blocked()?.text).toContain(why(`${tree?.full}/New.h`, `${tree?.full}/new.h`));
    expect([await headOf(wt), await status(wt)]).toEqual([head, []]);
  },
  SLOW * 2,
);

describe.each([...KINDS])("%s: a file that both sides deleted", (kind) => {
  test(
    "AC-PRG286: it does not come back, whatever Claude does, and no note names it; a change of the other side stays",
    async () => {
      const mine = [{ [F]: long("mine") }, { [F]: null }];
      const c = await run(kind, old, mine, { [F]: null }, [
        { writes: kind === "rebase" ? [{ path: F, text: long("edited") }] : [], said: said(F, "keep") },
      ]);
      expect([c.blocked, await c.file(F), c.aside, c.dirty]).toEqual([null, null, [], []]);

      const changed = await run(kind, old, mine, { [F]: long("theirs") }, [{ writes: [{ path: F, text: long("both") }] }, {}]);
      const note = `${F} stays: ${changed.who} changed it, and this task had deleted it. To delete it again, tell Claude.`;
      expect([changed.blocked, changed.aside.includes(note)]).toEqual([null, true]);
      expect(await changed.file(F)).toBe(long(kind === "rebase" ? "both" : "theirs"));
    },
    SLOW * 2,
  );
});

describe("AC-PRG287: a rebase whose later commit makes a note false", () => {
  test(
    "a file that stays and that a later commit moves: the note names the new path",
    async () => {
      const moved: Files[] = [{ [F]: long("mine") }, { [F]: null, "g.md": long("mine") }];
      const c = await run("rebase", old, moved, { [F]: null }, [{ said: said(F, "keep", "Needed.") }]);
      const note = `g.md stays: this task moved it from ${F} and changed it, and main had deleted it. Claude: Needed.`;
      expect([c.blocked, await c.file(F), await c.file("g.md"), c.aside]).toEqual([null, null, long("mine"), [note]]);
      expect(isVersionNote(note)).toBe(true);
    },
    SLOW,
  );

  test(
    "a deleted file whose name a later commit uses again: the note stays and says it",
    async () => {
      const mine = [{ [F]: long("mine") }, { [F]: null }, { [F]: "a new file\n" }];
      const c = await run("rebase", old, mine, { [F]: null }, [{ said: said(F, "delete", "Dropped.") }]);
      const note = `${F} is a new file now: main deleted the old one, and this task had changed it. Check that no change of this task is missing. Claude: Dropped.`;
      expect([c.blocked, await c.file(F), c.aside]).toEqual([null, "a new file\n", [note]]);
      expect(isVersionNote(note)).toBe(true);
    },
    SLOW,
  );

  test(
    "a file that the task deletes and adds again: the note about the delete goes, and a lost side still gets a note",
    async () => {
      const mine = [{ [F]: null }, { [F]: "a new file\n" }];
      const theirs = { [F]: long("theirs") };
      const both = await run("rebase", old, mine, theirs, [{}, { writes: [{ path: F, text: "a new file\nand theirs\n" }] }]);
      expect([both.blocked, await both.file(F), both.aside]).toEqual([null, "a new file\nand theirs\n", []]);
      const lost = await run("rebase", old, mine, theirs, [{}, { writes: [{ path: F, text: "a new file\n" }] }]);
      const note = `In ${F}, the result has the version of this task. Check that no change of main is missing.`;
      expect([lost.blocked, lost.aside]).toEqual([null, [note]]);
    },
    SLOW * 2,
  );

  test(
    "a file that stays keeps its note when a later stop merges its text",
    async () => {
      const c = await run("rebase", old, [{ [F]: long("one") }, { [F]: long("two") }], { [F]: null }, [
        { writes: [{ path: F, text: long("edited") }] },
        { writes: [{ path: F, text: long("two and edited") }] },
      ]);
      const note = `${F} stays: this task changed it, and main had deleted it.`;
      expect([c.blocked, c.asked, await c.file(F), c.aside]).toEqual([null, 2, long("two and edited"), [note]]);
    },
    SLOW,
  );

  test(
    "a submodule: the note is compared with the commit of the submodule, and its paths have the folder in front",
    async () => {
      const s = await multiTask({ seq: { "implement:resolve": answers([{ said: said("lib/lib.c", "keep") }]) } as never });
      const lib = (await s.tree("lib")).wt as Awaited<ReturnType<typeof s.wt>>;
      const text = await wtGit(lib, ["show", "HEAD:lib.c"]);
      rmSync(join(lib.repo, "lib.c"));
      await s.commitMore({ "lib/more.c": text });
      await remoteCommit(s.m.lib, "main", { "lib.c": null });
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
      const files = await wtGit(lib, ["ls-tree", "-r", "--name-only", "HEAD"]);
      expect([files.includes("lib.c"), files.includes("more.c")]).toEqual([false, true]);
      expect(updates(s).at(-1)?.detail.aside).toEqual([
        "lib/more.c stays: this task moved it from lib/lib.c and changed it, and main had deleted it.",
      ]);
    },
    SLOW,
  );
});
