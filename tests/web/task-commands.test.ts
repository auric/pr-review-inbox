// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The command line of an editable task command (src/web/tasks/commands.ts). The line is only the text form of an argv list.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskDto } from "../../src/shared/dto";
import { stepDetail, type TaskCommand } from "../../src/shared/task";
import { CommandProposalForm } from "../../src/web/tasks/CommandProposal";
import { CommandsEditor } from "../../src/web/tasks/CommandsEditor";
import {
  defaultMinutes,
  draftProblem,
  draftsToCommands,
  findIdleText,
  findLastText,
  findRunningText,
  freeId,
  joinArgv,
  LIMIT_PROBLEM,
  moveDraft,
  placeholderWarning,
  planNotes,
  rebaseDrafts,
  removalText,
  rowProblem,
  splitArgv,
  toDraft,
} from "../../src/web/tasks/commands";
import { SPEC_ITEM } from "../../src/web/tasks/LogTab";
import { PLAN, task } from "../support/task-samples";

describe("task command lines", () => {
  test("spaces split; quotes keep spaces and the other quote; backslashes stay", () => {
    expect(splitArgv("  bun   test ")).toEqual({ argv: ["bun", "test"] });
    expect(splitArgv('.venv\\Scripts\\python.exe -m pip install -r "req files\\dev.txt"')).toEqual({
      argv: [".venv\\Scripts\\python.exe", "-m", "pip", "install", "-r", "req files\\dev.txt"],
    });
    expect(splitArgv(`node -e 'console.log("hi")'`)).toEqual({ argv: ["node", "-e", 'console.log("hi")'] });
    expect(splitArgv(`a"b c"d`)).toEqual({ argv: ["ab cd"] });
    expect(splitArgv('bun "test')).toEqual({ error: "Close the double quote." });
    expect(splitArgv("   ")).toEqual({ error: "Type the command." });
    expect(splitArgv('bun ""')).toEqual({ error: "An argument is empty. Remove the empty quotes." });
    expect("error" in splitArgv(Array.from({ length: 33 }, () => "x").join(" "))).toBe(true);
  });

  test("joinArgv is the inverse of splitArgv", () => {
    for (const argv of [["bun", "test"], ["a b", "c"], ['say "x"', "it's"], [`both " and '`], ["C:\\Program Files\\x.exe", "--flag=a b"]])
      expect(splitArgv(joinArgv(argv))).toEqual({ argv });
  });

  test("drafts: a problem holds the list back; free IDs; a draft of a command round-trips", () => {
    const c = { id: "cmd1", name: "test", kind: "test" as const, argv: ["bun", "test"], timeoutSec: 600 };
    expect(draftsToCommands([toDraft(c)])).toEqual([c]);
    expect(draftProblem({ ...toDraft(c), name: " " })).toBe("Give the command a name.");
    expect(draftsToCommands([toDraft(c), { ...toDraft(c), id: "cmd2", line: "'x" }])).toBeNull();
    expect(freeId([{ id: "cmd1" }, { id: "cmd3" }], "cmd")).toBe("cmd2");
  });

  test("spec.md section 6.3: the time limit in minutes; setup and build get 60 by default; 1 s to 4 h; the reason of a proposal stays on the row", () => {
    const c = { id: "cmd1", name: "venv", kind: "setup" as const, argv: ["python", "-m", "venv", ".venv"], timeoutSec: 90 };
    expect(toDraft(c).minutes).toBe("1.5");
    expect(draftsToCommands([{ ...toDraft(c), minutes: "240" }])?.[0]?.timeoutSec).toBe(14_400);
    expect(draftProblem({ ...toDraft(c), minutes: "241" })).toBe(LIMIT_PROBLEM);
    expect(draftProblem({ ...toDraft(c), minutes: "" })).toBe(LIMIT_PROBLEM);
    expect(draftsToCommands([{ ...toDraft(c), minutes: "0" }])).toBeNull();
    expect([defaultMinutes("setup"), defaultMinutes("test"), defaultMinutes("build"), defaultMinutes("lint")]).toEqual([
      "60",
      "10",
      "60",
      "10",
    ]);
    expect(toDraft({ ...c, timeoutReason: "Downloads the packages." }).reason).toBe("Downloads the packages.");
    expect(draftsToCommands([toDraft({ ...c, timeoutReason: "x" })])).toEqual([c]);
  });

  test("moveDraft moves one row; the ends keep the list; the saved list keeps the new order", () => {
    const c = (id: string) => toDraft({ id, name: id, kind: "test", argv: ["bun", id], timeoutSec: 600 });
    const rows = [c("a"), c("b"), c("c")];
    expect(moveDraft(rows, 0, 1).map((d) => d.id)).toEqual(["b", "a", "c"]);
    expect(moveDraft(rows, 2, -1).map((d) => d.id)).toEqual(["a", "c", "b"]);
    expect(moveDraft(rows, 1, -1).map((d) => d.id)).toEqual(["b", "a", "c"]);
    expect(moveDraft(rows, 0, -1)).toBe(rows);
    expect(moveDraft(rows, 2, 1)).toBe(rows);
    expect(moveDraft(rows, 5, 1)).toBe(rows);
    expect(rows.map((d) => d.id)).toEqual(["a", "b", "c"]);
    expect(draftsToCommands(moveDraft(rows, 0, 1))?.map((x) => x.id)).toEqual(["b", "a", "c"]);
  });

  test("check-order.md fix 3 and item 5: a name that two running rows share is a problem; a placeholder is a warning only", () => {
    const c = (id: string, name: string) => toDraft({ id, name, kind: "test", argv: ["bun", id], timeoutSec: 600 });
    const unit = c("a", "unit");
    const rows = [unit, c("b", " unit "), c("c", "lint")];
    const lint = rows[2] as typeof unit;
    const twin = "Another command has this name. Give it its own name.";
    expect(rows.map((d) => draftProblem(d, rows))).toEqual([twin, twin, null]);
    // A row that does not run, such as an unticked row of the plan screen, does not clash.
    expect(draftProblem(unit, [unit, lint])).toBeNull();
    expect(draftsToCommands(rows)).toBeNull();
    expect(draftsToCommands([unit, lint])?.map((x) => x.id)).toEqual(["a", "c"]);
    // The plan screen: an unticked twin shows no clash, and the ticked one shows none while it runs alone.
    const picked = new Set(["a", "c"]);
    expect(rows.map((d) => rowProblem(d, rows, picked))).toEqual([null, null, null]);
    expect(rows.map((d) => rowProblem(d, rows))).toEqual([twin, twin, null]);
    expect(placeholderWarning("make -C <dir> test")).toBe("The command holds a placeholder such as <dir>. Replace it with a real value.");
    expect(placeholderWarning("bun test")).toBeNull();
    // Each argument counts alone, so <a and b> in two arguments are no placeholder.
    expect(placeholderWarning("cmd <a b>")).toBeNull();
  });
});

// task-builder-v2.md section 6.1: the plan screen shows the check of argv[0] per row, and the approval refuses a ticked command that
// cannot run here.
describe("the command checks of the plan screen", () => {
  type Local = "runs" | "missing" | "refused";
  const cmd = (id: string, argv: string[], local: Local): TaskCommand & { local: Local } => ({
    id,
    name: id,
    kind: "test",
    argv,
    timeoutSec: 600,
    local,
  });
  const cmds = [cmd("unit", ["bun", "test"], "runs"), cmd("make", ["make", "check"], "missing"), cmd("bat", ["run.cmd"], "refused")];
  const drafts = cmds.map(toDraft);
  const local = new Map(cmds.map((c) => [c.id, { argv0: c.argv[0] as string, local: c.local }]));

  test("each row shows its check; a changed program shows none", () => {
    const html = (ds = drafts) =>
      renderToStaticMarkup(
        createElement(CommandsEditor, {
          idPrefix: "p",
          drafts: ds,
          onChange: () => {},
          picked: new Set(ds.map((d) => d.id)),
          onPick: () => {},
          local,
          newPrefix: "new",
        }),
      );
    const rows = (h: string) =>
      [...h.matchAll(/data-command-local="(\w+)"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]*)/g)].map((m) => [m[1], m[2]]);
    expect(rows(html())).toEqual([
      ["runs", "Runs here"],
      ["missing", "Not found on this computer"],
      ["refused", "Runs through cmd.exe, which the app refuses"],
    ]);
    expect(rows(html(drafts.map((d) => (d.id === "make" ? { ...d, line: "bun run check" } : d))))).toEqual([
      ["runs", "Runs here"],
      ["refused", "Runs through cmd.exe, which the app refuses"],
    ]);
  });

  test("the approval refuses a ticked missing or refused command, until it is unticked or changed", async () => {
    // PlanTab imports src/web/api.ts, which reads the session meta of the page at load.
    const g = globalThis as { document?: unknown };
    const before = g.document;
    g.document ??= { querySelector: () => null };
    const { planProblem } = await import("../../src/web/tasks/PlanTab").finally(() => {
      g.document = before;
    });
    const commands = cmds.map((c) => ({ ...c, saved: false, unused: false }));
    const t = task({ plan: { ...PLAN, commands, warning: false } });
    const at = (ids: string[], list = drafts) => planProblem(t, list, new Set(ids), false);
    expect(at(["unit", "make"])).toEqual({
      text: "make cannot run on this computer. Untick it, or change the command.",
      field: "plan-cmd-make-line",
    });
    expect(at(["unit", "bat"])?.text).toBe("bat cannot run on this computer. Untick it, or change the command.");
    expect(at(["unit"])).toBeNull();
    const changed = drafts.map((d) => (d.id === "make" ? { ...d, line: "bun run check" } : d));
    expect(at(["unit", "make"], changed)).toBeNull();
    // ux-audit-2026-12-22.md finding 8: the focus goes to the field that is wrong.
    const edit = (c: Partial<(typeof drafts)[number]>) => drafts.map((d) => (d.id === "unit" ? { ...d, ...c } : d));
    expect(at(["unit"], edit({ name: " " }))).toEqual({
      text: "Fix the command without a name first. Give the command a name.",
      field: "plan-cmd-unit-name",
    });
    expect(at(["unit"], edit({ line: "bun 'test" }))?.field).toBe("plan-cmd-unit-line");
    expect(at(["unit"], edit({ minutes: "0" }))?.field).toBe("plan-cmd-unit-timeout");
    const noTest = "Pick at least one test command. The build runs it to see failing and passing tests.";
    expect(at([])).toEqual({ text: noTest, field: "plan-cmd-unit-run" });
    expect(at([], [])).toEqual({ text: noTest, field: "plan-cmd-add" });
    const warn = task({ plan: { ...PLAN, commands, warning: true } });
    expect(planProblem(warn, drafts, new Set(["unit"]), false)?.field).toBe("plan-understand");
    expect(planProblem(warn, drafts, new Set(["unit"]), true)).toBeNull();
  });
});

// api.ts reads the session token from the page at import time, so the import needs a page. The stub goes away after the import.
const g = globalThis as { document?: unknown };
g.document = { querySelector: () => null };
const { CommandsForm, commandsDialogHead, FindLine, FindPanel } = await import("../../src/web/tasks/TimeLimitDialog");
delete g.document;

describe("the commands dialog of a task (task-commands.md section 3.4)", () => {
  const t = { id: 3, version: 5, key: "ABC-1", project: "PROJ", repo: "repo", commands: [] as TaskCommand[] };
  test("Commands of this task names the key and the repository; Change the time limit keeps its title", () => {
    expect(commandsDialogHead(t, null, false)).toEqual({
      title: "Commands of this task",
      text: "The app runs these commands for ABC-1 only. New tasks of PROJ/repo start from Settings, Repository commands and rules.",
    });
    const [late] = stepDetail.parse({
      commands: [{ id: "c1", name: "unit", argv: ["bun", "test"], exit: null, ms: 1, tail: "", timeoutSec: 600 }],
    }).commands;
    expect(late && commandsDialogHead(t, late, true).title).toBe("Change the time limit");
  });

  test("the form lists the commands of the task and has the check box for new tasks, off at first", () => {
    const commands: TaskCommand[] = [{ id: "c1", name: "unit", kind: "test", argv: ["bun", "test"], timeoutSec: 600 }];
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(CommandsForm, { task: { ...t, commands }, missing: false, onClose: () => {} }),
      ),
    );
    expect(html).toContain('value="bun test"');
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*>Also save it for new tasks of PROJ\/repo/);
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
    expect(html).toContain(">Save</button>");
  });
});

// find-commands.md section 2.7: the texts and the states of "Find the commands".
describe("Find the commands (find-commands.md section 2.7)", () => {
  const t = { id: 3, version: 5, key: "ABC-1", project: "PROJ", repo: "repo", commands: [] as TaskCommand[] };
  const render = (el: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, el));

  test("the texts name the runner; a failed search says so; the Log label", () => {
    expect(findIdleText("Claude")).toBe(
      "Claude reads the repository files, such as the CI configuration, and proposes commands. You approve each one.",
    );
    expect(findRunningText("Claude")).toBe("Claude looks for the commands.");
    expect(findLastText({ state: "ok", text: "Found the lint." })).toBe("Found the lint.");
    expect(findLastText({ state: "failed", text: "The run reached its turn limit." })).toBe(
      "The search failed: The run reached its turn limit.",
    );
    expect(removalText({ name: "lint", argv: ["bun", "run", "lint"] })).toBe("Remove “lint”: bun run lint");
    expect(SPEC_ITEM.commands).toBe("Find the commands");
  });

  test("idle shows Find the commands and the last result; running shows Stop and Run log", () => {
    const idle = render(
      createElement(FindPanel, {
        task: { ...t, commandFind: { run: null, ask: null, last: { state: "ok", text: "Found the lint." } } },
        runner: "Claude",
        onRunLog: () => {},
      }),
    );
    expect(idle).toContain(">Find the commands</button>");
    expect(idle).toContain("Found the lint.");
    expect(idle).not.toContain(">Stop</button>");
    const running = render(
      createElement(FindPanel, {
        task: { ...t, commandFind: { run: 9, ask: null, last: { state: "ok", text: "Found the lint." } } },
        runner: "Claude",
        onRunLog: () => {},
      }),
    );
    expect(running).toContain("Claude looks for the commands.");
    expect(running).toContain(">Stop</button>");
    expect(running).toContain("Run log</button>");
    expect(running).not.toContain("Find the commands</button>");
    expect(running).not.toContain("Found the lint.");
  });

  test("the proposal form of the dialog names its own button and shows a removal with its reason", () => {
    const base = {
      id: null,
      kind: "lint" as const,
      name: "lint",
      argv: ["bun", "run", "lint"],
      timeoutSec: 600,
      why: "ci.yml:18",
      old: null,
    };
    const html = render(
      createElement(CommandProposalForm, {
        ask: {
          step: 4,
          proposals: [
            { ...base, decision: "open", stale: false },
            {
              ...base,
              id: "c2",
              name: "old lint",
              argv: ["eslint", "."],
              old: { argv: ["eslint", "."], timeoutSec: 600 },
              why: "ci.yml no longer runs it.",
              decision: "open",
              stale: false,
              remove: true,
            },
          ],
        },
        runner: "Claude",
        repo: "PROJ/repo",
        formId: "found-commands",
        submitLabel: "Save the choices",
        onSend: () => {},
        onHold: () => {},
      }),
    );
    expect(html).toContain('id="found-commands"');
    expect(html).toContain("then click Save the choices.");
    expect(html).toContain("(new lint command)");
    expect(html).toContain("Remove “old lint”: eslint .");
    expect(html).toContain("Claude says: ci.yml no longer runs it.");
    expect(html).toContain("This removes the command from this task only.");
    expect(html).toContain('id="found-commands-0-approve"');
  });

  test("the plan screen names each saved row that is not ticked", () => {
    const drafts = [
      { id: "a", name: "unit" },
      { id: "b", name: "lint" },
      { id: "c", name: "new" },
    ];
    const notes = planNotes(drafts, new Set(["a"]), new Set(["a", "b"]), new Set(["b"]), "Claude");
    expect([...notes]).toEqual([
      ["b", "Claude did not use this command. “lint” does not run for this task. It stays in the list for new tasks."],
    ]);
    expect(planNotes(drafts, new Set(), new Set(["a"]), new Set(), "Claude").get("a")).toBe(
      "“unit” does not run for this task. It stays in the list for new tasks.",
    );
  });

  const cmd = (id: string, argv: string[], timeoutSec = 600): TaskCommand => ({ id, name: id, kind: "test", argv, timeoutSec });
  test("ux-audit-2026-12-22.md finding 15: a taken proposal joins the edits, and each unsaved edit stays", () => {
    const base = [cmd("c1", ["bun", "test"]), cmd("c2", ["eslint", "."]), cmd("c3", ["old"])];
    const mine = base.map(toDraft);
    const lint = cmd("cmd1", ["bun", "run", "lint"]);
    // No edit: the list of the task, in its order.
    expect(rebaseDrafts(base, [lint, ...base], mine)).toEqual([lint, ...base].map(toDraft));
    // The time limit of c1 and a new row are not saved. The user takes a new command, a new argv of c1, and the removal of c3.
    const edited = [
      { ...toDraft(base[0] as TaskCommand), minutes: "15" },
      toDraft(base[1] as TaskCommand),
      toDraft(base[2] as TaskCommand),
      { id: "cmd1", name: "mine", kind: "build" as const, line: "make", minutes: "60" },
    ];
    const now = [cmd("c1", ["bun", "test", "--bail"]), base[1] as TaskCommand, lint];
    expect(rebaseDrafts(base, now, edited)).toEqual([
      { id: "cmd2", name: "mine", kind: "build", line: "make", minutes: "60" },
      { ...toDraft(now[0] as TaskCommand), minutes: "15" },
      toDraft(base[1] as TaskCommand),
      toDraft(lint),
    ]);
    // A row that the user deleted stays deleted, unless the user takes a change of it.
    const gone = edited.slice(1, 2);
    expect(rebaseDrafts(base, base, gone)).toEqual(gone);
    expect(rebaseDrafts(base, now, gone).map((d) => d.id)).toEqual(["c2", "c1", "cmd1"]);
  });

  const proposals = [
    {
      id: null,
      kind: "lint" as const,
      name: "lint",
      argv: ["bun", "run", "lint"],
      timeoutSec: 600,
      why: "ci.yml:18",
      old: null,
      decision: "open" as const,
      stale: false,
    },
  ];
  test("ux-audit-2026-12-22.md finding 15: the task shows the running search with Run log, Stop, and the way back; then its open changes", () => {
    const line = (commandFind: TaskDto["commandFind"]) =>
      render(
        createElement(FindLine, { task: { ...t, commandFind }, runner: "Claude", onRunLog: () => {}, onShow: () => {}, onStop: () => {} }),
      );
    const running = line({ run: 9, ask: null, last: null });
    expect(running).toContain("Claude looks for the commands.");
    for (const name of ["Run log", "Stop", "Show the commands"]) expect(running).toContain(`${name}</button>`);
    const open = line({ run: null, ask: { step: 4, proposals }, last: { state: "ok", text: "Found the lint." } });
    expect(open).toContain("Claude proposes a command change.");
    expect(open).toContain("Show the change</button>");
    // An old result shows in the dialog and in the Log only.
    expect(line({ run: null, ask: null, last: { state: "ok", text: "Found the lint." } })).toBe("");
  });
});
