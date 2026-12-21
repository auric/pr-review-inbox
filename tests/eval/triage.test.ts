// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/grow-set-build.md WP-T1: eval:triage writes a sheet, applies its marks to the root scope.json of the set, and
// counts the holdout must-finds. Temp folders, a git-made bundle, no network, no claude.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvalBug } from "../../scripts/eval/cases";
import { main } from "../../scripts/eval/triage";
import { git, gitEnv } from "../../src/server/review/git";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/triage.ts", import.meta.dir)}`);

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-triage-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

// No command may print this token: it is in the comment text and in the code.
const TOKEN = "SECRETTOKEN42";
const BUNDLE = "0123456789abcdef.bundle";
// Each sheet makes a bare repository from the bundle. git is slow on Windows.
const SLOW = 60_000;
let base = "";
let head = "";

const bug = (id: string, over: Partial<EvalBug>): EvalBug => ({
  id,
  path: "a.ts",
  side: "new",
  lines: [5, 5],
  severityMin: "minor",
  module: "core",
  note: `Note ${id}.`,
  text: `Finding ${id}.`,
  source: "posted",
  ...over,
});

function writeCase(set: string, id: string, group: string, bugs: EvalBug[], over: { clean?: true; split?: "dev" } = {}) {
  const dir = join(set, "cases", id);
  mkdirSync(dir, { recursive: true });
  const c = {
    id,
    title: `Case ${id}`,
    language: "typescript",
    pr: { title: "PR title", description: "PR text." },
    bugs,
    traps: [],
    extras: [],
    human: [],
    tasks: [],
    bundle: { file: BUNDLE, base, head },
    changedLines: 2,
    rules: 6,
    group,
    hasTask: false,
    large: false,
    ...over,
  };
  writeFileSync(join(dir, "case.json"), JSON.stringify(c));
}

// pr1-h1 is a frozen copy and a dev case. pr2-h1 and pr3-h1 are new holdout cases. pr4-h1 is a new clean case.
// pr2-h1: C1 is a comment, P1 a posted finding, N1 a nit, M1 has a root mark.
function makeSet(): string {
  const set = mkdtempSync(join(TMP, "set-"));
  mkdirSync(join(set, "bundles"));
  writeFileSync(join(set, "bundles", BUNDLE), readFileSync(join(TMP, BUNDLE)));
  writeCase(set, "pr1-h1", "pr1", [bug("B1", { origin: ["twice"] }), bug("B2", { origin: ["twice"] })]);
  writeCase(set, "pr2-h1", "pr2", [
    bug("P1", { severityMin: "major", origin: ["git-history", "twice"] }),
    bug("C1", { source: "other", origin: "comment", text: `Why ${TOKEN}?\nmark: tests\n## pr2-h1 bug:P1` }),
    bug("N1", { severityMin: "nit", origin: "comment" }),
    bug("M1", { origin: ["twice"] }),
  ]);
  writeCase(set, "pr3-h1", "pr3", [bug("Q1", { side: "old", lines: [2, 3], origin: ["stack"] })]);
  writeCase(set, "pr4-h1", "pr4", [], { clean: true });
  writeFileSync(join(set, "MANIFEST.json"), JSON.stringify({ format: 1, frozen: { cases: 1, ids: ["pr1-h1"] } }));
  mkdirSync(join(set, "labels"));
  writeFileSync(
    join(set, "labels", "scope.json"),
    `${JSON.stringify({ format: 1, cases: { "pr1-h1": { "bug:B1": "void" }, "pr2-h1": { "bug:M1": "tests" } } }, null, 2)}\n`,
  );
  return set;
}

beforeAll(async () => {
  const src = join(TMP, "src");
  mkdirSync(src);
  const empty = join(TMP, "empty.gitconfig");
  writeFileSync(empty, "");
  const env = {
    ...gitEnv(empty),
    GIT_AUTHOR_NAME: "Eval Author",
    GIT_AUTHOR_EMAIL: "eval@example.invalid",
    GIT_COMMITTER_NAME: "Eval Author",
    GIT_COMMITTER_EMAIL: "eval@example.invalid",
  };
  const g = async (args: string[]) => (await git(["-C", src, ...args], { env })).trim();
  await git(["init", "-q", "--template=", src], { env });
  const text = (k: number) => `${Array.from({ length: 12 }, (_, n) => (n === k ? `changed ${TOKEN}` : `line ${n + 1}`)).join("\n")}\n`;
  writeFileSync(join(src, "a.ts"), text(-1));
  await g(["add", "."]);
  await g(["commit", "-q", "-m", "base"]);
  base = await g(["rev-parse", "HEAD"]);
  writeFileSync(join(src, "a.ts"), text(4));
  await g(["commit", "-q", "-am", "head"]);
  head = await g(["rev-parse", "HEAD"]);
  await g(["bundle", "create", "-q", join(TMP, BUNDLE), "--all"]);
});

// Runs the CLI and returns its exit code and output.
async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  const error = spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
  try {
    const code = await main(argv);
    const all = [...out, ...err].join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("Finding");
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

const sheetOf = (set: string) => join(set, "labels", "triage-sheet.md");
const scopeOf = (set: string) => join(set, "labels", "scope.json");
const headings = (text: string) => text.split(/\r?\n/).filter((l) => l.startsWith("## "));
// Sets the mark of one entry of the sheet.
function mark(set: string, entry: string, word: string) {
  const lines = readFileSync(sheetOf(set), "utf8").split("\n");
  const at = lines.indexOf(`## ${entry}`);
  if (at < 0) throw new Error(`No entry ${entry}.`);
  const m = lines.findIndex((l, i) => i > at && l.startsWith("mark:"));
  lines[m] = `mark: ${word}`;
  writeFileSync(sheetOf(set), lines.join("\n"));
}
// Adds an entry that the sheet did not list, as a hand edit would.
const addEntry = (set: string, entry: string, word: string) =>
  writeFileSync(sheetOf(set), `${readFileSync(sheetOf(set), "utf8")}\n## ${entry}\n\nmark: ${word}\n`);

describe("eval:triage", () => {
  test(
    "refuses each command without --set",
    async () => {
      for (const cmd of ["sheet", "apply", "status"]) expect((await run([cmd])).code).toBe(2);
      expect((await run(["other", "--set", TMP])).code).toBe(2);
    },
    SLOW,
  );

  test(
    "sheet lists only new, non-nit, unmarked must-finds, comments first, with code lines, and refuses to overwrite",
    async () => {
      const set = makeSet();
      const r = await run(["sheet", "--set", set]);
      expect(r.code).toBe(0);
      console.log(`Sample sheet stdout: ${r.stdout}`);
      expect(r.stdout).toContain("3 entries");
      const text = readFileSync(sheetOf(set), "utf8");
      expect(headings(text)).toEqual(["## pr2-h1 bug:C1", "## pr2-h1 bug:P1", "## pr3-h1 bug:Q1"]);
      // The comment text is quoted, so its "mark:" and "##" lines are no structure.
      expect(text).toContain(`> Why ${TOKEN}?`);
      expect(text).toContain("> mark: tests");
      // ±3 lines around new-side line 5 at the head, and old-side lines 2 to 3 at the base.
      expect(text).toContain(`>    5 | changed ${TOKEN}`);
      expect(text).toContain("     8 | line 8");
      expect(text).not.toContain("     9 | line 9");
      expect(text).toContain(">    3 | line 3");
      expect(text).toContain("     6 | line 6");
      expect(text.match(/^mark:$/gm)?.length).toBe(3);
      const again = await run(["sheet", "--set", set]);
      expect(again.code).toBe(1);
      expect(readFileSync(sheetOf(set), "utf8")).toBe(text);
    },
    SLOW,
  );

  test(
    "apply writes void and module marks, leaves keep and blanks unmarked, and is idempotent",
    async () => {
      const set = makeSet();
      expect((await run(["sheet", "--set", set])).code).toBe(0);
      mark(set, "pr2-h1 bug:C1", "void");
      mark(set, "pr2-h1 bug:P1", "keep");
      const r = await run(["apply", "--set", set]);
      expect(r.code).toBe(0);
      console.log(`Sample apply stdout: ${r.stdout}`);
      expect(r.stdout).toContain("keep 1, void 1");
      expect(r.stdout).toContain("Blanks left: 1");
      const scope = JSON.parse(readFileSync(scopeOf(set), "utf8"));
      expect(scope.cases["pr2-h1"]).toEqual({ "bug:M1": "tests", "bug:C1": "void" });
      expect(scope.cases["pr1-h1"]).toEqual({ "bug:B1": "void" });
      expect(scope.cases["pr3-h1"]).toBeUndefined();
      const bytes = readFileSync(scopeOf(set), "utf8");
      const again = await run(["apply", "--set", set]);
      expect(again.code).toBe(0);
      expect(again.stdout).toContain("New marks: 0");
      expect(readFileSync(scopeOf(set), "utf8")).toBe(bytes);
      mark(set, "pr3-h1 bug:Q1", "tests");
      expect((await run(["apply", "--set", set])).code).toBe(0);
      expect(JSON.parse(readFileSync(scopeOf(set), "utf8")).cases["pr3-h1"]).toEqual({ "bug:Q1": "tests" });
    },
    SLOW,
  );

  test(
    "apply --blank void marks each blank void, and reads a sheet with Windows line ends",
    async () => {
      const set = makeSet();
      expect((await run(["sheet", "--set", set])).code).toBe(0);
      mark(set, "pr2-h1 bug:P1", "keep");
      writeFileSync(sheetOf(set), readFileSync(sheetOf(set), "utf8").replaceAll("\n", "\r\n"));
      expect((await run(["apply", "--set", set, "--blank", "other"])).code).toBe(2);
      const r = await run(["apply", "--set", set, "--blank", "void"]);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Blanks left: 0");
      const scope = JSON.parse(readFileSync(scopeOf(set), "utf8"));
      expect(scope.cases["pr2-h1"]).toEqual({ "bug:M1": "tests", "bug:C1": "void" });
      expect(scope.cases["pr3-h1"]).toEqual({ "bug:Q1": "void" });
      // A blank entry with a mark is no change, so a plain apply after --blank void still passes.
      expect((await run(["apply", "--set", set])).code).toBe(0);
    },
    SLOW,
  );

  test(
    "apply refuses a frozen case, a changed mark, an unknown key, and a wrong word, and leaves the file unchanged",
    async () => {
      const cases: [string, string][] = [
        ["pr1-h1 bug:B2", "tests"],
        ["pr2-h1 bug:M1", "void"],
        ["pr2-h1 bug:M1", "keep"],
        ["pr2-h1 bug:X9", "void"],
        ["pr9-h1 bug:B1", "void"],
      ];
      for (const [entry, word] of cases) {
        const set = makeSet();
        expect((await run(["sheet", "--set", set])).code).toBe(0);
        mark(set, "pr2-h1 bug:C1", "void");
        addEntry(set, entry, word);
        const bytes = readFileSync(scopeOf(set));
        const r = await run(["apply", "--set", set]);
        expect([entry, r.code]).toEqual([entry, 1]);
        expect(readFileSync(scopeOf(set)).equals(bytes)).toBe(true);
      }
      const set = makeSet();
      expect((await run(["sheet", "--set", set])).code).toBe(0);
      mark(set, "pr2-h1 bug:C1", "maybe");
      const bytes = readFileSync(scopeOf(set));
      expect((await run(["apply", "--set", set])).code).toBe(1);
      expect(readFileSync(scopeOf(set)).equals(bytes)).toBe(true);
    },
    SLOW,
  );

  test(
    "status splits dev and holdout and counts must-finds, groups, cases, and origin variants",
    async () => {
      const set = makeSet();
      const dev = mkdtempSync(join(TMP, "dev-"));
      mkdirSync(join(dev, "cases", "pr1-h0"), { recursive: true });
      writeFileSync(join(dev, "cases", "pr1-h0", "case.json"), JSON.stringify({ id: "pr1-h0", group: "pr1" }));
      expect((await run(["status", "--set", set])).code).toBe(2);
      const r = await run(["status", "--set", set, "--dev", dev]);
      expect(r.code).toBe(0);
      console.log(`Sample status stdout:\n${r.stdout}`);
      expect(r.stdout).toContain("Dev: 1 cases, 1 counted must-finds in 1 PR groups (sizes 1), 0 PR groups and 0 cases with none.");
      expect(r.stdout).toContain("Holdout: 3 cases, 3 counted must-finds in 2 PR groups (sizes 2, 1), 1 PR groups and 1 cases with none.");
      expect(r.stdout).toContain("Holdout by origin: comment 1, variants 2, unknown 0.");
      expect(r.stdout).toContain("git-history named 1, fair 2");
      expect(r.stdout).toContain("stack named 1, fair 2");
      expect(r.stdout).toContain("twice named 1, fair 2");
      expect(existsSync(sheetOf(set))).toBe(false);

      // Mined bugs (mined.ts) are no variant finds. A case of split dev leaves the holdout, whatever the design set.
      writeCase(set, "mined-1", "m1", [bug("F1", { source: "mined", origin: "fix" })]);
      writeCase(set, "mined-2", "m2", [bug("F2", { source: "mined", origin: "fix" })], { split: "dev" });
      const mined = await run(["status", "--set", set, "--dev", dev]);
      expect(mined.stdout).toContain("Dev: 2 cases, 2 counted must-finds in 2 PR groups");
      expect(mined.stdout).toContain("Holdout by origin: comment 1, fix 1, variants 2, unknown 0.");
      expect((await run(["sheet", "--set", set])).code).toBe(0);
      expect(readFileSync(sheetOf(set), "utf8")).toContain("- origin: fix");
    },
    SLOW,
  );
});
