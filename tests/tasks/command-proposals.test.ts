// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/fix-setup-checks.md section 5.4 (WP-FS5): the app checks of each command change of a repair run, the env form,
// the stale check, and the command list of Approve. A temp folder stands in for the task folder, and a stub gives the git state of a
// path in repo/.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { changedList, checkChanges, type FileState, staleProposal } from "../../src/server/tasks/proposals";
import { parseCut } from "../../src/shared/caps";
import { MAX_TASK_COMMANDS } from "../../src/shared/dto";
import {
  type CommandProposal,
  envForm,
  type ImplementResult,
  implementJsonSchema,
  implementResult,
  nameClashText,
  type TaskCommand,
} from "../../src/shared/task";

console.log(`command-proposals.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/proposals", import.meta.dir)}`);

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fs5-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const task = join(root, "tasks", "1");
const repo = join(task, "part-1", "repo");
for (const d of [join(repo, "tools"), join(task, "part-1", "scratch"), join(task, "part-1", "context"), join(task, "part-2", "repo")])
  mkdirSync(d, { recursive: true });
for (const f of ["tools/run.ts", "tools/new.ts", "tools/stray.ts"]) writeFileSync(join(repo, f), "");
writeFileSync(join(task, "part-1", "scratch", "fix.sh"), "");
// A link in repo/ to the scratch folder of the part. Windows takes a junction without admin rights.
symlinkSync(join(task, "part-1", "scratch"), join(repo, "linked"), "junction");

const BUN = process.execPath;
const COMMANDS: TaskCommand[] = [
  { id: "s", name: "install", kind: "setup", argv: [BUN, "install"], timeoutSec: 600 },
  { id: "b", name: "build", kind: "build", argv: [BUN, "run", "build"], timeoutSec: 600 },
  { id: "t", name: "test", kind: "test", argv: [BUN, "test"], timeoutSec: 600 },
];
const STATES: Record<string, FileState> = { "tools/run.ts": "clean", "tools/new.ts": "changed" };
const state = async (p: string): Promise<FileState> => STATES[p] ?? "untracked";
type Change = ImplementResult["commandChange"][number];
const change = (o: Partial<Change> = {}): Change => ({
  id: "b",
  kind: "build",
  name: "",
  argv: [BUN, "run", "build", "--verbose"],
  timeoutSec: 600,
  why: "The build needs its log.",
  ...o,
});
const check = (changes: Change[], commands = COMMANDS) => checkChanges({ changes, commands, repo, task, state });
const refused = async (c: Change, commands = COMMANDS) => {
  const r = await check([c], commands);
  expect(r.proposals).toEqual([]);
  expect(r.notes).toHaveLength(1);
  return r.notes[0] as string;
};

describe("the app checks of a command change (fix-setup-checks.md section 5.4)", () => {
  test("a change of the build argv passes with old; name and kind come from the store", async () => {
    const r = await check([change({ name: "other name" })]);
    expect(r.notes).toEqual([]);
    expect(r.proposals).toEqual([
      {
        id: "b",
        kind: "build",
        name: "build",
        argv: [BUN, "run", "build", "--verbose"],
        timeoutSec: 600,
        why: "The build needs its log.",
        old: { argv: [BUN, "run", "build"], timeoutSec: 600 },
        decision: "open",
      },
    ]);
    // A new time limit alone is a change too.
    expect((await check([change({ argv: [BUN, "run", "build"], timeoutSec: 1200 })])).proposals).toHaveLength(1);
  });

  test("a new setup command passes with old null; a new command of another kind is refused", async () => {
    const r = await check([change({ id: null, kind: "setup", name: " generate ", argv: [BUN, "run", "gen"] })]);
    expect(r.proposals).toMatchObject([{ id: null, kind: "setup", name: "generate", old: null }]);
    expect(await refused(change({ id: null, kind: "test", name: "more tests" }))).toBe(
      'Claude proposed a change to a new setup command "more tests". The app refused it: only a setup command can be new.',
    );
  });

  test("unknown ID, other kind, same argv and time limit, and a second change of one command", async () => {
    expect(await refused(change({ id: "x" }))).toBe(
      "Claude proposed a change to command x. The app refused it: no approved command has this ID.",
    );
    expect(await refused(change({ kind: "test" }))).toContain("the kind test is not the approved kind build.");
    expect(await refused(change({ argv: [BUN, "run", "build"] }))).toContain(
      "the argument list and the time limit equal the approved ones.",
    );
    const r = await check([change(), change({ argv: [BUN, "run", "build", "--quiet"] })]);
    expect(r.proposals).toHaveLength(1);
    expect(r.notes).toEqual([
      "Claude proposed a change to command b. The app refused it: an earlier change of this run names the same command.",
    ]);
  });

  test("the taskCommand schema: an empty list, an empty item, a time limit out of range or not whole, and a bad new name", async () => {
    const invalid = "the argument list, the name, or the time limit is not valid.";
    for (const c of [
      change({ argv: [] }),
      change({ argv: [BUN, ""] }),
      change({ argv: Array.from({ length: 33 }, () => "x") }),
      change({ timeoutSec: 0 }),
      change({ timeoutSec: 4 * 3600 + 1 }),
      change({ timeoutSec: 1.5 }),
      change({ id: null, kind: "setup", name: "   " }),
      change({ id: null, kind: "setup", name: "n".repeat(61) }),
    ])
      expect(await refused(c)).toContain(invalid);
  });

  test("a path in the task folder outside repo/: ./scratch, ./context, another part, a --name=value item, an absolute path, and a link", async () => {
    const outside = "names a path in the task folder outside repo/.";
    for (const argv of [
      [BUN, "../scratch/fix.sh"],
      [BUN, "run", "build", `--config=${join(task, "part-1", "context", "step.md")}`],
      [BUN, "../../part-2/repo/x.ts"],
      [join(task, "part-1", "scratch", "fix.sh")],
      [BUN, "linked/fix.sh"],
      [BUN, `OUT=../out/x`],
    ])
      expect([argv.join(" "), await refused(change({ argv }))]).toEqual([argv.join(" "), expect.stringContaining(outside)]);
    // A path in repo/ and a path outside the task folder pass.
    expect((await check([change({ argv: [BUN, "run", "build", "--out=dist", root] })])).proposals).toHaveLength(1);
  });

  test("argv[0] in repo/: a tracked file with no change passes; a changed, a new, or an untracked file is refused", async () => {
    expect((await check([change({ argv: ["./tools/run.ts"] })])).notes).toEqual([]);
    expect(await refused(change({ argv: ["./tools/new.ts"] }))).toContain("./tools/new.ts is a file that this task added or changed.");
    expect(await refused(change({ argv: ["tools/stray.ts"] }))).toContain(
      "tools/stray.ts is not a file that git tracks in the repository.",
    );
    expect(await refused(change({ argv: [join(repo, "tools", "new.ts")] }))).toContain("is a file that this task added or changed.");
    // A path through the .git link names the git folder of the worktree, which git does not track.
    expect(await refused(change({ argv: [".git/hooks/pre-commit"] }))).toContain("is not a file that git tracks in the repository.");
  });

  test("a program that program() refuses: not found, and on Windows a .cmd file", async () => {
    expect(await refused(change({ argv: ["rl-no-such-program-fs5"] }))).toContain("The command rl-no-such-program-fs5 is not found.");
    if (process.platform === "win32") {
      writeFileSync(join(root, "tool.cmd"), "@echo off\n");
      expect(await refused(change({ argv: [join(root, "tool.cmd")] }))).toContain("runs through cmd.exe");
    }
  });

  test("a bare argv[0] that PATH resolves into repo/ or into the task folder counts by the file it names", async () => {
    // Bun.which takes a name with an extension of PATHEXT on Windows and an executable file elsewhere.
    const bin = (dir: string) => {
      for (const f of ["rl-gen-fs5", "rl-gen-fs5.exe"]) writeFileSync(join(dir, f), "");
      chmodSync(join(dir, "rl-gen-fs5"), 0o755);
    };
    bin(join(repo, "tools"));
    bin(join(task, "part-1", "scratch"));
    const old = process.env.PATH;
    try {
      process.env.PATH = `${join(repo, "tools")}${delimiter}${old}`;
      expect(await refused(change({ argv: ["rl-gen-fs5"] }))).toContain("rl-gen-fs5 is not a file that git tracks in the repository.");
      process.env.PATH = `${join(task, "part-1", "scratch")}${delimiter}${old}`;
      expect(await refused(change({ argv: ["rl-gen-fs5"] }))).toContain("rl-gen-fs5 names a path in the task folder outside repo/.");
    } finally {
      process.env.PATH = old;
    }
  });

  test("a name clash with the list, and the command cap of a repository", async () => {
    expect(await refused(change({ id: null, kind: "setup", name: "test", argv: [BUN, "x"] }))).toContain(nameClashText("test"));
    const r = await check([
      change({ id: null, kind: "setup", name: "gen", argv: [BUN, "gen"] }),
      change({ id: null, kind: "setup", name: "gen", argv: [BUN, "gen2"] }),
    ]);
    expect([r.proposals.length, r.notes]).toEqual([1, [expect.stringContaining(nameClashText("gen"))]]);
    const full = Array.from({ length: MAX_TASK_COMMANDS }, (_, i) => ({ ...(COMMANDS[2] as TaskCommand), id: `c${i}`, name: `c${i}` }));
    expect(await refused(change({ id: null, kind: "setup", name: "one more", argv: [BUN, "x"] }), full)).toContain(
      `A repository can have at most ${MAX_TASK_COMMANDS} commands.`,
    );
  });

  test("the env form: a CI variable and -S are refused before the program check", async () => {
    expect(await refused(change({ argv: ["env", "CI=1", BUN, "run", "build"] }))).toContain("it sets the variable CI.");
    expect(await refused(change({ argv: ["env", "-S", "CI=1 bun run build"] }))).toContain("env -S makes more arguments from one text");
  });
});

describe("the result field commandChange (fix-setup-checks.md section 8)", () => {
  const COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
  const run = (argv: string[], id: string | null = "t") =>
    parseCut(implementResult, { summary: "x", done: true, coverage: COVERAGE, commandChange: [{ ...change(), id, argv }] });

  test("--json-schema keeps the caps of the argument list and the ID, so the CLI asks again and the app never cuts them", () => {
    const item = (implementJsonSchema() as { properties: { commandChange: { items: { properties: Record<string, unknown> } } } }).properties
      .commandChange.items.properties;
    expect(item.argv).toMatchObject({ type: "array", maxItems: 32, items: { type: "string", maxLength: 1000 } });
    expect(item.id).toMatchObject({ anyOf: [{ type: "string", maxLength: 40 }, { type: "null" }] });
    for (const r of [run(Array.from({ length: 33 }, () => "a")), run(["a".repeat(1001)]), run(["a"], "i".repeat(41))])
      expect([r.success, r.cuts]).toEqual([false, []]);
    expect(run([BUN, "test"]).success).toBe(true);
    // Another run gets the default: no change.
    expect(implementResult.parse({ summary: "x", done: true, coverage: COVERAGE }).commandChange).toEqual([]);
  });
});

describe("envForm (GNU coreutils env and BSD env(1))", () => {
  test("the variables before the program, past the options and their values", () => {
    expect(envForm(["env", "TZ=UTC", "A=1", "bun", "test", "B=2"])).toEqual({ sets: ["TZ=UTC", "A=1"], split: false });
    expect(envForm(["/usr/bin/env", "-i", "PATH=/bin", "make"])).toEqual({ sets: ["PATH=/bin"], split: false });
    expect(envForm(["env", "-u", "HOME", "X=1", "make"])).toEqual({ sets: ["X=1"], split: false });
    expect(envForm(["env", "-uHOME", "-C", "/tmp", "X=1", "make"])).toEqual({ sets: ["X=1"], split: false });
    expect(envForm(["env", "--unset", "HOME", "--chdir=/tmp", "X=1", "make"])).toEqual({ sets: ["X=1"], split: false });
    expect(envForm(["env", "--", "A=1", "x"])).toEqual({ sets: ["A=1"], split: false });
    expect(envForm(["ENV.EXE", "-", "A=1", "x"])).toEqual({ sets: ["A=1"], split: false });
    expect(envForm(["env", "make", "A=1"])).toEqual({ sets: [], split: false });
  });

  test("-S, a cluster with S, and --split-string set split; another program gives null", () => {
    for (const argv of [
      ["env", "-S", "A=1 make"],
      ["env", "-iS", "A=1 make"],
      ["env", "-SA=1 make"],
      ["env", "--split-string=A=1 make"],
      ["env", "--split-string", "A=1 make"],
    ])
      expect([argv, envForm(argv)?.split]).toEqual([argv, true]);
    expect(envForm(["make", "CI=1"])).toBeNull();
    expect(envForm([])).toBeNull();
  });
});

describe("the stale check and the command list of Approve (fix-setup-checks.md section 5.4, Approve)", () => {
  const proposal = (o: Partial<CommandProposal> = {}): CommandProposal => ({
    id: "b",
    kind: "build",
    name: "build",
    argv: [BUN, "run", "build", "--verbose"],
    timeoutSec: 900,
    why: "",
    old: { argv: [BUN, "run", "build"], timeoutSec: 600 },
    decision: "open",
    ...o,
  });

  test("stale: the argv or the time limit of the store changed, or the command is gone; a new command whose name now exists", () => {
    expect(staleProposal(proposal(), COMMANDS)).toBe(false);
    const edit = (o: Partial<TaskCommand>) => COMMANDS.map((c) => (c.id === "b" ? { ...c, ...o } : c));
    expect(staleProposal(proposal(), edit({ argv: [BUN, "run", "build", "--fast"] }))).toBe(true);
    expect(staleProposal(proposal(), edit({ timeoutSec: 60 }))).toBe(true);
    expect(staleProposal(proposal(), edit({ name: "compile" }))).toBe(false);
    expect(
      staleProposal(
        proposal(),
        COMMANDS.filter((c) => c.id !== "b"),
      ),
    ).toBe(true);
    const add = proposal({ id: null, kind: "setup", name: "gen", old: null });
    expect(staleProposal(add, COMMANDS)).toBe(false);
    expect(staleProposal(add, [...COMMANDS, { ...(COMMANDS[0] as TaskCommand), id: "g", name: "gen" }])).toBe(true);
  });

  test("the list keeps the order and the names; a new setup command takes the first free cmd<n>; a clash or the cap gives the reason", () => {
    const add = proposal({ id: null, kind: "setup", name: "gen", argv: [BUN, "gen"], timeoutSec: 60, old: null });
    const taken = [...COMMANDS, { ...(COMMANDS[0] as TaskCommand), id: "cmd1", name: "fetch" }];
    const want: TaskCommand[] = [
      ...COMMANDS.map((c) => (c.id === "b" ? { ...c, argv: [BUN, "run", "build", "--verbose"], timeoutSec: 900 } : c)),
      taken[3] as TaskCommand,
      { id: "cmd2", name: "gen", kind: "setup", argv: [BUN, "gen"], timeoutSec: 60 },
    ];
    expect(changedList(taken, [proposal(), add])).toEqual(want);
    expect(changedList(COMMANDS, [{ ...add, name: "test" }])).toBe(nameClashText("test"));
    const full = Array.from({ length: MAX_TASK_COMMANDS }, (_, i) => ({ ...(COMMANDS[2] as TaskCommand), id: `c${i}`, name: `c${i}` }));
    expect(changedList(full, [add])).toBe(`A repository can have at most ${MAX_TASK_COMMANDS} commands.`);
  });
});
