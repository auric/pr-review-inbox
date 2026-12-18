// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/find-commands.md WP-FC1b (T5 to T10): "Find the commands" through the app routes, on the loop fixture and the
// fake CLI. The tests cover each row of the table of section 2.6, earlier.md, Approve, and the defaults (R8). They also cover removals
// (section 2.4a), the stale check, the busy guard, the cancel route, the drops, and the restart. No test starts the real CLI or reaches
// a forge.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { SQL as RUN_SQL } from "../../src/server/review/run-rows";
import { UNTRUSTED } from "../../src/server/review/workspace";
import { openDb } from "../../src/server/storage/db";
import {
  decideFound,
  earlierFile,
  FIND_COMMAND_WAITS,
  FIND_NO_LIST,
  FIND_NONE,
  FIND_OPEN,
  FIND_RUNNING,
  FIND_STOPPED,
  NO_FOUND,
} from "../../src/server/tasks/find-commands";
import { insertStep } from "../../src/server/tasks/implement";
import { dropProposals, NEEDS_TEST, PROPOSALS_DROPPED, STALE_PROPOSAL } from "../../src/server/tasks/proposals";
import {
  commandFindOf,
  findKey,
  instructTarget,
  recoverTasks,
  repoSettings,
  TASK_CHANGED,
  taskCommands,
  taskDto,
  taskRow,
  WORKING,
} from "../../src/server/tasks/tasks";
import type { TaskDto } from "../../src/shared/dto";
import { CHECK_TIMEOUT_SEC, type FoundCommand, stepDetail, TASK_STATE_TEXT, type TaskCommand } from "../../src/shared/task";
import { type Call, cleanupAll, NO_COVERAGE, SLOW, setup } from "./loop-fixture";

for (const m of ["tasks/find-commands", "tasks/routes", "tasks/tasks", "tasks/proposals"])
  console.log(`find-commands.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const SESSION = "s".repeat(64);
const ORIGIN = "http://127.0.0.1:7317";
const HEADERS = { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const BIN = process.execPath;
const UNIT: FoundCommand = {
  op: "add",
  id: null,
  kind: "test",
  name: "unittests",
  argv: [BIN, "test", "unit"],
  timeoutSec: null,
  why: ".github/workflows/ci.yml:12 runs it.",
};
const result = (changes: FoundCommand[]) => ({ summary: "The CI runs two test commands.", changes, coverage: NO_COVERAGE });
type Answer = { status: number; body: TaskDto & { error?: string; task?: TaskDto; defaultsNote?: string } };

async function harness(o: Parameters<typeof setup>[0] = {}) {
  const s = await setup(o);
  // The task has its own list, as after its plan approval. Its one code part needs a test command (loop.ts runPart).
  s.db.query("UPDATE task SET commands_json = (SELECT commands_json FROM repo_task_settings) WHERE id = $id").run({ id: s.task });
  const part = (
    s.db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
        VALUES ($t, 1, 'single', 'Add the feature', 'feature/K-1-add-the-feature', 'main', 'planned', 1, 1) RETURNING id`)
      .get({ t: s.task }) as { id: number }
  ).id;
  const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
  const send = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Answer["body"] };
  };
  const find = (task = s.task) => send("POST", `/api/tasks/${task}/find-commands`, { version: s.t(task).version });
  const decide = (step: number, choices: ("approve" | "discard")[], defaults?: boolean) =>
    send("POST", `/api/tasks/${s.task}/commands/${step}`, {
      version: s.t().version,
      decisions: choices.map((choice, n) => ({ n, choice })),
      ...(defaults !== undefined && { defaults }),
    });
  const status = (run: number) => (s.db.query("SELECT status FROM review_run WHERE id = $run").get({ run }) as { status: string }).status;
  // Each wait has a bound.
  const ended = async (run: number) => {
    for (const end = Date.now() + 60_000; status(run) === "running"; await Bun.sleep(50))
      if (Date.now() > end) throw new Error("The search did not end.");
  };
  const view = () => taskDto(s.db, s.t()).commandFind;
  const rows = () => s.steps().filter((x) => x.kind === "spec" && x.item === "commands");
  const detail = (id: number) => stepDetail.parse(JSON.parse(rows().find((x) => x.id === id)?.detail_json ?? "{}"));
  // A search to its end with the given result. Returns the run and the new step row.
  const search = async (r: unknown) => {
    s.scenario({ findCommands: r });
    const a = await find();
    expect([a.status, a.body.error]).toEqual([202, undefined]);
    const run = a.body.commandFind.run as number;
    await ended(run);
    return { run, step: rows().at(-1)?.id as number };
  };
  const defaults = () => repoSettings(s.db, "PROJ", "repo").commands;
  // The count of finder rows at each change notice of the task. The UI moves from running to open or idle only on a notice.
  const notices: number[] = [];
  const broadcast = s.live.broadcast;
  s.live.broadcast = (event, data) => {
    if (event === "changed" && (data as { tasks?: number[] }).tasks?.includes(s.task)) notices.push(rows().length);
    broadcast(event, data);
  };
  const until = async (ok: () => boolean, what: string) => {
    for (const end = Date.now() + 10_000; !ok(); await Bun.sleep(50)) if (Date.now() > end) throw new Error(`No ${what}.`);
  };
  return { s, part, send, find, decide, status, ended, view, rows, detail, search, defaults, notices, until };
}

describe("T5: the table of find-commands.md section 2.6", () => {
  test(
    "idle FIND starts one run with no task, part, or step write; running FIND refuses; STOPPED writes a cancelled row",
    async () => {
      const h = await harness();
      const { s } = h;
      s.scenario({ hang: true });
      const before = { version: s.t().version, steps: s.steps().length, part: s.part().state, state: s.t().state };
      const a = await h.find();
      expect(a.status).toBe(202);
      const run = a.body.commandFind.run as number;
      expect(s.db.query("SELECT kind, idem_key, status FROM review_run WHERE id = $run").get({ run })).toEqual({
        kind: "spec",
        idem_key: findKey(s.task),
        status: "running",
      });
      expect({ version: s.t().version, steps: s.steps().length, part: s.part().state, state: s.t().state }).toEqual(before);
      expect(commandFindOf(s.db, s.task, taskCommands(s.db, s.task)).state).toBe("running");
      // AC-FC3: no busy guard. The step rows of the task have no waiting or running row.
      expect(s.db.query("SELECT 1 FROM task_step WHERE task = $t AND state IN ('waiting', 'running')").get({ t: s.task })).toBeNull();
      const again = await h.find();
      expect([again.status, again.body.error, s.t().version]).toEqual([409, FIND_RUNNING, before.version]);
      // The cancel route stops it: the row is cancelled, and the state is idle.
      expect((await h.send("POST", `/api/tasks/${s.task}/runs/${run}/cancel`, {})).status).toBe(202);
      await h.ended(run);
      expect(h.rows().map((x) => [x.state, x.run])).toEqual([["cancelled", run]]);
      expect(h.view()).toEqual({ run: null, ask: null, last: { state: "cancelled", text: FIND_STOPPED } });
      expect(s.t().version).toBe(before.version);
    },
    SLOW,
  );

  test(
    "FOUND goes to open with the checked changes and the refusal notes; open refuses FIND; NONE goes to idle with its note",
    async () => {
      const h = await harness();
      const { s } = h;
      const bad: FoundCommand = { ...UNIT, name: "lint", argv: ["no-such-program-fc1"] };
      const { run, step } = await h.search(result([UNIT, bad]));
      expect(h.rows().map((x) => [x.state, x.run])).toEqual([["ok", run]]);
      // jobs.ts sends a change notice of the task after the end transaction that wrote the row.
      await h.until(() => h.notices.at(-1) === 1, "change notice after the row");
      const d = h.detail(step);
      expect(d.summary).toBe("The CI runs two test commands.");
      expect(d.proposals.map((p) => [p.name, p.kind, p.timeoutSec, p.decision])).toEqual([
        ["unittests", "test", CHECK_TIMEOUT_SEC, "open"],
      ]);
      expect(d.notes).toEqual([
        'Claude proposed a new test command "lint". The app refused it: The command no-such-program-fc1 is not found.',
      ]);
      const v = h.view();
      expect([v.run, v.ask?.step, v.ask?.proposals.map((p) => p.stale), v.last?.state]).toEqual([null, step, [false], "ok"]);
      expect((await h.find()).body.error).toBe(FIND_OPEN);
      // Discard of each change gives idle, and the list stays.
      const list = taskCommands(s.db, s.task);
      const a = await h.decide(step, ["discard"]);
      expect([a.status, a.body.commandFind.ask, taskCommands(s.db, s.task)]).toEqual([200, null, list]);
      const none = await h.search(result([]));
      expect(h.detail(none.step).notes).toEqual([FIND_NONE]);
      expect(h.view().last).toEqual({ state: "ok", text: FIND_NONE });
    },
    SLOW,
  );

  test(
    "FAILED writes a failed row with the text; FOUND after the task left implementing and ready drops each change",
    async () => {
      const h = await harness();
      const { s } = h;
      const failed = await h.search({ summary: 5, changes: "x", coverage: NO_COVERAGE });
      expect(h.rows().find((x) => x.id === failed.step)?.state).toBe("failed");
      expect(h.view().last?.state).toBe("failed");
      expect(h.view().last?.text.length).toBeGreaterThan(0);
      // The run waits for a file, and the task ends meanwhile.
      s.scenario({ findCommands: result([UNIT]), waitFile: "go.txt" });
      const a = await h.find();
      const run = a.body.commandFind.run as number;
      s.db.query("UPDATE task SET state = 'done', version = version + 1 WHERE id = $id").run({ id: s.task });
      writeFileSync(join(s.root, "go.txt"), "");
      await h.ended(run);
      const d = h.detail(h.rows().at(-1)?.id as number);
      expect([h.rows().at(-1)?.state, d.proposals.map((p) => p.decision), d.notes.at(-1)]).toEqual([
        "ok",
        ["discarded"],
        PROPOSALS_DROPPED,
      ]);
      expect(h.view().ask).toBeNull();
    },
    SLOW,
  );

  test(
    "each FIND guard refuses with its text and writes nothing; a full pool refuses with the running run",
    async () => {
      const h = await harness({ runLimits: { runsAtOnce: 1 } });
      const { s } = h;
      const at = () => ({ version: s.t().version, steps: s.steps().length, runs: s.runCalls().length });
      const before = at();
      const stale = await h.send("POST", `/api/tasks/${s.task}/find-commands`, { version: before.version + 1 });
      expect([stale.status, stale.body.error, stale.body.task?.id]).toEqual([409, TASK_CHANGED, s.task]);
      const cases: [string, string, string][] = [
        ["stopped", "UPDATE task SET state = 'stopped', stopped_from = 'implementing' WHERE id = $id", TASK_STATE_TEXT.stopped],
        ["spec_draft", "UPDATE task SET state = 'spec_draft' WHERE id = $id", TASK_STATE_TEXT.spec_draft],
        ["no list", "UPDATE task SET commands_json = NULL WHERE id = $id", FIND_NO_LIST],
        [
          "command reason",
          `UPDATE task SET blocked_json = '{"kind":"command","step":1,"text":"Needs you: Claude proposes a command change."}' WHERE id = $id`,
          FIND_COMMAND_WAITS,
        ],
      ];
      for (const [name, sql, text] of cases) {
        const keep = s.db.query("SELECT state, stopped_from, commands_json, blocked_json FROM task WHERE id = $id").get({ id: s.task });
        s.db.query(sql).run({ id: s.task });
        const a = await h.find();
        expect({ name, status: a.status, error: a.body.error }).toEqual({ name, status: 409, error: text });
        s.db
          .query(
            "UPDATE task SET state = $state, stopped_from = $stopped_from, commands_json = $commands_json, blocked_json = $blocked_json WHERE id = $id",
          )
          .run({ id: s.task, ...(keep as Record<string, string | null>) } as never);
      }
      expect(at()).toEqual(before);
      // The pool holds one run: a search of task B refuses while the search of task A runs.
      s.scenario({ hang: true });
      const a = await h.find();
      expect(a.status).toBe(202);
      const b = s.addTask("K-2", "Another task");
      s.db.query("UPDATE task SET commands_json = '[]' WHERE id = $id").run({ id: b });
      const full = await h.find(b);
      // jobs.ts busyConflict names the task of a task run that holds the pool.
      expect([full.status, full.body.error]).toEqual([409, "Claude is building K-1. Start your run when its step ends."]);
      expect((full.body as unknown as { running: unknown }).running).toBeDefined();
      expect(s.db.query("SELECT COUNT(*) AS n FROM review_run WHERE task = $b").get({ b })).toEqual({ n: 0 });
      await h.send("POST", `/api/tasks/${s.task}/runs/${a.body.commandFind.run}/cancel`, {});
      await h.ended(a.body.commandFind.run as number);
    },
    SLOW,
  );
});

describe("T6: earlier.md", () => {
  test(
    "the search gets the task list and the commands of earlier check rows that the list lacks, newest first, setup marked",
    async () => {
      const h = await harness();
      const { s } = h;
      const row = (item: string, commands: unknown[]) => {
        const id = insertStep(s.db, { task: s.task, part: h.part, kind: "check", item, state: "ok" });
        s.db.query("UPDATE task_step SET detail_json = $d WHERE id = $id").run({ id, d: JSON.stringify({ commands }) });
      };
      const cmd = (id: string | null, name: string, argv: string[], timeoutSec: number | null = 60) => ({
        id,
        name,
        argv,
        exit: 0,
        ms: 1,
        tail: "",
        timeoutSec,
      });
      const listed = taskCommands(s.db, s.task)[0] as TaskCommand;
      row("setup", [cmd("v", "venv", ["python", "-m", "venv", ".venv"], 900)]);
      row("checks", [cmd(listed.id, listed.name, listed.argv), cmd("u", "unittests", ["python", "-m", "pytest", "unit"], null)]);
      row("checks", [cmd(null, "unittests old", ["python", "-m", "pytest", "unit"])]);
      const file = earlierFile(s.db, s.task, taskCommands(s.db, s.task));
      expect(file.text).toBe(
        [
          "# Earlier commands",
          "",
          '- (no ID) unittests old: `["python","-m","pytest","unit"]`, a check (build, test, or lint), time limit 60 s',
          '- v venv: `["python","-m","venv",".venv"]`, setup, time limit 900 s',
          "",
        ].join("\n"),
      );
      const { run } = await h.search(result([]));
      const call = s.runCalls().find((c: Call) => c.stdin.includes(`task ${s.t().key}`) && c.context["earlier.md"] !== undefined);
      expect(call?.context["earlier.md"]).toBe(UNTRUSTED + file.text);
      expect(call?.context["commands.md"]).toContain(`- ${listed.id} (test) test:`);
      // A read-only search with no Agent tool and no subagent.
      expect(call?.argv.join(" ")).not.toContain("rl-explorer");
      expect(call?.argv).toContain("--tools");
      const tools = (call?.argv[(call?.argv.indexOf("--tools") ?? 0) + 1] ?? "").split(",");
      for (const w of ["Agent", "Write", "Edit"]) expect({ w, on: tools.includes(w) }).toEqual({ w, on: false });
      expect(h.status(run)).toBe("completed");
    },
    SLOW,
  );
});

describe("T7 and T8: Approve, the defaults, removals, and the stale check", () => {
  test(
    "AC-FC1, AC-FC2: Approve adds unittests (kind test) to the task only; with the box the defaults gain it by R8",
    async () => {
      const h = await harness();
      const { s } = h;
      const before = h.defaults();
      const first = await h.search(result([UNIT]));
      const a = await h.decide(first.step, ["approve"]);
      expect(a.status).toBe(200);
      expect(taskCommands(s.db, s.task).map((c) => [c.name, c.kind])).toEqual([
        ["test", "test"],
        ["unittests", "test"],
      ]);
      expect([h.defaults(), s.blocked(), a.body.commandFind.ask]).toEqual([before, null, null]);
      expect(h.detail(first.step).proposals.map((p) => p.decision)).toEqual(["approved"]);
      // A second Approve of the decided row refuses.
      expect((await h.decide(first.step, ["approve"])).body.error).toBe(NO_FOUND);
      const lint: FoundCommand = { ...UNIT, kind: "lint", name: "lint", argv: [BIN, "lint"] };
      const second = await h.search(result([lint]));
      const b = await h.decide(second.step, ["approve"], true);
      expect([b.status, b.body.defaultsNote]).toEqual([200, undefined]);
      expect(h.defaults().map((c) => c.name)).toEqual(["test", "lint"]);
    },
    SLOW,
  );

  test(
    "AC-FC5: a removal changes nothing before Approve, leaves the task only, and leaves the defaults only with the box",
    async () => {
      const h = await harness();
      const { s } = h;
      const lint: TaskCommand = { id: "l", name: "lint", kind: "lint", argv: [BIN, "lint"], timeoutSec: 60 };
      const list = [...taskCommands(s.db, s.task), lint];
      s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify(list) });
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(list) });
      const remove: FoundCommand = { ...UNIT, op: "remove", id: "l", kind: "lint", why: "ci.yml lost the lint job." };
      const first = await h.search(result([remove]));
      expect(h.detail(first.step).proposals.map((p) => [p.id, p.remove, p.argv])).toEqual([["l", true, lint.argv]]);
      expect(taskCommands(s.db, s.task)).toEqual(list);
      expect((await h.decide(first.step, ["approve"])).status).toBe(200);
      expect([taskCommands(s.db, s.task).map((c) => c.id), h.defaults().map((c) => c.id)]).toEqual([["t"], ["t", "l"]]);
      // Again with the box: the default with the same argv and name goes too.
      s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify(list) });
      const second = await h.search(result([remove]));
      expect((await h.decide(second.step, ["approve"], true)).status).toBe(200);
      expect([taskCommands(s.db, s.task).map((c) => c.id), h.defaults().map((c) => c.id)]).toEqual([["t"], ["t"]]);
      // A default with another name stays, with a note.
      s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify(list) });
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([list[0], { ...lint, name: "Lint all" }]) });
      const third = await h.search(result([remove]));
      const c = await h.decide(third.step, ["approve"], true);
      expect([c.status, c.body.defaultsNote, h.defaults().length]).toEqual([
        200,
        "No command for new tasks matches “lint”. The removal stays in this task only.",
        2,
      ]);
    },
    SLOW,
  );

  test(
    "a removal of the last test command is refused at the check; Approve of a removal without its replacement is refused at the decision",
    async () => {
      const h = await harness();
      const { s } = h;
      const remove: FoundCommand = { ...UNIT, op: "remove", id: "t", why: "tox.ini replaces it." };
      const alone = await h.search(result([remove]));
      expect(h.detail(alone.step).notes.at(-1)).toBe(`Claude proposed the removal of command t. The app refused it: ${NEEDS_TEST}`);
      const both = await h.search(result([UNIT, remove]));
      const list = taskCommands(s.db, s.task);
      const a = await h.decide(both.step, ["discard", "approve"]);
      expect([a.status, a.body.error, taskCommands(s.db, s.task)]).toEqual([409, NEEDS_TEST, list]);
      expect(h.detail(both.step).proposals.map((p) => p.decision)).toEqual(["open", "open"]);
      const b = await h.decide(both.step, ["approve", "approve"]);
      expect([b.status, taskCommands(s.db, s.task).map((c) => c.name)]).toEqual([200, ["unittests"]]);
    },
    SLOW,
  );

  test(
    "T8: a stale Approve gives 409 and writes nothing; a working driver, a wrong state, and a wrong version refuse too",
    async () => {
      const h = await harness();
      const { s } = h;
      const change: FoundCommand = { ...UNIT, op: "change", id: "t", name: "test", argv: [BIN, "test", "all"] };
      const { step } = await h.search(result([change]));
      const edited = taskCommands(s.db, s.task).map((c) => ({ ...c, timeoutSec: 61 }));
      s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify(edited) });
      expect(h.view().ask?.proposals.map((p) => p.stale)).toEqual([true]);
      const version = s.t().version;
      const a = await h.decide(step, ["approve"]);
      expect([a.status, a.body.error, s.t().version, taskCommands(s.db, s.task)]).toEqual([409, STALE_PROPOSAL, version, edited]);
      const deps = { review: s.jobs, settings: s.settings, live: s.live, working: () => true };
      const input = { version, decisions: [{ n: 0, choice: "discard" as const }] };
      expect(decideFound(s.db, deps, s.task, step, input)).toMatchObject({ status: 409, error: WORKING });
      expect(decideFound(s.db, deps, s.task, step, { ...input, version: version + 1 })).toMatchObject({ status: 409, error: TASK_CHANGED });
      s.db.query("UPDATE task SET state = 'spec_draft' WHERE id = $id").run({ id: s.task });
      expect(decideFound(s.db, { ...deps, working: () => false }, s.task, step, input)).toMatchObject({
        status: 409,
        error: TASK_STATE_TEXT.spec_draft,
      });
      expect(h.detail(step).proposals.map((p) => p.decision)).toEqual(["open"]);
      expect(decideFound(s.db, deps, s.task, step, { version, decisions: [] } as never)).toMatchObject({ status: 400 });
    },
    SLOW,
  );
});

describe("T9 and T10: the busy guard, the cancel route, and the drops", () => {
  test(
    "AC-FC3: a running search leaves a message to a built part allowed; a step that waits refuses it",
    async () => {
      const h = await harness();
      const { s } = h;
      s.db.query("UPDATE task_part SET state = 'self_reviewed' WHERE id = $id").run({ id: h.part });
      const allowed = () => {
        expect(instructTarget(s.db, s.t())).toMatchObject({ part: { id: h.part } });
        expect(taskDto(s.db, s.t()).canInstruct).toBe(true);
      };
      allowed();
      s.scenario({ hang: true });
      const a = await h.find();
      expect(a.status).toBe(202);
      allowed();
      // Control: a task step that waits is task work, so the same fixture refuses.
      const step = insertStep(s.db, { task: s.task, part: h.part, kind: "instruct", state: "waiting" });
      expect(instructTarget(s.db, s.t())).toEqual({ error: WORKING });
      s.db.query("DELETE FROM task_step WHERE id = $id").run({ id: step });
      await h.send("POST", `/api/tasks/${s.task}/runs/${a.body.commandFind.run}/cancel`, {});
      await h.ended(a.body.commandFind.run as number);
    },
    SLOW,
  );

  test(
    "the cancel route stops only the search of the task: another spec run and a run of another task answer 404",
    async () => {
      const h = await harness();
      const { s } = h;
      const fake = (key: string) =>
        (
          s.db
            .query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
              VALUES ($t, 'spec', 'general', '', $key, '', '', 'running', 1) RETURNING id`)
            .get({ t: s.task, key }) as { id: number }
        ).id;
      const check = fake(`task:${s.task}:check`);
      const other = fake(`task:${s.task + 1}:commands`);
      for (const run of [check, other]) expect((await h.send("POST", `/api/tasks/${s.task}/runs/${run}/cancel`, {})).status).toEqual(404);
      s.db.query("DELETE FROM review_run WHERE id IN ($a, $b)").run({ a: check, b: other });
    },
    SLOW,
  );

  test(
    "open changes drop on a task Stop, and a part Skip leaves them open",
    async () => {
      const h = await harness();
      const { s } = h;
      const { step } = await h.search(result([UNIT]));
      // A Skip of a part passes its part (tasks.ts stopSends), and a search row has none.
      dropProposals(s.db, s.task, h.part);
      expect(h.detail(step).proposals.map((p) => p.decision)).toEqual(["open"]);
      expect((await h.send("POST", `/api/tasks/${s.task}/stop`, { version: s.t().version })).status).toBe(200);
      const d = h.detail(step);
      expect([d.proposals.map((p) => p.decision), d.notes.at(-1), h.view().ask]).toEqual([["discarded"], PROPOSALS_DROPPED, null]);
    },
    SLOW,
  );
});

describe("restart (find-commands.md section 2.2)", () => {
  test("a running search does not mark its task as working; the run fails, no row is written, and the state reads idle", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-find-recover-"));
    const db = openDb(join(dir, "t.sqlite"));
    try {
      // A wait for a run slot is a soft reason. A restart reason of a building part replaces it (tasks.ts holdBlocked).
      const slot = JSON.stringify({ kind: "slot", step: null, text: "The task waits for a free run slot." });
      const task = (key: string, run: (id: number) => string) => {
        const id = (
          db
            .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, blocked_json, commands_json, created_at,
                updated_at) VALUES ('P', 'r', $key, 'T', 'implementing', 'small', 'main', 'specs/K/', $slot, '[]', 1, 1) RETURNING id`)
            .get({ key, slot }) as { id: number }
        ).id;
        db.query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($id, 1, 'single', 'T', 'b', 'main', 'implementing', 1, 1)`).run({ id });
        db.query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
          VALUES ($id, 'spec', 'general', '', $key, '', '', 'running', 1)`).run({ id, key: run(id) });
        return id;
      };
      const found = task("R-1", findKey);
      // Control: a running plan check is task work, so the task gets the restart reason.
      const checked = task("R-2", (id) => `task:${id}:check`);
      expect(commandFindOf(db, found, []).state).toBe("running");
      recoverTasks(db, 2);
      db.query(RUN_SQL.recover).run({ text: "The app stopped during the run.", now: 2 });
      const cause = (id: number) => (JSON.parse(taskRow(db, id)?.blocked_json ?? "{}") as { cause?: string }).cause;
      expect([cause(found), cause(checked)]).toEqual([undefined, "restart"]);
      expect([taskRow(db, found)?.blocked_json, taskRow(db, found)?.version]).toEqual([slot, 0]);
      expect(commandFindOf(db, found, [])).toEqual({ state: "idle", dto: { run: null, ask: null, last: null } });
      expect(db.query("SELECT COUNT(*) AS n FROM task_step WHERE task = $id").get({ id: found })).toEqual({ n: 0 });
    } finally {
      db.close();
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
