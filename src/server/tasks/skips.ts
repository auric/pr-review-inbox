// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Skip for this part" on a red check (docs/plans/review-v2/skip-check.md). The user accepts one failure of one command in one part. The
// mark is StepDetail.skips of the check row, which only the click writes. "Skip this part" and the skipped commands after a red build are
// other things. Each doubt of the comparison gives a red check, so a new failure never counts as the skipped one.
import type { Database } from "bun:sqlite";
import { keptOutput, OUTPUT_TAIL, type StepDetail, stepDetail } from "../../shared/task";
import { isErrorLine } from "./checks";
import { patchStep, stepDetailOf } from "./implement";
import { MARK } from "./machine";
import { taskCommands } from "./tasks";

type StepCommand = StepDetail["commands"][number];
type Result = Pick<StepCommand, "argv" | "exit" | "timedOut" | "notRun" | "tail" | "excerpt">;
// result: the failure that the user skipped. at: the newest step of the part at the click.
export type Skip = { command: string; name: string; at: number; result: StepCommand };

// ---------- The failure lines of an output ----------

// Any line with such a word counts, because a wider match only stops more parts. It does not tell what failed: a header can hold it.
const FAILURE_WORD =
  /error|fail|fatal|exception|panic|abort|crash|segmentation fault|time[d-]* ?out|undefined (?:reference|symbol)|multiple definition/i;
// The documented lines that name a failure and that ERROR_LINES of checks.ts does not have: "(fail) <test>" of bun test, "Failed <test>"
// and "[FAIL]" of dotnet test, "ERROR <test>" of pytest, the text of a linker, TAP "not ok", the marks of Playwright, Jest, Vitest,
// Mocha, and node:test, "N) <title>" of Playwright and Mocha, "***" of ctest, the underlined title of pytest, "<file>:<line>:<col>
// lint/<rule>" of Biome, "<file>:<line>:<col>: <CODE> <text>" of flake8 and Ruff, and "[warn] <file>" of Prettier.
const FAILURE_TITLES = [
  /^\(fail\) /,
  /^Failed \S/,
  /\[FAIL\]$/,
  /^ERROR \S|^\S+::.+ ERROR\b/,
  /\bundefined reference to\b/,
  /^not ok\b/,
  /^[✘✖✕×●✗] \S/,
  /^\d+\) \S/,
  /^(?:\d+\/\d+ )?Test #\d+: .+\*\*\*/,
  /^_{2,} .+ _{2,}$/,
  /^\S+:\d+:\d+ (?:lint|assist|syntax|suppressions|parse)\b/,
  /^\S+ (?:format|organizeImports|assist|lint|parse)\b.*━{3}/,
  /^.+:\d+:\d+: [A-Z]+\d+ /,
  /^\[warn\] /,
];
// The documented lines of a test that passed or did not run, whose name can hold a word such as "error", and the help of rustc.
const NO_FAILURE = [
  /^test .+ \.\.\. (?:ok|ignored)\b/,
  /^\((?:pass|skip|todo)\) /,
  /^[✓✔√] /,
  /^ok \d+\b/,
  /^(?:=== (?:RUN|PAUSE|CONT)|--- (?:PASS|SKIP):) /,
  /^\[ (?:OK|RUN) \] /,
  /^PASS\b/,
  /^Passed \S.*\[[^\]]*\d ?m?s\]$/,
  /^(?:\[gw\d+\] \[ *\d+%\] )?(?:PASSED|SKIPPED|XFAIL) \S+::/,
  /^\S+::.+ (?:PASSED|SKIPPED|XFAIL)(?: \(.*\))?(?: \[ *\d+%\])?$/,
  /^(?:\d+\/\d+ )?Test #\d+: .+ Passed \d/,
  /^(?:For more information about this error, try|Some errors have detailed explanations:) /,
];
// The lines that only count the results. Documented formats: the counts alone (pytest, Playwright, bun test, Mocha, Clang, MSBuild), Jest
// and Vitest "Tests: 1 failed, 2 total", cargo, tsc and Biome "Found 2 errors", ESLint, dotnet, unittest, Surefire, ctest, GoogleTest,
// and node:test.
const WORDS =
  "failed|failing|fail|failures?|errors?|error\\(s\\)|warnings?|warning\\(s\\)|passed|passing|pass|skipped|skip|pending|todo|flaky|interrupted|did not run|total|deselected|xfailed|xpassed|rerun|expect\\(\\) calls|FAILED TESTS?";
const TOTALS = [
  new RegExp(
    `^(?:(?:Tests|Test Files|Test Suites|Snapshots|Errors):? )?\\d+ (?:${WORDS})(?:(?:[,;| ]|and )+\\d+ (?:${WORDS}))*(?: generated\\.?| \\(\\d+\\))?(?: in [\\d.]+ ?m?s(?: \\([\\d:]+\\))?)?$`,
    "i",
  ),
  /^test result: (?:ok|FAILED)\. \d+ passed; \d+ failed;/,
  /^error: (?:could not compile .+|aborting) due to (?:\d+ )?previous errors?/,
  /^Found \d+ errors?\b/,
  /^✖ \d+ problems? \(\d+ errors?, \d+ warnings?\)$/,
  /^\d+ errors? and \d+ warnings? potentially fixable\b/,
  /^(?:Failed|Passed)! +- Failed: *\d+, Passed: *\d+,/,
  /^Build failed with \d+ error/,
  /^FAILED \((?:[a-z ]+=\d+(?:, )?)+\)$/,
  /^(?:\[ERROR\] )?Tests run: \d+, Failures: \d+, Errors: \d+(?:, Skipped: \d+)?$/,
  /^\d+% tests passed, \d+ tests? failed out of \d+$/,
  /^\[ FAILED \] \d+ tests?, listed below:$/,
  /^[#ℹ] (?:fail|pass|tests|suites|cancelled|skipped|todo) \d+$/,
];
// Each number of failures of such a line: "2 failed", "Failed: 2", "failures=2", "fail 2", and "[ FAILED ] 2 tests".
const COUNTS = [/(\d+) (?:previous |tests? )?(fail|error)/gi, /\b(fail|error)[a-z]*(?:: *|=| )(\d+)/gi, /\[ (FAILED) \] (\d+)/g];
// The lines that repeat only that the command failed. An output with no other failure line does not show what failed.
const WRAPPERS = [
  /^FAIL$/,
  /^(?:failures|FAILURES|FAILED|Errors?|Error Message):?$/i,
  /\bexit(?:ed with)? (?:code|status)\b|\bcommand failed\b/i,
  /^error: (?:script|Recipe) /,
  /^error: test failed, to rerun/,
  /^(?:npm (?:ERR!|error)|ERR_PNPM)/,
  /\bELIFECYCLE\b/,
  /^Build FAILED\.?$/i,
  /^g?make(?:\[\d+\])?: \*\*\* /,
  /^ninja: build stopped/,
  /^collect2: error: ld returned/,
  /^The following tests FAILED:$/,
  /^Errors while running CTest/,
  /^=+ (?:ERRORS|FAILURES) =+$/,
  /^Traceback \(most recent call last\):$/,
];

// One line without ANSI codes, the node prefix "<n>>" of a parallel MSBuild, and runs of white space.
const plain = (line: string) =>
  Bun.stripANSI(line)
    .trim()
    .replace(/^\d+>\s*/, "")
    .replace(/\s+/g, " ");
// The parts of a failure line that change from run to run by the documented format of its tool: a duration, a counter, a progress mark,
// and the fill of a title. Any other changed number, port, folder, or time gives a new line, so the check is red.
const VARIES: [RegExp, string][] = [
  [/^\[xUnit\.net [\d:.]+\] /, ""],
  [/^\[gw\d+\] \[ *\d+%\] /, ""],
  [/^(\S+::.+ (?:FAILED|ERROR)) \[ *\d+%\]$/, "$1"],
  [/^(?:\d+\/\d+ )?Test #\d+: (.+?)(?: [\d.]+ sec)?$/, "Test: $1"],
  [/^\d+ - (.+ \((?:Failed|Not Run|Timeout|SEGFAULT|Subprocess aborted)\))$/, "$1"],
  [/^not ok \d+/, "not ok"],
  [/^\d+\) /, ") "],
  [/^\[ FAILED \] (.+) \(\d+ ms\)$/, "[ FAILED ] $1"],
  [/^(--- FAIL: .+) \([\d.]+s\)$/, "$1"],
  [/^(FAIL \S.*) \([\d.]+ s\)$/, "$1"],
  [/^(FAIL \S+) [\d.]+s$/, "$1"],
  [/^(\(fail\) .+) \[[\d.]+ ?m?s\]$/, "$1"],
  [/^(Failed .+) \[(?:< )?\d[\dhms ]*\]$/, "$1"],
  // Playwright: the number is the place in the run.
  [/^✘ \d+ (.+:\d+:\d+ › .+) \([\d.]+(?:ms|s|m|h)\)$/, "✘ $1"],
  [/^([✖✕×✗] .+) \((?:\d+ ms|[\d.]+ s|\d+\.\d+ms)\)$/, "$1"],
  [/^thread '(.*)' \(\d+\) panicked/, "thread '$1' panicked"],
  [/ [─━═=]{3,}$|[─━═]{3,}$/, ""],
  [/\S+-debug(?:-\d+)?\.log$/, "<npm log>"],
];
const steady = (key: string) => VARIES.reduce((x, [from, to]) => x.replace(from, to), key);

const isTotals = (key: string) => TOTALS.some((r) => r.test(key));
// "named": the line tells what failed. "word": it only holds a word of a failure. null: neither.
function failureOf(line: string, key: string): "named" | "word" | null {
  if (NO_FAILURE.some((r) => r.test(key))) return null;
  if ((isErrorLine(line) || FAILURE_TITLES.some((r) => r.test(key))) && !WRAPPERS.some((r) => r.test(key))) return "named";
  return FAILURE_WORD.test(key) || isErrorLine(line) ? "word" : null;
}

// lines: each failure line, with a number per time that it occurs: 0 for a text line, and the count for a line of totals. named: a line
// tells what failed. text: the newest output line of each.
type Failures = { lines: Map<string, number[]>; text: Map<string, string>; named: boolean };

export function failuresOf(output: string): Failures {
  const lines = new Map<string, number[]>();
  const text = new Map<string, string>();
  let named = false;
  const all = output.replaceAll("\r\n", "\n").split("\n");
  // ESLint prints a file once above its findings.
  let file = "";
  for (const [i, line] of all.entries()) {
    const add = (key: string, n: number) => {
      lines.set(key, [...(lines.get(key) ?? []), n]);
      text.set(key, line.trim());
    };
    const key = plain(line).replace(/^=+ (.*?) =+$/, (m, x: string) => (isTotals(x) ? x : m));
    if (isTotals(key)) {
      for (const r of COUNTS)
        for (const [, a, b] of key.matchAll(r)) {
          const [word, n] = /^\d/.test(a as string) ? [b as string, a as string] : [a as string, b as string];
          if (Number(n) > 0) add(/^f/i.test(word) ? "failed" : "error", Number(n));
        }
      continue;
    }
    if (!key || /^(?:\/|[A-Za-z]:[\\/])\S.*\.\w+$/.test(key)) {
      file = key;
      continue;
    }
    const kind = failureOf(line, key);
    if (!kind) continue;
    // rustc names the place on the next line. That line also follows a warning, so it counts only here.
    const place = /^error(?:\[\w+\])?:/.test(key) ? /^--> .+/.exec(plain(all[i + 1] ?? ""))?.[0] : undefined;
    const at = /^\d+:\d+ /.test(key) ? file : "";
    add([at, steady(key), place].filter(Boolean).join(" "), 0);
    named ||= kind === "named";
  }
  return { lines, text, named };
}

// ---------- The comparison (skip-check.md S3 to S5) ----------

const isCut = (r: Result) => r.excerpt !== undefined || Buffer.byteLength(r.tail) >= OUTPUT_TAIL;
// S5: a command that did not start, or that reached its time limit, needs no line that names its failure.
export const noCompare = (r: Result, now = failuresOf(keptOutput(r))): StepCommand["noCompare"] =>
  isCut(r) ? "cut" : now.named || r.notRun !== null || r.timedOut ? undefined : "no_line";

// same: the result is the skipped failure. unsure: the app cannot compare the outputs, because one shows no failure or lost its start, so
// the skip holds only while nothing changed. news: the lines that the skipped failure does not have, or has fewer times. changed: a Claude step or an update
// came after the click.
export function compareSkip(r: Result, skip: Result, changed: boolean): { same: boolean; unsure: boolean; news: string[] } {
  const end = r.exit === skip.exit && r.timedOut === skip.timedOut && r.notRun === skip.notRun;
  const was = failuresOf(keptOutput(skip));
  const now = failuresOf(keptOutput(r));
  const news: string[] = [];
  for (const [key, list] of now.lines) {
    const old = (was.lines.get(key) ?? []).toSorted((a, b) => b - a);
    if (list.toSorted((a, b) => b - a).some((n, i) => n > (old[i] ?? -1))) news.push(now.text.get(key) as string);
  }
  const cut = isCut(r) || isCut(skip);
  const unsure = cut || noCompare(r, now) !== undefined;
  // The skipped failure had a name, and this one has none.
  const lost = unsure && !cut && was.named;
  return { same: end && news.length === 0 && !lost && !(unsure && changed), unsure, news };
}

// A red result against the run of the same command on the part base. The part changed the tree, so an output that the app cannot compare
// is never "same". null: no such run.
export function againstBase(r: Result, base: Result | null): NonNullable<StepCommand["base"]> {
  if (!base) return "none";
  if (base.exit === 0) return "passed";
  const v = compareSkip(r, base, true);
  return v.same ? "same" : v.unsure ? "red" : "other";
}

// ---------- The skips of a part ----------

const sameArgv = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// The skips after the gate rows of a part, oldest first (skip-check.md S6). A green run and a changed command end a skip. Another failure
// does not: the skipped failure counts again when Claude fixed the other one.
export function skipsOf(rows: readonly { detail: StepDetail }[]): Map<string, Skip> {
  const out = new Map<string, Skip>();
  for (const { detail } of rows) {
    for (const c of detail.commands) {
      const s = c.id === null ? undefined : out.get(c.id);
      if (s && !c.skipped && !c.running && (c.exit === 0 || !sameArgv(c.argv, s.result.argv))) out.delete(s.command);
    }
    for (const id of detail.skips) {
      const c = detail.commands.find((x) => x.id === id);
      if (c && c.exit !== 0 && !c.skipped) out.set(id, { command: id, name: c.name, at: c.skipAt ?? 0, result: c });
    }
  }
  return out;
}

const Q = {
  // JSON.stringify writes detail_json, so the text of the first mark is exact. A part without a skip parses no output here.
  gates: `SELECT id, detail_json FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base') AND id > ${MARK}
    AND id >= (SELECT MIN(id) FROM task_step WHERE part = $part AND kind = 'check' AND id > ${MARK} AND instr(detail_json, '"skips":["'))
    ORDER BY id`,
  newest: "SELECT MAX(id) AS n FROM task_step WHERE part = $part",
  // A repair run changes no file.
  changed: `SELECT 1 FROM task_step WHERE part = $part AND id > $at AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve', 'update')
    AND NOT (kind = 'fix' AND item IS 'repair') LIMIT 1`,
};

const gateRows = (db: Database, part: number) =>
  (db.query(Q.gates).all({ part }) as { id: number; detail_json: string }[]).map((r) => ({
    id: r.id,
    detail: stepDetail.parse(JSON.parse(r.detail_json)),
  }));

// "Skip for this part" on a red command of the check row. Nothing else writes a skip, so no result of Claude can.
export function setSkip(db: Database, part: number, row: number, command: string) {
  const { n } = db.query(Q.newest).get({ part }) as { n: number };
  const d = stepDetailOf(db, row);
  patchStep(db, row, {
    skips: [...new Set([...d.skips, command])],
    commands: d.commands.map((c) => (c.id === command ? { ...c, userSkip: true, skipAt: n } : c)),
  });
}

// Undo: the check is red again in each row that the skip made green.
export function endSkip(db: Database, part: number, command: string) {
  for (const { id, detail } of gateRows(db, part))
    if (detail.skips.includes(command) || detail.commands.some((c) => c.id === command && c.userSkip))
      patchStep(db, id, {
        skips: detail.skips.filter((x) => x !== command),
        commands: detail.commands.map((c) => (c.id === command ? { ...c, userSkip: undefined, skipAt: undefined } : c)),
      });
}

// The skips that count now. A command that the task list no longer has, or has with other arguments, has none.
export function partSkips(db: Database, task: number, part: number): Map<string, Skip> {
  const skips = skipsOf(gateRows(db, part));
  if (!skips.size) return skips;
  const list = taskCommands(db, task);
  for (const s of skips.values()) if (!list.some((c) => c.id === s.command && sameArgv(c.argv, s.result.argv))) skips.delete(s.command);
  return skips;
}

// The comparison of a result with the skip of its command. null: the command has no skip.
export function skipCheck(db: Database, task: number, part: number) {
  const skips = partSkips(db, task, part);
  return (r: Result & { id: string | null }): (ReturnType<typeof compareSkip> & { skip: Skip }) | null => {
    const skip = r.id === null ? undefined : skips.get(r.id);
    return skip ? { ...compareSkip(r, skip.result, !!db.query(Q.changed).get({ part, at: skip.at })), skip } : null;
  };
}
export type SkipCheck = ReturnType<typeof skipCheck>;
