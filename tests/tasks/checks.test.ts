// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.7 "Checks" and design.md section 10 Q2 (WP-B3, AC-B19 checks part, AC-B22 env part): the app
// runs only the approved argv lists after the warning, only in the task worktree, with no shell, a scrubbed env, a timeout with a
// process-tree kill, Stop, and a capped output tail. The commands are bun scripts in temp folders.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import {
  CHECK_KINDS,
  checkEnv,
  checkStep,
  EXCERPT_MAX,
  EXCERPT_WINDOWS,
  envFault,
  errorLines,
  excerptOf,
  hostProgram,
  runChecks,
  runCommand,
} from "../../src/server/tasks/checks";
import {
  BASE_OTHER,
  BASE_SAME,
  type BaseRun,
  baseRuns,
  checkFailure,
  fileLockHint,
  onBase,
  quoteFound,
  sameFailure,
} from "../../src/server/tasks/loop";
import { saveRepoSettings } from "../../src/server/tasks/tasks";
import { openWorktree, taskDir, type Worktree } from "../../src/server/tasks/worktree";
import { EXCERPT_CUT, FAILURE_TAIL, stepDetail, TASK_CACHE_ENV, type TaskCommand } from "../../src/shared/task";
import { taskCache, taskRemote } from "./fixture";

for (const m of ["checks", "loop"])
  console.log(`checks.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 60_000;
const BUN = process.execPath;
const dirs: string[] = [];
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) return false;
    await Bun.sleep(50);
  }
  return true;
};

// A command that writes its pid and the pid of a child to file, then waits forever.
const treeScript = (file: string) =>
  `const c = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdout: "ignore", stderr: "ignore" });` +
  `require("fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, c.pid])); setInterval(() => {}, 1000);`;

async function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-wpb3-chk-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: "http://127.0.0.1:9", userSlug: "u", notifications: false, taskPlanCheck: false });
  const settings = createSettings({ dir: dataDir, secrets: createSecrets(null), jiraSecrets: createSecrets(null, "jira-token") });
  const db = settings.db() as Database;
  cleanup.push(() => db.close());
  const { base } = await taskCache(dataDir, r.remote);
  const wt = await openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task: 1, ord: 1, branch: "feature/K-1-x", base });
  const save = (commands: TaskCommand[], o: { warned?: boolean; isolate?: boolean; cache?: boolean } = {}) => {
    saveRepoSettings(db, "PROJ", "repo", {
      specDir: "specs/{key}/",
      lineBudget: 400,
      maxOpen: 2,
      approvals: 1,
      commands,
      testGlobs: null,
      excludeGlobs: null,
      isolateHome: o.isolate ?? true,
      taskCache: o.cache ?? false,
    });
    db.query("UPDATE repo_task_settings SET warned_at = $w").run({ w: o.warned === false ? null : 1 });
  };
  // The task of run: its command list is NULL, so it runs the commands of save (task-commands.md section 3.1).
  const own = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
        VALUES ('PROJ', 'repo', 'K-0', 'Run', 'implementing', 'main', 'specs/K-0/', 0, 0) RETURNING id`,
      )
      .get() as { id: number }
  ).id;
  const run = (o: { kinds?: typeof CHECK_KINDS; signal?: AbortSignal; wt?: Worktree } = {}) =>
    runChecks({ db, dataDir, project: "PROJ", repo: "repo", wt: o.wt ?? wt, kinds: o.kinds ?? CHECK_KINDS, signal: o.signal, task: own });
  // A task row and its part row for checkStep.
  const taskPart = () => {
    const now = Date.now();
    const task = (
      db
        .query(
          `INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', 'repo', 'K-1', 'Thing', 'implementing', 'main', 'specs/K-1/', $now, $now) RETURNING id`,
        )
        .get({ now }) as { id: number }
    ).id;
    const part = (
      db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($task, 1, 'single', 'Thing', 'feature/K-1-x', 'main', 'implementing', $now, $now) RETURNING id`,
        )
        .get({ task, now }) as { id: number }
    ).id;
    return { task, part };
  };
  const detail = (step: number) =>
    stepDetail.parse(
      JSON.parse((db.query("SELECT detail_json FROM task_step WHERE id = $id").get({ id: step }) as { detail_json: string }).detail_json),
    );
  return { root, dataDir, db, wt, save, run, taskPart, detail };
}

const cmd = (id: string, kind: TaskCommand["kind"], code: string, extra: string[] = [], timeoutSec = 60): TaskCommand => ({
  id,
  name: id,
  kind,
  argv: [BUN, "-e", code, ...extra],
  timeoutSec,
});

describe("app-run checks", () => {
  test(
    "run only after the warning, only the stored commands of the kinds, in kind order, in the task worktree",
    async () => {
      const s = await setup();
      const marker = join(s.root, "ran.txt");
      const mark = (id: string) =>
        `require("fs").appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${id}:`)} + process.cwd() + "\\n")`;
      const list = [
        cmd("setup", "setup", mark("setup")),
        cmd("lint", "lint", mark("lint")),
        cmd("test", "test", `${mark("test")}; process.exit(3)`),
      ];
      s.save(list, { warned: false });
      const refused = await s.run();
      expect(refused).toEqual({ status: "refused", reason: "Accept the warning about app-run commands first." });
      expect(existsSync(marker)).toBe(false);
      s.save(list);
      const r = await s.run();
      if (r.status !== "ran") throw new Error(r.reason);
      expect(r.green).toBe(false);
      expect(r.commands.map((c) => [c.name, c.exit])).toEqual([
        ["test", 3],
        ["lint", 0],
      ]);
      const lines = readFileSync(marker, "utf8").trim().split("\n");
      expect(lines.map((l) => l.split(":")[0])).toEqual(["test", "lint"]);
      for (const l of lines) expect(realpathSync.native(l.slice(l.indexOf(":") + 1))).toBe(realpathSync.native(s.wt.repo));
      const setupRun = await s.run({ kinds: ["setup"] });
      expect(setupRun.status === "ran" && setupRun.green).toBe(true);
      // A folder outside the task folders is refused before a spawn.
      const elsewhere = { ...s.wt, dir: s.root, repo: join(s.root, "remote.git") };
      expect(await s.run({ wt: elsewhere })).toEqual({ status: "refused", reason: "The app runs commands only in a task folder." });
    },
    SLOW,
  );

  test(
    "argv goes to the program as is, with no shell",
    async () => {
      const s = await setup();
      const args = ["a b", "&&", "echo", "pwned", "$(whoami)", "%PATH%", "`id`", "|", ">out.txt", "'q'", '"dq"'];
      s.save([cmd("echo", "test", "console.log(JSON.stringify(process.argv.slice(-11)))", args)]);
      const r = await s.run();
      if (r.status !== "ran") throw new Error(r.reason);
      expect(JSON.parse(r.commands[0]?.tail.trim() ?? "")).toEqual(args);
      expect(existsSync(join(s.wt.repo, "out.txt"))).toBe(false);
      if (process.platform === "win32") {
        writeFileSync(join(s.wt.repo, "run.cmd"), "@echo off\r\necho ran\r\n");
        s.save([{ id: "cmd", name: "cmd", kind: "test", argv: ["./run.cmd"], timeoutSec: 30 }]);
        const w = await s.run();
        if (w.status !== "ran") throw new Error(w.reason);
        expect(w.commands[0]?.exit).toBeNull();
        expect(w.commands[0]?.tail).toContain("runs through cmd.exe");
      }
    },
    SLOW,
  );

  test(
    "the env has no API key, no nested-session marker, no git variable, no CI variable, and a temp HOME when isolate_home is on",
    async () => {
      const s = await setup();
      const saved = { ...process.env };
      cleanup.push(() => {
        for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
        Object.assign(process.env, saved);
      });
      Object.assign(process.env, {
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_AUTH_TOKEN: "auth-test",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "cli",
        GIT_DIR: join(s.root, "remote.git"),
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.extraHeader",
        GIT_CONFIG_VALUE_0: "Authorization: Bearer secret-token-77",
        SSH_ASKPASS: "askpass",
        NODE_OPTIONS: "--require evil.js",
      });
      // fix-setup-checks.md Q1: the app adds no CI variable. A CI runner of this test suite sets its own, which the app passes through.
      for (const k of Object.keys(process.env)) if (k.toUpperCase() === "CI") delete process.env[k];
      const dump = `console.log(JSON.stringify({ env: process.env, home: require("fs").existsSync(process.env.HOME) }))`;
      s.save([cmd("env", "test", dump)]);
      const r = await s.run();
      if (r.status !== "ran") throw new Error(r.reason);
      const out = JSON.parse(r.commands[0]?.tail ?? "") as { env: Record<string, string>; home: boolean };
      const keys = Object.keys(out.env).map((k) => k.toUpperCase());
      for (const k of [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDECODE",
        "GIT_DIR",
        "GIT_CONFIG_COUNT",
        "SSH_ASKPASS",
        "NODE_OPTIONS",
        "CI",
      ])
        expect(keys).not.toContain(k);
      expect(keys.some((k) => k.startsWith("CLAUDE_CODE_"))).toBe(false);
      expect(JSON.stringify(out.env)).not.toContain("secret-token-77");
      expect(out.home).toBe(true);
      expect(out.env.HOME).not.toBe(homedir());
      expect(out.env.HOME?.startsWith(realpathSync.native(tmpdir())) || out.env.HOME?.startsWith(tmpdir())).toBe(true);
      if (process.platform === "win32") expect(out.env.USERPROFILE).toBe(out.env.HOME);
      // The temp HOME goes after the checks.
      expect(existsSync(out.env.HOME as string)).toBe(false);
      s.save([cmd("env", "test", dump)], { isolate: false });
      const plain = await s.run();
      if (plain.status !== "ran") throw new Error(plain.reason);
      const env2 = (JSON.parse(plain.commands[0]?.tail ?? "") as { env: Record<string, string> }).env;
      expect(env2.HOME).toBe(checkEnv(null).HOME);
    },
    SLOW,
  );

  test(
    "a command past its timeout is killed with its process tree",
    async () => {
      const s = await setup();
      const pids = join(s.root, "pids.json");
      s.save([cmd("hang", "test", treeScript(pids), [], 2), cmd("after", "lint", "console.log('after')")]);
      const t0 = Date.now();
      const r = await s.run();
      if (r.status !== "ran") throw new Error(r.reason);
      expect(Date.now() - t0).toBeLessThan(30_000);
      const [hang, after] = r.commands;
      expect(hang?.exit).toBeNull();
      expect(hang?.timedOut).toBe(true);
      expect(hang?.tail).toContain("after 2 s");
      expect(after?.exit).toBe(0);
      expect(r.green).toBe(false);
      const [parent, child] = JSON.parse(readFileSync(pids, "utf8")) as number[];
      expect(await until(() => !alive(parent as number) && !alive(child as number))).toBe(true);
    },
    SLOW,
  );

  test(
    "Stop during a check kills the process tree and runs no later command",
    async () => {
      const s = await setup();
      const pids = join(s.root, "pids.json");
      const marker = join(s.root, "later.txt");
      s.save([cmd("hang", "test", treeScript(pids)), cmd("later", "lint", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`)]);
      const stop = new AbortController();
      const running = s.run({ signal: stop.signal });
      expect(await until(() => existsSync(pids))).toBe(true);
      stop.abort();
      const r = await running;
      if (r.status !== "ran") throw new Error(r.reason);
      expect(r.commands.length).toBe(1);
      expect(r.commands[0]?.stopped).toBe(true);
      expect(r.commands[0]?.exit).toBeNull();
      expect(existsSync(marker)).toBe(false);
      const [parent, child] = JSON.parse(readFileSync(pids, "utf8")) as number[];
      expect(await until(() => !alive(parent as number) && !alive(child as number))).toBe(true);
    },
    SLOW,
  );

  test(
    "the check step row keeps each command with argv, exit code, time, and tail",
    async () => {
      const s = await setup();
      const now = Date.now();
      const task = (
        s.db
          .query(
            `INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
            VALUES ('PROJ', 'repo', 'K-1', 'Thing', 'implementing', 'main', 'specs/K-1/', $now, $now) RETURNING id`,
          )
          .get({ now }) as { id: number }
      ).id;
      const part = (
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
            VALUES ($task, 1, 'single', 'Thing', 'feature/K-1-x', 'main', 'implementing', $now, $now) RETURNING id`,
          )
          .get({ task, now }) as { id: number }
      ).id;
      s.save([cmd("ok", "build", "console.log('built')"), cmd("bad", "test", "console.error('1 failed'); process.exit(1)")]);
      const r = await checkStep({
        db: s.db,
        dataDir: s.dataDir,
        project: "PROJ",
        repo: "repo",
        wt: s.wt,
        kinds: CHECK_KINDS,
        task,
        part,
        item: "T1.1",
      });
      expect(r.status === "ran" && r.green).toBe(false);
      const row = s.db.query("SELECT kind, state, part, item, detail_json FROM task_step WHERE id = $id").get({ id: r.step }) as Record<
        string,
        string
      >;
      expect([row.kind, row.state, row.part, row.item]).toEqual(["check", "failed", part as unknown as string, "T1.1"]);
      const commands = (
        JSON.parse(row.detail_json as string) as { commands: { name: string; argv: string[]; exit: number; ms: number; tail: string }[] }
      ).commands;
      expect(commands.map((c) => [c.name, c.exit, c.argv[0]])).toEqual([
        ["ok", 0, BUN],
        ["bad", 1, BUN],
      ]);
      expect(commands[0]?.tail.trim()).toBe("built");
      expect(commands[1]?.tail.trim()).toBe("1 failed");
      expect(commands.every((c) => typeof c.ms === "number")).toBe(true);
      s.db.query("UPDATE repo_task_settings SET warned_at = NULL").run();
      const refused = await checkStep({
        db: s.db,
        dataDir: s.dataDir,
        project: "PROJ",
        repo: "repo",
        wt: s.wt,
        kinds: CHECK_KINDS,
        task,
        part,
      });
      expect(refused.status).toBe("refused");
      expect((s.db.query("SELECT state FROM task_step WHERE id = $id").get({ id: refused.step }) as { state: string }).state).toBe(
        "failed",
      );
    },
    SLOW,
  );

  test(
    "spec.md section 6.7, Log: the output so far reaches the step row while the command runs",
    async () => {
      const s = await setup();
      const { task, part } = s.taskPart();
      const go = join(s.root, "go.txt");
      // Prints one line, then waits for the test (20 s at most) before the second line.
      const wait = `console.log("first line"); const end = Date.now() + 20000; while (!require("fs").existsSync(${JSON.stringify(go)}) && Date.now() < end) await Bun.sleep(50); console.log("second line");`;
      s.save([cmd("ok", "setup", "console.log('done')"), cmd("slow", "setup", wait)]);
      let changes = 0;
      const running = checkStep({
        db: s.db,
        dataDir: s.dataDir,
        project: "PROJ",
        repo: "repo",
        wt: s.wt,
        kinds: ["setup"],
        task,
        part,
        item: "setup",
        onChange: () => changes++,
      });
      const step = (s.db.query("SELECT MAX(id) AS id FROM task_step").get() as { id: number }).id;
      const live = () => s.detail(step).commands.find((c) => c.name === "slow");
      expect(await until(() => live()?.tail.includes("first line") === true)).toBe(true);
      // The command still runs: it waits for go.txt.
      expect(existsSync(go)).toBe(false);
      expect(live()).toMatchObject({ running: true, exit: null, timedOut: false, timeoutSec: 60 });
      expect(s.detail(step).commands[0]).toMatchObject({ name: "ok", running: false, exit: 0 });
      expect(changes).toBeGreaterThan(0);
      writeFileSync(go, "x");
      const r = await running;
      expect(r.status === "ran" && r.green).toBe(true);
      const end = s.detail(step).commands;
      expect(end.map((c) => [c.name, c.running, c.exit])).toEqual([
        ["ok", false, 0],
        ["slow", false, 0],
      ]);
      expect(end[1]?.tail).toContain("second line");
    },
    SLOW,
  );

  test(
    "spec.md section 6.7: a command that reaches its time limit keeps timedOut and the limit in the step row",
    async () => {
      const s = await setup();
      const { task, part } = s.taskPart();
      s.save([cmd("deps", "setup", "setInterval(() => {}, 1000)", [], 1)]);
      const r = await checkStep({ db: s.db, dataDir: s.dataDir, project: "PROJ", repo: "repo", wt: s.wt, kinds: ["setup"], task, part });
      expect(r.status === "ran" && r.green).toBe(false);
      const [c] = s.detail(r.step).commands;
      expect(c).toMatchObject({ name: "deps", exit: null, running: false, timedOut: true, timeoutSec: 1 });
      expect(c?.tail).toContain("[The command reached its time limit of 0.02 min. The app stopped it after 1 s.]");
      expect((s.db.query("SELECT state FROM task_step WHERE id = $id").get({ id: r.step }) as { state: string }).state).toBe("failed");
    },
    SLOW,
  );

  test(
    "spec.md section 6.3: with task_cache on, each command gets REVIEW_LOOP_TASK_CACHE, one folder per task; off, none",
    async () => {
      const s = await setup();
      const { task, part } = s.taskPart();
      const dump = `const d = process.env.${TASK_CACHE_ENV}; console.log(JSON.stringify({ d: d ?? null, there: !!d && require("fs").existsSync(d) }))`;
      const step = async () => {
        const r = await checkStep({ db: s.db, dataDir: s.dataDir, project: "PROJ", repo: "repo", wt: s.wt, kinds: ["setup"], task, part });
        if (r.status !== "ran") throw new Error(r.reason);
        return JSON.parse(r.commands[0]?.tail ?? "") as { d: string | null; there: boolean };
      };
      s.save([cmd("env", "setup", dump)]);
      expect(await step()).toEqual({ d: null, there: false });
      s.save([cmd("env", "setup", dump)], { cache: true });
      expect(await step()).toEqual({ d: join(taskDir(s.dataDir, s.db, task), "cache"), there: true });
    },
    SLOW,
  );

  test("a command that never starts keeps the reason for the Log row; a command that ran has none", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-notrun-")));
    dirs.push(dir);
    mkdirSync(join(dir, "repo"));
    const opts = { cwd: join(dir, "repo"), env: checkEnv(null) };
    const missing = await runCommand({ name: "setup", argv: [".venv/bin/python", "-m", "pip"], timeoutSec: 30 }, opts);
    expect([missing.exit, missing.notRun, missing.stopped]).toEqual([null, "Not found: .venv/bin/python", false]);
    expect(missing.tail).toBe("The command .venv/bin/python is not found.");
    const ran = await runCommand({ name: "ok", argv: [BUN, "-e", "1"], timeoutSec: 30 }, opts);
    expect([ran.exit, ran.notRun]).toEqual([0, null]);
    // An older detail row without the key still parses.
    expect(stepDetail.parse({ commands: [{ name: "x", argv: ["x"], exit: null, ms: 0, tail: "" }] }).commands[0]?.notRun).toBeNull();
  });

  // The Job Object (Windows) or the marker scan (/proc) ends the leftover. macOS has neither.
  test.skipIf(process.platform === "darwin")("a process that a green command leaves ends with the command", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-leftover-")));
    dirs.push(dir);
    const code = `const c = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"], detached: true }); c.unref(); console.log(c.pid);`;
    const r = await runCommand({ name: "daemon", argv: [BUN, "-e", code], timeoutSec: 30 }, { cwd: dir, env: checkEnv(null) });
    const left = Number(r.tail.trim());
    cleanup.push(() => alive(left) && process.kill(left, "SIGKILL"));
    expect([r.exit, left > 0]).toEqual([0, true]);
    expect(await until(() => !alive(left), 2000)).toBe(true);
  });

  test("the output tail keeps the last 64 KB", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-wpb3-tail-")));
    dirs.push(dir);
    mkdirSync(join(dir, "repo"));
    const code = `process.stdout.write("x".repeat(200000)); process.stderr.write("ERR"); process.stdout.write("END")`;
    const r = await runCommand({ name: "big", argv: [BUN, "-e", code], timeoutSec: 30 }, { cwd: join(dir, "repo"), env: checkEnv(null) });
    expect(r.exit).toBe(0);
    expect(Buffer.byteLength(r.tail)).toBeLessThanOrEqual(64 * 1024);
    expect(Buffer.byteLength(r.tail)).toBeGreaterThan(60 * 1024);
    // stdout and stderr are two pipes: ERR can arrive after END.
    expect(r.tail.slice(-6)).toContain("END");
    expect(r.tail).toContain("ERR");
  });
});

describe("kind order, skip after a failed build, and the env class (task-builder-v2.md sections 6.1 to 6.3, TB-3)", () => {
  test(
    "AC-TB9: a stored [test, lint, build] list runs the build first; a failed or missing build skips the test and lint rows; a green build lets them run",
    async () => {
      const s = await setup();
      const { task, part } = s.taskPart();
      const marker = join(s.root, "ran.txt");
      const mark = (id: string) => `require("fs").appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${id}\n`)})`;
      const test = cmd("test", "test", mark("test"));
      const lint = cmd("lint", "lint", mark("lint"));
      const build = (code: string) => ({ ...cmd("b1", "build", `${mark("compile")}; ${code}`), name: "compile" });
      s.save([test, lint, build("process.exit(1)")]);
      const red = await checkStep({
        db: s.db,
        dataDir: s.dataDir,
        project: "PROJ",
        repo: "repo",
        wt: s.wt,
        kinds: CHECK_KINDS,
        task,
        part,
      });
      if (red.status !== "ran") throw new Error(red.reason);
      expect(red.green).toBe(false);
      expect(red.commands.map((c) => [c.id, c.exit, c.notRun, c.skipped])).toEqual([
        ["b1", 1, null, false],
        ["test", null, "Skipped: build compile failed", true],
        ["lint", null, "Skipped: build compile failed", true],
      ]);
      expect(readFileSync(marker, "utf8")).toBe("compile\n");
      expect(red.commands.map(envFault)).toEqual([false, false, false]);
      // The step row keeps the ID and the skip, so the next check compares with the base run by ID.
      expect(s.detail(red.step).commands.map((c) => [c.id, c.skipped])).toEqual([
        ["b1", false],
        ["test", true],
        ["lint", true],
      ]);
      // A build that is not found skips them too, and only the build is a fault of this computer.
      s.save([test, lint, { ...build(""), argv: ["rl-no-such-build-tb3"] }]);
      const lost = await s.run();
      if (lost.status !== "ran") throw new Error(lost.reason);
      expect(lost.commands.map((c) => [c.name, c.notRun])).toEqual([
        ["compile", "Not found: rl-no-such-build-tb3"],
        ["test", "Skipped: build compile failed"],
        ["lint", "Skipped: build compile failed"],
      ]);
      expect(lost.commands.map(envFault)).toEqual([true, false, false]);
      rmSync(marker);
      s.save([test, lint, build("")]);
      const green = await s.run();
      if (green.status !== "ran") throw new Error(green.reason);
      expect([green.green, readFileSync(marker, "utf8")]).toEqual([true, "compile\ntest\nlint\n"]);
    },
    SLOW,
  );

  test("the approval check of argv[0]: a bare name and an absolute path resolve here; a path in the repository waits for the run", () => {
    expect(hostProgram(BUN)).toEqual({ path: BUN });
    expect(hostProgram("rl-no-such-program-tb3")).toEqual({
      error: "The command rl-no-such-program-tb3 is not found.",
      reason: "Not found: rl-no-such-program-tb3",
      refused: false,
    });
    expect(hostProgram("build/unittests")).toBeNull();
    expect(hostProgram("tools\\gradlew.bat")).toBeNull();
  });

  test("onBase matches by command ID, and a base row from before the ID matches by name; the skipped rows stay out of failure.md", () => {
    const base: BaseRun[] = [
      { id: "b", name: "build", argv: ["make"], red: true, timedOut: false, exit: 2, errors: ["make: *** [all] Error 2"] },
      { id: null, name: "old", argv: ["x"], red: false, timedOut: true, exit: null, errors: [] },
    ];
    expect(onBase({ id: "b", name: "renamed", argv: ["make"] }, base)).toMatchObject({
      red: true,
      same: true,
      argv: ["make"],
      timedOut: false,
    });
    expect(onBase({ id: "other", name: "build", argv: ["make"] }, base)).toBeNull();
    expect(onBase({ id: "z", name: "old", argv: ["y"] }, base)).toMatchObject({ red: false, same: false, argv: ["x"], timedOut: true });
    const row = { argv: ["make"], ms: 5, tail: "make: *** [all] Error 2", running: false, timedOut: false, timeoutSec: 60, stopped: false };
    const failure = checkFailure(
      {
        status: "ran",
        green: false,
        notes: [],
        commands: [
          { ...row, id: "b", name: "build", exit: 2, notRun: null, skipped: false },
          { ...row, id: "t", name: "unit", exit: null, tail: "skip", notRun: "Skipped: build build failed", skipped: true },
        ],
      },
      base,
    ).text;
    expect(failure).toContain("The app did not run unit, because a build failed.");
    expect(failure).toContain("## build: exit 2 after 5 ms");
    expect(failure).toContain("- On the part base: Also red on the part base.");
    expect(failure).not.toContain("## unit");
  });

  test("check-order.md section 3: a test that the base skipped has no base run, so its later failure is new", () => {
    const row = { argv: ["make"], ms: 5, tail: "", running: false, timedOut: false, timeoutSec: 60 };
    const base = baseRuns([
      { ...row, id: "b", name: "build", exit: 2, notRun: null, skipped: false },
      { ...row, id: "t", name: "unit", argv: ["unit"], exit: null, notRun: "Skipped: build build failed", skipped: true },
    ]);
    expect(base.map((b) => [b.id, b.red])).toEqual([["b", true]]);
    expect(onBase({ id: "t", name: "unit", argv: ["unit"] }, base)).toBeNull();
    const failure = checkFailure(
      {
        status: "ran",
        green: false,
        notes: [],
        commands: [
          { ...row, id: "t", name: "unit", argv: ["unit"], exit: 1, tail: "1 fail", notRun: null, skipped: false, stopped: false },
        ],
      },
      base,
    ).text;
    expect(failure).toContain("## unit: exit 1 after 5 ms");
    expect(failure).not.toContain("On the part base");
  });

  test("quoteFound: the quote counts after CRLF to LF and an ANSI strip on both sides; an empty quote never counts", () => {
    const commands = [{ tail: "\u001b[31merror:\u001b[0m cannot find -lssl\r\nnext line\r\n" }];
    expect(quoteFound("error: cannot find -lssl\nnext line", commands)).toBe(true);
    expect(quoteFound("  error: cannot find -lssl  ", commands)).toBe(true);
    expect(quoteFound("\u001b[1mcannot find\u001b[0m", commands)).toBe(true);
    expect(quoteFound("cannot find -lcrypto", commands)).toBe(false);
    expect(quoteFound("   ", commands)).toBe(false);
  });

  test("fileLockHint: only the listed Windows file lock texts on a win32 host give the hint", () => {
    const hint = (tail: string, platform: NodeJS.Platform = "win32") => fileLockHint([{ tail }], platform, "Run setup again");
    for (const tail of [
      "PermissionError: [WinError 5] Access is denied: 'build\\tmp' -> 'build\\out'",
      "ACCESS IS DENIED.",
      "OSError: [WinError 32] The process cannot access the file",
      "The process cannot access the file because it is being used by another process.",
      "Error: EBUSY: resource busy or locked, unlink 'a.dll'",
      "Error: EPERM: operation not permitted, rename 'a' -> 'b'",
    ])
      expect(hint(tail)).toBe(
        ' Windows refused access to a file. Antivirus or another program can hold new files for a short time. Click "Run setup again".',
      );
    for (const tail of [
      "HTTP 403: Access denied",
      "curl: (22) The requested URL returned error: 403 Access Denied",
      "OSError: [WinError 53] The network path was not found",
      "[WinError 50] The request is not supported",
      "Error: EPERM: operation not permitted, open 'a.txt'",
      "error TS2322: Type 'string' is not assignable",
    ])
      expect(hint(tail)).toBe("");
    expect(hint("PermissionError: [WinError 5] Access is denied", "linux")).toBe("");
    expect(hint("Error: EBUSY: resource busy or locked", "darwin")).toBe("");
    expect(fileLockHint([{ tail: "ok" }, { tail: "Access is denied." }], "win32", "Continue")).toContain('Click "Continue".');
  });
});

// spec.md section 6.7 (Excerpt, Baseline) and fix-setup-checks.md: a C++ build whose parallel MSBuild pre-build step regenerates a header.
// The step fails on a short Windows lock long before the end of a large log. The base run failed in the same step for another reason.
const PRE_BUILD = (cause: string[]) => [
  "  6>Generating include/version_gen.h",
  "  6>Traceback (most recent call last):",
  '  6>  File "tools\\gen_version.py", line 41, in <module>',
  "  6>    out.write_text(text)",
  ...cause.map((l) => `  6>${l}`),
  '  6>C:\\work\\app\\app.vcxproj(120,5): error MSB3073: The command "python tools\\gen_version.py" exited with code 1. [C:\\work\\app\\app.vcxproj]',
];
const LOCK = "PermissionError: [Errno 13] Permission denied: 'C:\\work\\app\\include\\version_gen.h'";
const LOCKED = [LOCK];
const NO_OBJECTS = ["git.exc.InvalidGitRepositoryError: C:\\work\\app"];
const noise = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `  ${(i % 7) + 1}>Compiling ${tag}_${i}.cpp ...`);
const bigLog = (cause: string[]) => [...noise(1200, "a"), ...PRE_BUILD(cause), ...noise(4000, "b"), "Build FAILED.", ""].join("\n");

describe("the error excerpt, the same failure on the part base, the quote, and the lock hint (spec.md section 6.7)", () => {
  test("errorLines: each documented format counts; 0 Error(s), -Werror, file names, and warnings do not", () => {
    const yes = [
      "src\\a.cpp(12): error C2065: 'x': undeclared identifier",
      "LINK : fatal error LNK1104: cannot open file 'a.lib'",
      "12>C:\\p\\a.vcxproj(9,5): error MSB3073: The command exited with code 1.",
      "src/a.c:3:5: error: unknown type name 'foo'",
      "error[E0308]: mismatched types",
      "Error: Cannot find module 'x'",
      "fatal: not a git repository (or any of the parent directories): .git",
      "Traceback (most recent call last):",
      "PermissionError: [Errno 13] Permission denied: 'a.h'",
      "git.exc.InvalidGitRepositoryError: C:\\work\\app",
      "make: *** [Makefile:12: all] Error 2",
      "FAILED tests/test_a.py::test_one - assert 1 == 2",
      "--- FAIL: TestOne (0.00s)",
      "FAIL src/a.test.ts",
      "  3:1  error  'x' is defined but never used  no-unused-vars",
      "cp: cannot create regular file 'out/a': Permission denied",
      "\u001b[31merror\u001b[0m: aborting",
    ];
    const no = [
      "    0 Error(s)",
      "    2 Warning(s)",
      "cl /c /Werror error.cpp",
      "Compiling errors.cpp ...",
      "src\\a.cpp(3): warning C4996: 'strerror': This function may be unsafe.",
      "on_error: retry",
      "ErrorHandler.cpp",
      "1 failed, 2 passed",
      "Build succeeded.",
    ];
    expect(yes.filter((l) => errorLines(l).length === 0)).toEqual([]);
    expect(no.filter((l) => errorLines(l).length > 0)).toEqual([]);
    // The node prefix of a parallel MSBuild, white space runs, and the time of a test result line do not count.
    expect(errorLines("12>  Error:   a\n3>Error: a")).toEqual(["Error: a"]);
    expect(errorLines("[  FAILED  ] Foo.Bar (3 ms)\n[  FAILED  ] Foo.Bar (4 ms)")).toEqual(["[ FAILED ] Foo.Bar"]);
    expect(errorLines("--- FAIL: TestOne (0.01s)\n--- FAIL: TestOne (0.20s)")).toEqual(["--- FAIL: TestOne"]);
    expect(errorLines("FAIL src/a.test.ts (5.123 s)")).toEqual(["FAIL src/a.test.ts"]);
  });

  test("excerptOf: at most 3 windows of 20 lines before and after the first error lines, within 8 KiB, with the cut line", () => {
    const lines = [
      ...noise(100, "a"),
      "error: one",
      ...noise(100, "b"),
      "error: two",
      ...noise(100, "c"),
      "error: three",
      ...noise(100, "d"),
    ];
    lines.push("error: four", ...noise(10, "e"));
    const text = excerptOf(lines.join("\n")) as string;
    const parts = text.split(`\n${EXCERPT_CUT}\n`);
    expect(parts).toHaveLength(EXCERPT_WINDOWS);
    expect(parts.map((p) => p.split("\n").length)).toEqual([41, 41, 41]);
    expect(parts[0]).toContain("error: one");
    expect(text).not.toContain("error: four");
    // An error line inside a window keeps it open, so a traceback stays in one window.
    const one = excerptOf(["error: a", "x", "error: b", ...noise(30, "f")].join("\n")) as string;
    expect(one.split("\n")).toHaveLength(23);
    // The byte cap.
    const long = excerptOf([...noise(5, "g"), "error: big", ...Array.from({ length: 40 }, () => "y".repeat(1000))].join("\n")) as string;
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(excerptOf(noise(50, "h").join("\n"))).toBeNull();
  });

  test("runCommand keeps the excerpt of an output over 64 KiB, and failure.md shows it above the tail", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-excerpt-")));
    dirs.push(dir);
    mkdirSync(join(dir, "repo"));
    writeFileSync(join(dir, "log.txt"), bigLog(LOCKED));
    // process.exit can drop output that the pipe did not take yet.
    const code = `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(join(dir, "log.txt"))}, "utf8")); process.exitCode = 1`;
    const r = await runCommand({ name: "build", argv: [BUN, "-e", code], timeoutSec: 30 }, { cwd: join(dir, "repo"), env: checkEnv(null) });
    expect(r.exit).toBe(1);
    expect(r.tail).not.toContain("PermissionError");
    expect(r.excerpt).toContain(LOCK);
    expect(r.excerpt).toContain("Traceback (most recent call last):");
    expect(Buffer.byteLength(r.excerpt ?? "")).toBeLessThanOrEqual(EXCERPT_MAX);
    const failure = checkFailure({ status: "ran", green: false, notes: [], commands: [r] }).text;
    expect(failure.indexOf(LOCK)).toBeGreaterThan(0);
    expect(failure.indexOf(LOCK)).toBeLessThan(failure.indexOf(EXCERPT_CUT));
    expect(failure).toContain("Build FAILED.");
    // The share of FAILURE_TAIL holds the excerpt and the tail. indentBlock adds 4 spaces to each line.
    expect(Buffer.byteLength(failure.replaceAll(/^ {4}/gm, ""))).toBeLessThan(FAILURE_TAIL + 1024);
    expect(quoteFound(LOCK, [r])).toBe(true);
    expect(fileLockHint([r], "win32", "Continue")).toContain("Windows refused access to a file.");
    // A short output keeps no excerpt.
    const small = await runCommand(
      { name: "s", argv: [BUN, "-e", "console.log('error: x'); process.exit(1)"], timeoutSec: 30 },
      {
        cwd: join(dir, "repo"),
        env: checkEnv(null),
      },
    );
    expect(small.excerpt).toBeUndefined();
    // A progress bar with CR and no LF is one long line: the excerpt keeps at most EXCERPT_MAX bytes of it.
    writeFileSync(join(dir, "bar.txt"), `${"#".repeat(300_000)}\r\nerror: late\n${noise(4000, "c").join("\n")}\n`);
    const barCode = `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(join(dir, "bar.txt"))}, "utf8")); process.exitCode = 1`;
    const bar = await runCommand(
      { name: "bar", argv: [BUN, "-e", barCode], timeoutSec: 30 },
      { cwd: join(dir, "repo"), env: checkEnv(null) },
    );
    expect(bar.excerpt?.split("\n")).toContain("error: late");
    expect(Buffer.byteLength(bar.excerpt ?? "")).toBeLessThanOrEqual(EXCERPT_MAX);
  });

  test("failure.md: a cause in the part of the stored tail that its share leaves out shows as an excerpt", () => {
    const tail = [...noise(10, "a"), ...PRE_BUILD(LOCKED), ...noise(1500, "b"), "Build FAILED."].join("\n");
    expect(Buffer.byteLength(tail)).toBeGreaterThan(FAILURE_TAIL);
    const cmd = { id: "b", name: "build", argv: ["msbuild"], exit: 1, ms: 5, tail, notRun: null, skipped: false, running: false };
    const failure = checkFailure({ commands: [{ ...cmd, timedOut: false, timeoutSec: 60 }] }).text;
    expect(failure).toContain(LOCK);
    expect(failure.indexOf(LOCK)).toBeLessThan(failure.indexOf(EXCERPT_CUT));
  });

  test("sameFailure: the same argv, exit code, and no error line that the base lacks; the lock after another base failure is new", () => {
    const row = {
      name: "build",
      argv: ["msbuild", "/m"],
      ms: 5,
      running: false,
      timedOut: false,
      timeoutSec: 60,
      notRun: null,
      skipped: false,
    };
    const base = baseRuns([{ ...row, id: "b", exit: 1, tail: bigLog(NO_OBJECTS) }]);
    const now = (tail: string, more: Partial<typeof row> & { exit?: number } = {}) => ({ ...row, id: "b", exit: 1, tail, ...more });
    // The wrapper line of MSBuild and the traceback head are in both outputs. The root error differs.
    expect(sameFailure(now(bigLog(LOCKED)), base)).toBe(false);
    expect(sameFailure(now(bigLog(NO_OBJECTS)), base)).toBe(true);
    // Fewer error lines than the base still match. Another exit code, another argv, or no error line does not.
    expect(sameFailure(now(PRE_BUILD(NO_OBJECTS).slice(-1).join("\n")), base)).toBe(true);
    expect(sameFailure(now(bigLog(NO_OBJECTS), { exit: 2 }), base)).toBe(false);
    expect(sameFailure(now(bigLog(NO_OBJECTS), { argv: ["msbuild"] }), base)).toBe(false);
    expect(sameFailure(now("1 failed"), baseRuns([{ ...row, id: "b", exit: 1, tail: "1 failed" }]))).toBe(false);
    const failure = (tail: string) => checkFailure({ commands: [{ ...now(tail) }] }, base).text;
    expect(failure(bigLog(LOCKED))).toContain(`- On the part base: ${BASE_OTHER}`);
    expect(failure(bigLog(LOCKED))).not.toContain(BASE_SAME);
    expect(failure(bigLog(NO_OBJECTS))).toContain(`- On the part base: ${BASE_SAME}`);
  });

  test("quoteFound: parts split at ... or … count in order in one output; a failure.md mark at the end goes; tiny parts never count", () => {
    const c = [{ tail: "Build FAILED.\n", excerpt: PRE_BUILD(LOCKED).join("\n") }];
    const cause = "PermissionError: [Errno 13] Permission denied";
    expect(quoteFound(cause, c)).toBe(true);
    expect(quoteFound(`Traceback (most recent call last): ... ${cause} ... exited with code 1`, c)).toBe(true);
    expect(quoteFound(`Traceback (most recent call last):…${cause}`, c)).toBe(true);
    expect(quoteFound(`${cause} ... error MSB3073 (${BASE_SAME})`, c)).toBe(true);
    expect(quoteFound(`${cause} ${BASE_SAME}`, c)).toBe(true);
    // Across the excerpt and the tail.
    expect(quoteFound(`${cause} ... Build FAILED.`, c)).toBe(true);
    // The order counts, and every part must be there.
    expect(quoteFound(`exited with code 1 ... ${cause}`, c)).toBe(false);
    expect(quoteFound(`${cause} ... Connection refused by host`, c)).toBe(false);
    expect(quoteFound("...", c)).toBe(false);
    expect(quoteFound("Per ... ion ... den", c)).toBe(false);
    expect(quoteFound(" … ", c)).toBe(false);
    // A short quote with no ellipsis keeps the old rule, and so does a quote that the output holds as it is.
    expect(quoteFound("Errno 13", c)).toBe(true);
    expect(quoteFound("Downloading foo... done", [{ tail: "Downloading foo... done\n" }])).toBe(true);
    // The parts must be in one output.
    expect(quoteFound(`${cause} ... all tests pass now`, [...c, { tail: "all tests pass now" }])).toBe(false);
  });

  test("fileLockHint: Python errno 13 and Permission denied with a file count; SSH and HTTP denials do not; the excerpt counts", () => {
    const hint = (tail: string) => fileLockHint([{ tail }], "win32", "Continue");
    for (const tail of [
      LOCK,
      "OSError: [Errno 13] Permission denied",
      'open failed: Permission denied: "C:\\work\\app\\a.h"',
      "/c/work/app/include/version_gen.h: Permission denied",
      "C:\\work\\app\\a.obj: Permission denied",
    ])
      expect([tail, hint(tail)]).toEqual([
        tail,
        ' Windows refused access to a file. Antivirus or another program can hold new files for a short time. Click "Continue".',
      ]);
    for (const tail of [
      "git@host: Permission denied (publickey).",
      "remote: Permission denied to user.",
      "HTTP 403: Permission denied",
      "ERROR: Permission denied",
      "HTTP 403: Access denied",
    ])
      expect([tail, hint(tail)]).toEqual([tail, ""]);
    expect(fileLockHint([{ tail: "Build FAILED.", excerpt: LOCK }], "win32", "Continue")).toContain('Click "Continue".');
    expect(fileLockHint([{ tail: LOCK }], "linux", "Continue")).toBe("");
  });
});
