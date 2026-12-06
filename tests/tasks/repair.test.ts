// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/fix-setup-checks.md part C1 (WP-FS4): "Let Claude find a fix" starts a read-only repair run on a failed setup
// or check. The run has no Edit and no Write tool, and the app puts back each tracked file that it changed. The outcomes follow the
// order of section 5.2. The fake CLI writes the files, and bun scripts stand in for the approved commands.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snapGit, stopGit } from "../../src/server/tasks/gitstate";
import { cutJson, insertStep, REPAIR_KEEP_NOTE, repairStore, snapRepair } from "../../src/server/tasks/implement";
import { NO_FIX, REPAIR_CAP, REPAIR_QUOTE_LOST } from "../../src/server/tasks/loop";
import { cancelRepairs, REPAIR_STOPPED, recoverTasks, stopSends } from "../../src/server/tasks/tasks";
import { ignoredSnapshot, patchFile } from "../../src/server/tasks/worktree";
import type { TaskBlocked } from "../../src/shared/task";
import { echoImplement } from "../support/fake-claude";
import { type Call, cleanupAll, MAX_TURNS, SLOW, type Step, setup, TEST_FILE, TICK, TODO, WORKS } from "./loop-fixture";

for (const m of ["loop", "implement", "tasks"])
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
      expect(call.context["step.md"]).toContain(`- t (test) test: \`${process.execPath} ${join(s.root, "check.ts")}\`, time limit 1 min`);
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
      expect([rowOf(b).state, detail(rowOf(b)).notes]).toEqual(["cancelled", [REPAIR_STOPPED]]);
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
