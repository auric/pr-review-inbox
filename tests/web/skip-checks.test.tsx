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
const base = (commands: Cmd[]) => check(1, commands, { baseline: true }, { item: "base" });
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
    const html = page(red(key, [base([cmd("u", { exit: 0 })]), check(9, [cmd("b", { exit: 0 }), cmd("u")])]));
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
    const row = (steps: TaskStepDto[], key = "red/checks") => texts(listOf(red(key, steps)))?.[0]?.[0];
    const now = check(9, [cmd("u")]);
    expect(row([check(9, [cmd("u")], { redBefore: true })], "question/red_before")).toBe(
      "Unit tests: exit 1. It failed in the same way before this part.",
    );
    expect(row([base([cmd("u")]), now])).toBe("Unit tests: exit 1. It also failed before this part.");
    expect(row([base([cmd("u", { exit: 2 })]), now])).toBe(
      "Unit tests: exit 1. It also failed before this part, but in another way: exit 2.",
    );
    expect(row([now])).toBe("Unit tests: exit 1. The app has no result from before this part.");
    expect(row([base([cmd("u", { argv: ["old"] })]), now])).toBe("Unit tests: exit 1. The app has no result from before this part.");
    // The page gets only the newest 50 steps.
    const many = Array.from({ length: 49 }, (_, i) => step({ id: 100 + i, kind: "implement", part: 7 }));
    expect(row([now, ...many])).toBe("Unit tests: exit 1.");
    expect(row([check(9, [cmd("u", { before: "other" })])])).toBe("Unit tests: exit 1. This is not the failure that you skipped.");
    expect(row([check(9, [cmd("u", { before: "other", unsure: true })])])).toBe(
      "Unit tests: exit 1. The app cannot compare it with the failure that you skipped.",
    );
    expect(
      row([base([cmd("u", { exit: 0 })]), check(9, [cmd("u", { exit: null, timedOut: true, timeoutSec: 1800 })])], "red/check_time"),
    ).toBe(
      "Unit tests: time limit 30 min. It passed before this part, so the change can be the cause. The app still runs it each time, up to 30 min.",
    );
    const off = { exit: null, skipped: true, notRun: "Not run" };
    expect(row([base([cmd("b", { exit: 0 })]), check(9, [cmd("b"), cmd("u", off), cmd("l", off)])])).toBe(
      "Build: exit 1. It passed before this part, so the change can be the cause. After a red build, the app does not run Unit tests and Lint.",
    );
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
      ["Lint: exit 1. The app has no result from before this part.", "skip"],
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
  });
});
