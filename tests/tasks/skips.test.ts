// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Skip for this part" on a red check (docs/plans/review-v2/skip-check.md, C1 to C10, C12, C13). skip-lines.test.ts holds the
// comparison of the outputs, and grant-guards.test.ts holds C11.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { partSkips } from "../../src/server/tasks/skips";
import { recoverTasks, taskDto } from "../../src/server/tasks/tasks";
import { type StepDetail, stepDetail } from "../../src/shared/task";
import { CLEAN, cleanupAll, FIXED, QUESTION, SLOW, setup, TEST_FILE, TICK, WORKS } from "./loop-fixture";

afterEach(cleanupAll);

console.log(`skips.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/skips", import.meta.dir)}`);

type Cmd = StepDetail["commands"][number];

// The first line of say-<id>.txt is the exit code, or "sleep". The rest is the output. Each run adds a line to ran.log. The part base has
// no test file, so its checks pass there, or say base-<id>.txt.
const SAY = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const id = process.argv[2];
const base = !existsSync("tests/feature.test.ts");
const say = existsSync(join(import.meta.dir, "base-" + id + ".txt")) && base ? "base-" : "say-";
if (base && say === "say-" && !existsSync(join(import.meta.dir, "red-base"))) process.exit(0);
appendFileSync(join(import.meta.dir, "ran.log"), id + "\\n");
const [end, ...text] = readFileSync(join(import.meta.dir, say + id + ".txt"), "utf8").split("\\n");
if (text.length) console.log(text.join("\\n"));
if (end === "sleep") await Bun.sleep(60_000);
if (existsSync(join(import.meta.dir, "stamp"))) await Bun.write("stamp.txt", crypto.randomUUID());
process.exit(Number(end));
`;
const OLD = "1\n(fail) loads the file [1.00ms]\n 1 fail";
const NEW = `${OLD}\n(fail) saves the file [1.00ms]`;
const GREEN = "0\n 2 pass";
type Command = { id: string; name: string; kind: string; argv?: string[]; timeoutSec?: number };
const list: Command[] = [
  { id: "u", name: "Unit tests", kind: "test" },
  { id: "l", name: "Lint", kind: "lint" },
];

async function start(say: Record<string, string>, o: Parameters<typeof setup>[0] & { commands?: Command[] } = {}) {
  const { commands = list, ...rest } = o;
  const s = await setup({
    runLimits: { testFixTries: 1 },
    ...rest,
    seq: {
      "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
      "implement:fix": [{ writes: [FIXED] }],
      review: [{ review: CLEAN }],
      ...o.seq,
    },
  });
  writeFileSync(join(s.root, "say.ts"), SAY);
  const tell = (id: string, text: string) => writeFileSync(join(s.root, `say-${id}.txt`), text);
  for (const c of commands) tell(c.id, say[c.id] ?? GREEN);
  const setCommands = (all: typeof commands) =>
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
      c: JSON.stringify(all.map((c) => ({ argv: [process.execPath, join(s.root, "say.ts"), c.id], timeoutSec: 60, ...c }))),
    });
  setCommands(commands);
  const click = (command: string, skip = true, step = s.blocked()?.step) =>
    s.loop.skipCheck(s.db, s.task, s.part().id, { version: s.t().version, command, skip, ...(skip && { step: step ?? 1 }) });
  const go = async (command: string, skip = true) => {
    const r = click(command, skip);
    expect(r.status).toBe(202);
    await s.loop.idle(s.task);
  };
  const resume = async (o: Record<string, unknown> = {}) => {
    const r = s.loop.resume(s.db, s.task, { version: s.t().version, ...o } as Parameters<typeof s.loop.resume>[2]);
    expect([200, 202]).toContain(r.status);
    await s.loop.idle(s.task);
  };
  const instruct = async (text = "Do it.") => {
    const r = s.loop.instruct(s.db, s.task, { version: s.t().version, text } as Parameters<typeof s.loop.instruct>[2]);
    expect(r.status).toBe(202);
    await s.loop.idle(s.task);
  };
  // The gate rows, oldest first.
  const gates = () => s.steps().filter((x) => x.kind === "check" && x.item !== "base" && x.item !== "setup");
  const last = () => {
    const row = gates().at(-1) as ReturnType<typeof gates>[number];
    const d = stepDetail.parse(JSON.parse(row.detail_json));
    return { ...row, d, of: (id: string) => d.commands.find((c) => c.id === id) as Cmd };
  };
  const reason = () => {
    const b = s.blocked();
    return b && `${b.kind}/${b.cause}`;
  };
  const fixes = () => s.flow().filter((f) => f.startsWith("fix:")).length;
  const notes = () => s.steps().flatMap((x) => stepDetail.parse(JSON.parse(x.detail_json)).notes);
  const dtoSkips = () => taskDto(s.db, s.t()).parts[0]?.skips;
  const alive = () => [...partSkips(s.db, s.task, s.part().id).keys()];
  return { ...s, tell, setCommands, click, go, resume, instruct, gates, last, reason, fixes, notes, dtoSkips, alive };
}
// A part that stopped with red/checks after its one fix run.
async function red(say: Record<string, string> = { u: OLD }, o?: Parameters<typeof start>[1]) {
  const s = await start(say, o);
  await s.build();
  expect([s.reason(), s.fixes()]).toEqual(["red/checks", 1]);
  return s;
}
// A built part with a skip of the unit tests.
async function skipped(o?: Parameters<typeof start>[1]) {
  const s = await red({ u: OLD }, o);
  await s.go("u");
  expect([s.part().state, s.blocked(), s.alive()]).toEqual(["self_reviewed", null, ["u"]]);
  return s;
}

describe("Skip for this part", () => {
  test(
    "C1: the skip of the only red check runs the checks once more, commits, and starts the own review, with no fix run",
    async () => {
      const s = await red();
      const before = s.gates().length;
      const r = s.click("u");
      expect([r.status, "task" in r && r.task?.blocked]).toEqual([202, null]);
      // A double click has the old version.
      expect(s.loop.skipCheck(s.db, s.task, s.part().id, { version: s.t().version - 1, command: "u", skip: true, step: 1 }).status).toBe(
        409,
      );
      await s.loop.idle(s.task);
      expect({ gates: s.gates().length - before, fixes: s.fixes(), state: s.part().state, reason: s.blocked() }).toEqual({
        gates: 1,
        fixes: 1,
        state: "self_reviewed",
        reason: null,
      });
      expect(s.last().state).toBe("ok");
      expect(s.last().of("u")).toMatchObject({ exit: 1, userSkip: true, before: "same" });
      expect(s.last().of("l").userSkip).toBeUndefined();
      expect(s.flow().some((f) => f === "review:review:ok")).toBe(true);
      expect(s.notes().filter((n) => n.includes("skip"))).toEqual(["You skipped Unit tests for this part."]);
      expect(s.dtoSkips()).toEqual([{ command: "u", name: "Unit tests", notRun: [] }]);
      // The baseline file of the next run names it.
      s.scenario({ seq: { "implement:instruct": [{ writes: [FIXED] }], review: [{ review: CLEAN }] } });
      await s.instruct();
      const file = s.runCalls().findLast((c) => s.modeOf(c) === "instruct")?.context["baseline.md"] ?? "";
      expect(file).toContain("# Checks whose failure the user skipped");
      expect(file).toMatch(/- Unit tests: `.*`\. Do not change code for this failure\./);
    },
    SLOW,
  );

  test(
    "C2: with two red checks, the first skip starts nothing, and the second starts the checks",
    async () => {
      const s = await red({ u: OLD, l: "1\nerror: a rule" });
      const before = s.flow();
      expect(s.click("u").status).toBe(202);
      expect([s.loop.running(s.task), s.reason(), s.flow()]).toEqual([false, "red/checks", before]);
      expect(s.last().of("u").userSkip).toBe(true);
      // The same check has no second skip.
      expect(s.click("u").status).toBe(409);
      await s.go("l");
      expect([s.part().state, s.fixes(), s.alive().sort()]).toEqual(["self_reviewed", 1, ["l", "u"]]);
    },
    SLOW,
  );

  test(
    "S7: a skip beside another red check leaves its failure out of the fix run",
    async () => {
      const s = await red({ u: OLD, l: "1\nerror: a rule" });
      expect(s.click("u").status).toBe(202);
      await s.resume();
      const file = s.runCalls().findLast((c) => s.modeOf(c) === "fix")?.context["failure.md"] ?? "";
      expect([s.fixes(), file.includes("## Lint"), file.includes("## Unit tests")]).toEqual([2, true, false]);
      expect([s.reason(), s.blocked()?.text.includes("Unit tests")]).toEqual(["question/no_change", false]);
    },
    SLOW,
  );

  test(
    "C3, C5, and C7: a new error line of Claude's change starts the fix runs, a smaller failure stays skipped, and a green run ends the skip",
    async () => {
      const s = await skipped();
      s.scenario({
        seq: {
          "implement:instruct": [{ writes: [WORKS] }, { writes: [WORKS] }, { writes: [FIXED] }],
          // The first fix run of the part counts too.
          "implement:fix": [{ writes: [FIXED] }, { writes: [FIXED] }, { writes: [WORKS] }],
          review: [{ review: CLEAN }],
        },
      });
      const fixes = s.fixes();
      s.tell("u", NEW);
      await s.instruct();
      expect([s.reason(), s.fixes() - fixes, s.last().state]).toEqual(["red/checks", 1, "failed"]);
      expect(s.last().of("u")).toMatchObject({ before: "other" });
      expect(s.last().of("u").userSkip).toBeUndefined();
      // failure.md has only the new line.
      const file = s.runCalls().findLast((c) => s.modeOf(c) === "fix")?.context["failure.md"] ?? "";
      expect([file.includes("saves the file"), file.includes("loads the file")]).toEqual([true, false]);
      expect(file).toContain("Do not change code for that failure. Only the new lines are here.");
      // S6: the skip counts again when the new error is gone. C5: also with fewer lines and the same exit code.
      expect(s.alive()).toEqual(["u"]);
      s.tell("u", "1\n(fail) loads the file [7.00ms]");
      await s.resume({ option: "checks" });
      expect([s.blocked(), s.last().of("u").before]).toEqual([null, "same"]);
      s.tell("u", GREEN);
      await s.instruct();
      expect([s.blocked(), s.last().of("u").before, s.alive(), s.dtoSkips()]).toEqual([null, "passed", [], undefined]);
      expect(s.notes()).toContain("Unit tests passed, so its skip ended.");
      s.tell("u", OLD);
      await s.instruct();
      expect([s.reason(), s.last().of("u").before]).toEqual(["red/checks", undefined]);
    },
    SLOW,
  );

  test(
    "C4 and C13: a new failure right after the click stops the part with no fix run",
    async () => {
      const s = await red();
      s.tell("u", `${OLD}\n(fail) loads the file [1.00ms]`);
      await s.go("u");
      expect([s.reason(), s.fixes(), s.last().of("u").before]).toEqual(["red/checks", 1, "other"]);
      // The new failure is a red check of its own, so it can get the skip.
      await s.go("u");
      expect([s.part().state, s.blocked(), s.fixes()]).toEqual(["self_reviewed", null, 1]);
    },
    SLOW,
  );

  test(
    "C6: a check that names no failure stays skipped only until the next Claude step, and the row says unsure",
    async () => {
      const s = await red({ u: "3\nThe check says no." });
      await s.go("u");
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(s.last().of("u")).toMatchObject({ userSkip: true, before: "same", unsure: true });
      await s.resume({ option: "checks", part: s.part().id });
      expect([s.blocked(), s.last().of("u").before]).toEqual([null, "same"]);
      s.scenario({
        seq: { "implement:instruct": [{ writes: [WORKS] }], "implement:fix": [{ writes: [FIXED] }], review: [{ review: CLEAN }] },
      });
      await s.instruct();
      expect([s.reason(), s.last().of("u").unsure, s.last().of("u").userSkip]).toEqual(["red/checks", true, undefined]);
      const file = s.runCalls().findLast((c) => s.modeOf(c) === "fix")?.context["failure.md"] ?? "";
      expect([file.includes("The check says no."), file.includes("The app cannot tell which lines are new.")]).toEqual([true, true]);
    },
    SLOW,
  );

  test(
    "C6: a change by hand ends a skip that the app cannot compare; a commit and the files of the checks do not",
    async () => {
      const s = await start({ u: "3\nThe check says no." });
      writeFileSync(join(s.root, "stamp"), "");
      await s.build();
      const again = async () => {
        await s.resume({ option: "checks", part: s.part().id });
        const { userSkip, before, unsure } = s.last().of("u");
        return [s.reason(), userSkip, before, unsure];
      };
      const holds = [null, true, "same", true];
      const repo = (await s.wt()).repo;
      await s.go("u");
      expect(await again()).toEqual(holds);
      expect(await again()).toEqual(holds);
      for (const file of ["src/feature.ts", "new-by-hand.ts"]) {
        writeFileSync(join(repo, file), "export const feature = 'by hand';\n");
        expect(await again()).toEqual(["red/checks", undefined, "other", true]);
        // The new failure belongs to the files of now.
        await s.go("u");
        expect(s.reason()).toBeNull();
        expect(await again()).toEqual(holds);
      }
      // The app can compare this one, so a change by hand does not end it.
      const named = await skipped();
      writeFileSync(join((await named.wt()).repo, "new-by-hand.ts"), "");
      await named.resume({ option: "checks", part: named.part().id });
      expect([named.reason(), named.last().of("u").before]).toEqual([null, "same"]);
    },
    SLOW,
  );

  test(
    "C8: a skip of a time limit and of a command that does not start holds after a Claude step",
    async () => {
      const s = await start(
        { u: "sleep" },
        {
          commands: [
            { id: "u", name: "Unit tests", kind: "test", timeoutSec: 4 },
            { id: "l", name: "Lint", kind: "lint", argv: ["rl-no-such-tool"] },
          ],
        },
      );
      await s.build();
      expect([s.reason(), s.fixes()]).toEqual(["red/check_env", 0]);
      expect(s.click("l").status).toBe(202);
      await s.go("u");
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      s.scenario({ seq: { "implement:instruct": [{ writes: [FIXED] }], review: [{ review: CLEAN }] } });
      await s.instruct();
      expect([s.blocked(), s.last().of("u").before, s.last().of("l").before, s.fixes()]).toEqual([null, "same", "same", 0]);
      s.tell("u", "sleep\nerror: a");
      await s.resume({ option: "checks", part: s.part().id });
      expect([s.reason(), s.last().of("u").before]).toEqual(["red/check_time", "other"]);
    },
    SLOW,
  );

  test(
    "C9: a skipped build leaves its tests as not run, and the part goes on",
    async () => {
      const s = await red({ b: "1\nerror: no compiler" }, { commands: [{ id: "b", name: "Build", kind: "build" }, ...list] });
      await s.go("b");
      expect([s.part().state, s.blocked(), s.last().state]).toEqual(["self_reviewed", null, "ok"]);
      expect(s.last().d.commands.map((c) => [c.id, c.exit, c.skipped, c.notRun])).toEqual([
        ["b", 1, false, null],
        ["u", null, true, "Skipped: build Build failed"],
        ["l", null, true, "Skipped: build Build failed"],
      ]);
      expect(s.dtoSkips()).toEqual([{ command: "b", name: "Build", notRun: ["Unit tests", "Lint"] }]);
      // A test that did not run has no skip.
      expect(s.click("u").status).toBe(409);
    },
    SLOW,
  );

  test(
    "C10: Undo at a stop only takes the mark back, and Undo on a built part runs the checks with no fix run",
    async () => {
      const s = await red({ u: OLD, l: "1\nerror: a rule" });
      expect(s.click("u").status).toBe(202);
      expect(s.click("u", false).status).toBe(202);
      expect([s.reason(), s.loop.running(s.task), s.alive(), s.last().of("u").userSkip]).toEqual(["red/checks", false, [], undefined]);
      expect(s.click("u", false).status).toBe(409);
      expect(s.click("u").status).toBe(202);
      await s.go("l");
      const [gates, fixes] = [s.gates().length, s.fixes()];
      await s.go("u", false);
      expect([s.reason(), s.gates().length - gates, s.fixes() - fixes, s.part().state]).toEqual(["red/checks", 1, 0, "self_reviewed"]);
      expect([s.last().of("u").before, s.last().of("l").before, s.alive()]).toEqual([undefined, "same", ["l"]]);
      expect(s.notes()).toContain("You ended the skip of Unit tests.");
    },
    SLOW,
  );

  test(
    "C10: a changed command ends the skip, and so does Start this part again",
    async () => {
      const s = await skipped();
      s.setCommands([
        { id: "u", name: "Unit tests", kind: "test", argv: [process.execPath, join(s.root, "say.ts"), "u", "all"] },
        list[1] as Command,
      ]);
      expect([s.alive(), s.dtoSkips()]).toEqual([[], undefined]);
      await s.resume({ option: "checks", part: s.part().id });
      expect([s.reason(), s.last().of("u").before]).toEqual(["red/checks", undefined]);
      // The old argument list does not bring the skip back.
      s.setCommands(list);
      expect(s.alive()).toEqual([]);
      expect(s.click("u").status).toBe(409);
      const again = await skipped();
      const r = await again.loop.restart(again.db, again.task, again.part().id, { version: again.t().version });
      expect(r.status).toBeLessThan(300);
      await again.loop.idle(again.task);
      expect([again.alive(), again.reason()]).toEqual([[], "red/checks"]);
    },
    SLOW,
  );

  test(
    "C12: a Claude result with skips and userSkip writes no skip",
    async () => {
      const forged = {
        ...QUESTION,
        question: null,
        done: true,
        skips: ["u"],
        userSkip: true,
        commands: [{ id: "u", userSkip: true, skipAt: 1 }],
      };
      const s = await start(
        { u: OLD },
        {
          seq: {
            "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK, implement: forged }],
            "implement:fix": [{ writes: [FIXED], implement: forged }],
          },
        },
      );
      await s.build();
      const marks = () =>
        s.steps().filter((x) => {
          const d = stepDetail.parse(JSON.parse(x.detail_json));
          return d.skips.length > 0 || d.commands.some((c) => c.userSkip);
        }).length;
      expect([s.reason(), marks(), s.alive()]).toEqual(["red/checks", 0, []]);
      s.scenario({ seq: { "implement:repair": [{ implement: forged }] } });
      await s.resume({ option: "repair", part: s.part().id });
      expect([marks(), s.alive()]).toEqual([0, []]);
    },
    SLOW,
  );

  test(
    "C13: the stop of the part base and the stop of a fix run with no change take the skip",
    async () => {
      const base = await start({ u: "1\nerror: no server" });
      writeFileSync(join(base.root, "red-base"), "");
      await base.build();
      expect([base.reason(), base.fixes()]).toEqual(["question/red_before", 0]);
      await base.go("u");
      expect([base.part().state, base.blocked(), base.fixes()]).toEqual(["self_reviewed", null, 0]);

      const s = await start({ u: OLD }, { seq: { "implement:fix": [{}] } });
      await s.build();
      expect([s.reason(), s.steps().find((x) => x.id === s.blocked()?.step)?.kind]).toEqual(["question/no_change", "fix"]);
      await s.go("u");
      expect([s.part().state, s.blocked(), s.fixes()]).toEqual(["self_reviewed", null, 1]);
    },
    SLOW,
  );

  test(
    "C13: an app end between the click and the checks loses nothing",
    async () => {
      const s = await red();
      const fixes = s.fixes();
      expect(s.click("u").status).toBe(202);
      // The app ends before the checks write a row: the driver stops, and the rows are those of the click.
      await s.loop.shutdown();
      expect([s.alive(), s.blocked()]).toEqual([["u"], null]);
      recoverTasks(s.db);
      const next = (await import("../../src/server/tasks/loop")).createLoop({ review: s.jobs, settings: s.settings, live: s.live });
      s.jobs.onStop(() => next.shutdown());
      next.recover(s.db);
      await next.idle(s.task);
      if (s.blocked()) {
        expect(next.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await next.idle(s.task);
      }
      expect([s.part().state, s.blocked(), s.fixes(), s.last().of("u").before]).toEqual(["self_reviewed", null, fixes, "same"]);
    },
    SLOW,
  );

  test(
    "C13: the refusals: work that runs, a step of another reason, a green check, a changed command, and a part without a skip",
    async () => {
      const s = await red({ u: OLD });
      const step = s.blocked()?.step as number;
      const error = (r: ReturnType<typeof s.click>) => ("error" in r ? [r.status, r.error] : [r.status]);
      expect(error(s.click("u", true, step - 1))).toEqual([409, "This failed check no longer waits for you."]);
      expect(error(s.click("l"))).toEqual([409, "This failed check no longer waits for you."]);
      expect(error(s.click("nothing"))).toEqual([409, "This failed check no longer waits for you."]);
      expect(error(s.click("u", false))).toEqual([409, "This check has no skip in this part."]);
      s.setCommands([{ id: "u", name: "Unit tests", kind: "test", argv: [process.execPath, "other.ts"] }]);
      expect(error(s.click("u"))).toEqual([409, "The command changed after this failure. Run the checks again."]);
      s.setCommands(list);
      expect(s.click("u").status).toBe(202);
      expect(error(s.click("u", false))).toEqual([409, "The build still ends its step. Try again when it ends."]);
      await s.loop.idle(s.task);
      s.db.query("UPDATE task_part SET state = 'merged'").run();
      expect(s.click("u", false).status).toBe(409);
      s.db.query("UPDATE task_part SET state = 'pr_open', adopted = 1").run();
      expect(s.click("u", false).status).toBe(409);
    },
    SLOW,
  );

  test(
    "C14: each red check says how it ended on the part base, also when that row is older than the listed steps",
    async () => {
      const commands = [
        ["same", "The same test"],
        ["swap", "Another test at the same total"],
        ["pass", "Green on the base"],
        ["bare", "No error line"],
        ["long", "A cut output"],
      ].map(([id, name]) => ({ id: id as string, name: name as string, kind: "test" }));
      const long = `1\n${"a line\n".repeat(20_000)}(fail) loads the file`;
      const bare = "1\n2 problems";
      const s = await start(
        { same: OLD, swap: "1\n(fail) saves the file [1.00ms]\n 1 fail", pass: OLD, bare, long },
        { commands: [...commands, { id: "ok", name: "Green", kind: "lint" }] },
      );
      const base = { same: OLD.replace("1.00", "7.00"), swap: OLD, bare, long, ok: OLD };
      for (const [id, text] of Object.entries(base)) writeFileSync(join(s.root, `base-${id}.txt`), text);
      await s.build();
      expect(s.reason()).toBe("red/checks");
      const said = () => s.last().d.commands.map((c) => [c.id, c.base, c.noCompare]);
      const all = [
        ["same", "same", undefined],
        ["swap", "other", undefined],
        ["pass", "passed", undefined],
        ["bare", "red", "no_line"],
        ["long", "red", "cut"],
        ["ok", undefined, undefined],
      ];
      expect(said()).toEqual(all);

      const add = s.db.query("INSERT INTO task_step (task, part, ord, kind, state, started_at) VALUES ($t, $p, 1, 'push', 'cancelled', 1)");
      for (let i = 0; i < 60; i++) add.run({ t: s.task, p: s.part().id });
      await s.resume({ option: "checks" });
      const { steps } = taskDto(s.db, s.t());
      expect([steps.length, steps.some((x) => x.detail.baseline)]).toEqual([50, false]);
      const row = steps.find((x) => x.id === s.last().id);
      expect(row?.detail.commands.map((c) => [c.id, c.base, c.noCompare])).toEqual(all);

      // Another command, and then another app version, ran on the part base.
      const args = (id: string) => [process.execPath, join(s.root, "say.ts"), id];
      s.setCommands(commands.map((c) => (c.id === "same" ? { ...c, argv: [...args("same"), "all"] } : c)));
      await s.resume({ option: "checks" });
      expect(said().map(([, b]) => b)).toEqual(["none", "other", "passed", "red", "red"]);
      s.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.app', 'old') WHERE item = 'base'").run();
      await s.resume({ option: "checks" });
      expect(said().map(([, b]) => b)).toEqual(["none", "none", "none", "none", "none"]);
    },
    SLOW,
  );
});
