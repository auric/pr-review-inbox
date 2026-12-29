// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md AC-PRG173 to AC-PRG176, AC-PRG186, AC-PRG188 to AC-PRG190, AC-PRG200, AC-PRG201, AC-PRG204, AC-PRG275 to AC-PRG281, and AC-PRG283: a resolve step may not lose the change of one side without a word. "Get their commits" merges the server
// branch, and "Update from <base>" merges or rebases. A rebase swaps the index stages of the two sides.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inMerge, inRebase } from "../../src/server/tasks/update";
import { status, wtGit } from "../../src/server/tasks/worktree";
import { byHand, commitMine, get, pushedTask, updates, version } from "./get-commits-fixture";
import { BRANCH, builtTask, cleanup, headOf, implement, remoteCommit, SLOW } from "./update-fixture";

console.log(`update-lost.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/update", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type Files = Record<string, string | null>;
type Write = { path: string; text?: string; remove?: true };
type Said = { path: string; action: "delete" | "keep"; why: string };
const KINDS = ["get", "merge", "rebase"] as const;
// The remote of the fixture has this file with this text.
const FILE = "README.md";
const TEXT = "README.md\n";
// kind: "Get their commits", or the update from the base after or before the first push. mine: one commit per entry. bits: the sides that
// make the file o.path executable. o.base: the files that both sides have before they change them. o.said: deletedFiles of
// the result, one list per stop.
async function conflict(
  kind: (typeof KINDS)[number],
  mine: Files | Files[],
  theirs: Files,
  writes: Write[],
  bits: ("mine" | "theirs")[] = [],
  o: { base?: Files; path?: string; said?: Said[][] } = {},
) {
  const path = o.path ?? FILE;
  const step = { writes: writes.map((w) => ({ ...w, path: `repo/${w.path}` })) };
  const steps = o.said?.map((deletedFiles) => ({ ...step, implement: implement({ deletedFiles }) })) ?? [step];
  const seq = { "implement:resolve": steps } as never;
  const s = await (kind === "rebase" ? builtTask : pushedTask)({ seq });
  const target = kind === "get" ? BRANCH : "main";
  const go = async () => {
    if (kind === "get") return expect(await get(s)).toEqual([202]);
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
  };
  if (o.base) {
    await remoteCommit(s.r, target, o.base);
    await go();
    expect(s.blocked()).toBeNull();
  }
  const w = await s.wt();
  let head = "";
  for (const files of [mine].flat()) head = await commitMine(s, files);
  // git reads the bit from the disk where core.fileMode is true, else from the index.
  if (bits.includes("mine")) {
    chmodSync(join(w.repo, path), 0o755);
    await wtGit(w, ["update-index", "--chmod=+x", path]);
    head = await commitMine(s, { "bit.txt": "1\n" });
  }
  let server = await remoteCommit(s.r, target, theirs);
  if (bits.includes("theirs")) {
    const { g } = s.r;
    await g(["read-tree", server]);
    await g(["update-index", "--add", "--cacheinfo", `100755,${await g(["rev-parse", `${server}:${path}`])},${path}`]);
    server = await g(["commit-tree", await g(["write-tree"]), "-p", server, "-m", "Make it executable"]);
    await g(["update-ref", `refs/heads/${target}`, server]);
  }
  await go();
  const asked = s.runCalls().find((c) => s.modeOf(c) === "resolve");
  const text = asked?.context["conflicts.md"] ?? "";
  const list = text.split("## Files with conflicts (paths from ./repo)\n\n")[1]?.split("\n\n")[0]?.trim().split("\n");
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
    text,
    list,
    stopped,
    row,
    who: kind === "get" ? "a colleague" : "main",
    side: kind === "get" ? "server side" : "base side",
  };
}

const by = (why?: string) => (why ? ` Claude: ${why}` : "");
const n1 = (path: string, who: string, why?: string) =>
  `${path} is gone: ${who} deleted it, and this task had changed it. Check that no change of this task is missing.${by(why)}`;
const n2 = (path: string, who: string, why?: string) => `${path} stays: this task changed it, and ${who} had deleted it.${by(why)}`;
const n3 = (path: string, who: string) =>
  `${path} stays: ${who} changed it, and this task had deleted it. To delete it again, tell Claude.`;
const long = (x: string) => `${"some line of the document\n".repeat(12)}${x}\n`;
const has = (c: { w: { repo: string } }, path: string) => existsSync(join(c.w.repo, path));
const read = (c: { w: { repo: string } }, path: string) => readFileSync(join(c.w.repo, path), "utf8");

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
      const note = `In ${FILE}, the result has the version of main. Check that no change of this task is missing.`;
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

describe.each([...KINDS])("%s: a file that one side deleted", (kind) => {
  const [mine, gone] = [{ [FILE]: "my text\n" }, { [FILE]: null }];

  test(
    "AC-PRG275: delete removes the file, the update goes on, and the note has the reason on one line",
    async () => {
      const said = [{ path: FILE, action: "delete" as const, why: "Its text moved\n to docs/guide.md." }];
      const c = await conflict(kind, mine, gone, [], [], { said: [said] });
      const note = n1(FILE, c.who, "Its text moved to docs/guide.md.");
      expect([c.s.blocked(), has(c, FILE), c.row()?.aside, c.row()?.notes]).toEqual([null, false, [note], [note]]);
      expect([await status(c.w), await inMerge(c.w), await inRebase(c.w)]).toEqual([[], false, false]);
      expect(c.asked?.stdin).toContain("add an entry to deletedFiles");
    },
    SLOW,
  );

  test(
    "AC-PRG276: keep, or an edit without an entry, keeps the file with a note",
    async () => {
      const said = [{ path: FILE, action: "keep" as const, why: "The task needs it." }];
      const keep = await conflict(kind, mine, gone, [], [], { said: [said] });
      expect([keep.s.blocked(), read(keep, FILE), keep.row()?.aside]).toEqual([
        null,
        "my text\n",
        [n2(FILE, keep.who, "The task needs it.")],
      ]);
      const edit = await conflict(kind, mine, gone, [{ path: FILE, text: "new text\n" }]);
      expect([edit.s.blocked(), read(edit, FILE), edit.row()?.aside]).toEqual([null, "new text\n", [n2(FILE, edit.who)]]);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG277: an entry for another path or for another kind of conflict deletes nothing",
    async () => {
      const said = [`./${FILE}`, ` ${FILE}`, FILE.toLowerCase(), "src/feature.ts", "../step.md", "*"].map((path) => ({
        path,
        action: "delete" as const,
        why: "",
      }));
      const c = await conflict(kind, mine, gone, [], [], { said: [said] });
      await c.stopped(`${FILE} is still as this task has it, but ${c.who} deleted it`);
      expect([has(c, FILE), has(c, "src/feature.ts")]).toEqual([true, true]);

      const text = await conflict(kind, mine, { [FILE]: "their text\n" }, [{ path: FILE, text: "both\n" }], [], {
        said: [[{ path: FILE, action: "delete", why: "" }]],
      });
      expect([text.s.blocked(), read(text, FILE), text.row()?.aside]).toEqual([null, "both\n", []]);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG278: a file that the task deleted and the other side changed stays with their version, whatever Claude says or writes",
    async () => {
      const said = [[{ path: FILE, action: "delete" as const, why: "The task deleted it." }]];
      const theirs = { [FILE]: "their text\n" };
      for (const writes of [[], [{ path: FILE, text: "cut\n" }], [{ path: FILE, remove: true as const }]]) {
        const c = await conflict(kind, gone, theirs, writes, [], { said });
        expect([c.s.blocked(), await wtGit(c.w, ["show", `HEAD:${FILE}`]), read(c, FILE), c.row()?.aside]).toEqual([
          null,
          "their text\n",
          "their text\n",
          [n3(FILE, c.who)],
        ]);
      }
    },
    SLOW * 3,
  );

  test(
    "AC-PRG279: the rules hold for a file that the task renamed, and for a binary file",
    async () => {
      const base = { "guide.md": long("old") };
      const moved = { "guide.md": null, "docs/guide.md": long("mine") };
      const name = await conflict(kind, moved, { "guide.md": null }, [], [], {
        base,
        said: [[{ path: "docs/guide.md", action: "delete", why: "" }]],
      });
      expect([name.s.blocked(), has(name, "guide.md"), has(name, "docs/guide.md"), name.row()?.aside]).toEqual([
        null,
        false,
        false,
        [n1("docs/guide.md", name.who)],
      ]);
      const binary = await conflict(kind, { [FILE]: "\0mine" }, gone, [], [], { said: [[{ path: FILE, action: "keep", why: "" }]] });
      expect(binary.text).toMatch(/\n {4}Binary files \S+ and \S+ differ\n/);
      expect([binary.s.blocked(), read(binary, FILE), binary.row()?.aside]).toEqual([null, "\0mine", [n2(FILE, binary.who)]]);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG281: the Undo brings the file back and takes the note out",
    async () => {
      // The red check gives the Undo.
      const c = await conflict(kind, { ...mine, "src/feature.ts": "broken\n" }, gone, [], [], {
        said: [[{ path: FILE, action: "delete", why: "" }]],
      });
      expect([c.s.blocked()?.kind, has(c, FILE), c.row()?.aside]).toEqual(["red", false, [n1(FILE, c.who)]]);
      expect((await c.s.loop.undoUpdate(c.s.db, c.s.task, c.s.part().id, version(c.s))).status).toBe(200);
      expect([read(c, FILE), c.row()?.aside]).toEqual(["my text\n", []]);
    },
    SLOW,
  );

  test(
    "AC-PRG283: conflicts.md shows the change of the file that is left, at most 10,000 characters",
    async () => {
      const c = await conflict(kind, { [FILE]: "my text\n# Not a heading\n" }, gone, [], []);
      expect(c.text).toContain(`## The change of ${FILE} on the task side\n\n    diff --git `);
      expect(c.text).toContain("\n    -README.md\n    +my text\n    +# Not a heading\n");
      const big = await conflict(kind, gone, { [FILE]: "their text\n".repeat(2000) }, []);
      const shown = big.text.split(`## The change of ${FILE} on the ${big.side}, the first 10,000 characters\n\n`)[1] as string;
      const cut = shown.trimEnd().split("\n");
      expect(cut.every((l) => l.startsWith("    "))).toBe(true);
      // trimEnd takes a last line end.
      expect([9_999, 10_000]).toContain(cut.map((l) => l.slice(4)).join("\n").length);
    },
    SLOW * 2,
  );
});

test(
  "AC-PRG280: two stops of one rebase for one file: only the note of the last stop shows",
  async () => {
    const mine = [{ [FILE]: "one\n" }, { [FILE]: "two\n" }];
    const entry = (action: Said["action"]) => [{ path: FILE, action, why: `${action} it.` }];
    const keep = await conflict("rebase", mine, { [FILE]: null }, [], [], { said: [entry("delete"), entry("keep")] });
    expect([keep.s.blocked(), read(keep, FILE), keep.row()?.aside]).toEqual([null, "two\n", [n2(FILE, "main", "keep it.")]]);
    const gone = await conflict("rebase", mine, { [FILE]: null }, [], [], { said: [entry("delete"), entry("delete")] });
    expect([gone.s.blocked(), has(gone, FILE), gone.row()?.aside]).toEqual([null, false, [n1(FILE, "main", "delete it.")]]);
  },
  SLOW * 2,
);

describe.each([...KINDS])("%s: a resolve step that decides", (kind) => {
  test(
    "AC-PRG174: a delete, one of two new names, and a file of the other side that the task deleted go on",
    async () => {
      const gone = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: null }, [{ path: FILE, remove: true }]);
      expect([gone.s.blocked(), existsSync(join(gone.w.repo, FILE)), gone.row()?.aside]).toEqual([null, false, [n1(FILE, gone.who)]]);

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
      const note = `In ${FILE}, the result has the version of this task. Check that no change of ${c.who} is missing.`;
      expect([c.s.blocked(), c.row()?.aside, c.row()?.notes]).toEqual([null, [note], [note]]);
      const other = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: "their text\n" }, [{ path: FILE, text: "their text\n" }]);
      const text = `In ${FILE}, the result has the version of ${c.who}. Check that no change of this task is missing.`;
      expect([other.s.blocked(), other.row()?.aside]).toEqual([null, [text]]);
      if (kind !== "get") return;
      // A red check gives the Undo. The kept edit of the user stays in the Task view.
      const red = await conflict(kind, { "src/feature.ts": "my text\n" }, { "src/feature.ts": "their text\n" }, [
        { path: "src/feature.ts", text: "my text\n" },
      ]);
      expect([red.s.blocked()?.kind, red.row()?.aside.length]).toEqual(["red", 1]);
      expect((await red.s.loop.undoUpdate(red.s.db, red.s.task, red.s.part().id, version(red.s))).status).toBe(200);
      expect([red.row()?.aside, red.row()?.notes[0]]).toEqual([[], note.replace(FILE, "src/feature.ts")]);
    },
    SLOW * 3,
  );

  test(
    "AC-PRG176: the commit keeps the executable bit that one side set, also where git does not read it from the disk",
    async () => {
      for (const bit of ["theirs", "mine"] as const) {
        const c = await conflict(kind, { [FILE]: "my text\n" }, { [FILE]: "their text\n" }, [{ path: FILE, text: "both\n" }], [bit]);
        expect(c.s.blocked()).toBeNull();
        expect([bit, (await wtGit(c.w, ["ls-tree", "HEAD", FILE])).slice(0, 6), await status(c.w)]).toEqual([bit, "100755", []]);
        // Both sides add the script, so no merge base tells who set the bit.
        const path = "run.sh";
        const both = await conflict(kind, { [path]: "mine\n" }, { [path]: "theirs\n" }, [{ path, text: "both\n" }], [bit], { path });
        expect([bit, both.s.blocked(), (await wtGit(both.w, ["ls-tree", "HEAD", path])).slice(0, 6)]).toEqual([bit, null, "100755"]);
      }
    },
    SLOW * 4,
  );

  test(
    "AC-PRG186: a path that is a file on one side and a folder on the other stops before a run of Claude",
    async () => {
      const why = "tools is a file on one side and a folder on the other, and git cannot keep both";
      const file = await conflict(kind, { tools: "my tool\n" }, { "tools/build.txt": "1\n" }, []);
      expect(file.asked).toBeUndefined();
      await file.stopped(why);
      const folder = await conflict(kind, { "tools/build.txt": "1\n" }, { tools: "their tool\n" }, []);
      expect(folder.asked).toBeUndefined();
      await folder.stopped(why);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG188: changes that git merges by itself need no Claude and no merge by hand",
    async () => {
      const text = (first: string) => [first, ..."abcdefgh", ""].join("\n");
      const base = { "a.txt": text("0"), "b.txt": text("1"), "c.txt": "old\n", "run.sh": "1\n" };
      const both = { "c.txt": "new\n", "same.txt": "same\n", "empty.txt": "" };
      // Each side renames a file that the other side edits. The other side makes run.sh executable.
      const mine = { ...both, "a.txt": text("mine"), "b.txt": null, "b2.txt": text("1"), "run.sh": "2\n" };
      const theirs = { ...both, "a.txt": null, "a2.txt": text("0"), "b.txt": text("theirs") };
      const c = await conflict(kind, mine, theirs, [], ["theirs"], { base, path: "run.sh" });
      expect([c.asked, c.s.blocked(), c.row()?.aside]).toEqual([undefined, null, []]);
      const read = (p: string) => (existsSync(join(c.w.repo, p)) ? readFileSync(join(c.w.repo, p), "utf8") : null);
      expect(["a.txt", "a2.txt", "b.txt", "b2.txt"].map(read)).toEqual([null, text("mine"), null, text("theirs")]);
      expect(["c.txt", "same.txt", "empty.txt", "run.sh"].map(read)).toEqual(["new\n", "same\n", "", "2\n"]);
      expect((await wtGit(c.w, ["ls-tree", "HEAD", "run.sh"])).slice(0, 6)).toBe("100755");
    },
    SLOW,
  );

  test(
    "AC-PRG189: conflict markers in the text of a document are no conflict, and a marker that git wrote still is",
    async () => {
      const doc = (x: string) => `# Conflicts\n\n<<<<<<< HEAD\nyours\n=======\ntheirs\n>>>>>>> branch\n\n${x}\n`;
      const o = { base: { [FILE]: doc("old") } };
      const good = await conflict(kind, { [FILE]: doc("mine") }, { [FILE]: doc("theirs") }, [{ path: FILE, text: doc("both") }], [], o);
      expect(good.list).toEqual([`- ${FILE} (text with conflict markers)`]);
      expect([good.s.blocked(), readFileSync(join(good.w.repo, FILE), "utf8")]).toEqual([null, doc("both")]);
      const left = `${doc("mine")}<<<<<<< HEAD\n`;
      const bad = await conflict(kind, { [FILE]: doc("mine") }, { [FILE]: doc("theirs") }, [{ path: FILE, text: left }], [], o);
      expect(bad.s.blocked()?.text).toContain(`conflict markers remain in ${FILE}`);
    },
    SLOW * 2,
  );

  test(
    "AC-PRG190: a resolved file takes the line ends of the side that changed them",
    async () => {
      const text = (x: string, end: string) => ["one", "two", x, "four", ""].join(end);
      const [lf, crlf] = ["\n", "\r\n"];
      const o = { base: { [FILE]: text("old", lf) } };
      for (const [mine, theirs] of [
        [lf, crlf],
        [crlf, lf],
      ]) {
        const c = await conflict(
          kind,
          { [FILE]: text("mine", mine as string) },
          { [FILE]: text("theirs", theirs as string) },
          [{ path: FILE, text: text("both", lf) }],
          [],
          o,
        );
        expect([c.s.blocked(), await wtGit(c.w, ["show", `HEAD:${FILE}`])]).toEqual([null, text("both", crlf)]);
      }
    },
    SLOW * 2,
  );
});

test(
  "AC-PRG188: a rebase goes on when a later commit of the task deletes the file that the base deleted",
  async () => {
    const c = await conflict("rebase", [{ [FILE]: "my text\n" }, { [FILE]: null }], { [FILE]: null }, []);
    expect([c.s.blocked(), existsSync(join(c.w.repo, FILE)), c.row()?.aside]).toEqual([null, false, []]);
  },
  SLOW,
);

// gitattributes(5): -merge keeps one side on disk and writes no markers.
const LOCK = { ".gitattributes": "data.lock -merge\n", "data.lock": "a\nold\n" };
test(
  "AC-PRG200: rebase: the change of the task in a file without markers is gone, its commit also changed the line ends, and a note says it",
  async () => {
    const c = await conflict("rebase", { "data.lock": "a\r\nmine\r\n" }, { "data.lock": "a\ntheirs\n" }, [], [], { base: LOCK });
    const note = "In data.lock, the result has the version of main. Check that no change of this task is missing.";
    expect([c.s.blocked(), await wtGit(c.w, ["show", "HEAD:data.lock"]), c.row()?.aside]).toEqual([null, "a\r\ntheirs\r\n", [note]]);
  },
  SLOW,
);
test(
  "AC-PRG200: merge: the base changed a file without markers and its line ends, and the update stops",
  async () => {
    const c = await conflict("merge", { "data.lock": "a\nmine\n" }, { "data.lock": "a\r\ntheirs\r\n" }, [], [], { base: LOCK });
    await c.stopped("data.lock is still as this task has it, but main changed it");
  },
  SLOW,
);
test(
  "AC-PRG200: get: Claude keeps the text of the task, a colleague also changed the line ends, and a note says it",
  async () => {
    const mine = "a\nmine\n";
    const c = await conflict("get", { [FILE]: mine }, { [FILE]: "a\r\ntheirs\r\n" }, [{ path: FILE, text: mine }]);
    const note = `In ${FILE}, the result has the version of this task. Check that no change of a colleague is missing.`;
    expect([c.s.blocked(), c.row()?.aside]).toEqual([null, [note]]);
  },
  SLOW,
);
test(
  "AC-PRG200: a side that changed only the line ends loses nothing: no stop and no note",
  async () => {
    const base = { "a.txt": "a\nold\n" };
    const text = [{ path: "a.txt", text: "a\nnew\n" }];
    const c = await conflict("merge", { "a.txt": "a\r\nold\r\n" }, { "a.txt": "a\nnew\n" }, text, [], { base });
    expect([c.s.blocked(), await wtGit(c.w, ["show", "HEAD:a.txt"]), c.row()?.aside]).toEqual([null, "a\r\nnew\r\n", []]);
    const lock = await conflict("merge", { "data.lock": "a\nmine\n" }, { "data.lock": "a\r\nold\r\n" }, [], [], { base: LOCK });
    expect([lock.s.blocked(), await wtGit(lock.w, ["show", "HEAD:data.lock"]), lock.row()?.aside]).toEqual([null, "a\r\nmine\r\n", []]);
  },
  SLOW,
);

test(
  "AC-PRG201: a rebase stops when the base deleted a file that a later commit of the task moves, and goes on when that new name is deleted too",
  async () => {
    const base = { "guide.md": long("old") };
    const moved: Files[] = [{ "guide.md": long("mine") }, { "guide.md": null, "docs/guide.md": long("mine") }];
    const c = await conflict("rebase", moved, { "guide.md": null }, [], [], { base });
    await c.stopped("guide.md is still as this task has it, but main deleted it");
    const gone = await conflict(
      "rebase",
      [...moved, { "docs/guide.md": null }],
      { "guide.md": null },
      [{ path: "guide.md", remove: true }],
      [],
      {
        base,
      },
    );
    expect([gone.s.blocked(), gone.row()?.aside]).toEqual([null, []]);
  },
  SLOW,
);

test(
  "AC-PRG204: a new name that meets another file: a longer marker of git does not get into the commit",
  async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    const body = (x: string) => `${lines}\n${x}\nend\n`;
    const go = (text: string) =>
      conflict(
        "merge",
        { "a.txt": null, "b.txt": body("mine") },
        { "a.txt": body("theirs"), "b.txt": "another file\n" },
        [{ path: "b.txt", text }],
        [],
        {
          base: { "a.txt": body("old") },
        },
      );
    // The index entry of b.txt has this line too.
    const left = await go(body("<<<<<<<< HEAD:b.txt\nmine and theirs"));
    expect(left.s.blocked()?.text).toContain("conflict markers remain in b.txt");
    expect((await go(body("mine and theirs"))).s.blocked()).toBeNull();
  },
  SLOW,
);

test.each(["adds", "removes"])(
  "AC-PRG204: the other side %s conflict-marker-size: git wrote the markers with the size before, and they stop the update",
  async (how) => {
    const doc = (x: string) => `# T\n${x}\nend\n`;
    const attr = { ".gitattributes": "*.md conflict-marker-size=20\n" };
    const [base, now] = how === "adds" ? [{}, attr] : [attr, { ".gitattributes": "# none\n" }];
    for (const kind of ["get", "rebase"] as const) {
      const c = await conflict(kind, { "d.md": doc("mine") }, { "d.md": doc("theirs"), ...now }, [], [], {
        base: { "d.md": doc("old"), ...base },
      });
      expect(c.list).toEqual(["- d.md (text with conflict markers)"]);
      expect(c.s.blocked()?.text).toContain("conflict markers remain in d.md");
    }
  },
  SLOW,
);

const other = (x: string) => `${x} file\n`.repeat(12);
test.each([
  ["copies the file, and a later commit deletes the old one", [{ "b.md": `${other("a")}m\n` }, { "a.md": null }]],
  ["moves the file and then rewrites it", [{ "a.md": null, "b.md": `${other("a")}m\n` }, { "b.md": other("new") }]],
] as [string, Files[]][])(
  "AC-PRG201: a rebase stops when the base deleted a file and the task %s",
  async (_, later) => {
    const base = { "a.md": other("a") };
    const c = await conflict("rebase", [{ "a.md": `${other("a")}m\n` }, ...later], { "a.md": null }, [], [], { base });
    await c.stopped("a.md is still as this task has it, but main deleted it");
  },
  SLOW,
);

// Windows limits a command line to 32767 characters.
test(
  "AC-PRG188: conflicts in 420 files with long names go on",
  async () => {
    const folder = "src/generated/module-with-a-long-name/of-a-large-project";
    const paths = Array.from({ length: 420 }, (_, i) => `${folder}/component-${i}/translation-messages.txt`);
    const writes = paths.map((p) => ({ path: `repo/${p}`, text: "both\n" }));
    const s = await pushedTask({ seq: { "implement:resolve": [{ writes }] } as never });
    await commitMine(s, Object.fromEntries(paths.map((p) => [p, "mine\n"])));
    const { g } = s.r;
    const blob = await g(["hash-object", "-w", "--stdin"], "theirs\n");
    const parent = await g(["rev-parse", "refs/heads/main"]);
    await g(["read-tree", parent]);
    await g(["update-index", "--index-info"], paths.map((p) => `100644 ${blob}\t${p}\n`).join(""));
    await g(["update-ref", "refs/heads/main", await g(["commit-tree", await g(["write-tree"]), "-p", parent, "-m", "Many files"])]);
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
    expect(s.blocked()).toBeNull();
    expect(readFileSync(join((await s.wt()).repo, paths[419] as string), "utf8")).toBe("both\n");
  },
  SLOW * 2,
);
