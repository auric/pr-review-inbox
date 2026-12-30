// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md AC-WAR34 to AC-WAR51: a base branch that is gone, with the pick of another one. The last section tests two
// built parts that share submodules. Temp bare remotes, the fake Bitbucket, and the fake CLI. No test starts the real CLI or reaches a forge
// or Jira.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { git } from "../../src/server/review/git";
import { cachePath, gitSetup } from "../../src/server/review/workspace";
import { oldStart } from "../../src/server/tasks/implement";
import { createPrOpener } from "../../src/server/tasks/pr";
import { taskRepos } from "../../src/server/tasks/repos";
import { taskDto } from "../../src/server/tasks/tasks";
import { BranchGone, fetchBase } from "../../src/server/tasks/update";
import { mergeBase } from "../../src/server/tasks/worktree";
import { TASK_STATE_TEXT } from "../../src/shared/task";
import { shownView } from "../../src/web/tasks/model";
import { point, review, until } from "./loop-fixture";
import {
  blockedOf,
  cleanupAll,
  dirs,
  file,
  joinAt,
  makes,
  marks,
  moveTools,
  openAll,
  pick,
  type S,
  SLOW,
  say,
  setup,
  startIn,
  TWO,
  toolFile,
  toolsPr,
  toolsRow,
  undo,
  update,
} from "./start-commits-fixture";
import { remoteCommit } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/schedule", "tasks/tasks", "tasks/repos", "tasks/worktree"])
  console.log(`gone-base.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

// ---------- A base branch that is gone (spec.md AC-WAR34 to AC-WAR51) ----------

const rowId = (s: S, repo: string) => taskRepos(s.db, s.t()).find((r) => r.repo === repo)?.id as number;
const goneAt = (s: S, repo: string) => ({
  kind: "preflight",
  step: null,
  text: `Needs you: main no longer exists in PROJ/${repo}. Pick another base branch.`,
  base: { taskRepo: rowId(s, repo), branch: "main" },
});
const again = async (s: S) => {
  expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBeLessThan(300);
  await s.loop().idle(s.id);
};

test(
  "AC-WAR34: a later part whose base branch is gone offers the pick, and it starts at the head of the picked branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const two = s.parts[1];
    await s.m.app.g(["update-ref", "refs/heads/release", s.base]);
    const release = await remoteCommit(s.m.app, "release", { "release.txt": "release\n" });
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect([blockedOf(s), s.t().state, s.part(two).state, s.runs()]).toEqual([goneAt(s, "app"), "implementing", "planned", 0]);
    expect(await pick(s, rowId(s, "app"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", release]);
    expect([marks(s), taskDto(s.db, s.t()).parts.map((p) => p.baseBranch)]).toEqual([[], ["main", "release"]]);
  },
  SLOW,
);

test(
  "AC-WAR34: Start this part again and a later part name a gone base branch of the main repository and of a submodule",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const two = s.parts[1];
    for (const r of [s.m.app, s.m.lib]) await r.g(["update-ref", "refs/heads/release", r.base]);
    await s.m.lib.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect([blockedOf(s), s.part(two).state]).toEqual([goneAt(s, "lib"), "planned"]);
    expect(await pick(s, rowId(s, "lib"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state]).toEqual([null, "self_reviewed"]);
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await s.loop().restart(s.db, s.id, two, { version: s.t().version })).toMatchObject({ status: 200 });
    await s.loop().idle(s.id);
    expect([blockedOf(s), s.part(two).state]).toEqual([goneAt(s, "app"), "implementing"]);
    expect(await pick(s, rowId(s, "app"), "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state]).toEqual([null, "self_reviewed"]);
  },
  2 * SLOW,
);

test(
  "AC-WAR35: while a part has its branch on the server, a gone base branch names the way out and offers no pick",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two", false)] } });
    const [one, two] = s.parts;
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    const text = (what: string) =>
      `Needs you: main no longer exists in PROJ/app. ${what} uses the base branch main, so the task cannot take another one. Create main on the server again, then click "Try again".`;
    expect(blockedOf(s)).toEqual({
      kind: "preflight",
      step: null,
      text: text("The branch feature/K-11-one of PROJ/app is on the server and"),
      base: { taskRepo: rowId(s, "app"), branch: "main", held: true },
    });
    s.db.query("UPDATE task_part SET remote_pr = 41 WHERE id = $one").run({ one });
    await again(s);
    expect([blockedOf(s)?.text, s.part(two).state]).toEqual([text("PR #41 of PROJ/app"), "planned"]);
    await s.m.app.g(["update-ref", "refs/heads/main", s.base]);
    await again(s);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", s.base]);
  },
  SLOW,
);

test(
  "AC-WAR36: a part on a tracked branch that is gone names that branch, and it starts after the branch is back",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two", false)] } });
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET adopted = 1 WHERE id = $one").run({ one });
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $one, override = 1 WHERE id = $two").run({ one, two });
    await s.m.app.g(["update-ref", "-d", "refs/heads/feature/K-11-one"]);
    await s.build();
    expect(blockedOf(s)).toEqual({
      kind: "preflight",
      step: null,
      text: 'Needs you: feature/K-11-one no longer exists in PROJ/app, and K-12 builds on it. Create feature/K-11-one on the server again, then click "Try again".',
    });
    await s.m.app.g(["update-ref", "refs/heads/feature/K-11-one", s.own]);
    await again(s);
    expect([s.t().blocked_json, s.part(two).state, s.part(two).base_commit]).toEqual([null, "self_reviewed", s.own]);
  },
  SLOW,
);

test(
  "AC-WAR37: a server that does not answer is not a missing branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    const at = { row: { id: rowId(s, "app") }, project: "PROJ", repo: "app", base: "nope" } as Parameters<typeof fetchBase>[2];
    const fetched = (url: string) => fetchBase(s.dataDir, s.id, at, { url, config: [] }).catch((e) => e);
    const url = s.m.remotes.app as string;
    expect(await fetched(url)).toBeInstanceOf(BranchGone);
    const e = await fetched(`${url}.gone`);
    expect([e instanceof Error, e instanceof BranchGone]).toEqual([true, false]);
    s.m.remotes.app = `${url}.gone`;
    await s.build();
    expect(blockedOf(s).text).toStartWith("Needs you: Cannot read the branches of PROJ/app.");
    expect([blockedOf(s).kind, blockedOf(s).base, s.part(s.parts[1]).state]).toEqual(["preflight", undefined, "planned"]);
    s.m.remotes.app = url;
    await again(s);
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
  },
  SLOW,
);

const DECLINED = `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
  VALUES ($one, $id, 'feature/K-11-one', 'main', $base, $head, $head, 41, 'declined')`;

test(
  "AC-WAR39 and AC-WAR41: a gone base branch at the PR click offers the pick, and a declined PR of a merged part keeps its base",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    const id = toolsRow(s).id;
    await s.build();
    s.db.query(DECLINED).run({ one, id, base: s.tools.base, head: await moveTools(s, "one") });
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: two });
    // The base check ends the reason only after the branch is back.
    await s.loop().checkBases(s.db, s.id);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: two });
    await s.tools.g(["update-ref", "refs/heads/main", s.tools.base]);
    await s.loop().checkBases(s.db, s.id);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.t().state]).toEqual([null, "implementing"]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    expect(await pick(s, id, "next")).toEqual([200, null]);
    expect(s.db.query("SELECT part, base_branch FROM task_pr WHERE task_repo = $id ORDER BY part").values({ id })).toEqual([
      [one, "main"],
      [two, "next"],
    ]);
    await update(s, two);
    expect(await openAll(s, two)).toEqual([202, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR40: a late change of a merged part after a pick names the rebase onto the new base",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    await s.build();
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const text = `The base branch of PROJ/tools is now release. The app cannot update ${TWO}, because the main PR merged. Run git rebase --onto ${s.tools.base.slice(0, 12)} ${old.slice(0, 12)} in the folder of PROJ/tools. Then push the branch, and open its PR in Bitbucket.`;
    const tools = () => openTools(s, two);
    expect(await tools()).toBe(text);
    s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $three").run({ three });
    expect(await tools()).toBe(`${text} Then finish the task.`);
  },
  2 * SLOW,
);

test(
  "AC-WAR42: a part of an older version finds its start behind a moved row, and a commit by hand stays a change",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }],
      },
    });
    const [one, two] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    await say(s, one, "Change the tool.");
    const id = toolsRow(s).id;
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id });
    s.db.query("UPDATE task_pr SET base_branch = 'release' WHERE task_repo = $id").run({ id });
    s.db.query("INSERT INTO task_base_change VALUES ($one, $id)").run({ one, id });
    await update(s, one);
    s.db.query("DELETE FROM task_part_start").run();
    expect(toolsRow(s).base_commit).toBe(s.tools.base);
    await say(s, two, "Change only the app.");
    expect(toolsPr(s, two)).toBeNull();
    s.db.query("DELETE FROM task_part_start").run();
    // A commit by hand is no commit of a base.
    const cache = cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id });
    const g = async (...a: string[]) => (await git([`--git-dir=${cache}`, ...a], { env: s.tools.env })).trim();
    const hand = await g("commit-tree", `${old}^{tree}`, "-p", old, "-m", "by hand");
    const start = (head: string) => oldStart(s.db, toolsRow(s), (c) => mergeBase(s.dataDir, cache, head, ...c));
    expect([await start(old), await start(hand)]).toEqual([old, old]);
  },
  2 * SLOW,
);

// A push takes only a branch with a valid Jira key. The keys of the setup have one letter.
const realKeys = (s: S) => {
  for (const p of s.parts.slice(1))
    s.db
      .query("UPDATE task_part SET branch = replace(branch, 'K-', 'KX-'), keys_json = replace(keys_json, 'K-', 'KX-') WHERE id = $p")
      .run({ p });
  s.db.query("UPDATE task_subtask SET key = replace(key, 'K-', 'KX-') WHERE ord > 1").run();
  s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.maxOpen', 5)").run();
};
// The folder of part 2 in PROJ/tools, as a user works in it.
const toolsFolder = (s: S) => {
  const c = [...new Glob("**/part-2/repos/PROJ/tools/*.c").scanSync({ cwd: s.dataDir, dot: true })][0] as string;
  const wt = join(s.dataDir, c, "..");
  const who = ["-c", "user.name=A", "-c", "user.email=a@example.com", "-c", "core.editor=true"];
  return { wt, g: async (...a: string[]) => (await git(["-C", wt, ...who, ...a], { env: gitSetup(s.dataDir).env })).trim() };
};
// The commands of a text of the app: a merge or a rebase by hand, with each stop solved as the text says.
const obey = async (s: S, theirs: string[]) => {
  const { g } = toolsFolder(s);
  const args =
    /git (merge|rebase --onto \S+) [0-9a-f]{12}/
      .exec(blockedOf(s)?.text ?? "")?.[0]
      .split(" ")
      .slice(1) ?? [];
  let ok = await g(...args).then(
    () => true,
    () => false,
  );
  for (let i = 0; !ok && i < 9; i++) {
    const at = args[0] === "rebase" ? await g("log", "-1", "--format=%s", "REBASE_HEAD") : null;
    if (at === null || !theirs.includes(at)) await g("add", "-A");
    const next = at === null ? ["commit", "-m", "Merge release"] : theirs.includes(at) ? ["rebase", "--skip"] : ["rebase", "--continue"];
    ok = await g(...next).then(
      () => true,
      () => false,
    );
  }
  expect(ok).toBe(true);
  return args;
};
const openTools = async (s: S, p: number) => {
  const op = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop().running, syncNow: () => {} });
  const r = await op.openRows(s.db, s.id, p, { version: s.t().version, rows: [{ taskRepo: toolsRow(s).id, reviewers: [] }] });
  await op.idle(s.id);
  return "error" in r ? r.error : null;
};

test(
  "AC-WAR43 and AC-WAR44: a gone base branch stops only the part that needs it, and a Skip of that part ends the reason",
  async () => {
    const s = await setup("merged", {
      seq: { "implement:build": [makes("two"), makes("three", false)], "implement:instruct": [{ writes: [file("more")] }, {}] },
    });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    s.third();
    realKeys(s);
    await s.build();
    expect([s.part(two).state, s.part(three).state]).toEqual(["self_reviewed", "self_reviewed"]);
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openAll(s, two)).toEqual([409, goneAt(s, "tools").text]);
    const reason = { ...goneAt(s, "tools"), part: two };
    expect(blockedOf(s)).toEqual(reason);
    // The other part takes a message, its checks, an update, and its PR. The reason comes back after each work.
    const page = shownView(taskDto(s.db, s.t()), three, { runner: "Claude" } as Parameters<typeof shownView>[2]).view;
    expect(page.status).not.toContain("no longer exists");
    const head = s.part(three).head;
    expect(s.loop().fixPoints(s.db, s.id, three, { version: s.t().version })).not.toMatchObject({ error: TASK_STATE_TEXT.implementing });
    await say(s, three, "Change the app more.");
    expect([s.part(three).head === head, s.t().state, blockedOf(s)]).toEqual([false, "implementing", reason]);
    const again = s.loop().resume(s.db, s.id, { version: s.t().version, option: "checks", part: three });
    expect(again.status).toBe(202);
    await s.loop().idle(s.id);
    expect(blockedOf(s)).toEqual(reason);
    const app = await remoteCommit(s.m.app, "main", { "base.txt": "base\n" });
    expect((await s.loop().update(s.db, s.id, three, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.part(three).base_commit, blockedOf(s)]).toEqual([app, reason]);
    // Undo changes only the other part, so the reason of the click stays.
    expect(await s.loop().undoUpdate(s.db, s.id, three, { version: s.t().version })).toMatchObject({ status: 200 });
    expect([s.part(three).base_commit === app, blockedOf(s)]).toEqual([false, reason]);
    expect(await openAll(s, three)).toEqual([202, null]);
    expect([s.part(three).state, blockedOf(s)]).toEqual(["pr_open", reason]);
    expect((await s.loop().skip(s.db, s.id, two, { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    expect(s.t().blocked_json).toBeNull();
  },
  3 * SLOW,
);

test(
  "AC-WAR45: after the PR that held the base branch ended, the base check offers the pick",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    s.third();
    realKeys(s);
    await s.build();
    expect(await openAll(s, two)).toEqual([202, null]);
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect((await openAll(s, three))[0]).toBe(409);
    expect(blockedOf(s)).toMatchObject({ part: three, base: { held: true } });
    const held = s.t().version;
    await s.loop().checkBases(s.db, s.id);
    expect([blockedOf(s)?.base?.held, s.t().version]).toEqual([true, held]);
    s.db.query("UPDATE task_pr SET state = 'declined' WHERE part = $two").run({ two });
    s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $two").run({ two });
    expect((await s.loop().drop(s.db, s.id, two, { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await s.loop().checkBases(s.db, s.id);
    expect(blockedOf(s)).toEqual({ ...goneAt(s, "tools"), part: three });
    expect(await pick(s, toolsRow(s).id, "next")).toEqual([200, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR46: the rebase by hand of a branch with a merge starts at the newest commit of the old base, and the text names the edits",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    const two = s.parts[1];
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    const newer = await moveTools(s, "newer");
    // The base check fetches the newer commit, and the user merges it in the folder with an edit.
    await s.loop().checkBases(s.db, s.id);
    const { wt, g } = toolsFolder(s);
    await g("merge", "--no-ff", "--no-commit", newer);
    writeFileSync(join(wt, "byhand.c"), "int byhand;\n");
    await g("add", ".");
    await g("commit", "-m", "Merge main and adapt");
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const text = (await openTools(s, two)) as string;
    const [release, from] = [s.tools.base.slice(0, 12), newer.slice(0, 12)];
    expect(text).toContain(
      `Run git rebase --onto ${release} ${from} in the folder of PROJ/tools. Make the edits of each merge commit again, and commit them. Then push the branch,`,
    );
    await g("rebase", "--onto", release, from);
    // The PR has no commit of the old base.
    expect((await g("log", "--format=%an|%s", `${release}..HEAD`)).split("\n")).toHaveLength(1);
    expect((await g("ls-files")).split("\n")).not.toContain("old.h");
  },
  2 * SLOW,
);

test(
  "AC-WAR48: the texts of the app lead from the pick to a PR with only the commits of the part, also after a merge of the new base",
  async () => {
    const tool = { path: "repos/PROJ/tools/tool.c", text: "int tool = 2;\n" };
    const two = { ...makes("two"), writes: [file("two"), toolFile("two"), tool] };
    const s = await setup("merged", { seq: { "implement:build": [two] } });
    const part = s.parts[1];
    realKeys(s);
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    // release leaves main before the start of the part. Two commits change one line, so git stops at the first one in a second replay.
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await remoteCommit(s.tools, "release", { "tool.c": null, "rel.h": "int rel;\n" }, "release 1");
    const rel = await remoteCommit(s.tools, "release", { "rel.h": "int rel2;\n" }, "release 2");
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, part)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    const run = async () => {
      expect((await s.loop().update(s.db, s.id, part, { version: s.t().version })).status).toBe(202);
      await s.loop().idle(s.id);
    };
    const clicks = async () => {
      s.loop().stop(s.db, s.id, { version: s.t().version });
      await s.loop().idle(s.id);
      s.loop().resume(s.db, s.id, { version: s.t().version });
      await s.loop().idle(s.id);
      s.loop().resume(s.db, s.id, { version: s.t().version, option: "checks", part });
      await s.loop().idle(s.id);
    };
    const theirs = ["release 1", "release 2"];
    await run();
    expect(await obey(s, theirs)).toEqual(["merge", rel.slice(0, 12)]);
    await clicks();
    await run();
    expect(blockedOf(s)?.text).toContain(
      "When git stops at a commit of release, run git rebase --skip. Make the edits of each merge commit",
    );
    expect(blockedOf(s)?.text).toContain("again, and commit them. Then click");
    expect(await obey(s, theirs)).toEqual(["rebase", "--onto", rel.slice(0, 12), old.slice(0, 12)]);
    await clicks();
    await run();
    expect(s.t().blocked_json).toBeNull();
    expect(await openAll(s, part)).toEqual([202, null]);
    const sent = await s.tools.g(["log", "--format=%s", `refs/heads/release..refs/heads/${s.part(part).branch}`]);
    expect(sent.split("\n")).toHaveLength(1);
    expect(sent).toContain("Part two");
  },
  3 * SLOW,
);

test(
  "AC-WAR48: a new base behind the merged commit of the old one, and a second click after the rebase",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    const two = s.parts[1];
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    // release holds the start of the part, but not the commit that the user merged.
    const release = await moveTools(s, "middle");
    const newer = await moveTools(s, "newer");
    await s.loop().checkBases(s.db, s.id);
    const { g } = toolsFolder(s);
    await g("merge", "--no-ff", "-m", "Merge main", newer);
    await s.tools.g(["update-ref", "refs/heads/release", release]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    expect(await pick(s, toolsRow(s).id, "release")).toEqual([200, null]);
    expect((await s.loop().update(s.db, s.id, two, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    const run = `Run git rebase --onto ${release.slice(0, 12)} ${newer.slice(0, 12)} in the folder`;
    expect(blockedOf(s)?.text).toContain(run);
    // The main PR merges now, so only the text of the PR click is left.
    s.db.query("UPDATE task SET blocked_json = NULL WHERE id = $id").run({ id: s.id });
    s.db.query("UPDATE task_part SET state = 'merged', pushed = head WHERE id = $two").run({ two });
    expect(await openTools(s, two)).toContain(run);
    await g("rebase", "--onto", release, newer);
    expect(await openTools(s, two)).toContain("because the main PR merged. Push the branch, and open its PR in Bitbucket.");
    expect((await g("log", "--format=%s", `${release}..HEAD`)).split("\n")).toHaveLength(1);
  },
  2 * SLOW,
);

test(
  "AC-WAR50 and AC-WAR51: after an update of another part, the reason of the PR click is back before the next part starts",
  async () => {
    const s = await setup("self_reviewed", { seq: { "implement:build": [makes("two"), makes("three", false)] } });
    const [one, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    await s.build();
    s.third();
    const start = s.db.query("UPDATE task_part SET start_mode = $mode, after_part = $after WHERE id = $three");
    start.run({ mode: "merge", after: two, three });
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(await openTools(s, two)).toBe(goneAt(s, "tools").text);
    start.run({ mode: "base", after: null, three });
    await remoteCommit(s.m.app, "main", { "base.txt": "base\n" });
    expect((await s.loop().update(s.db, s.id, one, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([blockedOf(s), s.part(three).state]).toEqual([{ ...goneAt(s, "tools"), part: two }, "planned"]);
    const { status } = shownView(taskDto(s.db, s.t()), three, { runner: "Claude" } as Parameters<typeof shownView>[2]).view;
    expect(status).toBe("K-13 (3 of 3): Waits until you act on K-12 (2 of 3).");
  },
  2 * SLOW,
);

test(
  "AC-WAR47: a part that started on an update which its part undid keeps that start",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }],
      },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'merge', after_part = $one WHERE id = $two").run({ one, two });
    await say(s, one, "Change the tool.");
    const next = await moveTools(s, "next");
    await update(s, one);
    s.db.query("UPDATE task_part SET start_mode = 'base', after_part = NULL WHERE id = $two").run({ two });
    await s.build();
    expect(startIn(s, two)).toBe(next);
    await undo(s, one);
    expect(toolsRow(s).base_commit).toBe(s.tools.base);
    s.db.query("DELETE FROM task_part_start").run();
    await say(s, two, "Change only the app.");
    expect(toolsPr(s, two)).toBeNull();
  },
  2 * SLOW,
);

// ---------- Two built parts ----------

const steps = (s: S, p: number, after = 0) =>
  (
    s.db.query("SELECT id, kind, item, state FROM task_step WHERE part = $p AND id > $after ORDER BY id").all({ p, after }) as {
      id: number;
      kind: string;
      item: string;
      state: string;
    }[]
  ).map((x) => `${x.kind}:${x.item}:${x.state}`);
const lastStep = (s: S) => (s.db.query("SELECT MAX(id) AS id FROM task_step").get() as { id: number }).id;
const pointsOf = (s: S, p: number) => taskDto(s.db, s.t()).parts.find((x) => x.id === p)?.points ?? [];
// The files of a worktree of a part: part 1 holds src/one.ts.
const partFile = (s: S, path: string) => {
  const f = [...new Glob(`**/part-1/${path}`).scanSync({ cwd: s.dataDir, dot: true })][0];
  return f ? readFileSync(join(s.dataDir, f), "utf8") : null;
};

test(
  "Fix all: the points of part 2 are not the points of part 1, and the fix runs in part 2",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        review: [{ review: review([{ ...point("minor"), path: "src/two.ts", anchorText: "export const two = 1;" }]) }],
        "implement:fix": [{ writes: [{ path: "repo/src/two.ts", text: "export const two = 2;\n" }] }],
      },
    });
    await s.build();
    const [one, two] = s.parts;
    expect([s.part(one).state, s.part(two).state]).toEqual(["self_reviewed", "self_reviewed"]);
    const head = s.part(one).head;
    const after = lastStep(s);
    // Part 1 has no own review, so it has no point. A point of part 2 does not run there.
    expect(s.loop().fixPoints(s.db, s.id, one, { version: s.t().version })).toMatchObject({
      status: 409,
      error: "No point waits for a fix.",
    });
    const [id] = (s.db.query("SELECT id FROM review_item WHERE kind = 'finding'").all() as { id: number }[]).map((x) => x.id);
    expect(s.loop().fixPoints(s.db, s.id, one, { version: s.t().version, points: [id as number] }).status).toBe(409);
    await s.loop().idle(s.id);
    expect([steps(s, one, after), s.part(one).head]).toEqual([[], head]);
    expect([pointsOf(s, one), pointsOf(s, two).map((p) => p.id)]).toEqual([[], [id as number]]);

    const two0 = s.part(two).head;
    expect(s.loop().fixPoints(s.db, s.id, two, { version: s.t().version }).status).toBe(202);
    await s.loop().idle(s.id);
    expect(steps(s, one, after)).toEqual([]);
    expect(steps(s, two, after)).toEqual(["fix:points:ok", "check:checks:ok", "commit:points:ok", "review:review:ok"]);
    expect(s.part(one).head).toBe(head);
    expect(s.part(two).head).not.toBe(two0);
  },
  SLOW,
);

for (const libWritable of [true, false])
  test(
    `an update of part 2 past a moved gitlink leaves the submodule of part 1, lib writable ${libWritable}`,
    async () => {
      const s = await setup("self_reviewed", {
        libWritable,
        seq: { "implement:instruct": [{ writes: [{ path: "repo/src/one.ts", text: "export const one = 1;\n" }] }] },
      });
      await s.build();
      const [one, two] = s.parts;
      const to = await s.move();
      await update(s, two);
      expect(await s.link("app", s.part(two).head, "lib")).toBe(to.lib2);
      const after = lastStep(s);
      await say(s, one, "Add one.");
      expect(s.t().blocked_json).toBeNull();
      // One own review: the submodule did not change in part 1.
      expect(steps(s, one, after)).toEqual(["instruct:I1:ok", "check:I1:ok", "commit:I1:ok", "review:review:ok"]);
      expect(await s.link("app", s.part(one).head, "lib")).toBe(s.m.lib.base);
      expect(s.db.query("SELECT 1 FROM task_pr WHERE part = $one").all({ one })).toEqual([]);
      // Only src/one.ts, and nothing of the submodule.
      expect(s.db.query("SELECT files, lines FROM task_part WHERE id = $one").get({ one })).toEqual({ files: 1, lines: 1 });
    },
    SLOW,
  );

test(
  "a reset of part 1 after an update of part 2 keeps the gitlink of part 1 in a read-only submodule, and saves the work first",
  async () => {
    const s = await setup("self_reviewed", {
      libWritable: false,
      seq: {
        "implement:instruct": [
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 9;\n" }] },
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 8;\n" }], hang: true },
          { writes: [{ path: "repo/src/one.ts", text: "export const one = 7;\n" }] },
        ],
      },
    });
    await s.build();
    const [one, two] = s.parts;
    await say(s, one, "One.");
    await s.move();
    await update(s, two);
    expect((await s.loop().instruct(s.db, s.id, { version: s.t().version, part: one, text: "Two." })).status).toBe(202);
    await until(() => partFile(s, "repo/src/one.ts")?.includes("= 8") === true);
    expect(s.loop().stop(s.db, s.id, { version: s.t().version }).status).toBe(200);
    await s.loop().idle(s.id);
    expect(partFile(s, "repo/src/one.ts")).toBe("export const one = 9;\n");
    // The reset of the locked submodule goes to the gitlink of part 1.
    expect(partFile(s, "repo/lib/lib.c")).toBe("int lib;\n");
    const saved = [...new Glob("**/*.patch").scanSync({ cwd: s.dataDir, dot: true })].map((f) => readFileSync(join(s.dataDir, f), "utf8"));
    expect(saved.some((x) => x.includes("+export const one = 8;"))).toBe(true);
    await say(s, one, "Three.");
    expect(s.t().blocked_json).toBeNull();
    expect(partFile(s, "repo/src/one.ts")).toBe("export const one = 7;\n");
    expect(await s.link("app", s.part(one).head, "lib")).toBe(s.m.lib.base);
  },
  SLOW,
);

test(
  "an update of part 2 keeps the start commit of lib in part 1: Undo of a red update of part 1 restores it, and Start again uses it",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:instruct": [{ writes: [{ path: "repo/lib/one.c", text: "int one;\n" }] }] },
    });
    await s.build();
    const [one, two] = s.parts;
    await say(s, one, "Change lib.");
    const lib = () => s.db.query("SELECT base_commit, head FROM task_pr WHERE part = $one").get({ one });
    const before = lib();
    expect(before).toMatchObject({ base_commit: s.m.lib.base });
    const to = await s.move();
    await update(s, two);
    expect([s.row("lib").base_commit, lib()]).toEqual([to.lib2, before]);

    const check = join(dirs[0] as string, "check.ts");
    writeFileSync(check, 'console.log("(fail) one");\nprocess.exit(1);\n');
    expect((await s.loop().update(s.db, s.id, one, { version: s.t().version })).status).toBe(202);
    await s.loop().idle(s.id);
    expect([JSON.parse(s.t().blocked_json ?? "null")?.kind, lib()]).toMatchObject(["red", { base_commit: to.lib2 }]);
    expect(await s.loop().undoUpdate(s.db, s.id, one, { version: s.t().version })).toMatchObject({ status: 200 });
    expect(lib()).toEqual(before);

    writeFileSync(check, 'console.log("1 pass");\n');
    // Only a part that is not on the server can start again.
    s.db.query("UPDATE task_part SET pushed = NULL WHERE id = $one").run({ one });
    expect(await s.loop().restart(s.db, s.id, one, { version: s.t().version })).toMatchObject({ status: 200 });
    expect([partFile(s, "repo/lib/lib.c"), partFile(s, "repo/lib/one.c")]).toEqual(["int lib;\n", null]);
    await s.loop().idle(s.id);
  },
  2 * SLOW,
);
