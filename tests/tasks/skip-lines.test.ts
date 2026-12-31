// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// skip-check.md S3 to S5 (C3 to C6, C8): the comparison of a red check with the failure that the user skipped, on outputs in the format
// of real tools. A new failure must never count as the skipped one.
import { describe, expect, test } from "bun:test";
import { errorLines, excerptOf } from "../../src/server/tasks/checks";
import { againstBase, compareSkip, failuresOf, noCompare } from "../../src/server/tasks/skips";
import { OUTPUT_TAIL } from "../../src/shared/task";

console.log(`skip-lines.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/skips", import.meta.dir)}`);

type Result = Parameters<typeof compareSkip>[0];
const out = (tail: string, o: Partial<Result> = {}): Result => ({ argv: ["tool"], exit: 1, timedOut: false, notRun: null, tail, ...o });
const same = (now: string, was: string, changed = true) => compareSkip(out(now), out(was), changed).same;

// was: the skipped failure. again: the same failure in another run, with other times and more passed tests. fewer: one failure less.
// swapped: one failure went and another one came, so the totals are equal.
type Tool = { was: string; again: string; fewer: string; more: string; swapped: string };
const bun = (names: string[], ms: string, pass: number) =>
  `bun test v1.4.5 (a7733435c)

a.test.ts:
${names.map((n) => `(fail) ${n} [${ms}ms]\n  ^ this test timed out after 50ms.`).join("\n")}
(pass) shows an error ${pass} [0.0${pass}ms]

 ${pass} pass
 ${names.length} fail
 ${pass} expect() calls
Ran ${pass + names.length} tests across 1 file. [${ms}.00ms]
error: script "test" exited with code 1`;
const playwright = (names: string[], ms: number, pass: number) =>
  `Running ${pass + names.length} tests using 2 workers

  ✓  1 a.spec.ts:4:1 › shows an error (${ms}ms)
${names.map((n, i) => `  ✘  ${ms + i} [chromium] › a.spec.ts:2:1 › ${n} (${ms}ms)`).join("\n")}

${names
  .map(
    (n, i) => `  ${i + 1}) [chromium] › a.spec.ts:2:1 › ${n} ──────────────

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 2
    Received: 1`,
  )
  .join("\n\n")}

  ${names.length} failed
${names.map((n) => `    [chromium] › a.spec.ts:2:1 › ${n} ──────────────`).join("\n")}
  ${pass} passed (1.${pass}s)`;
const pytest = (names: string[], ms: string, pass: number) =>
  `============================= test session starts =============================
platform linux -- Python 3.12.9, pytest-9.0.2, pluggy-1.6.0
asyncio: mode=Mode.STRICT, debug=False, asyncio_default_fixture_loop_scope=None
collected ${pass + names.length} items

=================================== ERRORS ====================================
${names
  .map(
    (n) => `________________________ ERROR at setup of ${n} _________________________

>       raise RuntimeError("no server")
E       RuntimeError: no server

test_a.py:6: RuntimeError`,
  )
  .join("\n")}
=========================== short test summary info ===========================
${names.map((n) => `ERROR test_a.py::${n} - RuntimeError: no server`).join("\n")}
==================== ${pass} passed, ${names.length} error${names.length > 1 ? "s" : ""} in ${ms}s =====================`;
const cargo = (names: string[], thread: string, pass: number) =>
  `   Compiling sample v0.1.0 (/work/sample)
    Finished \`test\` profile [unoptimized + debuginfo] target(s) in 3.0${pass}s

running ${pass + names.length} tests
test reads_error ... ok
${names.map((n) => `test ${n} ... FAILED`).join("\n")}

failures:

${names
  .map(
    (n) => `---- ${n} stdout ----

thread '${n}' (${thread}) panicked at src/lib.rs:1:21:
assertion \`left == right\` failed
  left: 1
 right: 2`,
  )
  .join("\n\n")}

failures:
${names.map((n) => `    ${n}`).join("\n")}

test result: FAILED. ${pass} passed; ${names.length} failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.0${pass}s

error: test failed, to rerun pass \`--lib\``;
const msbuild = (names: string[], time: string, warnings: number) => {
  const lines = names.map((n) => `C:\\work\\A.cs(1,28): error CS0103: The name '${n}' does not exist [C:\\work\\a.csproj]`);
  return `${lines.map((l, i) => `  ${i + 2}>${l}`).join("\r\n")}\r\n\r\nBuild FAILED.\r\n\r\n${lines.join("\r\n")}\r\n    ${warnings} Warning(s)\r\n    ${names.length} Error(s)\r\n\r\nTime Elapsed 00:00:0${time}\r\n`;
};
const gcc = (names: string[], extra: string) =>
  `${names
    .map(
      (n) =>
        `/usr/bin/ld: /tmp/cc.o: in function \`main':\na.c:(.text+0x9): undefined reference to \`${n}'\nb.c:2:15: error: '${n}' undeclared`,
    )
    .join("\n")}
collect2: error: ld returned 1 exit status
make: *** [Makefile:2: all] Error 1
${extra}`;
const dotnet = (names: string[], ms: number, pass: number) =>
  `${names
    .map(
      (n) => `[xUnit.net 00:00:00.${ms}]     Sample.Tests.${n} [FAIL]
  Failed Sample.Tests.${n} [${ms} ms]
  Error Message:
   Assert.Equal() Failure: Values differ
  Stack Trace:
     at Sample.Tests.${n}() in /work/Tests.cs:line 9`,
    )
    .join("\n")}

Failed!  - Failed:     ${names.length}, Passed:     ${pass}, Skipped:     0, Total:     ${pass + names.length}, Duration: ${ms} ms - Sample.dll (net10.0)`;
const eslint = (names: string[], file: string, warnings: number) =>
  `
/work/src/${file}
${names.map((n) => `  1:25  error  '${n}' is not defined  no-undef`).join("\n")}
${Array.from({ length: warnings }, (_, i) => `  ${i + 9}:1  warning  Unexpected console statement  no-console`).join("\n")}

✖ ${names.length + warnings} problem${names.length + warnings > 1 ? "s" : ""} (${names.length} error${names.length > 1 ? "s" : ""}, ${warnings} warnings)
  ${names.length} error${names.length > 1 ? "s" : ""} and 0 warnings potentially fixable with the \`--fix\` option.
`;
const ctest = (names: string[], sec: string, pass: number) =>
  `Test project /work/build
    Start 1: good
1/${pass + names.length} Test #1: good .............................   Passed    ${sec} sec
${names.map((n, i) => `${i + 2}/${pass + names.length} Test #${pass + i}: ${n} ..............................***Failed    ${sec} sec`).join("\n")}

50% tests passed, ${names.length} tests failed out of ${pass + names.length}

Total Test time (real) =   ${sec} sec

The following tests FAILED:
${names.map((n, i) => `\t  ${pass + i} - ${n} (Failed)`).join("\n")}
Errors while running CTest`;
const go = (names: string[], sec: string, pass: number) =>
  `--- PASS: TestError${pass} (${sec}s)
${names.map((n) => `--- FAIL: ${n} (${sec}s)\n    a_test.go:3: got 1`).join("\n")}
FAIL
FAIL\tsample\t1.${sec.slice(2)}s
FAIL`;
const biome = (names: string[], ms: number, _pass: number) =>
  `${names.map((n) => `src/${n}.js:1:5 lint/correctness/noUnusedVariables  FIXABLE  ━━━━━━━━━━━━\n\n  ! This variable is unused.\n`).join("\n")}
Checked 3 files in ${ms}ms. No fixes applied.
Found ${names.length} error${names.length > 1 ? "s" : ""}.
error: script "lint" exited with code 1`;
// Vitest 5.1.2, default reporter.
const vitest = (names: string[], time: string, pass: number) => {
  const ms = time.includes(".") ? `${time}s` : `${time}ms`;
  return `
 RUN  v5.1.2 /work

 ❯ a.test.js (${pass + names.length} tests | ${names.length} failed) ${ms}
${names.map((n) => `   × ${n} ${ms}`).join("\n")}

⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${names.length} ⎯⎯⎯⎯⎯⎯⎯

${names.map((n, i) => ` FAIL  a.test.js > ${n}\nAssertionError: expected 1 to be 2 // Object.is equality\n\n⎯⎯⎯⎯⎯⎯⎯⎯[${i + 1}/${names.length}]⎯`).join("\n\n")}

 Test Files  1 failed (1)
      Tests  ${names.length} failed | ${pass} passed (${pass + names.length})
   Start at  16:39:0${pass}
   Duration  52${pass}ms (transform 33%, tests 29%, import 28%, worker 9%)`;
};
const gradle = (names: string[], time: string, pass: number) =>
  `> Task :test FAILED

${names.map((n) => `FeatureTest > ${n}() FAILED\n    java.net.ConnectException at FeatureTest.java:9`).join("\n\n")}

${pass + names.length} tests completed, ${names.length} failed

FAILURE: Build failed with an exception.

* What went wrong:
Execution failed for task ':test'.

BUILD FAILED in ${time}s`;
const surefire = (names: string[], sec: string, pass: number) => {
  const counts = `Tests run: ${pass + names.length}, Failures: ${names.length}, Errors: 0, Skipped: 0`;
  return `[ERROR] ${counts}, Time elapsed: ${sec} s <<< FAILURE! -- in a.FeatureTest
${names.map((n) => `[ERROR] a.FeatureTest.${n} -- Time elapsed: ${sec} s <<< FAILURE!\norg.opentest4j.AssertionFailedError: expected: <1> but was: <2>`).join("\n")}
[ERROR] Failures:
${names.map((n) => `[ERROR]   FeatureTest.${n}:9 expected: <1> but was: <2>`).join("\n")}
[ERROR] ${counts}
[INFO] BUILD FAILURE
[INFO] Total time:  ${sec} s`;
};
const nextest = (names: string[], sec: string, pass: number) =>
  `    Starting ${pass + names.length} tests across 1 binary
        PASS [   ${sec}s] (1/${pass + names.length}) app tests::reads_error
${names.map((n, i) => `        FAIL [   ${sec}s] (${i + 2}/${pass + names.length}) app tests::${n}`).join("\n")}
  Cancelling due to test failure: ${pass} tests still running
     Summary [   ${sec}s] ${pass + names.length} tests run: ${pass} passed, ${names.length} failed, 0 skipped
error: test run failed`;
const rspec = (names: string[], sec: string, pass: number) =>
  `${names.map((n, i) => `  ${i + 1}) App ${n} the file\n     Failure/Error: expect(1).to eq(2)`).join("\n\n")}

Finished in ${sec} seconds
${pass + names.length} examples, ${names.length} failure${names.length > 1 ? "s" : ""}

Failed examples:

${names.map((n) => `rspec ./spec/a_spec.rb:3 # App ${n} the file`).join("\n")}`;

function tool<A, B>(f: (names: string[], a: A, b: B) => string, first: [A, B], next: [A, B]): Tool {
  return {
    was: f(["adds", "loads"], ...first),
    again: f(["adds", "loads"], ...next),
    fewer: f(["loads"], ...next),
    more: f(["adds", "loads", "saves"], ...next),
    swapped: f(["adds", "saves"], ...next),
  };
}
const TOOLS: Record<string, Tool> = {
  "bun test": tool(bun, ["0.27", 1], ["50.5", 3]),
  Playwright: tool(playwright, [8, 1], [112, 4]),
  pytest: tool(pytest, ["0.35", 1], ["1.16", 3]),
  "cargo test": tool(cargo, ["22464", 1], ["871", 3]),
  MSBuild: tool(msbuild, ["4.54", 0], ["9.10", 2]),
  "GCC and ld": tool((n: string[], a: string, b: string) => gcc(n, a + b), ["", ""], ["", ""]),
  "dotnet test": tool(dotnet, [5, 1], [45, 3]),
  ctest: tool(ctest, ["0.01", 1], ["1.20", 3]),
  "go test": tool(go, ["0.00", 1], ["0.21", 2]),
  Biome: tool(biome, [5, 0], [78, 0]),
  ESLint: tool((n: string[], a: string, w: number) => eslint(n, a, w), ["a.js", 1], ["a.js", 1]),
  Vitest: tool(vitest, ["37", 1], ["1.24", 3]),
  Gradle: tool(gradle, ["3", 1], ["1m 4", 3]),
  "Maven Surefire": tool(surefire, ["0.048", 1], ["1.051", 3]),
  "cargo nextest": tool(nextest, ["0.006", 1], ["1.107", 3]),
  RSpec: tool(rspec, ["0.01", 1], ["0.32", 3]),
};

describe("the comparison with the skipped failure", () => {
  for (const [name, o] of Object.entries(TOOLS))
    test(`${name}: the same failure and a smaller one count, a new failure does not`, () => {
      expect({ again: same(o.again, o.was), fewer: same(o.fewer, o.was) }).toEqual({ again: true, fewer: true });
      expect({ more: same(o.more, o.was), swapped: same(o.swapped, o.was) }).toEqual({ more: false, swapped: false });
      // S3 also holds right after the click.
      expect({ more: same(o.more, o.was, false), swapped: same(o.swapped, o.was, false) }).toEqual({ more: false, swapped: false });
      const v = compareSkip(out(o.more), out(o.was), true);
      expect({ unsure: v.unsure, named: v.news.some((l) => l.includes("saves")) }).toEqual({ unsure: false, named: true });
      expect(v.news.filter((l) => l.includes("loads"))).toEqual([]);
    });

  test("ERROR_LINES alone misses the failed tests of bun test, pytest, and dotnet test, and the findings of Biome", () => {
    // Why skips.ts has its own lines: with errorLines, the swapped failures of these tools look old.
    const old = (t: Tool) => errorLines(t.swapped).every((l) => errorLines(t.was).includes(l));
    expect(["bun test", "pytest", "dotnet test", "Biome"].map((n) => [n, old(TOOLS[n] as Tool)])).toEqual([
      ["bun test", true],
      ["pytest", true],
      ["dotnet test", true],
      ["Biome", true],
    ]);
  });

  test("C4: the same error line one more time is new, and the same number of times is not", () => {
    const line = "main.obj : error LNK2019: unresolved external symbol";
    expect(same(`${line}\n${line}`, `${line}\n${line}`)).toBe(true);
    expect(same(`${line}\n${line}\n${line}`, `${line}\n${line}`)).toBe(false);
    expect(compareSkip(out(`${line}\n${line}`), out(line), false).news).toEqual([line]);
  });

  test("the same finding in another file is new: ESLint and rustc name the place on another line", () => {
    expect(same(eslint(["missing"], "b.js", 1), eslint(["missing"], "a.js", 1))).toBe(false);
    const rust = (at: string, warn: string) =>
      `warning: unused variable: \`x\`\n --> src/${warn}.rs:9:9\n\nerror[E0308]: mismatched types\n --> src/${at}.rs:1:20\n  |\n\nFor more information about this error, try \`rustc --explain E0308\`.\nerror: could not compile \`sample\` (lib) due to 1 previous error; 1 warning emitted`;
    expect(same(rust("lib", "b"), rust("lib", "a"))).toBe(true);
    expect(same(rust("b", "a"), rust("lib", "a"))).toBe(false);
  });

  test("C6: an output that names no failure holds only while nothing changed, and the result says unsure", () => {
    for (const text of [
      "",
      "2 problems",
      "FAIL\n",
      'error: script "test" exited with code 1',
      "Checking the default error rules\n3 failed",
      "npm error code 1\nnpm error A complete log of this run can be found in: /tmp/2026-01-02T03_04_05_006Z-debug-0.log",
    ]) {
      expect({ text, ...compareSkip(out(text), out(text), false) }).toEqual({ text, same: true, unsure: true, news: [] });
      expect({ text, ...compareSkip(out(text), out(text), true) }).toEqual({ text, same: false, unsure: true, news: [] });
    }
    // The totals still count.
    expect(same("4 failed", "3 failed", false)).toBe(false);
    // The skipped failure had a name, and this one has none.
    expect(same("2 problems", "error: a", false)).toBe(false);
    // The skipped failure had no name, and this one has one.
    expect(compareSkip(out("error: a"), out("2 problems"), false)).toEqual({ same: false, unsure: false, news: ["error: a"] });
  });

  test("another end is another failure, also with the same lines", () => {
    const was = out("error: a");
    for (const o of [{ exit: 2 }, { exit: null }, { exit: null, timedOut: true }, { exit: null, notRun: "Not found: tool" }])
      expect({ o, same: compareSkip(out("error: a", o), was, false).same }).toEqual({ o, same: false });
  });

  test("C8: a time limit and a command that did not start are the same failure without a line, and a new line is new", () => {
    const late = { exit: null, timedOut: true };
    expect(compareSkip(out("started", late), out("", late), true)).toEqual({ same: true, unsure: false, news: [] });
    expect(compareSkip(out("error: a", late), out("", late), true).same).toBe(false);
    const lost = { exit: null, notRun: "Not found: tool" };
    expect(compareSkip(out("The command tool is not found.", lost), out("The command tool is not found.", lost), true).same).toBe(true);
    expect(compareSkip(out("", { ...lost, notRun: "Not found: other" }), out("", lost), false).same).toBe(false);
  });

  test("a cut output holds only while nothing changed, on each side, and a visible new line is new", () => {
    const long = `${"x".repeat(OUTPUT_TAIL)}\nerror: a`.slice(-OUTPUT_TAIL);
    for (const [now, was] of [
      [out(long), out("error: a")],
      [out("error: a"), out(long)],
      [out("error: a", { excerpt: "error: a" }), out("error: a")],
    ] as [Result, Result][]) {
      expect(compareSkip(now, was, true)).toMatchObject({ same: false, unsure: true });
    }
    expect(compareSkip(out(long), out(long), false)).toEqual({ same: true, unsure: true, news: [] });
    expect(compareSkip(out(`${long}\nerror: b`.slice(-OUTPUT_TAIL)), out(long), false).same).toBe(false);
  });

  test("C14: the part base: no claim of the same failure when the app cannot compare, and none without a run there", () => {
    const long = `${"x".repeat(OUTPUT_TAIL)}\nerror: a`.slice(-OUTPUT_TAIL);
    const late = { exit: null, timedOut: true };
    const lost = { exit: null, notRun: "Not found: tool" };
    for (const [now, base, says, compare] of [
      [out("error: a"), null, "none", undefined],
      [out("error: a"), out("error: a", { exit: 0 }), "passed", undefined],
      [out("error: a"), out("error: a\nerror: b"), "same", undefined],
      [out("error: a\nerror: b"), out("error: a"), "other", undefined],
      [out("error: a"), out("error: a", { exit: 2 }), "other", undefined],
      [out("error: a"), out("2 problems"), "other", undefined],
      [out("2 problems"), out("2 problems"), "red", "no_line"],
      [out("2 problems"), out("error: a"), "red", "no_line"],
      [out("error: a"), out(long), "red", undefined],
      [out(long), out(long), "red", "cut"],
      [out("", late), out("", late), "same", undefined],
      [out("", lost), out("", lost), "same", undefined],
      [out("", lost), out("error: a"), "other", undefined],
    ] as [Result, Result | null, string, string | undefined][])
      expect([now, base, againstBase(now, base), noCompare(now)]).toEqual([now, base, says, compare] as never);
  });

  test("a new ESLint warning and a new coverage gap are new; an incremental compiler warning is not", () => {
    // ESLint 9 with --max-warnings 0, Jest 30 with a coverageThreshold.
    const list = (rows: string) => `\n/work/a.js\n${rows}\n\n✖ 2 problems`;
    const bad = "  1:1   error    'missing' is not defined  no-undef";
    const warn = "  1:18  warning  'unused' is assigned a value but never used  no-unused-vars";
    expect(same(list(`${bad}\n${warn}`), list(bad))).toBe(false);
    expect(same(list(bad), list(`${bad}\n${warn}`))).toBe(true);
    expect(compareSkip(out(list(warn)), out(list(warn)), true)).toEqual({ same: true, unsure: false, news: [] });
    const fail = "FAIL jt/sum.test.js\n  ● loads the file\nTests:       1 failed, 1 passed, 2 total";
    for (const gap of [
      'Jest: Coverage for statements (77.77%) does not meet "global" threshold (100%)',
      'Jest: "global" coverage threshold for statements (100%) not met: 77.77%',
      "Jest: Uncovered count for lines (12) exceeds global threshold (10)",
      "ERROR: Coverage for lines (50%) does not meet global threshold (100%)",
    ]) {
      expect({ gap, same: same(`${fail}\n${gap}`, fail) }).toEqual({ gap, same: false });
      expect({ gap, ...compareSkip(out(gap), out(gap), true) }).toEqual({ gap, same: true, unsure: false, news: [] });
    }
    const gcc = "a.c:2:15: error: 'x' undeclared";
    expect(same(`b.c:3:1: warning: unused variable 'y'\n${gcc}`, gcc)).toBe(true);
  });

  test("the times in a cut output move its cut, which alone is no new failure", () => {
    // Every line of the output, as runCommand keeps it.
    const run = (time: (i: number) => string, o: { more?: number[]; less?: number } = {}) => {
      const names = Array.from({ length: 3000 - (o.less ?? 0) }, (_, i) => i);
      const lines = names.flatMap((i) => [`(fail) case ${i} [${time(i)}ms]`, ...(o.more?.includes(i) ? [`(fail) new ${i} [1.00ms]`] : [])]);
      const text = `${lines.join("\n")}\n ${lines.length} fail\n`;
      const tail = text.slice(-OUTPUT_TAIL);
      return out(tail, { excerpt: excerptOf(text.slice(0, -OUTPUT_TAIL)) ?? undefined });
    };
    const was = run((i) => `${(i % 3) + 9}.00`);
    for (const time of [(i: number) => `${(i % 3) + 8}.00`, (i: number) => `${(i % 3) + 98}.00`, () => "1.00"])
      expect(compareSkip(run(time), was, false)).toEqual({ same: true, unsure: true, news: [] });
    expect(
      compareSkip(
        run(() => "1.00"),
        was,
        true,
      ).same,
    ).toBe(false);
    // A new failure that the tail shows, and one that only the total shows.
    for (const at of [2990, 200])
      expect(
        compareSkip(
          run(() => "1.00", { more: [at] }),
          was,
          false,
        ).same,
      ).toBe(false);
  });

  test("a time, a port, a temp folder, a duration in the text, and a moved line give a new line, so the check is red", () => {
    for (const [now, was] of [
      ["12:00:02 error: refused", "12:00:01 error: refused"],
      ["Error: connect ECONNREFUSED 127.0.0.1:52314", "Error: connect ECONNREFUSED 127.0.0.1:50001"],
      ["error: cannot open /tmp/rl-b2/x", "error: cannot open /tmp/rl-a1/x"],
      ["error: the request took 31 ms, not 20", "error: the request took 30 ms, not 20"],
      ["a.c:8:5: error: 'x' undeclared", "a.c:7:5: error: 'x' undeclared"],
      ["(fail) waits (5s) [1.00ms]", "(fail) waits (3s) [1.00ms]"],
      ["✕ waits (5s)", "✕ waits (3s)"],
      ["✕ 4 errors are shown (3 ms)", "✕ 3 errors are shown (3 ms)"],
      ["AssertionError: expected 4 errors to be 5", "AssertionError: expected 5 errors to be 5"],
      ["Error: 403", "Error: 404"],
    ])
      expect({ now, same: same(now as string, was as string) }).toEqual({ now: now as string, same: false });
  });

  test("a new passed test with an error word in its name is no failure", () => {
    const passed = [
      "(pass) shows an error [0.10ms]",
      "test reads_error ... ok",
      "✓ shows an error (3 ms)",
      "ok 3 - error case",
      "--- PASS: TestError (0.00s)",
      "=== RUN   TestError",
      "[ RUN      ] Error.Shown",
      "[       OK ] Error.Shown (0 ms)",
      "PASS src/error.test.ts",
      "  Passed Sample.ErrorCase [< 1 ms]",
      "test_a.py::test_error PASSED                    [ 50%]",
      "[gw0] [ 50%] PASSED test_a.py::test_error",
    ];
    expect([...failuresOf(passed.join("\n")).lines.keys()]).toEqual([]);
    // Such a word at another place is no passed test.
    expect(failuresOf("error: expected PASSED").named).toBe(true);
  });
});
