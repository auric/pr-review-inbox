// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/task-commands.md (WP-TC1, T1 to T6): each task with an approved plan has its own command list. The plan approval
// of another task, a Settings save, and a repair Approve of another task change no command of it. bun scripts stand in for the approved
// commands, and only the fake CLI can run.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { openDb } from "../../src/server/storage/db";
import { buildShell } from "../../src/server/tasks/capabilities";
import { CHECK_KINDS, runChecks } from "../../src/server/tasks/checks";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import { COMMAND_TEXT } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import {
  createTaskService,
  mergeDefaults,
  repoSettings,
  saveRepoSettings,
  taskCommands,
  taskDto,
  taskRow,
  WORKING,
} from "../../src/server/tasks/tasks";
import { openWorktree, setupHash } from "../../src/server/tasks/worktree";
import type { ApiError, TaskDto } from "../../src/shared/dto";
import { type CommandProposal, TASK_STATE_TEXT, type TaskCommand } from "../../src/shared/task";
import { cleanupAll, SLOW, SPEC, setup } from "./loop-fixture";

for (const m of ["checks", "tasks", "loop", "capabilities"])
  console.log(`task-commands.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const cmd = (id: string, name: string, kind: TaskCommand["kind"] = "test", text = name): TaskCommand => ({
  id,
  name,
  kind,
  argv: [process.execPath, "-e", `console.log(${JSON.stringify(text)})`],
  timeoutSec: 60,
});
const UNIT = cmd("u", "unittests");
const CI = cmd("ci", "CI python tests");
const SETUP = cmd("s", "install", "setup");
const LINT = cmd("cmd1", "lint", "lint");
// Checks with plain arguments, so that Claude may run them (shell.ts checkRules).
const PUNIT = { ...UNIT, argv: ["bun", "test", "unit"] };
const PCI = { ...CI, argv: ["bun", "test", "ci"] };
const SESSION = "s".repeat(64);
const ORIGIN = "http://127.0.0.1:7317";
const HEADERS = { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };

// The default commands of the repository, and tasks whose plan waits for its approval.
async function harness(defaults: TaskCommand[] = [UNIT, CI]) {
  const s = await setup();
  const setDefaults = (list: TaskCommand[]) =>
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(list) });
  setDefaults(defaults);
  const tasks = createTaskService({ review: s.jobs, settings: s.settings, live: s.live });
  const draft = (key: string) => {
    const plan = toPlan(SPEC, s.base, [false], []);
    const docs = { ...renderDocs(key, "Add the feature", "small", plan), version: 1, parsed: plan, approved: false };
    const now = Date.now();
    return (
      s.db
        .query(
          `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json,
            estimate_json, settings_json, created_at, updated_at)
          VALUES ('PROJ', 'repo', $key, 'Add the feature', 'spec_draft', 'small', 'claude', 'main', $base, $dir, $docs, $estimate, '{}',
            $now, $now)
          RETURNING id`,
        )
        .get({ key, base: s.base, dir: `specs/${key}/`, docs: JSON.stringify(docs), estimate: JSON.stringify(plan.estimate), now }) as {
        id: number;
      }
    ).id;
  };
  const row = (id: number) => taskRow(s.db, id) as NonNullable<ReturnType<typeof taskRow>>;
  const approve = (id: number, commands: (string | TaskCommand)[]) =>
    tasks.plan(s.db, id, { version: row(id).version, size: "small", commands });
  const defaultsNow = () => repoSettings(s.db, "PROJ", "repo").commands;
  // The names of the commands that a check run of the task runs, in run order.
  const checks = async (task: number) => {
    const wt = await openWorktree({
      dataDir: s.dataDir,
      db: s.db,
      project: "PROJ",
      repo: "repo",
      task,
      ord: 1,
      branch: `feature/T${task}-x`,
      base: s.base,
    });
    const r = await runChecks({ db: s.db, dataDir: s.dataDir, project: "PROJ", repo: "repo", wt, kinds: CHECK_KINDS, task });
    if (r.status !== "ran") throw new Error(r.reason);
    return r.commands.map((c) => c.name);
  };
  return { ...s, tasks, setDefaults, draft, row, approve, defaultsNow, checks };
}

test(
  "T1, AC-TC1: the plan approval of B with unittests unticked changes no command of A; the next check run of A runs both",
  async () => {
    const h = await harness();
    const a = h.draft("K-2");
    const b = h.draft("K-3");
    expect((await h.approve(a, ["u", "ci"])).status).toBe(200);
    expect((await h.approve(b, ["ci"])).status).toBe(200);
    expect(await h.checks(a)).toEqual(["unittests", "CI python tests"]);
    expect(await h.checks(b)).toEqual(["CI python tests"]);
  },
  SLOW,
);

test(
  "T2, AC-TC2, R1, R2: the defaults keep an unticked command, gain a new one, and keep an edited row; a name clash or the cap stays in the task",
  async () => {
    const h = await harness([UNIT, CI, LINT]);
    const b = h.draft("K-3");
    const edited = { ...CI, argv: [process.execPath, "-e", "console.log('edited')"], timeoutSec: 90 };
    const fresh = { ...cmd("new-1", "coverage"), timeoutSec: 120 };
    const clash = cmd("new-2", "unittests", "test", "other unittests");
    expect((await h.approve(b, [edited, fresh, clash])).status).toBe(200);
    // R2: cmd1 is a default, so the new commands take cmd2 and cmd3.
    expect(taskCommands(h.db, b)).toEqual([edited, { ...fresh, id: "cmd2" }, { ...clash, id: "cmd3" }]);
    expect(h.defaultsNow()).toEqual([UNIT, CI, { ...fresh, id: "cmd2" }, LINT]);
    expect(new Set(h.defaultsNow().map((c) => c.id)).size).toBe(4);
    expect((taskDto(h.db, h.row(b)) as TaskDto).commands).toEqual(taskCommands(h.db, b));
    // The cap: a full default list gains nothing, and the task keeps the new command.
    const full = Array.from({ length: 20 }, (_, i) => cmd(`d${i}`, `check ${i}`, "lint"));
    h.setDefaults(full);
    const c = h.draft("K-4");
    expect((await h.approve(c, ["d0", cmd("new-1", "coverage")])).status).toBe(200);
    expect(h.defaultsNow()).toEqual(full);
    expect(taskCommands(h.db, c).map((x) => [x.id, x.name])).toEqual([
      ["cmd1", "coverage"],
      ["d0", "check 0"],
    ]);
  },
  SLOW,
);

test(
  "T3, AC-TC3: a Settings save changes the defaults only; an approved task keeps its list, so its setup mark and gate hash stay",
  async () => {
    const h = await harness([SETUP, UNIT, CI]);
    const a = h.draft("K-2");
    expect((await h.approve(a, ["s", "u", "ci"])).status).toBe(200);
    const before = taskCommands(h.db, a);
    const hashes = () => [
      setupHash(taskCommands(h.db, a).filter((c) => c.kind === "setup")),
      setupHash(taskCommands(h.db, a).filter((c) => CHECK_KINDS.includes(c.kind))),
    ];
    const old = hashes();
    const saved = [{ ...SETUP, argv: [process.execPath, "-e", "0"] }, CI];
    const error = saveRepoSettings(h.db, "PROJ", "repo", {
      ...repoSettings(h.db, "PROJ", "repo"),
      commands: saved,
    });
    expect(error).toBeNull();
    expect(h.defaultsNow()).toEqual(saved);
    expect(taskCommands(h.db, a)).toEqual(before);
    expect(hashes()).toEqual(old);
    expect(await h.checks(a)).toEqual(["unittests", "CI python tests"]);
    // A task with no approved plan reads the defaults.
    const d = h.draft("K-5");
    expect(taskCommands(h.db, d)).toEqual(saved);
  },
  SLOW,
);

test(
  "T4, AC-TC4, R4: a repair Approve in B writes only the list of B; its stale check reads the list of B",
  async () => {
    const h = await harness([UNIT, CI, LINT]);
    const a = h.draft("K-2");
    const b = h.draft("K-3");
    expect((await h.approve(a, ["u", "ci"])).status).toBe(200);
    expect((await h.approve(b, ["ci"])).status).toBe(200);
    const defaults = h.defaultsNow();
    const listA = taskCommands(h.db, a);
    // A repair row of B with two open changes and the reason command. The row names no part, and B is ready, so Approve starts no build.
    const step = insertStep(h.db, { task: b, part: null, kind: "fix", item: "repair", state: "ok" });
    const green = [process.execPath, "-e", "console.log('green')"];
    const open: CommandProposal["decision"] = "open";
    const proposals: CommandProposal[] = [
      { ...CI, argv: green, timeoutSec: 90, why: "w", old: { argv: CI.argv, timeoutSec: CI.timeoutSec }, decision: open },
      {
        id: null,
        kind: "setup",
        name: "generate",
        argv: [process.execPath, "-e", "0"],
        timeoutSec: 60,
        why: "w",
        old: null,
        decision: open,
      },
    ];
    patchStep(h.db, step, {
      repair: { from: "red/checks", step, before: { kind: "error", cause: "app", step: null, text: "Needs you: red." } },
      proposals,
    });
    h.db
      .query("UPDATE task SET state = 'ready', blocked_json = $b WHERE id = $id")
      .run({ id: b, b: JSON.stringify({ kind: "command", step, text: COMMAND_TEXT }) });
    // A Settings change of the default "CI python tests" does not make the change of B stale.
    h.setDefaults(defaults.map((c) => (c.id === "ci" ? { ...c, timeoutSec: 30 } : c)));
    expect((taskDto(h.db, h.row(b)) as TaskDto).commandAsk?.proposals.map((p) => p.stale)).toEqual([false, false]);
    const r = h.loop.commands(h.db, b, step, {
      version: h.row(b).version,
      decisions: [
        { n: 0, choice: "approve" },
        { n: 1, choice: "approve" },
      ],
    });
    expect(r.status).toBe(202);
    await h.loop.idle(b);
    // R2: cmd1 is a default, so the new setup command takes cmd2.
    expect(taskCommands(h.db, b)).toEqual([
      { id: "cmd2", name: "generate", kind: "setup", argv: [process.execPath, "-e", "0"], timeoutSec: 60 },
      { ...CI, argv: green, timeoutSec: 90 },
    ]);
    expect(taskCommands(h.db, a)).toEqual(listA);
    expect(h.defaultsNow()).toEqual(defaults.map((c) => (c.id === "ci" ? { ...c, timeoutSec: 30 } : c)));
    expect(h.row(b).blocked_json).toBeNull();
  },
  SLOW,
);

test("T5, AC-TC5: the migration copies the defaults to each task with an approved plan; the hashes of setup and the gate stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "rl-tc5-"));
  try {
    const path = join(dir, "old.sqlite");
    const migrations = join(import.meta.dir, "../../src/server/storage/migrations");
    const files = readdirSync(migrations)
      .filter((f) => f.endsWith(".sql") && f < "070_task_commands.sql")
      .sort();
    const old = new Database(path, { create: true, strict: true });
    old.transaction(() => {
      for (const f of files) old.exec(readFileSync(join(migrations, f), "utf8"));
    })();
    old.exec(`PRAGMA user_version = ${files.length}`);
    // The stored order is not the run order, so the reader must sort the copy as it sorts the defaults.
    const stored = JSON.stringify([UNIT, SETUP, CI]);
    old
      .query("INSERT INTO repo_task_settings (project, repo, commands_json, updated_at) VALUES ('PROJ', 'repo', $c, 1)")
      .run({ c: stored });
    const rows: [string, string | null, string][] = [
      ["implementing", null, "PROJ"],
      ["ready", null, "PROJ"],
      ["done", null, "PROJ"],
      ["stopped", "implementing", "PROJ"],
      ["stopped", "spec_draft", "PROJ"],
      ["interview", null, "PROJ"],
      ["spec_draft", null, "PROJ"],
      // No settings row: the copy is NULL, so the task reads the empty defaults.
      ["implementing", null, "OTHER"],
    ];
    for (const [i, [state, from, project]] of rows.entries())
      old
        .query(
          `INSERT INTO task (id, project, repo, key, title, state, stopped_from, target_branch, spec_dir, created_at, updated_at)
          VALUES ($id, $project, 'repo', $key, 'T', $state, $from, 'main', 'specs/', 1, 1)`,
        )
        .run({ id: i + 1, project, key: `K-${i + 1}`, state, from });
    old.close();

    const db = openDb(path);
    try {
      expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
        readdirSync(migrations).filter((f) => f.endsWith(".sql")).length,
      );
      expect(db.query("SELECT commands_json FROM task ORDER BY id").all()).toEqual(
        [stored, stored, stored, stored, null, null, null, null].map((c) => ({ commands_json: c })),
      );
      const defaults = repoSettings(db, "PROJ", "repo").commands;
      for (const id of [1, 2, 4]) {
        expect(taskCommands(db, id)).toEqual(defaults);
        expect(setupHash(taskCommands(db, id).filter((c) => c.kind === "setup"))).toBe(
          setupHash(defaults.filter((c) => c.kind === "setup")),
        );
        expect(setupHash(taskCommands(db, id).filter((c) => CHECK_KINDS.includes(c.kind)))).toBe(
          setupHash(defaults.filter((c) => CHECK_KINDS.includes(c.kind))),
        );
      }
      expect(taskCommands(db, 8)).toEqual([]);
      // A stored value that does not parse throws, and never falls back to the defaults.
      db.query('UPDATE task SET commands_json = \'[{"id":"x"}]\' WHERE id = 1').run();
      expect(() => taskCommands(db, 1)).toThrow();
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "T6, AC-TC6: PUT /api/tasks/:id/commands follows the table of section 3.3; the Claude-run check patterns come from the task list",
  async () => {
    const h = await harness([SETUP, PUNIT, PCI]);
    const a = h.draft("K-2");
    const b = h.draft("K-3");
    const app = createApp({ port: 7317, token: SESSION, live: h.live, settings: h.settings, review: h.jobs });
    const put = async (id: number, body: unknown) => {
      const r = await app.request(`${ORIGIN}/api/tasks/${id}/commands`, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as TaskDto & ApiError };
    };
    // none: no approved plan.
    expect(await put(a, { version: h.row(a).version, commands: [PUNIT] })).toMatchObject({
      status: 409,
      body: { error: TASK_STATE_TEXT.spec_draft },
    });
    expect(h.row(a).commands_json).toBeNull();
    expect((await h.approve(a, ["u", "ci"])).status).toBe(200);
    expect((await h.approve(b, ["ci"])).status).toBe(200);
    // The Claude-run check patterns, their count, and canSetup come from the list of the task.
    h.db.query("UPDATE repo_task_settings SET run_checks = 1").run();
    const checksOf = (id: number) => buildShell(h.db, h.row(id), [])?.checks ?? [];
    expect(checksOf(a)).toHaveLength(2);
    expect(checksOf(b)).toHaveLength(1);
    expect(checksOf(a)).toContain((checksOf(b) as string[])[0] as string);
    const dtoA = taskDto(h.db, h.row(a)) as TaskDto;
    expect([dtoA.shell.checks, dtoA.canSetup, dtoA.commands]).toEqual([2, false, [PUNIT, PCI]]);
    // own, implementing, no driver, a valid list: the list changes and the version moves.
    const v = h.row(a).version;
    const ok = await put(a, { version: v, commands: [SETUP, PUNIT] });
    expect([ok.status, ok.body.version, ok.body.commands, ok.body.canSetup]).toEqual([200, v + 1, [SETUP, PUNIT], true]);
    expect(taskCommands(h.db, b)).toEqual([PCI]);
    expect(h.defaultsNow()).toEqual([SETUP, PUNIT, PCI]);
    // Bad lists: an old version, two IDs, two names, a bad argv, and too many commands.
    const now = h.row(a).version;
    expect((await put(a, { version: now - 1, commands: [PUNIT] })).status).toBe(409);
    expect((await put(a, { version: now, commands: [PUNIT, { ...PCI, id: "u" }] })).body.error).toBe("Each command needs its own ID.");
    expect((await put(a, { version: now, commands: [PUNIT, { ...PCI, name: "unittests" }] })).body.error).toBe(
      "Two commands have the name unittests. Give each command its own name.",
    );
    expect((await put(a, { version: now, commands: [{ ...PUNIT, argv: [] }] })).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => cmd(`m${i}`, `m${i}`));
    expect((await put(a, { version: now, commands: many })).status).toBe(400);
    expect(taskCommands(h.db, a)).toEqual([SETUP, PUNIT]);
    // own, a driver runs: 409 and no write.
    h.loop.build(h.db, b);
    expect(h.loop.saveCommands(h.db, b, { version: h.row(b).version, commands: [PUNIT] })).toMatchObject({ status: 409, error: WORKING });
    expect(h.loop.stop(h.db, b, { version: h.row(b).version }).status).toBe(200);
    await h.loop.idle(b);
    expect(taskCommands(h.db, b)).toEqual([PCI]);
    // own, another state: 409 with the state text, and no write.
    expect(h.row(b).state).toBe("stopped");
    expect(await put(b, { version: h.row(b).version, commands: [PUNIT] })).toMatchObject({
      status: 409,
      body: { error: TASK_STATE_TEXT.stopped },
    });
    expect(taskCommands(h.db, b)).toEqual([PCI]);
  },
  SLOW,
);

// The senders test of machine.test.ts, for the command readers: no read of the defaults stays on a run path.
test("T6, R7: checks.ts, loop.ts, and capabilities.ts read no commands of repoSettings", () => {
  const dir = join(import.meta.dir, "../../src/server/tasks");
  for (const f of ["checks.ts", "loop.ts", "capabilities.ts"]) {
    const src = readFileSync(join(dir, f), "utf8");
    // A name bound to a repoSettings result, and the keys of a destructuring.
    const names = [...src.matchAll(/(?:const|let) (\w+) = repoSettings\(/g)].map((m) => m[1] as string);
    const keys = [...src.matchAll(/(?:const|let) \{([^}]*)\} = repoSettings\(/g)].flatMap((m) => (m[1] as string).split(","));
    expect({ f, direct: /repoSettings\([^)]*\)\.commands\b/.test(src) }).toEqual({ f, direct: false });
    expect({ f, named: names.filter((n) => new RegExp(`\\b${n}\\.commands\\b`).test(src)) }).toEqual({ f, named: [] });
    expect({ f, keys: keys.filter((k) => k.trim().split(":")[0]?.trim() === "commands") }).toEqual({ f, keys: [] });
  }
});

// WP-TC2 (task-commands.md section 3.5): "Run the checks again" of a built part, on the loop fixture and the fake CLI.
type S = Awaited<ReturnType<typeof setup>>;
const again = (s: S, part = s.part().id) => s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part });
const gateRows = (s: S) => s.steps().filter((x) => x.kind === "check" && x.item === "checks");
const baseRows = (s: S) => s.steps().filter((x) => x.kind === "check" && x.item === "base").length;
const ran = (x: { detail_json: string } | undefined) =>
  (JSON.parse(x?.detail_json ?? "{}") as { commands?: { name: string }[] }).commands?.map((c) => c.name);

test(
  "T7, AC-TC7, AC-TC9: a green Run the checks again on a built part runs each check command with no Claude step and no commit",
  async () => {
    const s = await setup();
    // The task has its own copy of the defaults, as after its plan approval.
    s.db.query("UPDATE task SET commands_json = (SELECT commands_json FROM repo_task_settings) WHERE id = $id").run({ id: s.task });
    await s.build();
    const states = [s.t().state, s.part().state];
    expect(states[1]).toBe("self_reviewed");
    const calls = s.runCalls().length;
    const log = await s.log();
    const gates = gateRows(s).length;
    const bases = baseRows(s);
    expect(again(s)).toMatchObject({ status: 202 });
    await s.loop.idle(s.task);
    expect(gateRows(s)).toHaveLength(gates + 1);
    expect([gateRows(s).at(-1)?.state, ran(gateRows(s).at(-1))]).toEqual(["ok", ["test"]]);
    // AC-TC9: the user adds unittests to the task and runs the checks again. Both run, the defaults stay, and no baseline runs.
    const own = taskCommands(s.db, s.task);
    const unit: TaskCommand = cmd("u", "unittests");
    expect(s.loop.saveCommands(s.db, s.task, { version: s.t().version, commands: [...own, unit] }).status).toBe(200);
    expect(again(s)).toMatchObject({ status: 202 });
    await s.loop.idle(s.task);
    expect([gateRows(s).at(-1)?.state, ran(gateRows(s).at(-1))]).toEqual(["ok", ["test", "unittests"]]);
    expect(repoSettings(s.db, "PROJ", "repo").commands).toEqual(own);
    expect(baseRows(s)).toBe(bases);
    expect(s.runCalls()).toHaveLength(calls);
    expect(await s.log()).toEqual(log);
    expect([s.t().state, s.part().state, s.blocked()]).toEqual([...states, null]);
  },
  SLOW,
);

test(
  "T7: Run the checks again in implementing, with another part on hold, starts no Claude run and builds no other part",
  async () => {
    const s = await setup();
    await s.build();
    const two = (
      s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($t, 2, 'single', 'Two', 'feature/K-1-two', 'main', 'implementing', 1, 1) RETURNING id`,
        )
        .get({ t: s.task }) as { id: number }
    ).id;
    const held = { kind: "held", step: null, part: two, text: "Part 2 is on hold. Its work is kept." };
    s.db.query("UPDATE task_part SET blocked_json = $b WHERE id = $id").run({ id: two, b: JSON.stringify(held) });
    s.db.query("UPDATE task SET state = 'implementing', version = version + 1 WHERE id = $id").run({ id: s.task });
    const calls = s.runCalls().length;
    const gates = gateRows(s).length;
    expect(again(s)).toMatchObject({ status: 202 });
    await s.loop.idle(s.task);
    expect([gateRows(s).length, gateRows(s).at(-1)?.state, s.runCalls().length]).toEqual([gates + 1, "ok", calls]);
    expect([s.t().state, s.part().state, s.blocked()]).toEqual(["implementing", "self_reviewed", null]);
  },
  SLOW,
);

test(
  "T8, AC-TC8: a red Run the checks again waits with red/checks and starts no fix run; the refusals follow the table of section 3.3",
  async () => {
    const s = await setup();
    await s.build();
    const calls = s.runCalls().length;
    s.mode("red");
    expect(again(s)).toMatchObject({ status: 202 });
    await s.loop.idle(s.task);
    expect(s.blocked()).toMatchObject({ kind: "red", cause: "checks" });
    expect(s.runCalls()).toHaveLength(calls);
    expect(s.part().state).toBe("self_reviewed");
    // A part with no finished build, a list with no check command, and a waiting reason.
    const planned = (
      s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($t, 2, 'single', 'Two', 'feature/K-1-two', 'main', 'planned', 1, 1) RETURNING id`,
        )
        .get({ t: s.task }) as { id: number }
    ).id;
    expect(again(s, planned)).toMatchObject({ status: 409, error: "This part has no finished build." });
    s.db.query("DELETE FROM task_part WHERE id = $id").run({ id: planned });
    // The other rows of the table: an unknown part, a merged, adopted, or spec part, and a stopped task.
    expect(again(s, 9999)).toEqual({ status: 404, error: "Part not found." });
    const id = s.part().id;
    for (const set of ["state = 'merged'", "adopted = 1", "kind = 'spec'"]) {
      const was = s.db.query("SELECT state, adopted, kind FROM task_part WHERE id = $id").get({ id }) as Record<string, unknown>;
      s.db.query(`UPDATE task_part SET ${set} WHERE id = $id`).run({ id });
      expect([set, again(s)]).toMatchObject([set, { status: 409, error: "This part has no finished build." }]);
      s.db.query("UPDATE task_part SET state = $state, adopted = $adopted, kind = $kind WHERE id = $id").run({ id, ...was } as never);
    }
    const before = s.t().state;
    s.db.query("UPDATE task SET state = 'stopped', stopped_from = $f WHERE id = $id").run({ id: s.task, f: before });
    expect(again(s)).toMatchObject({ status: 409, error: TASK_STATE_TEXT.stopped });
    s.db.query("UPDATE task SET state = $f, stopped_from = NULL WHERE id = $id").run({ id: s.task, f: before });
    s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify([SETUP]) });
    expect(again(s)).toMatchObject({ status: 409, error: "This task has no check command." });
    s.db.query("UPDATE task SET commands_json = NULL WHERE id = $id").run({ id: s.task });
    expect(again(s)).toMatchObject({ status: 409, error: "This part waits for you. Act on the first reason first." });
    // A driver runs: Continue of the reason works on the part.
    s.mode("feature");
    expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({ status: 200 });
    expect(again(s)).toMatchObject({ status: 409, error: WORKING });
    await s.loop.idle(s.task);
  },
  SLOW,
);

test("T9, R8: mergeDefaults updates the default with the old argv and time limit, adds a new command, and removes nothing", () => {
  const slow = { ...UNIT, timeoutSec: 90 };
  // A changed command keeps the ID of its default. A new command takes a free ID. An unchanged and a dropped command change nothing.
  const fresh = cmd("new", "coverage", "lint");
  expect(mergeDefaults([UNIT, CI, LINT], [UNIT, CI], [slow, fresh])).toEqual({
    list: [slow, CI, LINT, fresh],
    notes: [],
  });
  // No default has the old values: a note and no write for that command.
  const moved = { ...UNIT, timeoutSec: 30 };
  expect(mergeDefaults([moved, CI], [UNIT, CI], [slow, CI])).toEqual({
    list: [moved, CI],
    notes: ["No command for new tasks matches “unittests”. The change stays in this task only."],
  });
  // A default that has the new values already: no note. A changed name that another default has: a note.
  expect(mergeDefaults([UNIT, slow], [UNIT], [slow])).toEqual({ list: [UNIT, slow], notes: [] });
  expect(mergeDefaults([UNIT, CI], [UNIT], [{ ...UNIT, name: "CI python tests" }])).toEqual({
    list: [UNIT, CI],
    notes: ["The list for new tasks has another command named “CI python tests”. This change stays in this task only."],
  });
  // A new command whose argv a default has is there already. One whose name a default has, or one over the cap, stays in the task.
  expect(mergeDefaults([UNIT], [], [{ ...UNIT, id: "x", name: "other" }])).toEqual({ list: [UNIT], notes: [] });
  expect(mergeDefaults([UNIT], [], [cmd("x", "unittests", "test", "other")]).notes).toEqual([
    "The list for new tasks has another command named “unittests”. This one stays in this task only.",
  ]);
  const full = Array.from({ length: 20 }, (_, i) => cmd(`d${i}`, `check ${i}`, "lint"));
  expect(mergeDefaults(full, [], [cmd("x", "coverage")])).toEqual({
    list: full,
    notes: ["The list for new tasks is full. “coverage” stays in this task only."],
  });
});

test(
  "T9, AC-TC10: the check box of the PUT and of a repair Approve saves to the defaults; without it the defaults stay",
  async () => {
    const h = await harness([UNIT, CI]);
    const a = h.draft("K-2");
    const b = h.draft("K-3");
    expect((await h.approve(a, ["u", "ci"])).status).toBe(200);
    expect((await h.approve(b, ["ci"])).status).toBe(200);
    const app = createApp({ port: 7317, token: SESSION, live: h.live, settings: h.settings, review: h.jobs });
    const put = async (id: number, body: unknown) => {
      const r = await app.request(`${ORIGIN}/api/tasks/${id}/commands`, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as TaskDto & { defaultsNote?: string } };
    };
    const slowCi = { ...CI, timeoutSec: 90 };
    // Default off: only the task changes.
    expect((await put(a, { version: h.row(a).version, commands: [UNIT, slowCi] })).body.defaultsNote).toBeUndefined();
    expect(h.defaultsNow()).toEqual([UNIT, CI]);
    // On: a new command joins. The old CI of A (90 s) matches no default (60 s), so CI gets a note and its default stays. B stays.
    const lint = cmd("cmd1", "lint", "lint");
    const slower = { ...CI, timeoutSec: 120 };
    const on = await put(a, { version: h.row(a).version, commands: [UNIT, slower, lint], defaults: true });
    expect([on.status, on.body.defaultsNote, on.body.commands]).toEqual([
      200,
      "No command for new tasks matches “CI python tests”. The change stays in this task only.",
      [UNIT, slower, lint],
    ]);
    expect(h.defaultsNow()).toEqual([UNIT, CI, lint]);
    expect(taskCommands(h.db, b)).toEqual([CI]);
    const fix = await put(a, { version: h.row(a).version, commands: [UNIT, { ...CI, timeoutSec: 30 }, lint], defaults: true });
    expect([fix.status, fix.body.defaultsNote]).toEqual([
      200,
      "No command for new tasks matches “CI python tests”. The change stays in this task only.",
    ]);
    expect(h.defaultsNow()).toEqual([UNIT, CI, lint]);
    // A task whose old CI equals the default: the change reaches the defaults.
    const both = await put(b, { version: h.row(b).version, commands: [slowCi], defaults: true });
    expect([both.status, both.body.defaultsNote]).toEqual([200, undefined]);
    expect(h.defaultsNow()).toEqual([UNIT, slowCi, lint]);

    // A repair Approve with the check box: the changed command and the new setup command reach the defaults.
    const step = insertStep(h.db, { task: b, part: null, kind: "fix", item: "repair", state: "ok" });
    const green = [process.execPath, "-e", "console.log('green')"];
    const open: CommandProposal["decision"] = "open";
    patchStep(h.db, step, {
      repair: { from: "red/checks", step, before: { kind: "error", cause: "app", step: null, text: "Needs you: red." } },
      proposals: [
        { ...slowCi, argv: green, why: "w", old: { argv: slowCi.argv, timeoutSec: slowCi.timeoutSec }, decision: open },
        {
          id: null,
          kind: "setup",
          name: "generate",
          argv: [process.execPath, "-e", "0"],
          timeoutSec: 60,
          why: "w",
          old: null,
          decision: open,
        },
      ],
    });
    h.db
      .query("UPDATE task SET state = 'ready', blocked_json = $b WHERE id = $id")
      .run({ id: b, b: JSON.stringify({ kind: "command", step, text: COMMAND_TEXT }) });
    const r = h.loop.commands(h.db, b, step, {
      version: h.row(b).version,
      decisions: [
        { n: 0, choice: "approve" },
        { n: 1, choice: "approve" },
      ],
      defaults: true,
    });
    expect(r.status).toBe(202);
    await h.loop.idle(b);
    const generate: TaskCommand = { id: "cmd2", name: "generate", kind: "setup", argv: [process.execPath, "-e", "0"], timeoutSec: 60 };
    expect(taskCommands(h.db, b)).toEqual([generate, { ...slowCi, argv: green }]);
    expect(h.defaultsNow()).toEqual([generate, UNIT, { ...slowCi, argv: green }, lint]);
    expect(taskCommands(h.db, a)).toEqual([UNIT, { ...CI, timeoutSec: 30 }, lint]);
  },
  SLOW,
);
