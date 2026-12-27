// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// landedIn (update.ts): whether the target has the whole change of a branch (docs/plans/review-v2/spec.md AC-PRG238 and AC-PRG239).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { gitSetup } from "../../src/server/review/workspace";
import { landedIn } from "../../src/server/tasks/update";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-landed-")));
const cache = join(root, "repo.git");
const { env } = gitSetup(root);
const run = async (args: string[], stdin?: string) =>
  (await git([`--git-dir=${cache}`, "-c", "user.name=U", "-c", "user.email=u@example.com", ...args], { env, stdin })).trim();
type Files = Record<string, string>;
const commit = async (files: Files, ...parents: string[]) => {
  const lines = await Promise.all(
    Object.entries(files).map(async ([path, text]) => `100644 blob ${await run(["hash-object", "-w", "--stdin"], text)}\t${path}\n`),
  );
  const tree = await run(["mktree"], lines.join(""));
  return run(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "c"]);
};
const text = (first: string, last: string) => `${first}\n${"x\n".repeat(20)}${last}\n`;
const landed = (base: string, head: string, target: string) => landedIn(root, cache, base, head, target);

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
});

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

test("AC-PRG239: an update that merged the revert proves nothing, and commits that cancel each other out need no PR", async () => {
  const { head, target } = await merged();
  const reverted = await commit({ a: text("top", "other") }, target);
  const same = { a: text("top", "other") };
  const update = await commit(same, head, reverted);
  expect(await landed(reverted, update, reverted)).toBe("undone");
  // Two more commits that cancel each other out change nothing about it.
  const more = await commit(same, await commit({ ...same, c: "c\n" }, update));
  expect(await landed(reverted, more, reverted)).toBe("undone");
  // The own commits cancel each other out, without and with an update.
  const own = await commit({ a: text("top", "end") }, await commit({ a: text("top", "end"), c: "c\n" }, base));
  expect(await landed(base, own, base)).toBe("yes");
  const next = await commit({ a: text("top", "end 2") }, base);
  expect(await landed(next, await commit({ a: text("top", "end 2") }, own, next), next)).toBe("yes");
  // The target got the change as a squash before the update.
  const squash = await commit({ a: text("mine", "end"), b: "b\n" }, base);
  expect(await landed(squash, await commit({ a: text("mine", "end"), b: "b\n" }, head, squash), squash)).toBe("yes");
});
