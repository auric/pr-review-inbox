// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// landedIn (update.ts): whether the target has the whole change of a branch (docs/plans/review-v2/spec.md AC-PRG238 and AC-PRG239).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { gitSetup } from "../../src/server/review/workspace";
import { landedIn, pointerFor } from "../../src/server/tasks/update";
import type { Worktree } from "../../src/server/tasks/worktree";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-landed-")));
const cache = join(root, "repo.git");
const { env } = gitSetup(root);
const run = async (args: string[], stdin?: string) =>
  (await git([`--git-dir=${cache}`, "-c", "user.name=U", "-c", "user.email=u@example.com", ...args], { env, stdin })).trim();
type Files = Record<string, string>;
// Equal commits of one second have the same ID, so each one gets its own message.
let commits = 0;
const commit = async (files: Files, ...parents: string[]) => {
  const lines = await Promise.all(
    Object.entries(files).map(async ([path, text]) => `100644 blob ${await run(["hash-object", "-w", "--stdin"], text)}\t${path}\n`),
  );
  const tree = await run(["mktree"], lines.join(""));
  return run(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", `c${++commits}`]);
};
const text = (first: string, last: string) => `${first}\n${"x\n".repeat(20)}${last}\n`;
// starts: the heads that the part had, with their base commits, as repos.ts startsOf reads them.
const landed = (base: string, head: string, target: string, starts: Record<string, string> = {}) =>
  landedIn(
    root,
    cache,
    base,
    head,
    target,
    Object.entries(starts).map(([h, b]) => ({ head: h, base: b })),
  );

let base: string;
beforeAll(async () => {
  console.log(`landed.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/update", import.meta.dir)}`);
  await git(["init", "-q", "--bare", cache], { env });
});
beforeEach(async () => {
  base = await commit({ a: text("top", "end") });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// The branch changes the first line of a and adds b. target gets it by a merge commit, after somebody else changed the last line of a.
const merged = async () => {
  const head = await commit({ a: text("mine", "end"), b: "b\n" }, base);
  const other = await commit({ a: text("top", "other") }, base);
  const target = await commit({ a: text("mine", "other"), b: "b\n" }, other, head);
  return { head, target };
};

test("AC-PRG238: target has the change after a merge commit, a squash, and newer edits", async () => {
  const { head, target } = await merged();
  expect(await landed(base, head, target)).toBe("yes");
  const squash = await commit({ a: text("mine", "end"), b: "b\n" }, base);
  expect(await landed(base, head, squash)).toBe("yes");
  // A newer edit of the same line, and of the added file.
  expect(await landed(base, head, await commit({ a: text("newer", "other"), b: "b 2\n" }, target))).toBe("yes");
  // Somebody renamed the added file. git sees no rename without the file in the base, so the app is not sure.
  expect(await landed(base, head, await commit({ a: text("mine", "other"), c: "b\n" }, target))).toBe("undone");
}, 60_000);

test("AC-PRG238: a revert counts when somebody else changed the same file, and also for one file or a part of a file", async () => {
  const { head, target } = await merged();
  // The old rule compared whole files with the base, and a has the edit of somebody else.
  expect(await landed(base, head, await commit({ a: text("top", "other") }, target))).toBe("undone");
  expect(await landed(base, head, await commit({ a: text("mine", "other") }, target))).toBe("undone");
  expect(await landed(base, head, await commit({ a: text("top", "other"), b: "b\n" }, target))).toBe("undone");
  // A revert of the first line beside a newer edit of the last one.
  const both = await commit({ a: text("mine", "mine"), b: "b\n" }, base);
  const at = await commit({ a: text("mine", "mine"), b: "b\n" }, base, both);
  expect(await landed(base, both, await commit({ a: text("top", "newer"), b: "b\n" }, at))).toBe("undone");
  expect(await landed(base, both, await commit({ a: text("newer", "end"), b: "b\n" }, at))).toBe("undone");
  expect(await landed(base, both, await commit({ a: text("mine", "newer"), b: "b\n" }, at))).toBe("yes");
});

// The last line is of somebody else, as in merged().
const MINE = { a: text("mine", "other"), b: "b\n" };
const PLAIN = { a: text("top", "other") };

test("AC-PRG249: a strict comparison takes a newer edit of the same place as a change that is not there", async () => {
  const { head, target } = await merged();
  const strict = (at: string) => landedIn(root, cache, base, head, at, [], true);
  expect(await strict(target)).toBe("yes");
  // Of a line, and of the added file.
  for (const files of [
    { ...MINE, a: text("newer", "other") },
    { ...MINE, b: "b 2\n" },
  ]) {
    const newer = await commit(files, target);
    expect([await landed(base, head, newer), await strict(newer)]).toEqual(["yes", "undone"]);
  }
}, 60_000);

test("AC-PRG239: after a merge commit and one or two updates, target has the change until somebody reverts it", async () => {
  const { head, target } = await merged();
  const one = await commit(MINE, head, target);
  expect(await landed(target, one, target, { [head]: base })).toBe("yes");
  const next = await commit({ ...MINE, c: "c\n" }, target);
  const two = await commit({ ...MINE, c: "c\n" }, one, next);
  const starts = { [head]: base, [one]: target };
  expect(await landed(next, two, next, starts)).toBe("yes");
  // Reverts after the updates, of all and of one file, and a revert of the revert.
  const gone = await commit({ ...PLAIN, c: "c\n" }, next);
  expect(await landed(next, two, gone, starts)).toBe("undone");
  expect(await landed(next, two, await commit({ ...MINE, a: PLAIN.a, c: "c\n" }, next), starts)).toBe("undone");
  expect(await landed(next, two, await commit({ ...MINE, c: "c\n" }, gone), starts)).toBe("yes");
}, 60_000);

test("AC-PRG239: an update that merged a revert, also of a part, after a merge commit, a squash, and a fast-forward", async () => {
  const { head, target } = await merged();
  const other = await commit(PLAIN, base);
  const squash = await commit(MINE, other);
  for (const [merge, left] of [
    [target, PLAIN],
    [squash, PLAIN],
    [head, { a: text("top", "end") }],
  ] as const) {
    const whole = merge === head ? { a: text("mine", "end"), b: "b\n" } : MINE;
    const starts = { [head]: base };
    expect(await landed(merge, await commit(whole, head, merge), merge, starts)).toBe("yes");
    // The whole change, the change of a, and the file b.
    for (const files of [left, { ...whole, a: left.a }, { a: whole.a }]) {
      const reverted = await commit(files, merge);
      expect(await landed(reverted, await commit(files, head, reverted), reverted, starts)).toBe("undone");
    }
  }
}, 60_000);

test("AC-PRG239: a second update and more commits keep the revert, and a revert of the revert ends it", async () => {
  const { head, target } = await merged();
  const reverted = await commit(PLAIN, target);
  const update = await commit(PLAIN, head, reverted);
  const starts = { [head]: base };
  const next = await commit({ ...PLAIN, c: "c\n" }, reverted);
  const two = await commit({ ...PLAIN, c: "c\n" }, update, next);
  expect(await landed(next, two, next, { ...starts, [update]: reverted })).toBe("undone");
  // Two commits that cancel each other out.
  const more = await commit(PLAIN, await commit({ ...PLAIN, d: "d\n" }, update));
  expect(await landed(reverted, more, reverted, starts)).toBe("undone");
  // Somebody reverts the revert, after and before the update.
  const back = await commit(MINE, reverted);
  expect(await landed(reverted, update, back, starts)).toBe("yes");
  expect(await landed(back, await commit(MINE, head, back), back, starts)).toBe("yes");
}, 60_000);

test("AC-PRG239, AC-PRG246: a merge by hand moves the base commit later, and the old one stays known", async () => {
  const { head, target } = await merged();
  const update = await commit(MINE, head, target);
  // The app did not record the merge yet.
  expect(await landed(base, update, target)).toBe("yes");
  // It moved the base commit. The kept pair names a head that is not the tip before the merge.
  const other = await commit({ a: text("mine", "end") }, base);
  expect(await landed(target, update, target, { [other]: base })).toBe("yes");
  const reverted = await commit(PLAIN, target);
  const hand = await commit(PLAIN, head, reverted);
  expect(await landed(base, hand, reverted)).toBe("undone");
  expect(await landed(reverted, hand, reverted, { [other]: base })).toBe("undone");
  // An update of the app after it.
  const next = await commit({ ...PLAIN, c: "c\n" }, reverted);
  const two = await commit({ ...PLAIN, c: "c\n" }, hand, next);
  expect(await landed(next, two, next, { [other]: base, [hand]: reverted })).toBe("undone");
  // No source has the start of the branch: the app is not sure.
  expect(await landed(target, update, target)).toBe("undone");
}, 60_000);

test("AC-PRG239: commits that cancel each other out need no PR, before and after an update", async () => {
  const own = await commit({ a: text("top", "end") }, await commit({ a: text("top", "end"), c: "c\n" }, base));
  expect(await landed(base, own, base)).toBe("yes");
  const next = await commit(PLAIN, base);
  expect(await landed(next, await commit(PLAIN, own, next), next, { [own]: base })).toBe("yes");
  // The update kept the change, and a later commit took it back.
  const { head } = await merged();
  const kept = await commit(PLAIN, await commit(MINE, head, next));
  expect(await landed(next, kept, next, { [head]: base })).toBe("yes");
}, 60_000);

test("AC-PRG239: the merge of a commit of a colleague is no update", async () => {
  const { head } = await merged();
  const theirs = await commit({ a: text("mine", "end"), b: "b\n", d: "d\n" }, head);
  const tip = await commit({ a: text("mine", "end"), b: "b\n", d: "d\n" }, head, theirs);
  const other = await commit(PLAIN, base);
  const target = await commit({ ...MINE, d: "d\n" }, other, tip);
  expect(await landed(base, tip, target)).toBe("yes");
  // Somebody reverts the commit of the colleague, then the other one.
  expect(await landed(base, tip, await commit(MINE, target))).toBe("undone");
  expect(await landed(base, tip, await commit({ ...PLAIN, d: "d\n" }, target))).toBe("undone");
}, 60_000);

test("AC-LG64: the pointer of the parent goes to the library head only when that head has every change of the commit in the base", async () => {
  // The parent repository points lib at commit at. head: the library branch of part 2, after its update from the library base.
  const point = async (at: string, head: string) => {
    const tree = await run(["mktree", "--missing"], `160000 commit ${at}\tlib\n`);
    const newBaseHead = await run(["commit-tree", tree, "-m", "c"]);
    const wt = { admin: cache, repo: root, cache, env } as unknown as Worktree;
    const sub = { path: "lib", name: "PROJ/lib", cache, head, merged: false, next: "" };
    return pointerFor(root, { wt, name: "PROJ/app", base: "main", newBaseHead }, sub).catch((e: Error) => e.message);
  };
  const apart = "The new main of PROJ/app points lib at a commit that the PROJ/lib task branch does not contain.";
  const at = await commit({ a: text("mine", "end") }, base);
  const two = await commit({ a: text("top", "end"), two: "2\n" }, base);
  for (const squash of [true, false])
    for (const foreign of [true, false]) {
      const last = foreign ? "other" : "end";
      const before = await commit({ a: text("top", last) }, base);
      const main = await commit({ a: text("mine", last) }, before, ...(squash ? [] : [at]));
      const head = await commit({ a: text("mine", last), two: "2\n" }, two, main);
      expect([squash, foreign, await point(at, head)]).toEqual([squash, foreign, head]);
      // Before the update, and with the commit of a colleague that no update brought: main of the library, or another branch.
      expect(await point(at, two)).toBe(apart);
      expect(await point(await commit({ a: text("mine", last), ada: "a\n" }, main), head)).toBe(apart);
      expect(await point(await commit({ a: text("mine", "ada") }, at), head)).toBe(apart);
    }
  // Somebody took the squashed change out of the library base, and the parent still has it.
  const squash = await commit({ a: text("mine", "end") }, base);
  const undone = await commit({ a: text("top", "end") }, squash);
  expect(await point(at, await commit({ a: text("top", "end"), two: "2\n" }, two, undone))).toBe(apart);
}, 60_000);
