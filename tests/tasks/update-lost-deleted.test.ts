// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// delete-conflicts.md, AC-PRG285 to AC-PRG287: a file that one side deleted, when two names differ only in case, when the task deletes it
// too, and when a later commit makes a note false. update-lost.test.ts holds the rules of one stop, and stack.test.ts the merges after a
// squash of the lower part.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { taskDto } from "../../src/server/tasks/tasks";
import { inMerge, inRebase } from "../../src/server/tasks/update";
import { status, wtGit } from "../../src/server/tasks/worktree";
import { isVersionNote } from "../../src/shared/task";
import { taskView } from "../../src/web/tasks/model";
import { commitHand, commitMine, get, pushedTask, updates, version } from "./get-commits-fixture";
import { addedTask, BRANCH, builtTask, cleanup, headOf, ignoresCase, implement, multiTask, remoteCommit, SLOW } from "./update-fixture";

console.log(`update-lost-deleted.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/update", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

const OPTS = { runner: "Claude", forge: "Bitbucket", now: 1 };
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
  await remoteCommit(s.r, target, theirs);
  await go();
  return {
    who: kind === "get" ? "a colleague" : "main",
    asked: s.runCalls().filter((c) => s.modeOf(c) === "resolve").length,
    blocked: s.blocked()?.text ?? null,
    aside: updates(s).at(-1)?.detail.aside ?? [],
    dirty: await status(w),
    file: (path: string) => wtGit(w, ["show", `HEAD:${path}`]).catch(() => null),
    disk: (path: string) => readFileSync(join(w.repo, path), "utf8"),
    s,
    repo: w.repo,
    again: go,
    // The rename of the task: a run of Claude that can delete a file, then "Try again".
    rename: async (from: string, to: string, text: string, stops: Stop[] = []) => {
      const writes = [
        { path: `repo/${from}`, remove: true as const },
        { path: `repo/${to}`, text },
      ];
      s.scenario({ "implement:instruct": [{ writes, implement: implement() }], "implement:resolve": answers(stops) } as never);
      expect(s.loop.instruct(s.db, s.task, { ...version(s), text: `Rename ${from} to ${to}.` }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(await wtGit(w, ["show", `HEAD:${to}`])).toBe(text);
      // The page offers the same update again.
      expect(s.blocked()).toBeNull();
      await s.loop.checkBases(s.db, s.task);
      const v = taskView(taskDto(s.db, s.t()), OPTS);
      expect([v.primary, v.second, ...v.more].map((a) => a?.kind)).toContain(kind === "get" ? "get-commits" : "update");
      await go();
    },
    // The branch is as it was, and the reason has the way out.
    stopped: async (why: string) => {
      const start = kind === "get" ? `The app did not get the commits of ${BRANCH}: ` : "The update from main stopped: ";
      expect(s.blocked()?.text).toBe(`${start}${why}. The branch is as it was.`);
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

const twins = (a: string, b: string) => `${a} and ${b} differ only in upper and lower case, and this disk can hold only one of them.`;
const ownWay = (own: string, repo: string, again = "Then update again") =>
  `Give ${own} another name in this task, with more than a change of upper and lower case. Run git mv in the folder ${repo} and commit. ${again}`;
const SERVER_WAY = "Rename one of them in a new commit on the server, then try again";
describe.each([...KINDS])("%s: two names that differ only in case", (kind) => {
  const then = kind === "get" ? "Then get the commits again" : "Then update again";
  const [old, now] = ["docs/Guide.md", "docs/guide.md"];
  const base = { [old]: long("old") };

  test.skipIf(!ignoresCase)(
    "AC-PRG285: the update stops before a run of Claude, and no file gets lost",
    async () => {
      const added = await run(kind, base, [{ [old]: long("mine") }], { [old]: null, [now]: "their new text\n" }, [
        { said: said(old, "delete") },
      ]);
      expect(added.asked).toBe(0);
      await added.stopped(`${twins(old, now)} ${ownWay(old, added.repo, then)}`);
      expect(added.disk(old)).toBe(long("mine"));

      const mine = await run(kind, base, [{ [old]: null }, { [now]: "my new text\n" }], { [old]: long("theirs") });
      // The rebase stops for the delete, and its next commit adds the second name.
      expect(mine.asked).toBe(kind === "rebase" ? 1 : 0);
      await mine.stopped(`${twins(old, now)} ${ownWay(now, mine.repo, then)}`);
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
  const then = kind === "get" ? "Then get the commits again" : "Then update again";
  const [mine, theirs] = ["docs/Guide.md", "docs/guide.md"];
  const why = twins(mine, theirs);

  test.skipIf(!ignoresCase)(
    "AC-PRG285: the update stops when each side adds one of the names, or the other side adds one to a file that the task changed",
    async () => {
      const both = await run(kind, { "a.md": "a\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      await both.stopped(`${why} ${ownWay(mine, both.repo, then)}`);
      expect(both.disk(mine)).toBe("my text\n");
      const changed = await run(kind, { [mine]: "old\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      // AC-PRG300: the check for files in the way of the update stops this one first, with the same reason.
      await changed.stopped(`${why} ${SERVER_WAY}`);
      expect(changed.disk(mine)).toBe("my text\n");
    },
    SLOW * 2,
  );

  test.skipIf(!ignoresCase)(
    "AC-PRG285: each way out ends with a green update, and the disk has the text of both sides",
    async () => {
      const green = async (c: Awaited<ReturnType<typeof run>>, files: Record<string, string>) => {
        expect([c.s.blocked()?.text ?? null, updates(c.s).at(-1)?.detail.update?.result]).toEqual([null, "green"]);
        for (const [path, text] of Object.entries(files)) expect([path, await c.file(path), c.disk(path)]).toEqual([path, text, text]);
        expect(await status(await c.s.wt())).toEqual([]);
      };
      // Tell Claude renames the file of the task. The history of the branch keeps the old name.
      const told = await run(kind, { "a.md": "a\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      await told.rename(mine, "docs/Task guide.md", "my text\n");
      await green(told, { [theirs]: "their text\n", "docs/Task guide.md": "my text\n" });
      expect(await told.file(mine)).toBeNull();
      // The same by hand.
      const hand = await run(kind, { "a.md": "a\n" }, [{ [mine]: "my text\n" }], { [theirs]: "their text\n" });
      const w = await hand.s.wt();
      await wtGit(w, ["mv", mine, "docs/mine.md"]);
      await wtGit(w, ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-q", "-m", "by hand"]);
      await hand.again();
      await green(hand, { [theirs]: "their text\n", "docs/mine.md": "my text\n" });
      // Both names are on the server, and a colleague renames one of them there.
      const both = await run(kind, { [mine]: long("old") }, [{ [mine]: long("mine") }], { [theirs]: "their text\n" });
      await remoteCommit(both.s.r, kind === "get" ? BRANCH : "main", { [theirs]: null, "docs/other.md": "their text\n" });
      await both.again();
      await green(both, { [mine]: long("mine"), "docs/other.md": "their text\n" });
    },
    SLOW * 2,
  );

  test.skipIf(!ignoresCase)(
    "AC-PRG285: a rename of the task also helps after one side deleted the other name",
    async () => {
      const added = await run(kind, { [mine]: long("old") }, [{ [mine]: long("mine") }], { [mine]: null, [theirs]: "their text\n" });
      await added.rename(mine, "docs/task.md", long("mine"), [{ said: said("docs/task.md", "keep") }]);
      expect([added.s.blocked()?.text ?? null, await added.file(mine), await added.file("docs/task.md")]).toEqual([
        null,
        null,
        long("mine"),
      ]);
      expect([await added.file(theirs), added.disk(theirs)]).toEqual(["their text\n", "their text\n"]);
      expect(await status(await added.s.wt())).toEqual([]);

      // The task has the new name, and the other side changed the file with the old name.
      const moved = await run(kind, { [mine]: long("old") }, [{ [mine]: null }, { [theirs]: "my text\n" }], { [mine]: long("theirs") }, [
        { said: said(mine, "delete") },
      ]);
      await moved.rename(theirs, "docs/task.md", "my text\n", [{}]);
      expect([moved.s.blocked()?.text ?? null, moved.disk(mine), moved.disk("docs/task.md")]).toEqual([null, long("theirs"), "my text\n"]);
      expect(await status(await moved.s.wt())).toEqual([]);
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
  "AC-PRG285: a submodule and an added repository stop too, the reason names the path from the folder of the task, and its way out helps",
  async () => {
    const byGit = ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid"];
    const m = await multiTask();
    // The runs of Claude can move a file here, so the reason names Claude.
    m.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
    await m.commitMore({ "lib/New.h": "int mine;\n" });
    await remoteCommit(m.m.lib, "main", { "new.h": "int theirs;\n" });
    const again = async (x: Pick<typeof m, "loop" | "db" | "task" | "part" | "t">) => {
      expect((await x.loop.update(x.db, x.task, x.part().id, version(x))).status).toBe(202);
      await x.loop.idle(x.task);
    };
    await again(m);
    const lib = (await m.tree("lib")).wt as Awaited<ReturnType<typeof m.wt>>;
    expect(m.blocked()?.text).toContain(
      `${twins("lib/New.h", "lib/new.h")} Give lib/New.h another name in this task, with more than a change of upper and lower case. Tell Claude to rename it, or run git mv in the folder ${lib.repo} and commit. Then update again. The branch is as it was.`,
    );
    const writes = [
      { path: "repo/lib/New.h", remove: true as const },
      { path: "repo/lib/task.h", text: "int mine;\n" },
    ];
    m.scenario({ "implement:instruct": [{ writes, implement: implement() }] });
    expect(m.loop.instruct(m.db, m.task, { ...version(m), text: "Rename lib/New.h to lib/task.h." }).status).toBe(202);
    await m.loop.idle(m.task);
    await again(m);
    expect([m.blocked()?.text ?? null, updates(m).at(-1)?.detail.update?.result]).toEqual([null, "green"]);
    for (const [f, text] of [
      ["new.h", "int theirs;\n"],
      ["task.h", "int mine;\n"],
    ] as const)
      expect(readFileSync(join(lib.repo, f), "utf8")).toBe(text);
    expect(await status(lib)).toEqual([]);

    const s = await addedTask({ built: true });
    const tree = (await s.trees()).find((x) => x.row.id === s.libRow);
    const wt = tree?.wt as Awaited<ReturnType<typeof s.wt>>;
    const head = await commitHand(wt, { "New.h": "int mine;\n" });
    s.db.query("UPDATE task_pr SET head = $head WHERE task_repo = $r").run({ head, r: s.libRow });
    await remoteCommit(s.lib, "main", { "new.h": "int theirs;\n" });
    await again(s);
    const [a, b] = [`${tree?.full}/New.h`, `${tree?.full}/new.h`];
    expect(s.blocked()?.text).toContain(`${twins(a, b)} ${ownWay(a, wt.repo)}. The branch is as it was.`);
    expect([await headOf(wt), await status(wt)]).toEqual([head, []]);
    await wtGit(wt, ["mv", "New.h", "task.h"]);
    await wtGit(wt, [...byGit, "commit", "-q", "-m", "by hand"]);
    await again(s);
    expect([s.blocked()?.text ?? null, updates(s).at(-1)?.detail.update?.result]).toEqual([null, "green"]);
    expect(readFileSync(join(wt.repo, "new.h"), "utf8")).toBe("int theirs;\n");
    expect(await status(wt)).toEqual([]);
  },
  SLOW * 2,
);

test.skipIf(!ignoresCase)(
  "AC-PRG302: a picked base needs a rebase, so a name of an earlier commit stops it, and one commit in its place helps",
  async () => {
    const s = await builtTask({ base: "develop" });
    const go = async () => {
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
    };
    const old = await remoteCommit(s.r, "develop", { "develop.txt": "old base\n" });
    await go();
    await commitMine(s, { "Guide.md": "my text\n" });
    const head = await commitMine(s, { "Guide.md": null, "task.md": "my text\n" });
    await remoteCommit(s.r, "main", { "guide.md": "their text\n" });
    await git(["--git-dir", s.r.remote, "update-ref", "-d", "refs/heads/develop"], { env: s.r.env });
    s.loop.build(s.db, s.task);
    await s.loop.idle(s.task);
    expect((await s.loop.base(s.db, s.task, { ...version(s), taskRepo: 0, branch: "main" })).status).toBe(200);
    await s.loop.idle(s.task);
    await go();
    const w = await s.wt();
    expect(s.blocked()?.text).toBe(
      `The update from main stopped: an earlier commit of the branch has Guide.md, and main has guide.md. This disk can hold only one of them. In the folder ${w.repo}, run git reset --soft ${old.slice(0, 12)} and commit, so the branch has one commit. Then update again. The branch is as it was.`,
    );
    expect(await headOf(w)).toBe(head);
    await wtGit(w, ["reset", "-q", "--soft", old]);
    await wtGit(w, ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-q", "-m", "one commit"]);
    await go();
    expect([s.blocked()?.text ?? null, updates(s).at(-1)?.detail.update?.result]).toEqual([null, "green"]);
    expect([readFileSync(join(w.repo, "guide.md"), "utf8"), readFileSync(join(w.repo, "task.md"), "utf8")]).toEqual([
      "their text\n",
      "my text\n",
    ]);
    expect([await status(w), (await wtGit(w, ["ls-tree", "--name-only", "HEAD", "develop.txt"])).trim()]).toEqual([[], ""]);
  },
  SLOW,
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
