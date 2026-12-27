// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/add-repo.md WAR-5, Start commits: a part starts each submodule at the gitlink of its own base commit. While another
// started part works on other start commits, the part waits in the scheduler. Temp bare remotes, the fake Bitbucket, and the fake CLI. No
// test starts the real CLI or reaches a forge or Jira.
import { afterEach, expect, test } from "bun:test";
import { git } from "../../src/server/review/git";
import { cachePath, gitSetup } from "../../src/server/review/workspace";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import { partDiff } from "../../src/server/tasks/pr";
import { taskRepos } from "../../src/server/tasks/repos";
import { taskDto } from "../../src/server/tasks/tasks";
import { shownView } from "../../src/web/tasks/model";
import { gitmodules, mainCache, OTHER_URL } from "./repos-fixture";
import {
  ALL,
  type Build,
  blockedOf,
  cleanupAll,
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
import { implement, remoteCommit } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/schedule", "tasks/tasks", "tasks/repos", "tasks/worktree"])
  console.log(`start-commits.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const WAITS = "Waits: K-11 builds on another commit of lib than this part needs.";

// The part waits: no run, no reason of the task, and the rows stay for part 1.
async function waits(s: S, p = s.parts[1], out = "Merge the PR of K-11.") {
  const rows = taskRepos(s.db, s.t());
  await s.build();
  expect([s.part(p).state, s.wait(p)]).toEqual(["planned", `${WAITS} ${out}`]);
  expect([s.t().state, s.t().blocked_json, s.runs()]).toEqual(["implementing", null, 0]);
  expect(taskRepos(s.db, s.t())).toEqual(rows);
}

// The part was built on the new main, and its commit keeps the gitlink.
async function built(s: S, p: number, to: { head: string; lib2: string }) {
  expect([s.t().blocked_json, s.part(p).state, s.wait(p)]).toEqual([null, "self_reviewed", null]);
  expect(s.part(p).base_commit).toBe(to.head);
  expect(s.part(p).head).not.toBe(to.head);
  expect(await s.link("app", s.part(p).head, "lib")).toBe(to.lib2);
  expect(s.row("lib")).toMatchObject({ pinned: to.lib2, base_commit: to.lib2 });
}

test(
  "the target moved without Add to plan: part 2 waits with a sentence, a restart keeps it, and part 2 starts after the merge of part 1",
  async () => {
    const s = await setup("pr_open");
    s.db
      .query(
        `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
        VALUES ($part, $repo, 'feature/K-11-one', 'main', $base, $base, $base, 41, 'pr_open')`,
      )
      .run({ part: s.parts[0], repo: s.row("lib").id, base: s.m.lib.base });
    const to = await s.move();
    await waits(s);
    // The wait is in the schedule, so a new driver does not check the start again. Its base check reads PROJ/app only.
    const asked = () => s.m.remoteCalls.filter((c) => c === "PROJ/lib").length;
    const before = asked();
    expect(before).toBeGreaterThan(0);
    await s.restart();
    await waits(s);
    expect(asked()).toBe(before);
    const prs = s.db.query("SELECT * FROM task_pr").all();
    const diff = await partDiff(s.dataDir, s.t(), s.own, s.base, taskRepos(s.db, s.t()));
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
    // The merged part keeps its PR row and its diff.
    expect(s.db.query("SELECT * FROM task_pr").all()).toEqual(prs);
    expect(await partDiff(s.dataDir, s.t(), s.own, s.base, taskRepos(s.db, s.t()))).toEqual(diff);
  },
  SLOW,
);

test(
  "access read: part 2 waits, then builds after the merge, and no step is refused",
  async () => {
    const s = await setup("approved", { libWritable: false });
    expect(s.row("lib").access).toBe("read");
    const to = await s.move();
    await waits(s);
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "Add to plan on a newer target, and a declined part 1: its drop starts part 2 with no more click",
  async () => {
    const s = await setup("declined");
    const to = await s.move();
    await s.resolve(to.head);
    await waits(s, s.parts[1], "Reopen the PR of K-11, or drop K-11.");
    expect((await s.loop().drop(s.db, s.id, s.parts[0], { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "a part 1 without a PR: its skip starts part 2 with no more click",
  async () => {
    const s = await setup("self_reviewed");
    s.db.query("UPDATE task_part SET pushed = NULL WHERE id = $id").run({ id: s.parts[0] });
    const to = await s.move();
    await waits(s, s.parts[1], "Merge the PR of K-11, or skip K-11.");
    expect((await s.loop().skip(s.db, s.id, s.parts[0], { version: s.t().version })).status).toBe(200);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

test(
  "two later parts wait, and both start after the merge; a nested submodule follows its parent",
  async () => {
    const s = await setup("changes_requested");
    s.third();
    const to = await s.move(true);
    await waits(s);
    // The same driver asked for part 3 too.
    expect(s.wait(s.parts[2])).toBe(`${WAITS} Merge the PR of K-11.`);
    s.merge(s.parts[0]);
    await s.build();
    await built(s, s.parts[1], to);
    await built(s, s.parts[2], to);
    expect(s.row("deep")).toMatchObject({ access: "read", pinned: to.deep2 });
  },
  SLOW,
);

test(
  "an update of part 1 to the new commits ends the wait",
  async () => {
    const s = await setup("pr_open");
    const to = await s.move();
    await waits(s);
    // loop.ts driveUpdate, step 5: a submodule without commits of the part follows its gitlink.
    s.db.query("UPDATE task_repo SET pinned = $c, base_commit = $c WHERE id = $id").run({ c: to.lib2, id: s.row("lib").id });
    expect(s.wait(s.parts[1])).toBeNull();
    await s.build();
    await built(s, s.parts[1], to);
  },
  SLOW,
);

for (const how of ["without the submodule", "that is a tracked PR"])
  test(
    `a part 1 ${how} holds nothing`,
    async () => {
      const s = await setup("pr_open");
      if (how === "that is a tracked PR") s.db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: s.parts[0] });
      else {
        const plain = await s.m.app.commit({ "README.md": "plain\n" }, {}, s.base);
        await s.m.app.g(["update-ref", "refs/heads/main", plain]);
        await mainCache(s.dataDir, s.m);
        s.db.query("UPDATE task_part SET base_commit = $c, head = $c WHERE id = $id").run({ c: plain, id: s.parts[0] });
      }
      const to = await s.move();
      await s.build();
      await built(s, s.parts[1], to);
    },
    SLOW,
  );

test(
  "Continue on a branch of the submodule: its base is the fork point, and its nested submodule follows the branch",
  async () => {
    const s = await setup("merged");
    const to = await s.move();
    await s.m.deep.g(["update-ref", "refs/heads/main", to.deep2]);
    const name = s.part(s.parts[1]).branch;
    s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
      f: JSON.stringify([{ kind: "branch", name, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
    });
    const mine = await s.m.lib.commit(
      { "lib.c": "int mine;\n", ".gitmodules": gitmodules({ deep: "../deep.git" }) },
      { deep: to.deep2 },
      s.m.lib.base,
    );
    await s.m.lib.g(["update-ref", `refs/heads/${name}`, mine]);
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect(s.row("lib")).toMatchObject({ pinned: to.lib2, base_commit: s.m.lib.base });
    expect(s.row("deep").pinned).toBe(to.deep2);
    expect(await s.link("app", s.part(s.parts[1]).head, "lib")).toBe(mine);
    expect(s.db.query("SELECT base_commit, pushed FROM task_pr WHERE part = $p").all({ p: s.parts[1] })).toEqual([
      { base_commit: s.m.lib.base, pushed: mine },
    ]);
  },
  SLOW,
);

test(
  "Continue on a branch: the gitlink of the branch counts, not the one of the target",
  async () => {
    const s = await setup("pr_open");
    const found = (name: string) =>
      s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
        f: JSON.stringify([{ kind: "branch", name, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
      });
    const to = await s.move();
    const name = s.part(s.parts[1]).branch;
    found(name);
    // The branch starts on the old main, and its own commit points lib at the new one.
    const mine = await s.m.app.commit(
      { "README.md": "mine\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL }) },
      { lib: to.lib2, vendor: s.m.vendorCommit },
      s.base,
    );
    await s.m.app.g(["update-ref", `refs/heads/${name}`, mine]);
    await waits(s);
    // Another branch starts on the old main, as part 1.
    s.db.query("UPDATE task_part SET pin_wait = NULL, branch = 'feature/K-12-old' WHERE id = $id").run({ id: s.parts[1] });
    found("feature/K-12-old");
    await s.m.app.g(["update-ref", "refs/heads/feature/K-12-old", s.own]);
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(s.parts[1]).base_commit]).toEqual([null, "self_reviewed", s.base]);
    expect(await s.link("app", s.part(s.parts[1]).head, "lib")).toBe(s.m.lib.base);
    expect(s.row("lib").pinned).toBe(s.m.lib.base);
  },
  SLOW,
);

test(
  "a part on top of part 1 waits only for the pushed head that it checked",
  async () => {
    const s = await setup("approved");
    const to = await s.move();
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $a WHERE id = $id").run({ a: s.parts[0], id: s.parts[1] });
    await mainCache(s.dataDir, s.m);
    const pushed = (c: string) => s.db.query("UPDATE task_part SET pushed = $c WHERE id = $id").run({ c, id: s.parts[0] });
    pushed(to.head);
    await waits(s);
    pushed(s.own);
    expect(s.wait(s.parts[1])).toBeNull();
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(s.parts[1]).base_commit]).toEqual([null, "self_reviewed", s.own]);
  },
  SLOW,
);

test(
  "a gitlink to a commit on no branch stops the build with the way out, and Resume starts the part after the push",
  async () => {
    const s = await setup("merged");
    const to = await s.move();
    await s.m.lib.g(["update-ref", "refs/heads/main", s.m.lib.base]);
    await s.build();
    expect(s.t().state).toBe("stopped");
    expect(JSON.stringify(s.db.query("SELECT * FROM task WHERE id = $id").get({ id: s.id }))).toContain(
      `lib points at commit ${to.lib2.slice(0, 10)}, which is on no branch of PROJ/lib. Push it to a branch there, then resume.`,
    );
    expect(s.row("lib").pinned).toBe(s.m.lib.base);
    await s.m.lib.g(["update-ref", "refs/heads/fix", to.lib2]);
    expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBeLessThan(300);
    await s.loop().idle(s.id);
    await built(s, s.parts[1], to);
  },
  SLOW,
);

// ---------- An added repository in each part (add-repo.md WAR-6) ----------

const asks = (n: string): Build => ({
  writes: [file(n)],
  implement: implement({ done: false, needsRepo: { repo: "PROJ/tools", why: "The tool lives there." } }),
});
const toolsGit = async (s: S, ...args: string[]) =>
  (
    await git([`--git-dir=${cachePath(s.dataDir, { project: "PROJ", repo: "tools", id: s.id })}`, ...args], {
      env: gitSetup(s.dataDir).env,
    })
  ).trim();
const addTools = (s: S) =>
  s.loop().repoAsk(s.db, s.id, { version: s.t().version, step: blockedOf(s)?.step, choice: "add", project: "PROJ", repo: "tools" });

test(
  "AC-WAR21: a later part asks after an earlier part merged; it starts at the newest base head, and the merged part stays as it was",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two")] } });
    const one = s.db.query("SELECT * FROM task_part WHERE id = $id").get({ id: s.parts[0] });
    // The branch of the merged part is no branch that the add makes.
    await s.tools.g(["update-ref", "refs/heads/feature/K-11-one", s.tools.base]);
    const newest = await moveTools(s, "merged");
    await s.build();
    expect(blockedOf(s)).toMatchObject({ kind: "repo", text: "Needs you: Claude needs another repository: PROJ/tools." });
    expect((await addTools(s)).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect([toolsRow(s).base_commit, startIn(s, s.parts[1]), toolsPr(s, s.parts[1])]).toEqual([
      newest,
      newest,
      expect.objectContaining({ base: newest, files: 1, lines: 1 }),
    ]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(newest);
    expect(s.db.query("SELECT * FROM task_part WHERE id = $id").get({ id: s.parts[0] })).toEqual(one);
    expect([toolsPr(s, s.parts[0]), startIn(s, s.parts[0])]).toEqual([null, null]);
  },
  SLOW,
);

test(
  "AC-WAR22: two parts change the added repository from their own start commits; an update and Start again of one leave the diff of the other",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two"), makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [toolFile("more")] }],
      },
    });
    s.joinTools();
    const [one, two] = s.parts;
    const newest = await moveTools(s, "second");
    // Part 1 started before the repository joined, so it takes the commit of the add. Part 2 starts at the newest head, and does not wait.
    await s.build();
    await say(s, one, "Change the tool.");
    expect([s.t().blocked_json, s.part(two).state, s.wait(two)]).toEqual([null, "self_reviewed", null]);
    expect([startIn(s, one), startIn(s, two), toolsRow(s).base_commit]).toEqual([s.tools.base, newest, s.tools.base]);
    const before = toolsPr(s, one);
    expect(before).toMatchObject({ base: s.tools.base, files: 1, lines: 1 });
    expect(toolsPr(s, two)).toMatchObject({ base: newest, files: 1, lines: 1 });

    const third = await moveTools(s, "third");
    await update(s, two);
    expect(toolsPr(s, two)).toMatchObject({ base: third, files: 1, lines: 1 });
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(third);
    expect(toolsPr(s, one)).toEqual(before);
    await say(s, one, "Change it again.");
    expect(toolsPr(s, one)).toMatchObject({ base: s.tools.base, files: 2, lines: 2 });

    // The update moved the start of part 2, and Start again drops the row that held it.
    expect(await s.loop().restart(s.db, s.id, two, { version: s.t().version })).toMatchObject({ status: 200 });
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(two).state, startIn(s, two), toolsPr(s, two)]).toEqual([null, "self_reviewed", third, null]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}`)).toBe(third);
  },
  2 * SLOW,
);

test(
  "AC-WAR23: a part that changes nothing in the added repository gets no PR row there, also when the shared row has an older commit",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two", false)] } });
    s.joinTools();
    const newest = await moveTools(s, "second");
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state]).toEqual([null, "self_reviewed"]);
    expect([toolsRow(s).base_commit, startIn(s, s.parts[1]), toolsPr(s, s.parts[1])]).toEqual([s.tools.base, newest, null]);
  },
  SLOW,
);

test(
  "AC-WAR24: a failed fetch starts nothing, and a base branch that is gone gets its pick; the part then starts at the picked branch",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const two = s.parts[1];
    const url = s.m.remotes.tools as string;
    s.m.remotes.tools = `${url}.gone`;
    await s.build();
    expect([blockedOf(s)?.kind, s.part(two).state, startIn(s, two), s.runs()]).toEqual(["preflight", "planned", null, 0]);
    expect(blockedOf(s).text).toStartWith("Needs you: Cannot read the branches of PROJ/tools.");
    s.m.remotes.tools = url;
    await s.tools.g(["update-ref", "refs/heads/next", s.tools.base]);
    const next = await remoteCommit(s.tools, "next", { "next.h": "int next;\n" });
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    expect(s.loop().resume(s.db, s.id, { version: s.t().version }).status).toBe(200);
    await s.loop().idle(s.id);
    expect([blockedOf(s)?.base, s.part(two).state, s.runs()]).toEqual([{ taskRepo: toolsRow(s).id, branch: "main" }, "planned", 0]);
    expect((await s.loop().base(s.db, s.id, { version: s.t().version, taskRepo: toolsRow(s).id, branch: "next" })).status).toBe(200);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)?.base]).toEqual([null, "self_reviewed", next]);
  },
  SLOW,
);

test(
  "AC-WAR25: Continue on a branch of the added repository takes its fork point from the newest base head, and no part waits for it",
  async () => {
    const s = await setup("pr_open", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const newest = await moveTools(s, "second");
    s.db.query("UPDATE task_subtask SET found_json = $f WHERE key = 'K-12'").run({
      f: JSON.stringify([{ kind: "branch", name: TWO, ref: null, head: null, subjects: ["Old work"], stat: "", error: null }]),
    });
    await s.tools.g(["update-ref", `refs/heads/${TWO}`, newest]);
    const mine = await remoteCommit(s.tools, TWO, { "mine.c": "int mine;\n" });
    await s.build();
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.wait(s.parts[1])]).toEqual([null, "self_reviewed", null]);
    expect([toolsRow(s).base_commit, toolsPr(s, s.parts[1])]).toEqual([
      s.tools.base,
      expect.objectContaining({ base: newest, files: 2, lines: 2 }),
    ]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(mine);
  },
  SLOW,
);

test(
  "AC-WAR26: the add checks the branch of each started part; the same request of a second part then needs one click and no second add",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two"), makes("three")] } });
    s.third();
    await s.build();
    expect(blockedOf(s)?.kind).toBe("repo");
    // Part 3 built at the same time, and its request waits in its row.
    const three = s.parts[2];
    const step = insertStep(s.db, { task: s.id, part: three, kind: "implement", item: "build", state: "ok" });
    patchStep(s.db, step, { checked: true, repoAsk: { repo: "tools", why: "Too.", state: "open" } });
    const wait = { kind: "repo", step, text: "Needs you: Claude needs another repository: tools." };
    s.db
      .query("UPDATE task_part SET state = 'implementing', base_commit = $base, blocked_json = $b WHERE id = $id")
      .run({ id: three, base: s.base, b: JSON.stringify(wait) });
    await s.tools.g(["update-ref", "refs/heads/feature/K-13-three", s.tools.base]);
    expect(await addTools(s)).toMatchObject({
      status: 409,
      error: "PROJ/tools already has the branch feature/K-13-three. Rename or delete it on the server, or go on without PROJ/tools.",
    });
    await s.tools.g(["update-ref", "-d", "refs/heads/feature/K-13-three"]);
    expect((await addTools(s)).status).toBe(202);
    expect(blockedOf(s)).toEqual(wait);
    expect(await addTools(s)).toMatchObject({ status: 202, task: { blocked: null, repoAsk: null } });
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(s.parts[1]).state, s.part(three).state]).toEqual([null, "self_reviewed", "self_reviewed"]);
    expect([toolsPr(s, s.parts[1])?.base, toolsPr(s, three)?.base]).toEqual([s.tools.base, s.tools.base]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM task_repo WHERE role = 'added'").get()).toEqual({ n: 1 });
    // Each part reads its own branch only, also for the request of the other part.
    const lines = s.contexts("step.md").filter((x) => x.includes("The user added PROJ/tools"));
    const branches = lines.map((x) => [...x.matchAll(/The user added PROJ\/tools .* on the branch (\S+) from main\./g)].map((m) => m[1]));
    expect(branches.every((b) => b.length === 1)).toBe(true);
    expect([...new Set(branches.flat())].sort()).toEqual([TWO, "feature/K-13-three"].sort());
  },
  SLOW,
);

const UPDATE_FIRST = "The base branch is now release. Update from it first, so the PR has only your commits.";

test(
  "AC-WAR27: a picked base of an added repository is a mark of each started part; the update of one part leaves the mark of the other",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two"), makes("three")] } });
    const [, two, three] = s.parts;
    await joinAt(s, await moveTools(s, "old"));
    await s.build();
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    await s.build();
    const id = toolsRow(s).id;
    expect(blockedOf(s)?.base).toEqual({ taskRepo: id, branch: "main" });
    expect(await pick(s, id, "release")).toEqual([200, null]);
    // Part 3 started at the new base after the pick, so it has no mark.
    expect([s.part(three).state, startIn(s, three), marks(s)]).toEqual(["self_reviewed", s.tools.base, [[two, id]]]);
    s.db.query("INSERT INTO task_base_change VALUES ($three, $id)").run({ three, id });
    await update(s, three);
    expect(marks(s)).toEqual([[two, id]]);
    await undo(s, three);
    expect(marks(s)).toEqual([
      [two, id],
      [three, id],
    ]);
    expect(await openAll(s, two)).toEqual([409, UPDATE_FIRST]);
    await update(s, two);
    expect(marks(s)).toEqual([[three, id]]);
    expect(await openAll(s, two)).toEqual([202, null]);
    expect(await toolsGit(s, "rev-parse", `refs/heads/${TWO}^`)).toBe(s.tools.base);
  },
  2 * SLOW,
);

test(
  "AC-WAR27: a part that makes its first commit in the main repository after a pick there updates before its PR",
  async () => {
    const s = await setup("merged", {
      seq: {
        "implement:build": [{ writes: [toolFile("two")], ticks: ALL, implement: implement() }, makes("three", false)],
        "implement:instruct": [{ writes: [file("two")] }],
      },
    });
    const [, two, three] = s.parts;
    await joinAt(s, s.tools.base);
    await s.m.app.g(["update-ref", "refs/heads/release", s.base]);
    const old = await remoteCommit(s.m.app, "main", { "old.txt": "old base\n" });
    await s.build();
    expect(s.part(two)).toMatchObject({ state: "self_reviewed", base_commit: old });
    await s.m.app.g(["update-ref", "-d", "refs/heads/main"]);
    s.third();
    // The pre-flight of a run of part 2 gives this reason.
    const main = taskRepos(s.db, s.t()).find((r) => r.role === "main")?.id as number;
    const gone = { kind: "preflight", step: null, text: "Needs you: main no longer exists.", base: { taskRepo: main, branch: "main" } };
    s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.id, b: JSON.stringify(gone) });
    expect(await pick(s, main, "release")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(three).state, marks(s).map((x) => x[0])]).toEqual([null, "self_reviewed", [two]]);
    // The merged part keeps the base branch of its PR.
    expect(taskDto(s.db, s.t()).parts.map((p) => p.baseBranch)).toEqual(["main", "release", "release"]);
    await say(s, two, "Change the app.");
    expect(await openAll(s, two)).toEqual([409, UPDATE_FIRST]);
    await update(s, two);
    expect([marks(s), s.part(two).base_commit]).toEqual([[], s.base]);
    expect(await s.link("app", s.part(two).head, "old.txt")).toBeUndefined();
    expect(await openAll(s, two)).toEqual([202, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR28: a merged part does not stop the pick of another base branch, and an open PR stops it with its number",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [makes("two")] } });
    s.joinTools();
    const [one, two] = s.parts;
    const id = toolsRow(s).id;
    const head = await moveTools(s, "one");
    s.db
      .query(
        `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
        VALUES ($one, $id, 'feature/K-11-one', 'main', $base, $head, $head, 41, 'pr_open')`,
      )
      .run({ one, id, base: s.tools.base, head });
    await s.tools.g(["update-ref", "refs/heads/next", head]);
    await s.tools.g(["update-ref", "-d", "refs/heads/main"]);
    await s.build();
    expect(await pick(s, id, "next")).toEqual([
      409,
      'PR #41 of PROJ/tools uses the base branch main, so the task cannot take another one. Create main on the server again, then click "Try again" in More.',
    ]);
    s.db.query("UPDATE task_pr SET state = 'merged'").run();
    expect(await pick(s, id, "next")).toEqual([200, null]);
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)?.base]).toEqual([null, "self_reviewed", head]);
    expect(s.db.query("SELECT base_branch FROM task_pr ORDER BY id").values()).toEqual([["main"], ["next"]]);
  },
  SLOW,
);

test(
  "AC-WAR29: Go on without it counts for the part that asked, and a later part can ask again",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two", false), asks("three"), makes("three")] } });
    s.third();
    const [, two, three] = s.parts;
    await s.build();
    const step = blockedOf(s)?.step;
    expect((await s.loop().repoAsk(s.db, s.id, { version: s.t().version, step, choice: "refuse" })).status).toBeLessThan(300);
    await s.loop().idle(s.id);
    expect([s.part(two).state, blockedOf(s)?.kind]).toEqual(["self_reviewed", "repo"]);
    const line = (x: string) => /refused PROJ\/tools|without PROJ\/tools/.test(x);
    const runs = s.contexts("step.md");
    expect([runs.some(line), runs.at(-1)?.includes("PROJ/tools")]).toEqual([true, false]);
    expect((await addTools(s)).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, s.part(three).state, toolsPr(s, three)?.base]).toEqual([null, "self_reviewed", s.tools.base]);
  },
  2 * SLOW,
);

test(
  "AC-WAR30: the main repository gets the added repository as a submodule: a read-only copy with its reason, and the work stays",
  async () => {
    const s = await setup("self_reviewed", {
      seq: {
        "implement:build": [makes("two")],
        "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [toolFile("more")] }],
      },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    await say(s, one, "Change the tool.");
    const before = { row: toolsRow(s), pr: toolsPr(s, one) };
    expect(before.pr).toMatchObject({ files: 1 });
    const head = await s.m.app.commit(
      { "README.md": "app 2\n", ".gitmodules": gitmodules({ lib: "../lib.git", vendor: OTHER_URL, tools: "../tools.git" }) },
      { lib: s.m.lib.base, vendor: s.m.vendorCommit, tools: s.tools.base },
      s.base,
    );
    await s.m.app.g(["update-ref", "refs/heads/main", head]);
    for (let i = 0; i < 2; i++) {
      await s.resolve(head);
      expect(s.row("tools")).toMatchObject({
        role: "submodule",
        access: "read",
        project: null,
        source: before.row.id,
        reason: "The same repository is already in the task at ../repos/PROJ/tools.",
      });
      expect([toolsRow(s), toolsPr(s, one)]).toEqual([before.row, before.pr]);
    }
    await s.build();
    expect([s.t().blocked_json, s.part(two).state, toolsPr(s, two)]).toEqual([
      null,
      "self_reviewed",
      expect.objectContaining({ files: 1 }),
    ]);
    await say(s, one, "Change it again.");
    expect(toolsPr(s, one)).toMatchObject({ base: s.tools.base, files: 2 });
  },
  2 * SLOW,
);

test(
  "AC-WAR31: a second answer with another base branch gets a sentence, and the same base joins",
  async () => {
    const s = await setup("merged", { seq: { "implement:build": [asks("two"), makes("two"), makes("three")] } });
    s.third();
    const three = s.parts[2];
    await s.build();
    const step = insertStep(s.db, { task: s.id, part: three, kind: "implement", item: "build", state: "ok" });
    patchStep(s.db, step, { checked: true, repoAsk: { repo: "tools", why: "Too.", state: "open" } });
    s.db.query("UPDATE task_part SET state = 'implementing', base_commit = $base, blocked_json = $b WHERE id = $id").run({
      id: three,
      base: s.base,
      b: JSON.stringify({ kind: "repo", step, text: "Needs you: Claude needs another repository: tools." }),
    });
    expect((await addTools(s)).status).toBe(202);
    const add = (base: string) =>
      s.loop().repoAsk(s.db, s.id, { version: s.t().version, step, choice: "add", project: "PROJ", repo: "tools", base });
    expect(await add("release")).toMatchObject({
      status: 409,
      error: 'PROJ/tools is in the task already, with the base branch main. Click "Add the repository" again to use that branch.',
    });
    expect(blockedOf(s)?.step).toBe(step);
    expect((await add("main")).status).toBe(202);
    await s.loop().idle(s.id);
    expect([s.t().blocked_json, toolsPr(s, three)?.base]).toEqual([null, s.tools.base]);
  },
  SLOW,
);

test(
  "AC-WAR32: a stacked part hears that the open change of the part below is not in its added repository, and the page says it",
  async () => {
    const s = await setup("pr_open", {
      seq: {
        "implement:build": [makes("two", false)],
        "implement:instruct": [{ writes: [toolFile("shared")] }, { writes: [file("more")] }],
      },
    });
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'stack', after_part = $one, override = 1 WHERE id = $two").run({ one, two });
    await s.build();
    await joinAt(s, s.tools.base);
    const page = () => shownView(taskDto(s.db, s.t()), two, { runner: "Claude" } as Parameters<typeof shownView>[2]).view.detail ?? "";
    const note = "K-11 also changes PROJ/tools, and this part does not have that change.";
    expect(page()).not.toContain(note);
    await say(s, one, "Change the tool.");
    const lines = () => s.contexts("step.md").at(-1) ?? "";
    expect(lines()).not.toContain("also changes PROJ/tools");
    expect(page()).toContain(note);
    await say(s, two, "Change the app.");
    expect(lines()).toContain(
      "also changes PROJ/tools, on the branch feature/K-11-one. That change is not in ./repos/PROJ/tools. Do not make it again.",
    );
    // After the PR below merged there, nothing is open.
    s.db.query("UPDATE task_pr SET state = 'merged' WHERE part = $one").run({ one });
    expect(page()).not.toContain(note);
  },
  2 * SLOW,
);

// The start row of part 2 is absent: an older version wrote none, or the app stopped after it made the worktree.
test(
  "AC-WAR33: an Undo of part 1 stores the start of part 2 first, so part 2 without a change gets no PR row",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:build": [makes("two", false)], "implement:instruct": [{ writes: [toolFile("one")] }, { writes: [file("more")] }] },
    });
    await joinAt(s, s.tools.base);
    const [one, two] = s.parts;
    s.db.query("UPDATE task_part SET start_mode = 'merge', after_part = $one WHERE id = $two").run({ one, two });
    await say(s, one, "Change the tool.");
    const next = await moveTools(s, "next");
    await update(s, one);
    s.db.query("UPDATE task_part SET start_mode = 'base', after_part = NULL WHERE id = $two").run({ two });
    await s.build();
    expect([toolsRow(s).base_commit, startIn(s, two)]).toEqual([next, next]);
    s.db.query("DELETE FROM task_part_start").run();
    await s.restart();
    await undo(s, one);
    expect([toolsRow(s).base_commit, startIn(s, two)]).toEqual([s.tools.base, next]);
    await say(s, two, "Only the app.");
    expect([s.t().blocked_json, toolsPr(s, two)]).toEqual([null, null]);
  },
  2 * SLOW,
);

test(
  "AC-WAR33: an update of part 1 onto a picked base stores the start of part 2 first",
  async () => {
    const s = await setup("self_reviewed", {
      seq: { "implement:build": [makes("two", false)], "implement:instruct": [{ writes: [toolFile("one")] }] },
    });
    const [one, two] = s.parts;
    const old = await moveTools(s, "old");
    await joinAt(s, old);
    await s.build();
    await say(s, one, "Change the tool.");
    await s.tools.g(["update-ref", "refs/heads/release", s.tools.base]);
    const id = toolsRow(s).id;
    s.db.query("UPDATE task_repo SET base_branch = 'release' WHERE id = $id").run({ id });
    s.db.query("UPDATE task_pr SET base_branch = 'release' WHERE task_repo = $id").run({ id });
    s.db.query("INSERT INTO task_base_change VALUES ($one, $id), ($two, $id)").run({ one, two, id });
    s.db.query("DELETE FROM task_part_start").run();
    await update(s, one);
    expect([toolsRow(s).base_commit, startIn(s, two), marks(s)]).toEqual([s.tools.base, old, [[two, id]]]);
  },
  2 * SLOW,
);
