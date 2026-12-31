// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// skip-check.md section 5, C14 to C16: the red checks of a stop with "Skip for this part", the skipped checks with Undo, and each text
// that says how the checks of a part ended.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto, TaskDto, TaskPartDto, TaskStepDto } from "../../src/shared/dto";
import { SKIP_STOPS, type StepDetail, stepDetail, type TaskCommand } from "../../src/shared/task";
import { type CheckList, checkList, logRows, type SendGroup, sendResult, shownView, stepSentence } from "../../src/web/tasks/model";
import { NOW, part, step, task } from "../support/task-samples";

// src/web/api.ts reads the session token from the page when it loads, so the module loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { TaskView } = await import("../../src/web/tasks/TaskView");
const { LogTab } = await import("../../src/web/tasks/LogTab");
if (stub) delete g.document;

console.log(`skip-checks.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/SkipChecks", import.meta.dir)}`);

const command = (id: string, kind: TaskCommand["kind"], name: string) =>
  ({ id, kind, name, argv: ["run", id], timeoutSec: 60 }) as TaskCommand;
const COMMANDS = [command("b", "build", "Build"), command("u", "test", "Unit tests"), command("l", "lint", "Lint")];
type Cmd = Partial<StepDetail["commands"][number]>;
const cmd = (id: string, o: Cmd = {}) => ({
  id,
  name: COMMANDS.find((c) => c.id === id)?.name,
  argv: ["run", id],
  exit: 1,
  ms: 5,
  tail: "",
  ...o,
});
const check = (id: number, commands: Cmd[], o: object = {}, s: Partial<TaskStepDto> = {}) =>
  step({
    id,
    kind: "check",
    part: 7,
    item: "checks",
    state: commands.every((c) => c.exit === 0 || c.userSkip || c.skipped) ? "ok" : "failed",
    detail: stepDetail.parse({ commands, ...o }),
    ...s,
  });
const SKIP = { command: "u", name: "Unit tests", notRun: [] };
const red = (key: string, steps: TaskStepDto[], p: Partial<TaskPartDto> = {}, o: Partial<TaskDto> = {}) => {
  const [kind, cause] = key.split("/");
  return task({
    state: "implementing",
    commands: COMMANDS,
    parts: [part({ state: "implementing", ...p })],
    steps: steps.toSorted((a, b) => b.id - a.id),
    blocked: { kind, cause, step: 9, text: "Needs you: the checks are red." } as TaskDto["blocked"],
    ...o,
  });
};
const OPTS = { runner: "Claude", forge: "Bitbucket", now: NOW, tracker: "Jira" };
const shown = (t: TaskDto, focus: number | null = null) => shownView(t, focus, OPTS);
const listOf = (t: TaskDto, focus: number | null = null) => {
  const { part: p, view } = shown(t, focus);
  return checkList(t, p, view);
};
const texts = (l: CheckList | null) => l?.rows.map((r) => [`${r.name}: ${r.lines.join(" ")}`, r.act]) ?? null;

const meta = {
  runner: { short: "Claude" },
  forge: { name: "Bitbucket" },
  context: [],
  profiles: [{ id: "general", name: "General", kind: "review" }],
} as unknown as MetaDto;
function page(t: TaskDto) {
  const client = new QueryClient();
  client.setQueryData(["task", 1], t);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TaskView id={1} meta={meta} at={null} onPr={() => {}} onSection={() => {}} />
    </QueryClientProvider>,
  );
}

describe("C14: the red checks of a stop", () => {
  test.each([...SKIP_STOPS])("%s lists its red check between the status and the buttons, and the skip is not the main button", (key) => {
    const html = page(red(key, [check(9, [cmd("b", { exit: 0 }), cmd("u", { base: "passed" })])]));
    const at = ["data-task-stop", 'id="task-status"', "data-skip-checks", "data-primary"].map((x) => html.indexOf(x));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain("Unit tests:</span> exit 1. It passed before this part, so the change can be the cause.");
    expect(html).toContain('aria-label="Skip for this part: Unit tests"');
    expect(html).not.toContain("Build:</span>");
  });

  test("a stop of setup, another reason, and a merged part have no skip", () => {
    const steps = [check(9, [cmd("u")])];
    for (const key of ["red/setup", "red/setup_time", "question/task_done"]) expect(listOf(red(key, steps))).toBeNull();
    expect(listOf(red("red/checks", steps, { state: "merged" }))).toBeNull();
    expect(listOf(red("red/checks", steps, { adopted: true }))).toBeNull();
  });

  test("each row says how the check ended before the part, and nothing that the app does not know", () => {
    const row = (commands: Cmd[], key = "red/checks", o: object = {}) => texts(listOf(red(key, [check(9, commands, o)])))?.[0]?.[0];
    const u = (o: Cmd, key?: string) => row([cmd("u", o)], key);
    expect(u({ base: "same" })).toBe("Unit tests: exit 1. It failed in the same way before this part.");
    expect(u({ base: "passed" })).toBe("Unit tests: exit 1. It passed before this part, so the change can be the cause.");
    expect(u({ base: "other" })).toBe("Unit tests: exit 1. It also failed before this part, but with other errors.");
    expect(u({ base: "none" })).toBe("Unit tests: exit 1. The app has no result from before this part.");
    expect(u({ base: "red", noCompare: "no_line" })).toBe(
      "Unit tests: exit 1. It also failed before this part. The output has no error line, so the skip holds only until the next change.",
    );
    expect(u({ base: "red", noCompare: "cut" })).toBe(
      "Unit tests: exit 1. It also failed before this part. The app cannot compare its output, so the skip holds only until the next change.",
    );
    // The stop compares with its own rule, so the row does not repeat it.
    expect(row([cmd("u", { base: "other" })], "question/red_before", { redBefore: true })).toBe(
      "Unit tests: exit 1. It also failed before this part, but with other errors.",
    );
    // A row from before StepCommand.base.
    expect(u({})).toBe("Unit tests: exit 1.");
    expect(u({ before: "other", base: "same" })).toBe(
      "Unit tests: exit 1. This is not the failure that you skipped. It failed in the same way before this part.",
    );
    expect(u({ before: "other", unsure: true, base: "passed" })).toBe(
      "Unit tests: exit 1. The app cannot compare it with the failure that you skipped. It passed before this part, so the change can be the cause.",
    );
    expect(u({ base: "passed", exit: null, timedOut: true, timeoutSec: 1800 }, "red/check_time")).toBe(
      "Unit tests: time limit 30 min. It passed before this part, so the change can be the cause. The app still runs it each time, up to 30 min.",
    );
    const off = { exit: null, skipped: true, notRun: "Not run" };
    expect(row([cmd("b", { base: "passed" }), cmd("u", off), cmd("l", off)])).toBe(
      "Build: exit 1. It passed before this part, so the change can be the cause. After a red build, the app does not run Unit tests and Lint.",
    );
  });

  test("the row says that the skip holds only until the next change, before the click and right after it", () => {
    const at = (o: Cmd, p: Partial<TaskPartDto> = {}) =>
      texts(listOf(red("red/checks", [check(9, [cmd("u", { noCompare: "no_line", ...o }), cmd("l")])], p)))?.[0];
    const holds = "The output has no error line, so the skip holds only until the next change.";
    expect(at({ base: "passed" })).toEqual([
      `Unit tests: exit 1. It passed before this part, so the change can be the cause. ${holds}`,
      "skip",
    ]);
    expect(at({ userSkip: true }, { skips: [SKIP] })).toEqual([`Unit tests: skipped for this part. ${holds}`, "undo"]);
  });

  test("after an update, a check that passed before the part does not blame the change alone", () => {
    const update = (id: number, o: object = {}) =>
      step({
        id,
        kind: "update",
        part: 7,
        item: "U1",
        detail: stepDetail.parse({ update: { repos: [], preHeads: [], result: "red", ...o } }),
      });
    const row = (steps: TaskStepDto[], item = "U1") =>
      texts(listOf(red("red/update", [check(9, [cmd("u", { base: "passed" })], {}, { item }), ...steps])))?.[0]?.[0];
    const both = "Unit tests: exit 1. It passed before this part, so the change or the update of the branch can be the cause.";
    const change = "Unit tests: exit 1. It passed before this part, so the change can be the cause.";
    expect(row([update(8)])).toBe(both);
    expect(row([update(5, { result: "green" })], "checks")).toBe(both);
    expect(row([update(5, { undone: true })], "checks")).toBe(change);
    expect(row([update(5, { result: "aborted" })], "checks")).toBe(change);
    // The app ran the checks on the part base again after the update.
    expect(row([update(5), check(7, [cmd("u", { exit: 0 })], { baseline: true }, { item: "base" })], "checks")).toBe(change);
  });

  test("a reason of a fix run lists the check row before it; a changed command has no button", () => {
    const steps = [check(3, [cmd("l")]), check(8, [cmd("u")]), step({ id: 9, kind: "fix", part: 7, item: "checks" })];
    expect(listOf(red("question/no_change", steps))).toMatchObject({ step: 9, rows: [{ command: "u", act: "skip" }] });
    const old = listOf(red("red/checks", [check(9, [cmd("u", { argv: ["old"] })])]));
    expect(old?.rows[0]?.act).toBeNull();
    expect(old?.rows[0]?.lines.at(-1)).toBe("The command changed after this failure. Run the checks again.");
  });

  test("the first of two red checks is skipped: its row says so with Undo, and the other row keeps its button", () => {
    const t = red("red/checks", [check(9, [cmd("u", { userSkip: true }), cmd("l")], { skips: ["u"] })], { skips: [SKIP] });
    expect(texts(listOf(t))).toEqual([
      ["Unit tests: skipped for this part.", "undo"],
      ["Lint: exit 1.", "skip"],
    ]);
    expect(page(t)).toContain('aria-label="Undo the skip of Unit tests"');
  });

  test("the stop of a part with sub-tasks has the list too, and the view of another part has none", () => {
    const t = red("red/checks", [check(9, [cmd("u")])], { keys: ["ABC-11"] }, { subtasks: [] });
    const other = part({ id: 8, ord: 2, keys: ["ABC-12"], branch: "feature/ABC-12-other", state: "implementing" });
    const two = { ...t, parts: [t.parts[0] as TaskPartDto, other] };
    const at = (focus: number) => listOf(two, focus);
    expect(at(7)?.rows).toHaveLength(1);
    expect(at(8)).toBeNull();
  });
});

describe("C15: each trace names the skip", () => {
  const ready = (steps: TaskStepDto[], p: Partial<TaskPartDto>) =>
    red("red/checks", steps, { state: "self_reviewed", lines: 340, ...p }, { blocked: null });
  const green = check(9, [cmd("b", { exit: 0 }), cmd("u", { userSkip: true, before: "same" })]);

  test("the status of a ready part, also when the check row is older than the listed steps", () => {
    for (const steps of [[green], []]) {
      const t = ready(steps, { skips: [SKIP] });
      expect(shown(t).view.status).toBe("Your change is ready: 340 lines, checks green except Unit tests (skipped).");
      expect(texts(listOf(t))).toEqual([["Unit tests: skipped for this part.", "undo"]]);
    }
    const built = ready([], { skips: [{ command: "b", name: "Build", notRun: ["Unit tests", "Lint"] }] });
    expect(shown(built).view.status).toBe(
      "Your change is ready: 340 lines, checks green except Build (skipped), Unit tests (not run), and Lint (not run).",
    );
    expect(texts(listOf(built))).toEqual([["Build: skipped for this part. Did not run: Unit tests and Lint.", "undo"]]);
  });

  test("a skip that the app cannot compare says how long it holds, and after Undo the old row is not green", () => {
    const unsure = check(9, [cmd("u", { userSkip: true, unsure: true })]);
    expect(texts(listOf(ready([unsure], { skips: [SKIP] })))?.[0]?.[0]).toBe(
      "Unit tests: skipped for this part. The app cannot compare its output, so the skip holds only until the next change.",
    );
    const undone = ready([check(9, [cmd("u")], { rerun: true }, { state: "ok" })], {});
    expect(shown(undone).view.status).toBe("Your change is ready: 340 lines.");
    expect(listOf(undone)).toBeNull();
  });

  test("no text says green for a changed command, a stopped run, or an update that the user took back", () => {
    const status = (steps: TaskStepDto[], p: Partial<TaskPartDto> = {}) => shown(ready(steps, p)).view.status;
    const none = "Your change is ready: 340 lines.";
    const except = "Your change is ready: 340 lines, checks green except Unit tests (skipped).";
    const all = [cmd("b", { exit: 0 }), cmd("u", { exit: 0 })];
    // The skip ended with the changed command, and the row keeps its mark.
    expect(status([green])).toBe(none);
    const stopped = check(12, [cmd("u", { userSkip: true })], {}, { state: "cancelled" });
    expect(status([stopped, green], { skips: [SKIP] })).toBe(none);
    const update = (undone: boolean) =>
      step({
        id: 10,
        kind: "update",
        part: 7,
        item: "U1",
        detail: stepDetail.parse({ update: { repos: [], preHeads: [], result: "green", undone } }),
      });
    const after = check(11, all, {}, { item: "U1" });
    expect(status([after, update(false), green])).toBe("Your change is ready: 340 lines, checks green.");
    expect(status([after, update(true), green])).toBe(none);
    expect(status([after, update(true), check(9, all)])).toBe("Your change is ready: 340 lines, checks green.");
    // The skip of a check that the undone update broke stays.
    expect(status([after, update(true), check(9, all)], { skips: [SKIP] })).toBe(except);
    expect(status([after, update(true)], { skips: [SKIP] })).toBe(none);
  });

  test("the rows have no button while the task works", () => {
    const t = { ...ready([green], { skips: [SKIP] }), working: true };
    expect(texts(listOf(t))).toEqual([["Unit tests: skipped for this part.", null]]);
  });

  test("the checks after the last skip run once more", () => {
    const now = check(12, [], {}, { state: "running", endedAt: null });
    const t = (mark: object) => red("red/checks", [check(9, [cmd("u", { userSkip: true })], mark), now], {}, { blocked: null });
    expect(stepSentence(t({ rerun: true, skips: ["u"] }), now, "Claude")).toBe("Running the checks once more.");
    expect(stepSentence(t({ rerun: true }), now, "Claude")).toBe("The app runs the checks of your change.");
  });

  test("the Log names the skip at the command, repeats a note, and the result of a message has no plain green", () => {
    const notes = ["You skipped Unit tests for this part.", "You ended the skip of Unit tests.", "You skipped Unit tests for this part."];
    const row = check(9, [cmd("u", { userSkip: true })], { notes });
    const log = renderToStaticMarkup(<LogTab t={red("red/checks", [row])} runner="Claude" onRunLog={() => {}} />);
    expect(log).toContain("exit 1, skipped by you");
    expect(log.split("You skipped Unit tests for this part.")).toHaveLength(3);
    const send = step({
      id: 20,
      kind: "instruct",
      part: 7,
      detail: stepDetail.parse({ instruct: { text: "x", result: "done", part: 7, blockedBefore: null } }),
    });
    const group = { ...(logRows([send])[0] as SendGroup), send, steps: [row] };
    expect(sendResult(group, "Claude")).toBe("Done: 0 files changed. Checks green except Unit tests (skipped).");
    // Undo leaves the red command in an "ok" row.
    const undone = check(9, [cmd("u")], { rerun: true }, { state: "ok" });
    expect(sendResult({ ...group, steps: [undone] }, "Claude")).toBe("Done: 0 files changed.");
    expect(sendResult({ ...group, steps: [] }, "Claude")).toBe("Done: 0 files changed.");
  });
});
