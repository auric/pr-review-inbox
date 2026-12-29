// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/find-commands.md WP-FC1a: the rules, the schema, and the app checks of "Find the commands" (T1 to T3).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { FIND_COMMANDS_RULES, findCommandsAgent, specRules } from "../../src/server/review/catalog";
import { buildFindCommandsPrompt } from "../../src/server/review/prompt";
import { changedList, checkFound, decideAll, type FoundInput, foundList, NEEDS_TEST } from "../../src/server/tasks/proposals";
import { MAX_TASK_COMMANDS } from "../../src/shared/dto";
import {
  type CommandProposal,
  defaultTimeoutSec,
  type FoundCommand,
  findCommandsJsonSchema,
  findCommandsResult,
  implementJsonSchema,
  nameClashText,
  type TaskCommand,
} from "../../src/shared/task";

for (const m of ["server/tasks/proposals", "server/review/catalog"])
  console.log(`find-commands-rules.test.ts imported from ${Bun.resolveSync(`../../src/${m}`, import.meta.dir)}`);

// A program that exists on each test host, so the host check of a valid change passes.
const BIN = process.execPath;
const BUILD: TaskCommand = { id: "cmd1", name: "build", kind: "build", argv: [BIN, "run", "build"], timeoutSec: 600 };
const TEST: TaskCommand = { id: "cmd2", name: "CI python tests", kind: "test", argv: [BIN, "test", "ci"], timeoutSec: 900 };
const LINT: TaskCommand = { id: "cmd3", name: "lint", kind: "lint", argv: [BIN, "run", "lint"], timeoutSec: 300 };
const proposal = (p: Partial<CommandProposal>): CommandProposal => ({
  id: null,
  kind: "test",
  name: "unittests",
  argv: ["python", "-m", "pytest"],
  timeoutSec: 900,
  why: "ci.yml:12 runs it.",
  old: null,
  decision: "open",
  ...p,
});
const found = (c: Partial<FoundCommand>): FoundCommand => ({
  op: "add",
  id: null,
  kind: "test",
  name: "unittests",
  argv: [BIN, "test", "unit"],
  timeoutSec: null,
  why: ".github/workflows/ci.yml:20 runs it.",
  ...c,
});
const check = (changes: FoundCommand[], o: Partial<FoundInput> = {}) =>
  checkFound({ changes, commands: [BUILD, TEST, LINT], taken: [], needsTest: true, ...o });
// The reason of the one refused change.
const refusal = (changes: FoundCommand[], o: Partial<FoundInput> = {}) => {
  const r = check(changes, o);
  return r.notes.map((n) => n.slice(n.indexOf("The app refused it: ") + "The app refused it: ".length));
};

test("T1: changedList keeps the kind of a new command, so a new test command stays a test command", () => {
  const list = changedList([BUILD], [proposal({})]);
  expect(list).toEqual([BUILD, { id: "cmd2", name: "unittests", kind: "test", argv: ["python", "-m", "pytest"], timeoutSec: 900 }]);
});

describe("T2: checkFound (find-commands.md sections 2.4 and 2.4a)", () => {
  test("a new command of any kind passes; a null time limit takes the default of the kind", () => {
    const r = check([found({}), found({ kind: "setup", name: "venv", argv: [BIN, "install"] })]);
    expect(r.notes).toEqual([]);
    expect(r.proposals).toEqual([
      { ...proposal({}), argv: [BIN, "test", "unit"], timeoutSec: defaultTimeoutSec("test"), why: ".github/workflows/ci.yml:20 runs it." },
      {
        ...proposal({}),
        kind: "setup",
        name: "venv",
        argv: [BIN, "install"],
        timeoutSec: defaultTimeoutSec("setup"),
        why: ".github/workflows/ci.yml:20 runs it.",
      },
    ]);
  });

  test("a change keeps the stored name and kind; a null time limit keeps the stored limit; old holds the stored values", () => {
    const r = check([found({ op: "change", id: "cmd2", name: "other", argv: [BIN, "test", "all"] })]);
    expect(r).toEqual({
      proposals: [
        {
          ...TEST,
          argv: [BIN, "test", "all"],
          why: ".github/workflows/ci.yml:20 runs it.",
          old: { argv: TEST.argv, timeoutSec: 900 },
          decision: "open",
        },
      ],
      notes: [],
    });
  });

  test("a removal holds the stored command, its old values, and the remove mark", () => {
    const r = check([found({ op: "remove", id: "cmd3", argv: ["x"], why: "ci.yml lost the lint job." })]);
    expect(r).toEqual({
      proposals: [{ ...LINT, why: "ci.yml lost the lint job.", old: { argv: LINT.argv, timeoutSec: 300 }, decision: "open", remove: true }],
      notes: [],
    });
  });

  test("each refusal goes to the notes with its reason, and the other changes stay", () => {
    const cases: [string, FoundCommand[], string, Partial<FoundInput>?][] = [
      ["unknown ID", [found({ op: "change", id: "nope" })], "no approved command has this ID."],
      ["other kind", [found({ op: "change", id: "cmd2", kind: "lint" })], "the kind lint is not the approved kind test."],
      [
        "two changes of one ID",
        [found({ op: "change", id: "cmd2", argv: [BIN, "a"] }), found({ op: "change", id: "cmd2", argv: [BIN, "b"] })],
        "an earlier change of this run names the same command.",
      ],
      ["empty argument list", [found({ argv: [] })], "the argument list, the name, or the time limit is not valid."],
      ["empty name", [found({ name: "  " })], "the argument list, the name, or the time limit is not valid."],
      ["zero time limit", [found({ timeoutSec: 0 })], "the argument list, the name, or the time limit is not valid."],
      [
        "equal to the stored command",
        [found({ op: "change", id: "cmd2", argv: TEST.argv })],
        "the argument list and the time limit equal the approved ones.",
      ],
      [
        "env -S",
        [found({ argv: ["env", "-S", "A=1 bun test"] })],
        "env -S makes more arguments from one text, so the app could not show each variable and switch.",
      ],
      [
        "CI=",
        [found({ argv: ["env", "CI=1", BIN, "test"] })],
        "it sets the variable CI. The app sets no CI variable, as a normal clone has none.",
      ],
      ["a program that this computer lacks", [found({ argv: ["no-such-program-fc1"] })], "The command no-such-program-fc1 is not found."],
      ["name clash", [found({ name: "lint" })], nameClashText("lint")],
      ["argv of a listed command", [found({ name: "lint again", argv: LINT.argv })], "a command of the list has the same argument list."],
      ["add with an ID", [found({ op: "add", id: "cmd2" })], "a new command has no ID."],
      ["change without an ID", [found({ op: "change", id: null })], "change needs the ID of a command."],
      ["removal without an ID", [found({ op: "remove", id: null })], "remove needs the ID of a command."],
      ["removal of an unknown ID", [found({ op: "remove", id: "nope" })], "no command of this task has this ID."],
      [
        "removal after a change of the same ID",
        [found({ op: "change", id: "cmd3", kind: "lint", argv: [BIN, "lint"] }), found({ op: "remove", id: "cmd3" })],
        "an earlier change of this run names the same command.",
      ],
      [
        "change after a removal of the same ID",
        [found({ op: "remove", id: "cmd3" }), found({ op: "change", id: "cmd3", kind: "lint", argv: [BIN, "lint"] })],
        "an earlier change of this run names the same command.",
      ],
      ["removal of the last test command", [found({ op: "remove", id: "cmd2" })], NEEDS_TEST],
      [
        "list cap",
        [found({})],
        `A repository can have at most ${MAX_TASK_COMMANDS} commands.`,
        {
          commands: Array.from({ length: MAX_TASK_COMMANDS }, (_, i) => ({ ...TEST, id: `c${i}`, name: `t${i}`, argv: [BIN, `${i}`] })),
        },
      ],
    ];
    for (const [name, changes, reason, o] of cases) {
      const r = refusal(changes, o);
      expect({ name, refused: r.at(-1) }).toEqual({ name, refused: reason });
      expect({ name, kept: check(changes, o).proposals.length }).toEqual({ name, kept: changes.length - 1 });
    }
  });

  test("a note names the change: a new command by kind and name, a change or a removal by ID", () => {
    expect(check([found({ argv: [] })]).notes).toEqual([
      'Claude proposed a new test command "unittests". The app refused it: the argument list, the name, or the time limit is not valid.',
    ]);
    expect(check([found({ op: "change", id: "nope" })]).notes[0]).toStartWith("Claude proposed a change to command nope.");
    expect(check([found({ op: "remove", id: "nope" })]).notes[0]).toStartWith("Claude proposed the removal of command nope.");
  });

  test("a removal of the last test command passes when no code part needs it, and a new test command next to it passes", () => {
    expect(check([found({ op: "remove", id: "cmd2" })], { needsTest: false }).notes).toEqual([]);
    const r = check([found({}), found({ op: "remove", id: "cmd2" })]);
    expect([r.notes, r.proposals.map((p) => p.remove ?? false)]).toEqual([[], [false, true]]);
  });
});

describe("foundList and decideAll (find-commands.md sections 2.4a and 2.5)", () => {
  const removal = check([found({ op: "remove", id: "cmd3" })]).proposals[0] as CommandProposal;
  const unit = check([found({})]).proposals[0] as CommandProposal;

  test("a removal takes the command out, a new command joins with its kind, and the defaults keep their IDs", () => {
    expect(foundList([BUILD, TEST, LINT], [removal, unit], ["cmd4"], true)).toEqual([
      BUILD,
      TEST,
      { id: "cmd5", name: "unittests", kind: "test", argv: [BIN, "test", "unit"], timeoutSec: defaultTimeoutSec("test") },
    ]);
  });

  test("Approve of a removal of the last test command without its replacement is refused at the decision too", () => {
    const [drop, add] = check([found({}), found({ op: "remove", id: "cmd2" })]).proposals as [CommandProposal, CommandProposal];
    expect(foundList([BUILD, TEST], [add, drop], [], true)).not.toBe(NEEDS_TEST);
    expect(foundList([BUILD, TEST], [add], [], true)).toBe(NEEDS_TEST);
    expect(foundList([BUILD, TEST], [add], [], false)).toEqual([BUILD]);
  });

  test("decideAll: each choice through the proposal machine; an Approve of a stale change gives null", () => {
    expect(decideAll([removal, unit], ["approve", "discard"], [BUILD, TEST, LINT])).toEqual(["approved", "discarded"]);
    expect(decideAll([removal], ["approve"], [BUILD, TEST, { ...LINT, argv: [BIN, "lint", "--fix"] }])).toBeNull();
    expect(decideAll([removal], ["discard"], [BUILD, TEST])).toEqual(["discarded"]);
    expect(decideAll([unit], ["approve"], [BUILD, { ...TEST, name: "unittests" }])).toBeNull();
  });
});

describe("T3: the prompts and the schemas", () => {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");

  // The values of specRules at main 90c112a1, before commandRules moved out of it, plus the line of large-repos.md section 12, question 4.
  test("AC-FC6: the spec rules are byte-equal on each platform", () => {
    expect(sha(specRules(400, "win32", ["- tool line"]).join("\n"))).toBe(
      "bcc45a9107e784cd5c2b46de89ec04b3960092cbee946a54b66a9f4fb8a1d578",
    );
    expect(sha(specRules(400, "linux", ["- tool line"]).join("\n"))).toBe(
      "043bc1982cd9a7af7de0a214bd80d7b15fbfbf6b28a350a17b43dbb45f8162ce",
    );
    expect(sha(specRules(400, "darwin", ["- tool line"]).join("\n"))).toBe(
      "ee41caaf589c16e882926bc91480bfb794cf3e47fd15d754dc4e256e6c4eca05",
    );
  });

  test("the repair schema is byte-equal and has no op and no removal", () => {
    expect(sha(JSON.stringify(implementJsonSchema()))).toBe("848bf0834b43940134be4d6cda7f15afb8d87c46e704ec7c222519cf091abbbe");
  });

  test("the finder schema: op add, change, or remove; a null time limit; at most 10 changes", () => {
    const s = JSON.stringify(findCommandsJsonSchema());
    expect(s).toContain('"enum":["add","change","remove"]');
    expect(s).toContain('"type":["number","null"]');
    const many = Array.from({ length: 12 }, () => found({}));
    const cut = findCommandsResult.safeParse({
      summary: "x",
      changes: many,
      coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
    });
    expect(cut.success).toBe(false);
  });

  test("the finder rules: the lines of section 2.3, the shared command lines, no Agent tool, and short sentences", () => {
    const agent = findCommandsAgent({ id: "default", name: "Default", model: "opus" } as never, "win32").prompt;
    for (const line of FIND_COMMANDS_RULES) expect(agent).toContain(line);
    for (const line of specRules(400, "win32").filter(
      (l) => l.startsWith("When the Project instructions") || l.includes("without a shell"),
    ))
      expect(agent).toContain(line);
    expect(agent).not.toContain("rl-explorer");
    const long = FIND_COMMANDS_RULES.flatMap((l) => l.split(/(?<=[.?!])\s+/)).filter((s) => s.split(/\s+/).length > 20);
    expect(long).toEqual([]);
  });

  test("the stdin names the task, the branch head, and the two context files", () => {
    const text = buildFindCommandsPrompt({
      key: "K-1",
      project: "PROJ",
      repo: "repo",
      branch: "main",
      head: "abc",
      taskFile: false,
      attachments: false,
      answers: false,
    });
    for (const s of ["task K-1", "./repo holds the branch main at commit abc.", "./context/commands.md", "./context/earlier.md"])
      expect(text).toContain(s);
  });
});
