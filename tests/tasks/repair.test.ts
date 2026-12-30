// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/fix-setup-checks.md part C1 (WP-FS4): "Let Claude find a fix" starts a read-only repair run on a failed setup
// or check. The run has no Edit and no Write tool, and the app puts back each tracked file that it changed. The outcomes follow the
// order of section 5.2. The fake CLI writes the files, and bun scripts stand in for the approved commands.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { snapGit, stopGit } from "../../src/server/tasks/gitstate";
import {
  COMMAND_DROPPED,
  cutJson,
  insertStep,
  patchStep,
  REPAIR_KEEP_NOTE,
  repairStore,
  snapRepair,
} from "../../src/server/tasks/implement";
import { COMMAND_TEXT, NO_FIX, REPAIR_CAP, REPAIR_QUOTE_LOST } from "../../src/server/tasks/loop";
import { PROPOSALS_DROPPED, STALE_PROPOSAL } from "../../src/server/tasks/proposals";
import { advance, cancelRepairs, REPAIR_STOPPED, recoverTasks, stopSends, taskCommands, taskDto } from "../../src/server/tasks/tasks";
import { ignoredSnapshot, patchFile } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import type { TaskBlocked, TaskCommand } from "../../src/shared/task";
import { echoImplement } from "../support/fake-claude";
import { type Call, cleanupAll, MAX_TURNS, SLOW, type Step, setup, TEST_FILE, TICK, TODO, until, WORKS } from "./loop-fixture";

for (const m of ["loop", "implement", "tasks", "proposals"])
  console.log(`repair.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

type S = Awaited<ReturnType<typeof setup>>;
const repairs = (s: S) => s.steps().filter((x) => x.kind === "fix" && x.item === "repair");
const gates = (s: S) => s.steps().filter((x) => x.kind === "check" && x.item === "checks");
const detail = (x: Step) => JSON.parse(x.detail_json);
const repairCalls = (s: S) => s.runCalls().filter((c) => s.modeOf(c) === "repair");
const flag = (c: Call, f: string) => (c.argv[c.argv.indexOf(f) + 1] ?? "").split(",");
const ask = (s: S) => s.loop.resume(s.db, s.task, { version: s.t().version, option: "repair", part: s.part().id });
const repair = async (s: S) => {
  const r = ask(s);
  expect(r).toMatchObject({ status: 202 });
  await s.loop.idle(s.task);
};
const result = (checkCause: unknown = null) => ({ ...echoImplement(), checkCause });
// The session token and the headers of a request to the app routes (comments.test.ts).
const SESSION = "s".repeat(64);
const ORIGIN = "http://127.0.0.1:7317";
const HEADERS = { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const RED = 'Needs you: the check "test" of part 1 also failed on the part base. See why.';

// A setup command that fails while setup-fail.txt exists, before the test command.
const SETUP = `import { existsSync } from "node:fs";
import { join } from "node:path";
if (existsSync(join(import.meta.dir, "setup-fail.txt"))) { console.log("ERROR: the tool rl-gen is not installed"); process.exit(1); }
console.log("setup ok");
`;
// A test command that rewrites the tracked src/app.ts and fails, on the part base too.
const STAMP = `import { writeFileSync } from "node:fs";
writeFileSync("src/app.ts", "stamp " + Date.now() + "\\n");
console.log("FAIL tests/feature.test.ts");
process.exit(1);
`;
function withSetup(s: S) {
  writeFileSync(join(s.root, "setup.ts"), SETUP);
  writeFileSync(join(s.root, "setup-fail.txt"), "");
  s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
    c: JSON.stringify([
      { id: "s", name: "install", kind: "setup", argv: [process.execPath, join(s.root, "setup.ts")], timeoutSec: 60 },
      { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
    ]),
  });
}

// A part whose repair run the end of the app cut.
async function cutRepair(s: Awaited<ReturnType<typeof setup>>) {
  const wt = await s.wt();
  const part = s.part();
  // The state that startStep leaves when the app stops in a repair run: a running row with its run, its git snapshot, and the store.
  const now = Date.now();
  const run = (
    s.db
      .query(
        `INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES ($task, 'implement', 'general', '', 'cut-repair', '', '', 'running', $now) RETURNING id`,
      )
      .get({ task: s.task, now }) as { id: number }
  ).id;
  const step = insertStep(s.db, { task: s.task, part: part.id, kind: "fix", item: "repair", run, attempt: 1 }, now);
  const snap = await snapGit([wt]);
  const json = await cutJson(wt, snap, {
    allow: [],
    ignored: [...(await ignoredSnapshot(wt))],
    shell: "unrestricted",
    dirtyBefore: [],
  });
  stopGit(snap);
  s.db.query("UPDATE task_step SET cut_json = $json WHERE id = $id").run({ id: step, json });
  const store = repairStore(s.dataDir, s.db, s.task, part.ord);
  snapRepair(store, step, [{ full: "", wt, id: null }]);
  return { wt, step, store };
}

// The checks made files that git ignores, so Skip moves the folder (AC-PRG148).
const MOVED = /^The app moved the folder part-1 to .+ because git ignores files in it\.$/;

describe("Let Claude find a fix (fix-setup-checks.md part C1)", () => {
  test(
    "red/setup, then a repair run with no Edit or Write, then setup again before the baseline; the baseline still runs, and the first build run gets the full rules",
    async () => {
      const quote = "ERROR: the tool rl-gen is not installed";
      const s = await setup({ seq: { "implement:repair": [{ implement: result({ cause: "env", quote }) }] } });
      withSetup(s);
      await s.build();
      const setupRow = s.steps().find((x) => x.kind === "check" && x.item === "setup") as Step;
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "setup", step: setupRow.id });
      await repair(s);
      expect(s.blocked()).toEqual({
        kind: "red",
        cause: "setup",
        step: setupRow.id,
        text: `Needs you: Claude says that the setup commands of part 1 fail outside the code: "${quote}". Fix the computer or the command, then click Continue.`,
      });
      const row = repairs(s)[0] as Step;
      expect(row.state).toBe("ok");
      expect(detail(row).repair).toMatchObject({ from: "red/setup", step: setupRow.id, cause: "env", quote });
      const call = repairCalls(s)[0] as Call;
      for (const f of ["--tools", "--allowedTools"]) expect(flag(call, f)).toEqual(expect.not.arrayContaining(["Edit", "Write"]));
      expect(flag(call, "--tools")).toEqual(expect.arrayContaining(["Read", "Grep", "Glob"]));
      // No part session to resume, so the repair run keeps none.
      expect(call.argv).not.toContain("--resume");
      expect(call.argv).toContain("--no-session-persistence");
      expect(call.context["step.md"]).toContain("### install (ID s, kind setup)");
      expect(call.context["step.md"]).toContain("- On the part base: not run");
      // The JSON list keeps an argument with a space as one item, so a command change can give the exact list.
      expect(call.context["step.md"]).toContain(
        `- t (test) test: \`${JSON.stringify([process.execPath, join(s.root, "check.ts")])}\`, time limit 60 s (1 min)`,
      );
      expect(call.context["step.md"]).toContain(`- Command: \`${JSON.stringify([process.execPath, join(s.root, "setup.ts")])}\``);
      expect(call.context["failure.md"]).toContain(quote);
      // Continue runs setup again, then the baseline, then the first build run with the full rules and no continue files.
      rmSync(join(s.root, "setup-fail.txt"));
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(
        s
          .flow()
          .filter((x) => !x.startsWith("commit:") && !x.startsWith("review:"))
          .slice(0, 5),
      ).toEqual(["check:setup:failed", "fix:repair:ok", "check:setup:ok", "check:base:ok", "implement:build:ok"]);
      const build = s.runCalls().find((c) => s.modeOf(c) === "build") as Call;
      expect(build.argv).not.toContain("--resume");
      expect(build.stdin).toContain("Read ./context/step.md first. It names the part");
      expect(build.context["continue.md"]).toBeUndefined();
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "question/red_before, then a repair run with an env quote that the output holds, gives red/check_env with the quote; the build work stays",
    async () => {
      const quote = "FAIL tests/feature.test.ts";
      const s = await setup({ mode: "red", seq: { "implement:repair": [{ implement: result({ cause: "env", quote }) }] } });
      await s.build();
      const gate = gates(s)[0] as Step;
      expect(s.blocked()).toEqual({ kind: "question", cause: "red_before", step: gate.id, text: RED });
      await repair(s);
      expect(s.blocked()).toEqual({
        kind: "red",
        cause: "check_env",
        step: gate.id,
        text: `Needs you: Claude says that the checks of part 1 fail outside the code: "${quote}". Fix the computer or the command, then run the checks again.`,
      });
      const call = repairCalls(s)[0] as Call;
      expect(call.context["step.md"]).toContain("- On the part base: red with the same argument list");
      expect(call.context["step.md"]).toContain("- src/feature.ts");
      expect(call.context["failure.md"]).toContain("- On the part base: Also red on the part base.");
      // step.md is trusted, so it names the reason by its key only.
      expect(call.context["step.md"]).toContain("- Reason: question/red_before");
      expect(existsSync(join((await s.wt()).repo, "src", "feature.ts"))).toBe(true);
      // The build run kept the part session, and the heads did not move, so the repair run resumes it with the repair prompt.
      expect(call.argv).toContain("--resume");
      expect(call.stdin).toMatch(/^# Run \d+: Find why a command fails$/m);
      expect(call.stdin).toContain("Find why the command fails. Change no file. You have no Edit or Write tool.");
      expect(call.stdin).toContain("The Read tool works only in the run folder. You have no Edit or Write tool.");
      expect(call.stdin).toContain("The part repo is a git worktree.");
      expect(call.stdin).not.toContain("Change files only with the Edit and Write tools");
      expect(call.stdin).not.toContain("./out/");
      expect(call.stdin).toMatch(/^- Mode: repair$/m);
    },
    SLOW,
  );

  test(
    "a red/check_env of a fix run names the fix row, so the repair run takes the check row before it",
    async () => {
      const quote = "FAIL: src/feature.ts does not work yet";
      const s = await setup({ seq: { "implement:fix": [{ implement: { ...echoImplement(), checkCause: { cause: "env", quote } } }] } });
      await s.build();
      const fix = s.steps().find((x) => x.kind === "fix") as Step;
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "check_env", step: fix.id });
      await repair(s);
      const gate = gates(s)
        .filter((x) => x.id < fix.id)
        .at(-1) as Step;
      expect(detail(repairs(s)[0] as Step).repair).toMatchObject({ from: "red/check_env", step: gate.id });
      expect((repairCalls(s)[0] as Call).context["failure.md"]).toContain(quote);
    },
    SLOW,
  );

  test(
    "Hold of the part ends a waiting repair row, and Continue with the part runs no repair",
    async () => {
      const s = await setup({ mode: "red" });
      await s.build();
      // A waiting row with no driver, as when the reason of another part moved up after the click.
      s.db.run("UPDATE task SET blocked_json = NULL WHERE id = ?", [s.task]);
      const row = s.db.transaction(() =>
        insertStep(s.db, { task: s.task, part: s.part().id, kind: "fix", item: "repair", attempt: 1, state: "waiting" }, Date.now()),
      )();
      expect(s.loop.hold(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 200 });
      expect(s.steps().find((x) => x.id === row)?.state).toBe("cancelled");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, part: s.part().id }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(repairCalls(s)).toHaveLength(0);
    },
    SLOW,
  );

  test(
    "a code cause with a quote gives the reason before with Claude's line; a second repair keeps that reason as its reason before",
    async () => {
      const quote = "FAIL tests/feature.test.ts";
      const code = { implement: result({ cause: "code", quote }) };
      const s = await setup({ mode: "red", seq: { "implement:repair": [code, code] } });
      await s.build();
      const before = s.blocked() as TaskBlocked;
      const said = `${RED} Claude says the change of this part breaks the check "test". Continue runs the fixes.`;
      await repair(s);
      expect(s.blocked()).toEqual({ ...before, text: said });
      await repair(s);
      expect(s.blocked()).toEqual({ ...before, text: said });
      expect(detail(repairs(s)[1] as Step).repair.before).toEqual(before);
    },
    SLOW,
  );

  test(
    "nothing usable gives the reason before with the note; a quote that the output does not hold counts as nothing; the cap answers 409 and the texts do not pile up",
    async () => {
      const lost = { implement: result({ cause: "env", quote: "Connection refused" }) };
      const s = await setup({ mode: "red", seq: { "implement:repair": [lost, { implement: result() }, { implement: result() }] } });
      await s.build();
      const before = s.blocked() as TaskBlocked;
      for (let n = 0; n < 3; n++) {
        await repair(s);
        expect(s.blocked()).toEqual({ ...before, text: `${RED} ${NO_FIX}` });
      }
      const [first, second] = repairs(s) as [Step, Step];
      expect(detail(first).notes).toEqual(expect.arrayContaining([REPAIR_QUOTE_LOST, NO_FIX]));
      expect(detail(first).repair).toMatchObject({ cause: null, quote: null });
      expect(detail(second).notes).not.toContain(REPAIR_QUOTE_LOST);
      const capped = ask(s);
      expect(capped).toMatchObject({ status: 409, error: REPAIR_CAP });
      expect(repairs(s)).toHaveLength(3);
      // Continue keeps its behavior: the fix runs start.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "fix" && x.item !== "repair").length).toBeGreaterThan(0);
    },
    SLOW,
  );

  test(
    "the route answers 409 for a busy driver, a reason outside the list, another part, and a reason with no check step",
    async () => {
      const s = await setup({ mode: "red", seq: { "implement:repair": [{ implement: result(), silent: true }] } });
      await s.build();
      const v = () => s.t().version;
      expect(s.loop.resume(s.db, s.task, { version: v(), option: "repair", part: s.part().id + 1 })).toMatchObject({ status: 409 });
      expect(ask(s)).toMatchObject({ status: 202 });
      // The repair run hangs, so the driver works.
      expect(ask(s)).toMatchObject({ status: 409, error: "The build still ends its step. Try again when it ends." });
      expect(s.loop.stop(s.db, s.task, { version: v() }).status).toBe(200);
      await s.loop.idle(s.task);
      const set = (b: TaskBlocked) =>
        s.db.query("UPDATE task SET state = 'implementing', blocked_json = $b WHERE id = $id").run({ b: JSON.stringify(b), id: s.task });
      set({ kind: "error", cause: "run", step: null, text: "Needs you: the run failed." });
      expect(ask(s)).toMatchObject({ status: 409, error: "No failed setup or check of this part waits for a fix." });
      set({ kind: "red", cause: "checks", step: null, text: "Needs you: the checks stay red.", part: s.part().id });
      expect(ask(s)).toMatchObject({ status: 409, error: "The reason names no failed setup or check step." });
    },
    SLOW,
  );

  test(
    "backstop: the app puts back the tracked and untracked files that a Bash command of the repair run changed, keeps the build work and the command-made set, and saves a patch",
    async () => {
      // The check rewrites the tracked src/app.ts on every run, so that path is in the command-made set.
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, TODO, { path: "repo/README.md", text: "build readme\n" }], ticks: TICK }],
          "implement:repair": [
            {
              bash: [
                {
                  command: "make build",
                  files: [
                    { path: "repo/README.md", text: "bash readme\n" },
                    { path: "repo/sub/code.ts", text: "bash code\n" },
                    { path: "repo/src/app.ts", text: "bash stamp\n" },
                    { path: "repo/build.out", text: "out\n" },
                    { path: "repo/src/feature.ts", text: "bash feature\n" },
                  ],
                  output: "ok",
                },
              ],
              implement: result(),
            },
          ],
        },
      });
      writeFileSync(join(s.root, "stamp.ts"), STAMP);
      s.db.query("UPDATE repo_task_settings SET shell_mode = 'unrestricted', commands_json = $c").run({
        c: JSON.stringify([{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "stamp.ts")], timeoutSec: 60 }]),
      });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before" });
      const repo = (await s.wt()).repo;
      const stamp = readFileSync(join(repo, "src", "app.ts"), "utf8");
      await repair(s);
      expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("build readme\n");
      expect(readFileSync(join(repo, "sub", "code.ts"), "utf8")).toBe("sub/code.ts\n");
      expect(readFileSync(join(repo, "src", "app.ts"), "utf8")).toBe("bash stamp\n");
      expect(stamp.startsWith("stamp ")).toBe(true);
      // A new untracked file of the run goes, and an untracked file of the build gets its bytes back. The store goes after the run.
      expect(existsSync(join(repo, "build.out"))).toBe(false);
      expect(readFileSync(join(repo, "src", "feature.ts"), "utf8")).toBe(TODO.text);
      expect(existsSync(repairStore(s.dataDir, s.db, s.task, s.part().ord))).toBe(false);
      const row = repairs(s)[0] as Step;
      const file = `${row.id}.repair.patch`;
      expect(detail(row).notes).toContain(
        `The app put back 4 files that the run changed: README.md, build.out, src/feature.ts and 1 more. ${file} holds the changes.`,
      );
      expect(detail(row).patch).toBeNull();
      expect(detail(row).checked).toBe(true);
      const patch = readFileSync(patchFile(s.dataDir, s.db, s.task, row.id).replace(/\.patch$/, ".repair.patch"), "utf8");
      expect(patch).toContain("+bash readme");
      expect(patch).toContain("+bash code");
      expect(patch).toContain("+out");
      expect(patch).toContain("+bash feature");
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before", text: `${RED} ${NO_FIX}` });
    },
    SLOW,
  );

  test(
    "a repair run that reaches its turn cap runs once more as a new row, and the cap counts the click once",
    async () => {
      const s = await setup({ mode: "red", seq: { "implement:repair": [{ fixture: MAX_TURNS }, { implement: result() }] } });
      await s.build();
      await repair(s);
      const rows = repairs(s);
      expect(rows.map((x) => x.state)).toEqual(["failed", "ok"]);
      expect(detail(rows[1] as Step).repair).toMatchObject({ again: true, set: { cause: "red_before" } });
      expect(
        s.db
          .query("SELECT COUNT(*) AS n FROM task_step WHERE item = 'repair' AND json_extract(detail_json, '$.repair.again') IS NOT 1")
          .get(),
      ).toEqual({
        n: 1,
      });
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before", text: `${RED} ${NO_FIX}` });
    },
    SLOW,
  );

  test(
    "a repair run cut twice waits with stuck/turns; Continue runs it once more as a new row that the cap does not count",
    async () => {
      const cut = { fixture: MAX_TURNS };
      const s = await setup({ mode: "red", seq: { "implement:repair": [cut, cut, { implement: result() }] } });
      await s.build();
      await repair(s);
      const second = repairs(s)[1] as Step;
      expect(s.blocked()).toMatchObject({ kind: "stuck", cause: "turns", step: second.id });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const rows = repairs(s);
      expect(rows.map((x) => [x.state, detail(x).repair.again ?? false])).toEqual([
        ["failed", false],
        ["failed", true],
        ["ok", true],
      ]);
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before", text: `${RED} ${NO_FIX}` });
    },
    SLOW,
  );

  test(
    "an app restart cut a repair run: the recovery puts back its tracked and untracked files from the store, saves the patch, notes it, and keeps the work of the part",
    async () => {
      const readme = { path: "repo/README.md", text: "build readme\n" };
      const s = await setup({ mode: "red", seq: { "implement:build": [{ writes: [TEST_FILE, TODO, readme], ticks: TICK }] } });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before" });
      const { wt, step, store } = await cutRepair(s);
      // Bash commands of the run change a clean file, a file of the build, a new file, and an untracked file of the build. Then the app
      // stops, and the next start runs the recovery.
      writeFileSync(join(wt.repo, "sub", "code.ts"), "bash code\n");
      writeFileSync(join(wt.repo, "README.md"), "bash readme\n");
      writeFileSync(join(wt.repo, "check.cfg"), "skip = true\n");
      writeFileSync(join(wt.repo, "src", "feature.ts"), "bash feature\n");
      s.db.run("UPDATE task SET blocked_json = NULL WHERE id = ?", [s.task]);
      recoverTasks(s.db, Date.now(), s.dataDir);
      expect(readFileSync(join(wt.repo, "sub", "code.ts"), "utf8")).toBe("sub/code.ts\n");
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe(readme.text);
      expect(existsSync(join(wt.repo, "check.cfg"))).toBe(false);
      expect(readFileSync(join(wt.repo, "src", "feature.ts"), "utf8")).toBe(TODO.text);
      const row = s.steps().find((x) => x.id === step) as Step;
      const file = `${step}.repair.patch`;
      // The shell mode was Unrestricted, but nothing of the run stays, so Continue keeps the work of the part.
      expect(detail(row)).toMatchObject({
        checked: true,
        notes: [
          `The app put back 4 files that the run changed: README.md, check.cfg, src/feature.ts and 1 more. ${file} holds the changes.`,
          REPAIR_KEEP_NOTE,
        ],
      });
      const patch = readFileSync(patchFile(s.dataDir, s.db, s.task, step).replace(/\.patch$/, ".repair.patch"), "utf8");
      expect(patch).toContain("+bash code");
      expect(patch).toContain("+skip = true");
      expect(existsSync(store)).toBe(false);
    },
    SLOW,
  );

  test(
    "a repair on a built part in ready runs in the follow-up driver and gives the reason back; the task stays ready",
    async () => {
      const broken = (text: string) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = '${text}';\n` }] });
      const s = await setup({
        runLimits: { testFixTries: 1 },
        seq: {
          "implement:fix": [{ writes: [WORKS] }, broken("still broken")],
          "implement:instruct": [broken("broken")],
          "implement:repair": [{ implement: result() }],
        },
      });
      await s.build();
      // The part is built. A task waits in ready once its PR opened, as instruct.test.ts sets it.
      expect(s.part().state).toBe("self_reviewed");
      s.db.run("UPDATE task SET state = 'ready' WHERE id = ?", [s.task]);
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Rename the flag." }).status).toBeLessThan(300);
      await s.loop.idle(s.task);
      const before = s.blocked() as TaskBlocked;
      expect(before).toMatchObject({ kind: "red", cause: "checks" });
      await repair(s);
      expect(repairs(s).map((x) => x.state)).toEqual(["ok"]);
      expect(s.blocked()).toEqual({ ...before, text: `${before.text} ${NO_FIX}` });
      expect(s.t().state).toBe("ready");
    },
    SLOW,
  );

  test(
    "Start again and Skip through their routes go past a waiting repair row and cancel it",
    async () => {
      const s = await setup({ mode: "red" });
      await s.build();
      const add = () =>
        s.db.transaction(() =>
          insertStep(s.db, { task: s.task, part: s.part().id, kind: "fix", item: "repair", attempt: 1, state: "waiting" }, Date.now()),
        )();
      const rowOf = (id: number) => s.steps().find((x) => x.id === id) as Step;
      const a = add();
      expect(await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 200 });
      expect([rowOf(a).state, detail(rowOf(a)).notes]).toEqual(["cancelled", [REPAIR_STOPPED]]);
      await s.loop.idle(s.task);
      // Skip needs a task with several PRs.
      s.db.run("UPDATE task SET subtasks = 1 WHERE id = ?", [s.task]);
      const b = add();
      expect(await s.loop.skip(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 200 });
      expect([rowOf(b).state, detail(rowOf(b)).notes]).toEqual(["cancelled", [REPAIR_STOPPED, expect.stringMatching(MOVED)]]);
      await s.loop.idle(s.task);
    },
    SLOW,
  );

  test(
    "stopSends (Stop, Skip, Start again) and cancelRepairs end a waiting repair row with a note",
    async () => {
      const s = await setup({ mode: "red" });
      await s.build();
      const add = () =>
        s.db.transaction(() =>
          insertStep(s.db, { task: s.task, part: s.part().id, kind: "fix", item: "repair", attempt: 1, state: "waiting" }, Date.now()),
        )();
      const state = (id: number) => s.db.query("SELECT state, detail_json FROM task_step WHERE id = $id").get({ id }) as Step;
      const a = add();
      stopSends(s.db, s.task, null);
      expect([state(a).state, detail(state(a)).notes]).toEqual(["cancelled", [REPAIR_STOPPED]]);
      const b = add();
      cancelRepairs(s.db, s.task, s.part().id);
      expect(state(b).state).toBe("cancelled");
    },
    SLOW,
  );
});

// docs/plans/review-v2/fix-setup-checks.md part C2 (WP-FS5): a repair run proposes a command change. The app checks it (section 5.4),
// the task waits with the reason command, and only the user's Approve writes commands_json of the repository (section 6.3).
describe("command changes of a repair run (fix-setup-checks.md part C2)", () => {
  const GREEN = [process.execPath, "-e", "console.log('1 pass')"];
  const WHY = "The approved test command reads a mode file that the part repo does not have.";
  const proposal = (o: Record<string, unknown> = {}) => ({
    id: "t",
    kind: "test",
    name: "test",
    argv: GREEN,
    timeoutSec: 120,
    why: WHY,
    ...o,
  });
  const proposing = (...changes: Record<string, unknown>[]) => ({ implement: { ...echoImplement(), commandChange: changes } });
  // task-commands.md R4: Approve writes the list of the task. Before it, the task of the fixture reads the defaults.
  const commands = (s: S) => taskCommands(s.db, s.task);
  const decide = (s: S, step: number, ...choices: ("approve" | "discard")[]) =>
    s.loop.commands(s.db, s.task, step, { version: s.t().version, decisions: choices.map((choice, n) => ({ n, choice })) });
  const dtoOf = (s: S): TaskDto => taskDto(s.db, s.t());
  const decisions = (x: Step) => (detail(x).proposals as { decision: string }[]).map((p) => p.decision);

  test(
    "a proposal for the test argv gives the reason command; an app restart keeps it; Approve writes commands_json, and the gate runs green with the new argv",
    async () => {
      const s = await setup({ mode: "red", seq: { "implement:repair": [proposing(proposal())] } });
      await s.build();
      const old = commands(s)[0] as TaskCommand;
      await repair(s);
      const row = repairs(s)[0] as Step;
      expect(s.blocked()).toEqual({ kind: "command", step: row.id, text: COMMAND_TEXT });
      expect(detail(row).proposals).toEqual([{ ...proposal(), old: { argv: old.argv, timeoutSec: old.timeoutSec }, decision: "open" }]);
      expect(detail(row).notes).not.toContain(NO_FIX);
      expect(dtoOf(s).commandAsk).toEqual({ step: row.id, proposals: [{ ...detail(row).proposals[0], stale: false }] });
      const call = repairCalls(s)[0] as Call;
      expect(call.stdin).toContain(
        "For command, propose the full new argument list in commandChange, with the command ID, the time limit, and why.",
      );
      expect(call.stdin).toContain(
        "A proposed command may not name a file in ./scratch, ./context, or ./out, or a file that this task changed.",
      );
      expect(call.argv[call.argv.indexOf("--json-schema") + 1]).toContain('"commandChange"');
      // Nothing changed the commands yet, and the form comes first.
      expect(commands(s)).toEqual([old]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({
        status: 409,
        error: "Approve or discard each command change first.",
      });
      expect(ask(s)).toMatchObject({ status: 409, error: "No failed setup or check of this part waits for a fix." });
      // An app restart in the state open keeps the reason and the open change.
      recoverTasks(s.db, Date.now(), s.dataDir);
      expect(s.blocked()).toEqual({ kind: "command", step: row.id, text: COMMAND_TEXT });
      expect(decide(s, row.id, "approve")).toMatchObject({ status: 202 });
      await s.loop.idle(s.task);
      expect(commands(s)).toEqual([{ ...old, argv: GREEN, timeoutSec: 120 }]);
      expect(decisions(repairs(s)[0] as Step)).toEqual(["approved"]);
      const gate = gates(s).at(-1) as Step;
      expect(gate.id).toBeGreaterThan(row.id);
      expect([gate.state, detail(gate).commands.map((x: { argv: string[] }) => x.argv)]).toEqual(["ok", [GREEN]]);
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      // Approve kept the work of the part: the build ran once, and its file is in the part.
      expect(s.runCalls().filter((c) => s.modeOf(c) === "build")).toHaveLength(1);
      expect(readFileSync(join((await s.wt()).repo, "src", "feature.ts"), "utf8")).toBe(TODO.text);
    },
    SLOW,
  );

  test(
    "the route: a stale version, another step, a bad choice list, a stale old, and Continue give 409 or 400 and change nothing; Discard of all gives back the reason before",
    async () => {
      const add = proposal({ id: null, kind: "setup", name: "generate", argv: [process.execPath, "-e", "0"] });
      const s = await setup({ mode: "red", seq: { "implement:repair": [proposing(proposal(), add)] } });
      await s.build();
      const before = s.blocked() as TaskBlocked;
      await repair(s);
      const row = repairs(s)[0] as Step;
      expect(s.blocked()).toEqual({ kind: "command", step: row.id, text: COMMAND_TEXT });
      const v = s.t().version;
      const send = (step: number, d: { n: number; choice: "approve" | "discard" }[], version = s.t().version) =>
        s.loop.commands(s.db, s.task, step, { version, decisions: d });
      expect(send(row.id, [{ n: 0, choice: "approve" }], v - 1)).toMatchObject({ status: 409 });
      expect(send(row.id - 1, [{ n: 0, choice: "approve" }])).toMatchObject({
        status: 409,
        error: "No command change waits for this step.",
      });
      expect(send(row.id, [{ n: 0, choice: "approve" }])).toMatchObject({ status: 400, error: "Pick Approve or Discard for each change." });
      // A repeated n gives 400 also when the other entries name each change.
      expect(
        send(row.id, [
          { n: 0, choice: "approve" },
          { n: 1, choice: "discard" },
          { n: 0, choice: "discard" },
        ]),
      ).toMatchObject({ status: 400, error: "Each change takes one choice." });
      expect(
        send(row.id, [
          { n: 0, choice: "approve" },
          { n: 2, choice: "discard" },
        ]),
      ).toMatchObject({ status: 400, error: "Claude proposed no change 3." });
      // The route checks the input with zod: n out of range, an unknown choice, and an empty list give 400. A stale version gives 409.
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const post = async (body: unknown) => {
        const r = await app.request(`${ORIGIN}/api/tasks/${s.task}/commands/${row.id}`, {
          method: "POST",
          headers: HEADERS,
          body: JSON.stringify(body),
        });
        return r.status;
      };
      expect(await post({ version: v, decisions: [{ n: 3, choice: "approve" }] })).toBe(400);
      expect(await post({ version: v, decisions: [{ n: 0, choice: "run" }] })).toBe(400);
      expect(await post({ version: v, decisions: [] })).toBe(400);
      expect(
        await post({
          version: v - 1,
          decisions: [
            { n: 0, choice: "approve" },
            { n: 1, choice: "approve" },
          ],
        }),
      ).toBe(409);
      // Settings, Repository commands and rules changes the test command. The change is stale now: the form says so, and Approve gives 409.
      const edited = commands(s).map((c) => (c.id === "t" ? { ...c, timeoutSec: 90 } : c));
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(edited) });
      expect(dtoOf(s).commandAsk?.proposals.map((p) => p.stale)).toEqual([true, false]);
      expect(
        send(row.id, [
          { n: 0, choice: "approve" },
          { n: 1, choice: "approve" },
        ]),
      ).toMatchObject({ status: 409, error: STALE_PROPOSAL });
      expect(decisions(repairs(s)[0] as Step)).toEqual(["open", "open"]);
      expect(commands(s)).toEqual(edited);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({ status: 409 });
      // Discard of each change gives back the reason before the click. The commands stay as the user left them.
      expect(
        send(row.id, [
          { n: 0, choice: "discard" },
          { n: 1, choice: "discard" },
        ]),
      ).toMatchObject({ status: 200 });
      expect(s.blocked()).toEqual(before);
      expect(decisions(repairs(s)[0] as Step)).toEqual(["discarded", "discarded"]);
      expect(commands(s)).toEqual(edited);
      expect(dtoOf(s).commandAsk).toBeNull();
      // A decided change takes no second choice.
      expect(
        send(row.id, [
          { n: 0, choice: "discard" },
          { n: 1, choice: "discard" },
        ]),
      ).toMatchObject({ status: 409 });
    },
    SLOW,
  );

  test(
    "Approve of a new setup command adds it with the first free ID; setup runs before the gate, and a mixed choice applies the Approve",
    async () => {
      const add = proposal({
        id: null,
        kind: "setup",
        name: "generate",
        argv: [process.execPath, "-e", "console.log('generated')"],
        timeoutSec: 300,
      });
      const s = await setup({ mode: "red", seq: { "implement:repair": [proposing(add, proposal({ argv: [...GREEN, "--bail"] }))] } });
      await s.build();
      await repair(s);
      const row = repairs(s)[0] as Step;
      expect(decide(s, row.id, "approve", "discard")).toMatchObject({ status: 202 });
      await s.loop.idle(s.task);
      expect(commands(s).map((c) => [c.id, c.name, c.kind])).toEqual([
        ["cmd1", "generate", "setup"],
        ["t", "test", "test"],
      ]);
      expect(decisions(repairs(s)[0] as Step)).toEqual(["approved", "discarded"]);
      const after = s.flow().slice(s.flow().indexOf("fix:repair:ok") + 1);
      expect(after[0]).toBe("check:setup:ok");
      // The test command did not change, so the gate stays red on the base command, and the fix runs follow.
      expect(after).toContain("check:checks:failed");
    },
    SLOW,
  );

  test(
    "each refusal of section 5.4 drops the change with a note, and nothing usable gives back the reason before",
    async () => {
      const s = await setup({ mode: "red" });
      // The approved argv names the temp folder of the test, so the scenario comes after the setup.
      const same = { argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 };
      // The build changes the tracked README.md and adds the untracked src/feature.ts.
      s.scenario({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, TODO, { path: "repo/README.md", text: "changed\n" }], ticks: TICK }],
          "implement:repair": [
            proposing(
              proposal({ id: "x" }),
              proposal({ argv: [process.execPath, "../scratch/fix.ts"] }),
              proposal({ argv: ["./README.md"] }),
            ),
            proposing(proposal({ argv: ["rl-no-such-program-fs5"] }), proposal(same), proposal({ id: null, kind: "setup", name: "test" })),
            proposing(proposal({ argv: ["src/feature.ts"] })),
          ],
        },
      });
      await s.build();
      const before = s.blocked() as TaskBlocked;
      const notes = async (n: number) => {
        await repair(s);
        expect(s.blocked()).toEqual({ ...before, text: `${RED} ${NO_FIX}` });
        const row = repairs(s)[n] as Step;
        expect(detail(row).proposals).toEqual([]);
        return detail(row).notes as string[];
      };
      const refused = (what: string, why: string) => `Claude proposed a change to ${what}. The app refused it: ${why}`;
      expect(await notes(0)).toEqual(
        expect.arrayContaining([
          refused("command x", "no approved command has this ID."),
          refused("command t", "../scratch/fix.ts names a path in the task folder outside repo/."),
          refused("command t", "./README.md is a file that this task added or changed."),
          NO_FIX,
        ]),
      );
      expect(await notes(1)).toEqual(
        expect.arrayContaining([
          refused("command t", "The command rl-no-such-program-fs5 is not found."),
          refused("command t", "the argument list and the time limit equal the approved ones."),
          refused('a new setup command "test"', "Two commands have the name test. Give each command its own name."),
        ]),
      );
      expect(await notes(2)).toEqual(
        expect.arrayContaining([refused("command t", "src/feature.ts is not a file that git tracks in the repository.")]),
      );
    },
    SLOW,
  );

  test(
    "a command change from a fix run is dropped with a note, and the build goes on",
    async () => {
      const s = await setup({
        seq: { "implement:fix": [{ writes: [WORKS], implement: { ...echoImplement(), commandChange: [proposal()] } }] },
      });
      const old = commands(s);
      await s.build();
      const fix = s.steps().find((x) => x.kind === "fix") as Step;
      expect(detail(fix).notes).toContain(COMMAND_DROPPED);
      expect(detail(fix).proposals).toEqual([]);
      expect(commands(s)).toEqual(old);
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "Stop drops an open change with a note; a Stop between the run end and the reason drops the changes too",
    async () => {
      const s = await setup({
        mode: "red",
        runLimits: { testFixTries: 1 },
        seq: { "implement:repair": [proposing(proposal()), proposing(proposal())] },
      });
      await s.build();
      const old = commands(s);
      await repair(s);
      const row = repairs(s)[0] as Step;
      expect(s.loop.stop(s.db, s.task, { version: s.t().version })).toMatchObject({ status: 200 });
      expect(decisions(repairs(s)[0] as Step)).toEqual(["discarded"]);
      expect(detail(repairs(s)[0] as Step).notes).toContain(PROPOSALS_DROPPED);
      expect(dtoOf(s).commandAsk).toBeNull();
      expect(decide(s, row.id, "approve")).toMatchObject({ status: 409 });
      expect(commands(s)).toEqual(old);
      // Continue builds again with the approved commands. red_before came once, so the one fix try runs, and the checks stay red.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({ status: 200 });
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "checks" });
      expect(gates(s).at(-1) && detail(gates(s).at(-1) as Step).commands[0].argv).toEqual(old[0]?.argv);
      // The second repair run ends, and a Stop comes before the loop sets the reason.
      const broadcast = s.live.broadcast;
      let stopped = false;
      s.live.broadcast = (event, data) => {
        broadcast(event, data);
        const second = repairs(s)[1];
        if (!stopped && second?.state === "ok") {
          stopped = true;
          s.loop.stop(s.db, s.task, { version: s.t().version });
        }
      };
      await repair(s);
      s.live.broadcast = broadcast;
      expect(stopped).toBe(true);
      const second = repairs(s)[1] as Step;
      expect([s.t().state, s.blocked()]).toEqual(["stopped", null]);
      expect(decisions(second)).toEqual(["discarded"]);
      expect(detail(second).notes).toContain(PROPOSALS_DROPPED);
    },
    SLOW,
  );

  test(
    "a proposal of the third run at REPAIR_MAX still gives the reason command; Discard gives back the reason before, and the cap stays",
    async () => {
      const none = { implement: result() };
      const s = await setup({ mode: "red", seq: { "implement:repair": [none, none, proposing(proposal())] } });
      await s.build();
      const before = s.blocked() as TaskBlocked;
      await repair(s);
      await repair(s);
      await repair(s);
      const third = repairs(s)[2] as Step;
      expect(s.blocked()).toEqual({ kind: "command", step: third.id, text: COMMAND_TEXT });
      expect(decide(s, third.id, "discard")).toMatchObject({ status: 200 });
      // The reason before of the third run is the reason before the first click, because the texts do not pile up.
      expect(s.blocked()).toEqual(before);
      expect(ask(s)).toMatchObject({ status: 409, error: REPAIR_CAP });
    },
    SLOW,
  );

  test(
    "Start again and Skip through their routes drop an open change of the part with a note",
    async () => {
      const s = await setup({ mode: "red" });
      await s.build();
      const old = commands(s)[0] as TaskCommand;
      // A repair row with one open change, as a repair run leaves it.
      const add = () =>
        s.db.transaction(() => {
          const id = insertStep(
            s.db,
            { task: s.task, part: s.part().id, kind: "fix", item: "repair", attempt: 1, state: "ok" },
            Date.now(),
          );
          patchStep(s.db, id, {
            proposals: [
              { ...old, argv: GREEN, timeoutSec: 120, why: WHY, old: { argv: old.argv, timeoutSec: old.timeoutSec }, decision: "open" },
            ],
          });
          return id;
        })();
      const rowOf = (id: number) => s.steps().find((x) => x.id === id) as Step;
      const a = add();
      expect(await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 200 });
      expect([decisions(rowOf(a)), detail(rowOf(a)).notes]).toEqual([["discarded"], [PROPOSALS_DROPPED]]);
      await s.loop.idle(s.task);
      // Skip needs a task with several PRs.
      s.db.run("UPDATE task SET subtasks = 1 WHERE id = ?", [s.task]);
      const b = add();
      expect(await s.loop.skip(s.db, s.task, s.part().id, { version: s.t().version })).toMatchObject({ status: 200 });
      expect([decisions(rowOf(b)), detail(rowOf(b)).notes]).toEqual([["discarded"], [PROPOSALS_DROPPED, expect.stringMatching(MOVED)]]);
      await s.loop.idle(s.task);
      expect(commands(s)).toEqual([old]);
    },
    SLOW,
  );

  test(
    "Close of a ready task drops an open change with a note",
    async () => {
      const s = await setup({ mode: "red", seq: { "implement:repair": [proposing(proposal())] } });
      await s.build();
      await repair(s);
      const row = repairs(s)[0] as Step;
      s.db.run("UPDATE task SET state = 'ready' WHERE id = ?", [s.task]);
      expect(advance(s.db, { task: s.task, version: s.t().version }, { type: "CLOSE" })).toMatchObject({ status: 200, state: "done" });
      expect(decisions(repairs(s)[0] as Step)).toEqual(["discarded"]);
      expect(detail(repairs(s)[0] as Step).notes).toContain(PROPOSALS_DROPPED);
      expect(decide(s, row.id, "approve")).toMatchObject({ status: 409 });
    },
    SLOW,
  );

  test(
    "an app restart after the Approve commit and before the driver: the recovery sets error/restart, and Continue runs the gate with the new argv",
    async () => {
      const s = await setup({ mode: "red", seq: { "implement:repair": [proposing(proposal())] } });
      await s.build();
      await repair(s);
      const row = repairs(s)[0] as Step;
      // The writes of the Approve transaction, with no driver after them.
      const d = detail(row);
      s.db.transaction(() => {
        s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
          c: JSON.stringify(commands(s).map((c) => (c.id === "t" ? { ...c, argv: GREEN, timeoutSec: 120 } : c))),
        });
        s.db.query("UPDATE task_step SET detail_json = $d WHERE id = $id").run({
          id: row.id,
          d: JSON.stringify({ ...d, proposals: d.proposals.map((p: object) => ({ ...p, decision: "approved" })) }),
        });
        s.db.run("UPDATE task SET blocked_json = NULL, version = version + 1 WHERE id = ?", [s.task]);
      })();
      recoverTasks(s.db, Date.now(), s.dataDir);
      expect(s.blocked()).toMatchObject({ kind: "error", cause: "restart" });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({ status: 200 });
      await s.loop.idle(s.task);
      const gate = gates(s).at(-1) as Step;
      expect([gate.state, detail(gate).commands.map((x: { argv: string[] }) => x.argv)]).toEqual(["ok", [GREEN]]);
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "Approve on a built part in ready runs the gate in the follow-up driver; the task stays ready with no reason",
    async () => {
      const broken = (text: string) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = '${text}';\n` }] });
      const s = await setup({
        runLimits: { testFixTries: 1 },
        seq: {
          "implement:fix": [{ writes: [WORKS] }, broken("still broken")],
          "implement:instruct": [broken("broken")],
          "implement:repair": [proposing(proposal())],
        },
      });
      await s.build();
      s.db.run("UPDATE task SET state = 'ready' WHERE id = ?", [s.task]);
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Rename the flag." }).status).toBeLessThan(300);
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "checks" });
      await repair(s);
      const row = repairs(s)[0] as Step;
      expect(s.blocked()).toEqual({ kind: "command", step: row.id, text: COMMAND_TEXT });
      expect(decide(s, row.id, "approve")).toMatchObject({ status: 202 });
      await s.loop.idle(s.task);
      const gate = gates(s).at(-1) as Step;
      expect(gate.id).toBeGreaterThan(row.id);
      expect([gate.state, detail(gate).commands.map((x: { argv: string[] }) => x.argv)]).toEqual(["ok", [GREEN]]);
      expect([s.t().state, s.blocked()]).toEqual(["ready", null]);
    },
    SLOW,
  );
});

// spec.md AC-PRG142. during: the user makes the link while the run works, so the copies from before the run come back to the worktree.
for (const when of ["before", "during"])
  test(
    `AC-PRG142: a repair run writes nothing in the target of a link that the user made ${when} the run`,
    async () => {
      const s = await setup({
        mode: "red",
        main: { "docs/a.md": "a\n", "docs/b.md": "b\n" },
        seq: { "implement:repair": [{ implement: result(), delayMs: 4000 }] },
      });
      await s.build();
      const { repo } = await s.wt();
      const own = join(s.root, "own-docs");
      const link = () => {
        renameSync(join(repo, "docs"), own);
        symlinkSync(own, join(repo, "docs"), "junction");
      };
      if (when === "before") link();
      else writeFileSync(join(repo, "docs", "b.md"), "work of the part\n");
      const n = s.runCalls().length;
      expect(ask(s)).toMatchObject({ status: 202 });
      await until(() => s.runCalls().length > n);
      if (when === "during") link();
      writeFileSync(join(own, "a.md"), "my edit\n");
      await s.loop.idle(s.task);
      const mine = when === "before" ? "b\n" : "work of the part\n";
      expect([readFileSync(join(own, "a.md"), "utf8"), readFileSync(join(own, "b.md"), "utf8")]).toEqual(["my edit\n", mine]);
      // The folder is a real one again, with every file.
      expect([lstatSync(join(repo, "docs")).isSymbolicLink(), readdirSync(join(repo, "docs")).sort()]).toEqual([false, ["a.md", "b.md"]]);
      expect([readFileSync(join(repo, "docs", "a.md"), "utf8"), readFileSync(join(repo, "docs", "b.md"), "utf8")]).toEqual(["a\n", mine]);
      expect(detail(repairs(s)[0] as Step).notes.join(" ")).toContain(`It points to "${own}", and the files there stay.`);
    },
    SLOW,
  );

test(
  "AC-PRG149: a second put-back of a cut repair run keeps the patch of the first one, and the note and the error name each patch",
  async () => {
    const s = await setup({ mode: "red" });
    await s.build();
    const { wt, step, store } = await cutRepair(s);
    const again = join(s.root, "store");
    cpSync(store, again, { recursive: true });
    const feature = join(wt.repo, "src", "feature.ts");
    const patches = join(wt.dir, "..", "patches");
    const recover = () => {
      s.db.run("UPDATE task SET blocked_json = NULL WHERE id = ?", [s.task]);
      s.db.run("BEGIN");
      recoverTasks(s.db, Date.now(), s.dataDir);
      const row = s.steps().find((x) => x.id === step) as Step;
      const { notes } = detail(row);
      // The app ends before the commit of the recovery.
      s.db.run("ROLLBACK");
      cpSync(again, store, { recursive: true });
      return notes.join(" ");
    };
    writeFileSync(join(wt.repo, "mine.txt"), "MY EDIT A\n");
    expect(recover()).toContain(`${step}.repair.patch holds the changes.`);
    writeFileSync(feature, "MY EDIT B\n");
    expect(recover()).toContain(`${step}.repair.1.patch, ${step}.repair.patch hold the changes.`);
    expect(readFileSync(join(patches, `${step}.repair.patch`), "utf8")).toContain("+MY EDIT A");
    expect(readFileSync(join(patches, `${step}.repair.1.patch`), "utf8")).toContain("+MY EDIT B");
    // The copy of the file does not come back. The error names the patches.
    rmSync(feature);
    for (const x of [store, again]) rmSync(join(x, "files", "0", "src", "feature.ts"));
    expect(recover()).toMatch(/could not put back the files.*repair\.patch hold the changes\./);
  },
  SLOW,
);
