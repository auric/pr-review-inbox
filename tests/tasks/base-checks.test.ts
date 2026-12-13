// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.7 (Baseline, Fix stops) and fix-setup-checks.md section 4.2: a stale baseline runs again only
// on the tree that it ran on, else it counts as not run; a failure is "Also red on the part base" only with the same error lines; a fix
// run that changes no file on such failures stops with check_env; the setup mark keeps the setup files when setup runs again, so
// continue-diff.md and the commits leave them out. The fake CLI writes the files, and bun scripts stand in for the approved commands.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_BUILD } from "../../src/server/build";
import { git } from "../../src/server/review/git";
import { BASE_OTHER, QUOTE_LOST_END } from "../../src/server/tasks/loop";
import { readSetupMark } from "../../src/server/tasks/worktree";
import { echoImplement } from "../support/fake-claude";
import { type Call, cleanupAll, QUESTION, SLOW, type Step, setup, TEST_FILE, TICK, TODO, WORKS } from "./loop-fixture";

for (const m of ["loop", "checks", "implement", "worktree"])
  console.log(`base-checks.test.ts imported from ${Bun.resolveSync(`../../src/server/tasks/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

type S = Awaited<ReturnType<typeof setup>>;
const NO_RESUME = { resume: false, live: true, resolve: false };
const baseRows = (s: S) => s.steps().filter((x) => x.kind === "check" && x.item === "base");
const detail = (x: Step) => JSON.parse(x.detail_json);
const fixes = (s: S) => s.steps().filter((x) => x.kind === "fix");
const calls = (s: S, mode: string) => s.runCalls().filter((c) => s.modeOf(c) === mode) as Call[];
const answer = async (s: S) => {
  const q = s.db.query("SELECT id FROM task_question WHERE task = $t ORDER BY id DESC").get({ t: s.task }) as { id: number };
  expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers: [{ question: q.id, choice: 0 }] }).status).toBe(202);
  await s.loop.idle(s.task);
};
const resume = async (s: S) => {
  expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
  await s.loop.idle(s.task);
};
// A base row of an older app build.
const ageBase = (s: S) =>
  s.db
    .query("UPDATE task_step SET detail_json = json_set(detail_json, '$.app', '0.0.0+old') WHERE id = $id")
    .run({ id: (baseRows(s).at(-1) as Step).id });

describe("the baseline against the app build and the commands (spec.md section 6.7, Baseline)", () => {
  test(
    "a stale baseline on its own tree runs again once; the new row records the app build and the setup hash",
    async () => {
      const s = await setup({ seq: { "implement:build": [{ implement: QUESTION }, { writes: [TEST_FILE, WORKS], ticks: TICK }] } });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question" });
      const [first] = baseRows(s) as [Step];
      expect([detail(first).app, typeof detail(first).setupHash]).toEqual([APP_BUILD, "string"]);
      ageBase(s);
      await answer(s);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const rows = baseRows(s);
      expect(rows.map((x) => detail(x).app)).toEqual(["0.0.0+old", APP_BUILD]);
      expect(detail(rows[1] as Step).setupHash).toBe(detail(first).setupHash);
    },
    SLOW,
  );

  test(
    "a stale baseline on a changed tree counts as not run: no red_before stop, no mark in failure.md, and baseline.md says why",
    async () => {
      const fix = (n: number) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = 'try ${n}';\n` }] });
      const s = await setup({
        mode: "red",
        sessionGates: NO_RESUME,
        seq: {
          "implement:build": [
            { writes: [TEST_FILE, TODO], implement: QUESTION },
            { writes: [TEST_FILE, TODO], ticks: TICK },
          ],
          "implement:fix": [fix(1), fix(2), fix(3)],
        },
      });
      await s.build();
      ageBase(s);
      await answer(s);
      expect(baseRows(s)).toHaveLength(1);
      expect(s.steps().some((x) => x.kind === "check" && detail(x).redBefore)).toBe(false);
      expect(fixes(s)).toHaveLength(3);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "checks" });
      const second = calls(s, "build")[1] as Call;
      expect(second.context["baseline.md"]).toContain("ran with another app version or other setup commands");
      expect((calls(s, "fix")[0] as Call).context["failure.md"]).not.toContain("On the part base");
    },
    SLOW,
  );

  test(
    "a new time limit of a check keeps the baseline on a changed tree: the same failure still stops once with red_before",
    async () => {
      const s = await setup({
        mode: "red",
        seq: {
          "implement:build": [
            { writes: [TEST_FILE, TODO], implement: QUESTION },
            { writes: [TEST_FILE, TODO], ticks: TICK },
          ],
        },
      });
      await s.build();
      s.db.query("UPDATE repo_task_settings SET commands_json = json_set(commands_json, '$[0].timeoutSec', 61)").run();
      await answer(s);
      expect(baseRows(s)).toHaveLength(1);
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before" });
      expect(fixes(s)).toHaveLength(0);
    },
    SLOW,
  );

  test(
    "a red check whose error lines differ from its red base run is new: no red_before stop, failure.md says so, and the fix runs",
    async () => {
      const s = await setup({ seq: { "implement:fix": [{ writes: [WORKS] }] } });
      writeFileSync(
        join(s.root, "pre-build.ts"),
        `import { existsSync, readFileSync } from "node:fs";
const tb = "Traceback (most recent call last):";
if (!existsSync("tests/feature.test.ts")) { console.log(tb + "\\ngit.exc.InvalidGitRepositoryError: repo"); process.exit(1); }
if (existsSync("src/feature.ts") && readFileSync("src/feature.ts", "utf8").includes("works")) { console.log("1 pass"); process.exit(0); }
console.log(tb + "\\nPermissionError: [Errno 13] Permission denied: 'include/version_gen.h'");
process.exit(1);
`,
      );
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
        c: JSON.stringify([
          { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "pre-build.ts")], timeoutSec: 60 },
        ]),
      });
      await s.build();
      expect(detail(baseRows(s)[0] as Step).commands[0].exit).toBe(1);
      expect(s.steps().some((x) => x.kind === "check" && detail(x).redBefore)).toBe(false);
      expect(fixes(s)).toHaveLength(1);
      expect((calls(s, "fix")[0] as Call).context["failure.md"]).toContain(`- On the part base: ${BASE_OTHER}`);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
    },
    SLOW,
  );

  test(
    "a fix run that changes no file on failures of the part base stops with check_env, Claude's quote when the output holds it, and a true note",
    async () => {
      const lost = { implement: { ...echoImplement(), checkCause: { cause: "env" as const, quote: "Connection refused by the proxy" } } };
      const code = { implement: { ...echoImplement(), checkCause: { cause: "code" as const, quote: "FAIL tests/feature.test.ts" } } };
      const s = await setup({ mode: "red", seq: { "implement:fix": [lost, code] } });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "red_before" });
      await resume(s);
      const [one] = fixes(s) as [Step];
      expect(s.blocked()).toEqual({
        kind: "red",
        cause: "check_env",
        step: one.id,
        text: "Needs you: the checks of part 1 also fail on the part base, and Claude changed no file. Fix the computer or the command, then run the checks again.",
      });
      expect(detail(one).notes).toContain(QUOTE_LOST_END);
      await resume(s);
      const two = fixes(s)[1] as Step;
      expect(s.blocked()).toEqual({
        kind: "red",
        cause: "check_env",
        step: two.id,
        text: 'Needs you: the checks of part 1 also fail on the part base, and Claude changed no file. Claude says: "FAIL tests/feature.test.ts". Fix the computer or the command, then run the checks again.',
      });
    },
    SLOW,
  );
});

describe("the setup files stay app files (fix-setup-checks.md section 4.2)", () => {
  // A setup command that makes a virtual environment and a pip cache once, as pip does, and fails while setup-red.txt exists.
  const VENV = `import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dir;
appendFileSync(join(dir, "setups.log"), "run\\n");
if (!existsSync(".venv/Lib/site.py")) { mkdirSync(".venv/Lib", { recursive: true }); writeFileSync(".venv/Lib/site.py", "# venv\\n"); }
if (!existsSync("pip/cache/wheel.bin")) { mkdirSync("pip/cache", { recursive: true }); writeFileSync("pip/cache/wheel.bin", "wheel\\n"); }
process.exit(existsSync(join(dir, "setup-red.txt")) ? 1 : 0);
`;
  const withVenv = (s: S, timeoutSec = 60) => {
    writeFileSync(join(s.root, "venv.ts"), VENV);
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
      c: JSON.stringify([
        { id: "s", name: "venv", kind: "setup", argv: [process.execPath, join(s.root, "venv.ts")], timeoutSec },
        { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
      ]),
    });
  };
  const SETUP_FILES = [".venv/Lib/site.py", "pip/cache/wheel.bin"];

  test(
    "setup that runs again keeps the files of the mark; continue-diff.md and the commit leave them out, also a file that Claude wrote",
    async () => {
      const patched = { path: "repo/.venv/Lib/site.py", text: "# patched by claude\n" };
      const s = await setup({
        sessionGates: NO_RESUME,
        seq: {
          "implement:build": [
            { writes: [TODO, patched], implement: QUESTION },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      withVenv(s);
      await s.build();
      expect(readSetupMark(await s.wt())?.files?.sort()).toEqual(SETUP_FILES);
      // A changed setup list runs setup again before the next run.
      withVenv(s, 61);
      await answer(s);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(s.steps().filter((x) => x.kind === "check" && x.item === "setup")).toHaveLength(2);
      const w = await s.wt();
      expect(readSetupMark(w)?.files?.sort()).toEqual(SETUP_FILES);
      const second = calls(s, "build")[1] as Call;
      expect(second.context["continue-diff.md"]).toContain("src/feature.ts");
      expect(second.context["continue-diff.md"]).not.toContain(".venv");
      expect(second.context["continue-diff.md"]).not.toContain("pip/cache");
      expect(second.context["continue.md"]).not.toContain(".venv");
      const shown = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env })).trim();
      expect(shown).toContain("src/feature.ts");
      expect(shown).not.toContain(".venv");
      expect(shown).not.toContain("pip/");
      const commit = s.steps().find((x) => x.kind === "commit" && x.item === "build") as Step;
      expect(detail(commit).notes).toContain("Not committed: 1 file that your setup or check commands changed (.venv/Lib/site.py).");
    },
    SLOW,
  );

  test(
    "the new untracked files of a check command stay out of the commit, with the note",
    async () => {
      const s = await setup();
      writeFileSync(
        join(s.root, "out.ts"),
        `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("out", { recursive: true });\nwriteFileSync("out/app.obj", "obj");\n`,
      );
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({
        c: JSON.stringify([
          { id: "b", name: "build", kind: "build", argv: [process.execPath, join(s.root, "out.ts")], timeoutSec: 60 },
          { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
        ]),
      });
      await s.build();
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const w = await s.wt();
      const shown = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env })).trim();
      expect(shown).toContain("src/feature.ts");
      expect(shown).not.toContain("out/");
      const commit = s.steps().find((x) => x.kind === "commit" && x.item === "build") as Step;
      expect(detail(commit).notes).toContain("Not committed: 1 new file that Claude did not write (out/).");
    },
    SLOW,
  );

  test(
    "a red setup keeps the files that it made, so the green setup after it still marks them; the commit leaves them out",
    async () => {
      const s = await setup();
      withVenv(s);
      writeFileSync(join(s.root, "setup-red.txt"), "");
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "setup" });
      expect(readSetupMark(await s.wt())).toMatchObject({ hash: "", files: SETUP_FILES });
      rmSync(join(s.root, "setup-red.txt"));
      await resume(s);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const w = await s.wt();
      const mark = readSetupMark(w);
      expect([mark?.hash === "", mark?.files?.sort()]).toEqual([false, SETUP_FILES]);
      const shown = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env })).trim();
      expect(shown).toContain("src/feature.ts");
      expect(shown).not.toContain(".venv");
      expect(shown).not.toContain("pip/");
    },
    SLOW,
  );
});
