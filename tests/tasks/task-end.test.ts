// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/task-stops.md sections 3 and 4 (spec.md section 6.41, AC-PRG310 to AC-PRG314): Finish and Abandon. The fake CLI
// writes real files in the task worktree, a bun script is the test command, and a temp bare remote holds the repository. No test starts
// the real CLI, reaches a forge, or touches the user's clone or data folder. routes-grid.test.ts tests the statuses of the route.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { startable, syncParts } from "../../src/server/tasks/gates";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { createLoop, STILL_ENDS, STILL_WORKS } from "../../src/server/tasks/loop";
import { createTaskService, OPENING, recoverTasks, TASK_CHANGED, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { copiesDir, headOf, status, type Worktree, wtGit } from "../../src/server/tasks/worktree";
import { TASK_ENDS, TASK_STATE_TEXT, TASK_STATES, type TaskEnd, type TaskState } from "../../src/shared/task";
import { shownView } from "../../src/web/tasks/model";
import { readRecords } from "../support/fake-claude";
import { CLEAN, cleanupAll, FIXED, point, QUESTION, review, SLOW, setup, TEST_FILE, TICK, TODO, until, WORKS } from "./loop-fixture";
import { BRANCH, builtTask, cleanup, multiTask, remoteCommit, write } from "./update-fixture";

for (const m of ["tasks/routes", "tasks/loop", "tasks/tasks", "review/jobs"])
  console.log(`task-end.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(async () => {
  await cleanupAll();
  await cleanup();
});

type S = Pick<Awaited<ReturnType<typeof setup>>, "db" | "task" | "jobs" | "settings" | "live" | "loop" | "root">;
const row = (s: S) => taskRow(s.db, s.task) as TaskRow;
// The columns that section 4 names: state, stopped_from, closed_from, closed_as, and whether closed_at is set.
const ended = (s: S) => {
  const t = row(s);
  return [t.state, t.stopped_from, t.closed_from, t.closed_as, t.closed_at !== null];
};
const version = (s: S) => ({ version: row(s).version });
// The close route without HTTP (routes.ts).
function ends(s: S, loop: S["loop"] = s.loop) {
  const tasks = createTaskService({ review: s.jobs, settings: s.settings, live: s.live });
  const end = (as: TaskEnd, at = row(s).version) =>
    loop.endWork(s.db, s.task, { version: at, as }, (v) => tasks.close(s.db, s.task, { version: v, as }));
  return { tasks, end, reopen: () => tasks.reopen(s.db, s.task, version(s)) };
}
const said = (r: { status: number }) => [r.status, "error" in r ? r.error : null];
const open = (s: S) =>
  (
    s.db
      .query(`SELECT (SELECT COUNT(*) FROM review_run WHERE task = $t AND status = 'running')
        + (SELECT COUNT(*) FROM task_step WHERE task = $t AND state IN ('waiting', 'running')) AS n`)
      .get({ t: s.task }) as { n: number }
  ).n;
const hung = (s: S) => until(() => readRecords<{ childPid?: number }>(join(s.root, "calls.jsonl")).some((x) => x.childPid));
const read = (w: Worktree, p: string) => (existsSync(join(w.repo, p)) ? readFileSync(join(w.repo, p), "utf8") : null);
const folder = async (w: Worktree) => ({ head: await headOf(w), changes: await status(w) });
const patches = (w: Worktree) => {
  const dir = join(w.dir, "..", "patches");
  return (existsSync(dir) ? readdirSync(dir) : []).map((f) => readFileSync(join(dir, f), "utf8")).join("");
};
const HANG = { "implement:build": [{ hang: true, writes: [TEST_FILE, TODO], ticks: TICK }] };
const MORE = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const useNewParser = true;\n" };

describe("the end of a task that rests (task-stops.md section 4)", () => {
  test("AC-PRG310, AC-PRG314: each state takes Finish and Abandon as the table says, and Reopen gives the state back", async () => {
    const s = await setup();
    const { end, reopen } = ends(s);
    type Seed = { state: TaskState; from?: TaskState; closed?: TaskState; as?: TaskEnd };
    const seeds: Seed[] = [
      ...TASK_STATES.map((state) => ({ state })),
      { state: "stopped", from: "implementing" },
      { state: "stopped", from: "interview" },
      { state: "done", closed: "ready", as: "finished" },
      { state: "done", closed: "stopped", as: "abandoned" },
    ];
    for (const x of seeds)
      for (const as of TASK_ENDS) {
        s.db
          .query(`UPDATE task SET state = $state, stopped_from = $from, closed_from = $closed, closed_as = $as, closed_at = $at, blocked_json = NULL,
            version = version + 1`)
          .run({ state: x.state, from: x.from ?? null, closed: x.closed ?? null, as: x.as ?? null, at: x.as ? 7 : null });
        const before = row(s);
        const r = await end(as);
        const name = `${x.state} ${x.from ?? x.closed ?? ""} ${as}`;
        const early = x.state === "interview" || x.state === "spec_draft";
        if (x.state === "failed" || (early && as === "finished")) {
          expect([name, ...said(r)]).toEqual([name, 409, TASK_STATE_TEXT[x.state]]);
          expect(row(s)).toEqual(before);
          continue;
        }
        expect([name, r.status]).toEqual([name, 200]);
        if (x.state === "done") {
          // The first end stays. A task whose PRs merged has none.
          expect([name, ...ended(s)]).toEqual([name, "done", null, x.closed ?? null, x.as ?? null, true]);
          if (x.as) expect(row(s).closed_at).toBe(7);
          if (!x.closed) {
            expect([name, reopen().status]).toEqual([name, 409]);
            continue;
          }
        } else {
          const from = x.state === "ready" ? "ready" : "stopped";
          const stopped = x.state === "ready" ? null : x.state === "stopped" ? (x.from ?? null) : x.state;
          expect([name, ...ended(s)]).toEqual([name, "done", stopped, from, as, true]);
          expect(taskDto(s.db, row(s)).closedAs).toBe(as);
        }
        const { closed_from, stopped_from } = row(s);
        expect([name, reopen().status]).toEqual([name, 200]);
        expect([name, ...ended(s)]).toEqual([name, closed_from, stopped_from, null, null, false]);
      }
  }, 60_000);

  test("AC-PRG313: the end turns the grant off, and Reopen keeps it off, also of a task that closed before migration 082", async () => {
    const s = await setup({ settings: { autoOpen: true, branchPrefix: "feature/" } });
    const { end, reopen } = ends(s);
    const settings = () => JSON.parse(row(s).settings_json);
    for (const as of TASK_ENDS) {
      s.db
        .query("UPDATE task SET settings_json = $j, state = 'ready'")
        .run({ j: JSON.stringify({ autoOpen: true, branchPrefix: "feature/" }) });
      expect((await end(as)).status).toBe(200);
      expect(settings()).toEqual({ autoOpen: false, branchPrefix: "feature/" });
      expect(reopen().status).toBe(200);
      expect(settings().autoOpen).toBe(false);
    }
    s.db.query("UPDATE task SET settings_json = '{\"autoOpen\":true}', state = 'done', closed_from = 'stopped', closed_at = 1").run();
    expect(reopen().status).toBe(200);
    expect(settings().autoOpen).toBe(false);
  });

  test(
    "Finish of a ready task with a run beside its steps is no refusal, and it cancels that run",
    async () => {
      const s = await setup();
      s.scenario({ hang: true });
      s.db.query("UPDATE task SET state = 'ready', commands_json = (SELECT commands_json FROM repo_task_settings)").run();
      s.db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, pushed, created_at, updated_at)
          VALUES ($t, 1, 'single', 'Add the feature', 'feature/K-1', 'main', 'pr_open', 'abc', 1, 1)`)
        .run({ t: s.task });
      const token = "s".repeat(64);
      const app = createApp({ port: 7317, token, live: s.live, settings: s.settings, review: s.jobs });
      const origin = "http://127.0.0.1:7317";
      const post = async (path: string, body: object) =>
        (
          await app.request(`${origin}/api/tasks/${s.task}/${path}`, {
            method: "POST",
            headers: { host: "127.0.0.1:7317", origin, "x-rl-session": token, "content-type": "application/json" },
            body: JSON.stringify({ ...version(s), ...body }),
          })
        ).status;
      expect(await post("find-commands", {})).toBe(202);
      await hung(s);
      expect(await post("close", {})).toBe(400);
      expect(await post("close", { as: "finished" })).toBe(200);
      expect(ended(s)).toEqual(["done", null, "ready", "finished", true]);
      await until(() => open(s) === 0);
      expect(s.db.query("SELECT status FROM review_run WHERE task = $t").values({ t: s.task })).toEqual([["cancelled"]]);
    },
    SLOW,
  );
});

describe("Abandon while the task works (AC-PRG311)", () => {
  test(
    "a hung build run: Finish is refused and changes nothing; Abandon ends the run and keeps each file; Reopen and Continue build on",
    async () => {
      const s = await setup({ seq: HANG });
      const { end, reopen } = ends(s);
      s.loop.build(s.db, s.task);
      await hung(s);
      const w = await s.wt();
      writeFileSync(join(w.repo, "mine.txt"), "mine\n");
      const before = [row(s), await folder(w)];
      // The confirm of Abandon names these files while the run still writes. The read takes no git lock and changes nothing.
      const { id: part } = s.db.query("SELECT id FROM task_part WHERE task = $t").get({ t: s.task }) as { id: number };
      const lock = join(w.admin, "index.lock");
      writeFileSync(lock, "");
      expect(await s.loop.uncommitted(s.db, s.task, part)).toEqual(["PROJ/repo"]);
      rmSync(lock);
      expect(said(await end("finished"))).toEqual([409, STILL_WORKS]);
      expect([row(s), await folder(w), open(s)]).toEqual([...before, 2]);
      expect((await end("abandoned")).status).toBe(200);
      // The end is complete when the request answers.
      expect([open(s), s.loop.running(s.task), s.jobs.idle()]).toEqual([0, false, true]);
      expect(ended(s)).toEqual(["done", "implementing", "stopped", "abandoned", true]);
      expect(await folder(w)).toEqual(before[1] as Awaited<ReturnType<typeof folder>>);
      expect([read(w, "mine.txt"), read(w, "src/feature.ts")]).toEqual(["mine\n", TODO.text]);

      expect(reopen().status).toBe(200);
      s.scenario({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [{ writes: [WORKS] }],
          review: [{ review: CLEAN }],
        },
      });
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(`${read(w, "mine.txt")}${patches(w)}`).toContain("mine");
    },
    SLOW,
  );

  test(
    "a slow check: Abandon kills it, and the changes that no commit holds stay in the folder",
    async () => {
      const s = await setup({ mode: "sleep-late" });
      const { end } = ends(s);
      s.loop.build(s.db, s.task);
      await until(() => existsSync(join(s.root, "check-child.pid")), 120_000);
      const w = await s.wt();
      const before = await folder(w);
      expect(before.changes.length).toBeGreaterThan(0);
      const t0 = Date.now();
      expect((await end("abandoned")).status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(30_000);
      expect([open(s), ...ended(s)]).toEqual([0, "done", "implementing", "stopped", "abandoned", true]);
      expect(await folder(w)).toEqual(before);
    },
    SLOW,
  );

  test(
    "a plan run with no driver: Finish gets the sentence of the state, Abandon ends the run, and Reopen gives the stopped plan back",
    async () => {
      const s = await setup();
      s.scenario({ hang: true });
      const { tasks, end, reopen } = ends(s);
      s.db.query("UPDATE task SET state = 'spec_draft'").run();
      expect((await tasks.planAgain(s.db, s.task, { ...version(s), text: "Again." })).status).toBe(202);
      await hung(s);
      expect(said(await end("finished"))).toEqual([409, TASK_STATE_TEXT.spec_draft]);
      expect((await end("abandoned")).status).toBe(200);
      expect([open(s), ...ended(s)]).toEqual([0, "done", "spec_draft", "stopped", "abandoned", true]);
      expect(reopen().status).toBe(200);
      expect(tasks.resume(s.db, s.task, version(s)).status).toBe(200);
      expect(row(s).state).toBe("spec_draft");
    },
    SLOW,
  );

  for (const state of ["implementing", "ready"] as const)
    test(
      `a follow-up in ${state}: a patch holds the changes of Claude and of the user, the text goes back to the box, and the reason stays in ready`,
      async () => {
        const s = await builtTask({ seq: { "implement:instruct": [{ hang: true, writes: [MORE] }] } });
        const { end, reopen } = ends(s);
        const w = await s.wt();
        const head = s.part().head;
        const RED = { kind: "red", step: null, text: "Needs you: the tests of part 1 stay red after 3 tries." };
        s.db.query("UPDATE task SET state = $state, blocked_json = $b").run({ state, b: JSON.stringify(RED) });
        if (state === "ready") s.db.query("UPDATE task_part SET state = 'pr_open', pushed = head").run();
        expect(s.loop.instruct(s.db, s.task, { ...version(s), text: "Add the flag." }).status).toBe(202);
        await until(() => read(w, "src/feature.ts") === MORE.text);
        await write(w, { "notes/mine.txt": "my own line\n" });
        expect(said(await end("finished"))).toEqual([409, STILL_WORKS]);
        // Two clicks: this Stop moves no version, so both wait. The first one ends the task.
        const both = await Promise.all([end("abandoned"), end("abandoned")]);
        expect(both.map((r) => r.status)).toEqual([200, 200]);
        const from = state === "ready" ? "ready" : "stopped";
        expect([open(s), ...ended(s)]).toEqual([0, "done", state === "ready" ? null : state, from, "abandoned", true]);
        expect(s.steps()[0]?.detail).toMatchObject({
          undone: true,
          instruct: { text: "Add the flag.", result: "stopped", committed: false },
        });
        expect([await headOf(w), await status(w), s.part().head]).toEqual([head, [], head]);
        expect(patches(w)).toContain("useNewParser");
        expect(patches(w)).toContain("my own line");
        expect((await end("finished")).status).toBe(200);
        expect(row(s).closed_as).toBe("abandoned");
        expect(reopen().status).toBe(200);
        expect([row(s).state, s.blocked()]).toEqual(state === "ready" ? ["ready", RED as never] : ["stopped", null]);
      },
      SLOW,
    );

  test(
    "an update: the branch goes back to its commit, and a patch holds the file of the user and the resolve of Claude",
    async () => {
      const resolved = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
      const late = { path: "repo/late.txt", text: "late line\n" };
      const s = await builtTask({ seq: { "implement:resolve": [{ hang: true, writes: [resolved, late] }] } });
      const { end } = ends(s);
      const w = await s.wt();
      const head = s.part().head;
      await write(w, { "mine.txt": "my own line\n" });
      await remoteCommit(s.r, "main", { "src/feature.ts": "export const feature = 'base';\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await until(() => read(w, "late.txt") !== null);
      expect(said(await end("finished"))).toEqual([409, STILL_WORKS]);
      expect((await end("abandoned")).status).toBe(200);
      expect([open(s), ...ended(s)]).toEqual([0, "done", "implementing", "stopped", "abandoned", true]);
      expect([await headOf(w), s.part().head]).toEqual([head, head]);
      const kept = `${patches(w)}${read(w, "mine.txt")}${read(w, "late.txt")}`;
      expect(kept).toContain("my own line");
      expect(kept).toContain("late line");
    },
    SLOW,
  );
});

describe("an open question after Abandon and Reopen (task-stops.md section 3.3)", () => {
  test(
    "Continue raises the question of a build run again, and the answer goes to Claude",
    async () => {
      const s = await setup({
        seq: { "implement:build": [{ implement: QUESTION }, { implement: QUESTION }, { writes: [TEST_FILE, WORKS], ticks: TICK }] },
      });
      const { end, reopen } = ends(s);
      await s.build();
      const reason = s.blocked();
      expect(reason).toMatchObject({ kind: "question", text: "Needs you: Claude asks: Keep the old name?" });
      const asked = () => taskDto(s.db, row(s)).questions.filter((q) => q.source === "loop" && q.answer === null);
      const calls = s.runCalls().length;
      expect(asked()).toHaveLength(1);
      expect((await end("abandoned")).status).toBe(200);
      expect(reopen().status).toBe(200);
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      // The step of the question runs again. The page shows the question once.
      expect([s.blocked(), s.runCalls().length]).toEqual([{ ...reason, step: expect.any(Number) } as never, calls + 1]);
      expect(asked().map((q) => q.text)).toEqual([QUESTION.question.text]);
      const q = asked()[0]?.id as number;
      expect(s.loop.answer(s.db, s.task, { ...version(s), answers: [{ question: q, choice: 1 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.runCalls().some((c) => c.context["answers.md"]?.includes("Rename"))).toBe(true);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
    },
    SLOW,
  );

  test(
    "Continue raises the push-back on a review point again, and the decision counts",
    async () => {
      const verdict = { verdict: "pushback" as const, why: "plan", reason: "The plan keeps a fixed value.", cite: "spec/card.md#Feature" };
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          review: [{ review: review([point("blocker")]) }, { review: CLEAN }],
          "implement:fix": [{ pointVerdicts: [verdict] }, { pointVerdicts: [verdict] }, { writes: [FIXED] }],
        },
      });
      const { end, reopen } = ends(s);
      await s.build();
      const reason = s.blocked();
      expect(reason).toMatchObject({ kind: "question", cause: "claude" });
      const calls = s.runCalls().length;
      expect((await end("abandoned")).status).toBe(200);
      expect(reopen().status).toBe(200);
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.runCalls().length]).toEqual([{ ...reason, step: expect.any(Number) } as never, calls + 1]);
      const [q, ...more] = taskDto(s.db, row(s)).questions.filter((x) => x.source === "loop" && x.answer === null);
      expect(more).toEqual([]);
      expect(s.loop.answer(s.db, s.task, { ...version(s), answers: [{ question: q?.id as number, choice: 1 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.flow()).toContain("commit:pushback:ok");
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
    },
    SLOW,
  );

  test(
    "Continue raises the question of a follow-up again with no new run, and the answer goes to Claude",
    async () => {
      const s = await builtTask({ seq: { "implement:instruct": [{ implement: QUESTION }, { writes: [MORE] }] } });
      const { end, reopen } = ends(s);
      expect(s.loop.instruct(s.db, s.task, { ...version(s), text: "Add the flag." }).status).toBe(202);
      await s.loop.idle(s.task);
      const reason = s.blocked();
      expect(reason).toMatchObject({ kind: "question", text: "Needs you: Claude asks: Keep the old name?" });
      const runs = s.steps().length;
      expect((await end("abandoned")).status).toBe(200);
      expect(reopen().status).toBe(200);
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.steps().length]).toEqual([reason, runs]);
      const q = taskDto(s.db, row(s)).questions.find((x) => x.source === "loop" && x.answer === null);
      expect(s.loop.answer(s.db, s.task, { ...version(s), answers: [{ question: q?.id as number, choice: 1 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "instruct")).toHaveLength(2);
      expect([s.blocked(), read(await s.wt(), "src/feature.ts")]).toEqual([null, MORE.text]);
    },
    SLOW,
  );
});

describe("races and restarts of the end (AC-PRG312)", () => {
  // The app's loop with the seams of the wait. held: a run of the task still ends. opening: a push is in flight.
  async function gated(o: Parameters<typeof setup>[0], endWaitMs?: number) {
    const s = await setup(o);
    const at = { held: false, opening: false, remote: Promise.resolve(), reads: 0 };
    const loop = createLoop({
      review: {
        ...s.jobs,
        taskBusy: (db, task) => at.held || s.jobs.taskBusy(db, task),
        taskRemote: async (...a) => {
          at.reads++;
          await at.remote;
          return s.jobs.taskRemote(...a);
        },
      },
      settings: s.settings,
      live: s.live,
      opening: () => at.opening,
      endWaitMs,
    });
    s.jobs.onStop(() => loop.shutdown());
    return { ...s, loop, at };
  }

  test(
    "two clicks with the same version: the first ends the build, the second gets 409",
    async () => {
      const s = await setup({ seq: HANG });
      const { end } = ends(s);
      s.loop.build(s.db, s.task);
      await hung(s);
      const at = row(s).version;
      const both = await Promise.all([end("abandoned", at), end("abandoned", at)]);
      expect(both.map(said)).toEqual([
        [200, null],
        [409, TASK_CHANGED],
      ]);
      expect(ended(s)).toEqual(["done", "implementing", "stopped", "abandoned", true]);
    },
    SLOW,
  );

  test(
    "Continue from another page during the wait wins: Abandon gets 409, and the build goes on",
    async () => {
      const s = await gated({ seq: HANG });
      const { end } = ends(s, s.loop);
      s.loop.build(s.db, s.task);
      await hung(s);
      s.at.held = true;
      const click = end("abandoned");
      await until(() => !s.loop.running(s.task));
      expect(row(s).state).toBe("stopped");
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      s.at.held = false;
      expect(said(await click)).toEqual([409, TASK_CHANGED]);
      expect([...ended(s), s.loop.running(s.task)]).toEqual(["implementing", null, null, null, false, true]);
      expect((await end("abandoned")).status).toBe(200);
    },
    SLOW,
  );

  test(
    "a push in flight refuses both ends and changes nothing; a push that starts during the wait leaves the task stopped and open",
    async () => {
      const s = await gated({ seq: HANG });
      const { end } = ends(s, s.loop);
      s.loop.build(s.db, s.task);
      await hung(s);
      s.at.opening = true;
      const before = row(s);
      for (const as of TASK_ENDS) expect(said(await end(as))).toEqual([409, OPENING]);
      expect([row(s), open(s)]).toEqual([before, 2]);
      Object.assign(s.at, { opening: false, held: true });
      const click = end("abandoned");
      await until(() => !s.loop.running(s.task));
      Object.assign(s.at, { opening: true, held: false });
      expect(said(await click)).toEqual([409, OPENING]);
      expect(ended(s)).toEqual(["stopped", "implementing", null, null, false]);
      s.at.opening = false;
      expect((await end("abandoned")).status).toBe(200);
      expect(ended(s)).toEqual(["done", "implementing", "stopped", "abandoned", true]);
    },
    SLOW,
  );

  test(
    "work that does not end in time: 409 with a sentence, the task stays stopped, also after a restart, and the next click ends it",
    async () => {
      const s = await gated({}, 200);
      const { end } = ends(s, s.loop);
      let go = () => {};
      s.at.remote = new Promise((r) => {
        go = r;
      });
      s.loop.build(s.db, s.task);
      await until(() => s.at.reads > 0);
      try {
        expect(said(await end("abandoned"))).toEqual([409, STILL_ENDS]);
        expect(said(await end("finished"))).toEqual([409, STILL_ENDS]);
        expect(ended(s)).toEqual(["stopped", "implementing", null, null, false]);
      } finally {
        go();
      }
      await s.loop.idle(s.task);
      recoverTasks(s.db);
      expect(ended(s)).toEqual(["stopped", "implementing", null, null, false]);
      expect((await end("abandoned")).status).toBe(200);
      const done = row(s);
      recoverTasks(s.db);
      expect(row(s)).toEqual(done);
    },
    SLOW,
  );
});

describe("the folder of an ended task belongs to the user (AC-PRG330, AC-PRG331)", () => {
  const RESOLVED = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
  // An update stops at a conflict, and git cannot undo it, because another program holds the index of the folder.
  async function stuck(as: TaskEnd) {
    const s = await builtTask({ seq: { "implement:resolve": [{ hang: true, writes: [RESOLVED] }] } });
    const { tasks, end } = ends(s);
    const w = await s.wt();
    // The green checks of the build.
    endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "T1", state: "running" }), "ok", {});
    const lock = join(w.admin, "index.lock");
    await remoteCommit(s.r, "main", { "src/feature.ts": "export const feature = 'base';\n" });
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await until(() => read(w, "src/feature.ts") === RESOLVED.text);
    writeFileSync(lock, "");
    if (as === "finished") {
      s.loop.stop(s.db, s.task, version(s));
      await s.loop.idle(s.task);
    }
    const r = await end(as);
    expect([r.status, row(s).state]).toEqual([200, "done"]);
    rmSync(lock);
    const g = (...a: string[]) =>
      git(["-C", w.repo, "-c", "user.name=U", "-c", "user.email=u@example.invalid", "-c", "core.editor=true", ...a], { env: w.env });
    const update = () => s.steps().filter((x) => x.kind === "update")[0]?.detail.update;
    // The page of the task. The routes add the folders (folders.ts).
    const page = () => {
      const t = taskDto(s.db, row(s));
      const folders = [{ taskRepo: 1, project: "PROJ", repo: "app", branch: w.branch, access: "edit" as const, path: w.repo }];
      const o = { runner: "Claude", tracker: "Jira", forge: "Bitbucket", now: 1 };
      return shownView({ ...t, parts: t.parts.map((p) => ({ ...p, folders })) } as never, null, o as never).view;
    };
    // The app starts again.
    const restart = async () => {
      recoverTasks(s.db, Date.now(), s.dataDir);
      const loop = createLoop({ review: s.jobs, settings: s.settings, live: s.live });
      s.jobs.onStop(() => loop.shutdown());
      loop.recover(s.db);
      await loop.idle(s.task);
      return loop;
    };
    return { ...s, w, g, tasks, update, page, restart };
  }

  test.each(["abandoned", "finished"] as const)(
    "%s: an app start changes nothing in the folder with an update that git could not undo, and the page names the folder",
    async (as) => {
      const s = await stuck(as);
      const text = `The app did not undo the update that stopped before the task ended. The folder ${s.w.repo} is as it was then.`;
      const paused = await folder(s.w);
      expect([s.update()?.result, s.page().detail]).toEqual(["restart", text]);
      await s.restart();
      expect([await folder(s.w), s.page().detail]).toEqual([paused, text]);
      await s.g("add", "-A", "src");
      await s.g("rebase", "--continue");
      writeFileSync(join(s.w.repo, "src/hand.ts"), "export const hand = 1;\n");
      await s.g("add", "src/hand.ts");
      await s.g("commit", "-q", "-m", "by hand");
      const mine = await folder(s.w);
      const loop = await s.restart();
      expect(await folder(s.w)).toEqual(mine);
      // After Reopen the task is live again. The commits by hand stop the recovery, and they stay.
      expect(s.tasks.reopen(s.db, s.task, version(s)).status).toBe(200);
      if (row(s).state === "stopped") expect(loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await loop.idle(s.task);
      const last = await s.restart();
      expect(await folder(s.w)).toEqual(mine);
      expect(s.blocked()?.text).toBe(
        `The app did not undo the update that stopped, because the folder ${s.w.repo} has commits that the app did not make. The commits stay. Click "Stop" in More, then "Continue", then "Run the checks again" in More.`,
      );
      // The clicks of the text give the commits to the task.
      expect(last.stop(s.db, s.task, version(s)).status).toBe(200);
      expect(last.resume(s.db, s.task, version(s)).status).toBe(200);
      await last.idle(s.task);
      expect(last.resume(s.db, s.task, { ...version(s), part: s.part().id, option: "checks" }).status).toBe(202);
      await last.idle(s.task);
      expect([s.part().head, (await folder(s.w)).head, s.blocked()]).toEqual([mine.head, mine.head, null]);
    },
    SLOW,
  );

  test(
    "a commit by hand in a paused rebase stops the recovery of a reopened task too, and the recovery goes on after an abort by hand",
    async () => {
      const s = await stuck("finished");
      const before = s.part().head;
      await s.g("add", "-A", "src");
      await s.g("commit", "-q", "-m", "by hand");
      const mine = await folder(s.w);
      expect(s.tasks.reopen(s.db, s.task, version(s)).status).toBe(200);
      s.db.query("UPDATE task SET state = 'implementing', stopped_from = NULL WHERE id = ?").run(s.task);
      const loop = await s.restart();
      expect([await folder(s.w), s.update()?.recovered]).toEqual([mine, false]);
      expect(s.blocked()).toMatchObject({
        kind: "update",
        text: `The app did not undo the update that stopped, because the folder ${s.w.repo} has commits that the app did not make. End the rebase or merge there, and put the commits that you want to keep on the branch ${s.w.branch}. Then click "Try again".`,
      });
      await s.g("rebase", "--abort");
      loop.recover(s.db);
      await loop.idle(s.task);
      expect([await folder(s.w), s.update()?.recovered]).toEqual([{ head: before as string, changes: [] }, true]);
    },
    SLOW,
  );
});

describe("a click with git work and the end of the task at the same moment", () => {
  // Part 1 has its open PR with a red build. Part 2 starts on it when a colleague approves.
  async function two(seq: NonNullable<Parameters<typeof builtTask>[0]>["seq"] = {}) {
    const built = await builtTask({ seq: { "implement:build": [{ hang: true }], ...seq } });
    const at = { opening: false };
    const loop = createLoop({ review: built.jobs, settings: built.settings, live: built.live, opening: () => at.opening });
    built.jobs.onStop(() => loop.shutdown());
    const s = { ...built, loop, at };
    const p = s.part();
    const { id: pr } = s.db
      .query(`INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, source_head, target_head,
          meta_head, source_branch, target_branch, updated_date, on_dashboard, followed)
        VALUES ('PROJ', 'app', 7, 'T', 'u', 'U', 'AUTHOR', 'OPEN', $s, $t, $s || ':' || $t, $branch, 'main', 1, 1, 1) RETURNING id`)
      .get({ s: p.head, t: row(s).base_commit, branch: BRANCH }) as { id: number };
    s.db.query("UPDATE task_part SET kind = 'part', pr = $pr, remote_pr = 7, state = 'pr_open', pushed = head").run({ pr });
    s.db.query("UPDATE task SET size = 'large', settings_json = json_set(settings_json, '$.planReview', 'self')").run();
    s.db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, start_mode, after_part, created_at, updated_at)
        VALUES ($t, 2, 'part', 'Two', 'feature/two', $b, 'planned', 'stack', $a, 1, 1)`)
      .run({ t: s.task, b: BRANCH, a: p.id });
    // routes.ts onTaskPrs: the sync read the approval of the colleague.
    const approve = () => {
      s.db.query("UPDATE pull_request SET reviewers_json = $r").run({ r: JSON.stringify([{ name: "Bob", status: "APPROVED" }]) });
      for (const id of syncParts(s.db, [pr], Date.now(), (x) => s.loop.endsLater(s.db, x))) if (startable(s.db, id)) s.loop.build(s.db, id);
    };
    const second = () => (s.db.query("SELECT state FROM task_part WHERE ord = 2").get() as { state: string }).state;
    return { ...s, p, pr, approve, second, ...ends(s) };
  }

  // Claude looks at the red build of part 1.
  async function looking() {
    const s = await two({ "implement:look": [{ hang: true }] });
    s.db.query("INSERT INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $h, $st, $b, 1)").run({
      pr: s.pr,
      h: s.p.head,
      st: JSON.stringify({ successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 }),
      b: JSON.stringify([{ key: "app-build", name: "app build", state: "FAILED", url: null }]),
    });
    const { provider } = s.settings;
    s.settings.provider = async () => ({ buildStatuses: async () => Promise.reject(new Error("No answer.")) }) as never;
    const look = { ...version(s), pr: s.pr, build: "app-build", log: "ERROR: no\n" };
    expect((await s.loop.ci(s.db, s.task, s.p.id, look)).status).toBe(202);
    await hung(s);
    s.settings.provider = provider;
    return s;
  }

  test(
    "AC-PRG333: Abandon during a look at a red build starts no part, also when a colleague approved during the look",
    async () => {
      const s = await looking();
      s.approve();
      expect(said(await s.end("abandoned"))).toEqual([200, null]);
      await s.loop.idle(s.task);
      expect([row(s).state, s.second()]).toEqual(["done", "planned"]);
    },
    SLOW,
  );

  test(
    "AC-PRG333: when a push refuses the end during its wait, the part that waited starts",
    async () => {
      const s = await looking();
      const click = s.end("abandoned");
      s.at.opening = true;
      s.approve();
      expect(said(await click)).toEqual([409, OPENING]);
      await until(() => s.second() === "implementing");
    },
    SLOW,
  );

  test(
    "AC-PRG336: an approval that comes while the app deletes the old copies starts the next part",
    async () => {
      const s = await two();
      const dir = join(copiesDir(s.dataDir, s.db, s.task), "1.files");
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 50; i++) writeFileSync(join(dir, `${i}.txt`), "x");
      const click = s.loop.dropCopies(s.db, s.task, version(s));
      s.approve();
      expect(s.second()).toBe("planned");
      expect((await click).status).toBe(200);
      await until(() => s.second() === "implementing");
    },
    SLOW,
  );

  test(
    "AC-PRG336: an approval that comes during Undo of an update starts the next part",
    async () => {
      const s = await two();
      await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
      expect((await s.loop.update(s.db, s.task, s.p.id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
      const click = s.loop.undoUpdate(s.db, s.task, s.p.id, version(s));
      s.approve();
      expect(s.second()).toBe("planned");
      expect(said(await click)).toEqual([200, null]);
      await until(() => s.second() === "implementing");
    },
    SLOW,
  );

  test(
    "AC-PRG336: an approval that comes during a refused Start again of another part starts the next part",
    async () => {
      const s = await two();
      const { id } = s.db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, start_mode, created_at, updated_at)
          VALUES ($t, 3, 'part', 'Three', 'bad..name', 'main', 'self_reviewed', 'base', 1, 1) RETURNING id`)
        .get({ t: s.task }) as { id: number };
      const click = s.loop.restart(s.db, s.task, id, version(s));
      s.approve();
      expect(s.second()).toBe("planned");
      expect(said(await click)).toEqual([409, expect.stringContaining("The app could not start part 3 again")]);
      await until(() => s.second() === "implementing");
    },
    SLOW,
  );

  const PLAN = {
    summary: "Did it.",
    done: false,
    tests: [],
    question: null,
    specChange: "The plan lacks the flag.",
    notes: [],
    coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
  };
  // A message on a part with an open PR ends with a change to the plan.
  async function planChange() {
    const writes = [MORE, { path: "repo/specs/TU-1/notes.md", text: "A note.\n" }];
    const s = await builtTask({ seq: { "implement:instruct": [{ writes, implement: PLAN }, { hang: true }] } });
    s.db.query("UPDATE task SET state = 'ready'").run();
    s.db.query("UPDATE task_part SET state = 'pr_open', pushed = head").run();
    expect(s.loop.instruct(s.db, s.task, { ...version(s), text: "Add the flag." }).status).toBe(202);
    await s.loop.idle(s.task);
    expect(s.blocked()?.kind).toBe("spec_change");
    const answer = (accept: boolean) => s.loop.specChange(s.db, s.task, s.blocked()?.step as number, { ...version(s), accept });
    return { ...s, w: await s.wt(), answer, ...ends(s) };
  }

  test.each([true, false])(
    "AC-PRG332: a plan change that the user answers (accept %p) works on the task: Finish gets 409, and Abandon ends it with the folder as it was",
    async (accept) => {
      const s = await planChange();
      const before = await folder(s.w);
      const click = s.answer(accept);
      expect(said(await s.end("finished"))).toEqual([409, STILL_WORKS]);
      const last = s.end("abandoned");
      expect(said(await click)).toEqual([409, TASK_CHANGED]);
      expect(said(await last)).toEqual([200, null]);
      expect([row(s).state, await folder(s.w), s.blocked()?.kind]).toEqual(["done", before, "spec_change"]);
      // After Reopen, the same answer works.
      expect(s.reopen().status).toBe(200);
      expect((await s.answer(accept)).status).toBe(200);
      expect((await headOf(s.w)) !== before.head).toBe(accept);
    },
    SLOW,
  );

  test(
    "AC-PRG332: the delete of the old copies waits for Reject of a plan change, whose copy can be the only one",
    async () => {
      const s = await planChange();
      writeFileSync(join(s.w.repo, "mine.txt"), "the only copy\n");
      const click = s.answer(false);
      expect((await s.loop.dropCopies(s.db, s.task, version(s))).status).toBe(409);
      expect(said(await click)).toEqual([200, null]);
      expect(patches(s.w)).toContain("the only copy");
    },
    SLOW,
  );

  test.each([false, true])(
    "AC-PRG374: Skip of a part with submodules leaves no entry of it in any cache, with a file that git ignores: %p",
    async (ignored) => {
      const s = await multiTask();
      const trees = (await s.trees()).flatMap((t) => (t.wt ? [t.wt] : []));
      expect(new Set(trees.map((w) => w.cache)).size).toBeGreaterThan(1);
      for (const w of trees) expect(existsSync(join(w.admin, "locked"))).toBe(true);
      if (ignored) await write(trees[0] as Worktree, { "mine/.gitignore": "*\n", "mine/notes.txt": "my notes\n" });
      s.db.run("UPDATE task SET subtasks = 1 WHERE id = ?", [s.task]);
      expect((await s.loop.skip(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      expect(trees.filter((w) => existsSync(w.dir) || existsSync(w.admin))).toEqual([]);
    },
    SLOW,
  );

  test.each(["Run the checks again", "Update from base", "Skip this part"])(
    "AC-PRG387: %s after a paused rebase by hand keeps the changes that git put aside, and the page gives the command",
    async (way) => {
      const s = await builtTask();
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
      const w = await s.wt();
      await write(w, { "README.md": "aside\n" });
      const ids = ["-c", "user.name=U", "-c", "user.email=u@example.invalid"];
      await expect(wtGit(w, [...ids, "rebase", "--autostash", "-x", "false", "HEAD~1"])).rejects.toThrow();
      expect(read(w, "README.md")).not.toBe("aside\n");
      const part = s.part().id;
      if (way === "Skip this part") {
        s.db.run("UPDATE task SET subtasks = 1 WHERE id = ?", [s.task]);
        expect((await s.loop.skip(s.db, s.task, part, version(s))).status).toBe(200);
      } else if (way === "Update from base") {
        await remoteCommit(s.r, "main", { "base.txt": "new\n" });
        expect((await s.loop.update(s.db, s.task, part, version(s))).status).toBe(202);
      } else expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part }).status).toBe(202);
      await s.loop.idle(s.task);
      const rows = s.db.query("SELECT detail_json AS d FROM task_step").all() as { d: string }[];
      const aside = rows.flatMap((x) => (JSON.parse(x.d) as { aside?: string[] }).aside ?? []);
      const [, commit] = /They are in the git stash now\. To get them, run git stash apply (\w+) in/.exec(
        aside.join("\n"),
      ) as unknown as string[];
      expect(await git([`--git-dir=${w.cache}`, "show", `${commit}:README.md`], { env: w.env })).toBe("aside\n");
    },
    SLOW,
  );

  test(
    "AC-PRG337: Skip while a program uses the folder leaves the folder whole, and the answer names it",
    async () => {
      const s = await builtTask();
      const w = await s.wt();
      mkdirSync(join(w.repo, "mine"));
      writeFileSync(join(w.repo, "mine/.gitignore"), "*\n");
      writeFileSync(join(w.repo, "mine/notes.txt"), "my notes\n");
      s.db.run("UPDATE task SET subtasks = 1 WHERE id = ?", [s.task]);
      const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "T1", state: "running" });
      endStep(s.db, step, "ok", {});
      // Only Windows refuses to move a folder while a program works in it.
      const child = Bun.spawn([process.execPath, "-e", "console.log(1); setInterval(() => {}, 1000)"], {
        cwd: join(w.repo, "src"),
        stdio: ["ignore", "pipe", "ignore"],
      });
      try {
        await child.stdout.getReader().read();
        const r = await s.loop.skip(s.db, s.task, s.part().id, version(s));
        expect([r.status, s.part().state]).toEqual([200, "abandoned"]);
        if (process.platform !== "win32") return;
        expect(read(w, "mine/notes.txt")).toBe("my notes\n");
        expect((await folder(w)).head).toBe(s.part().head as string);
        expect(existsSync(join(w.repo, ".git"))).toBe(true);
        // AC-PRG377: the mark of the git data stays too.
        expect(existsSync(join(w.admin, "locked"))).toBe(true);
        const said = "task" in r ? r.task?.steps.find((x) => x.id === step)?.detail.aside.join(" ") : "";
        expect(said).toContain(w.dir);
      } finally {
        child.kill();
        await child.exited;
      }
    },
    SLOW,
  );
});
