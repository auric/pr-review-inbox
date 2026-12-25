// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.7, 6.16.6, and 6.18: the points of each own review of a part, the own review after a resolved
// conflict with red checks, the commit of an added repository alone, and the end of a stopped follow-up. No test starts the real CLI or
// reaches a forge.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, gitEnv } from "../../src/server/review/git";
import { renderLevel, toPlan } from "../../src/server/tasks/plan";
import { taskDto } from "../../src/server/tasks/tasks";
import { cleanupAll, FIXED, NO_COVERAGE, point, review, setup, TEST_FILE, TICK, WORKS } from "./loop-fixture";
import { addedTask, builtTask, CLEAN, cleanup, KEY, multiTask, remoteCommit, SLOW, SPEC, until, WHO } from "./update-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`part-own.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/loop", import.meta.dir)}`);
afterEach(async () => {
  await cleanup();
  await cleanupAll();
});

const FEATURE = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const b = 1;\n" };
const LIB = { path: "repo/lib/lib.c", text: "int lib = 3;\n" };
const IN_LIB = { ...point("minor"), path: "lib.c", anchorText: "int lib = 3;" };

for (const [name, first, second, want] of [
  ["the main repository", [point("minor")], [], ["src/feature.ts"]],
  ["the submodule", [], [IN_LIB], ["lib/lib.c"]],
  ["both", [point("minor")], [IN_LIB], ["src/feature.ts", "lib/lib.c"]],
] as const)
  test(
    `two repositories: the points of the own review of ${name} show, and Fix all gets them with their folder`,
    async () => {
      const s = await multiTask({
        seq: {
          "implement:instruct": [{ writes: [FEATURE, LIB] }],
          "implement:fix": [{ writes: [{ ...FEATURE, text: `${FEATURE.text}export const c = 1;\n` }] }],
          review: [{ review: review([...first]) }, { review: review([...second]) }, { review: CLEAN }],
        },
      });
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "More." }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "review")).toHaveLength(2);
      const points = () => taskDto(s.db, s.t()).parts[0]?.points ?? [];
      expect(points().map((p) => p.path)).toEqual([...want]);
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: s.t().version }).status).toBe(202);
      await s.loop.idle(s.task);
      const failure = s.runCalls().find((c) => s.modeOf(c) === "fix")?.context["failure.md"] ?? "";
      for (const p of want) expect(failure).toContain(p);
      expect(points()).toEqual([]);
    },
    SLOW,
  );

test(
  "a commit in the added repository alone keeps the points of the main review at the same head",
  async () => {
    const s = await addedTask({
      built: true,
      seq: {
        "implement:instruct": [{ writes: [FEATURE] }, { writes: [{ path: "repos/PROJ/lib/lib.c", text: "int lib = 3;\n" }] }],
        review: [{ review: review([point("minor")]) }, { review: CLEAN }],
      },
    });
    for (const text of ["One.", "Two."]) {
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(taskDto(s.db, s.t()).parts[0]?.points.map((p) => p.path)).toEqual(["src/feature.ts"]);
    }
  },
  SLOW,
);

for (const checks of [false, true])
  test(
    `a resolved conflict with red checks: ${checks ? "Run the checks again" : "Continue"} gives one own review after the green checks`,
    async () => {
      const s = await builtTask();
      s.scenario({
        "implement:resolve": [
          { writes: [{ path: "repo/src/feature.ts", text: "export const base = 1;\nexport const feature = 'works';\n" }] },
        ],
      });
      await remoteCommit(s.r, "main", { "src/feature.ts": "export const base = 1;\n" });
      s.mode("red");
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      const reviews = () => s.flow().filter((x) => x.startsWith("review:"));
      expect([s.blocked()?.kind, reviews()]).toEqual(["red", []]);
      // Still red: no review.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, ...(checks && { checks: true }) }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(reviews()).toEqual([]);
      s.mode("feature");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, ...(checks && { checks: true }) }).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.part().state, reviews()]).toEqual([null, "self_reviewed", ["review:review:ok"]]);
    },
    SLOW,
  );

test(
  "green checks without an identity: after Continue the change of the added repository alone gets its commit and its own review",
  async () => {
    const s = await addedTask({
      seq: { "implement:build": [{ writes: [{ path: "repos/PROJ/lib/lib.c", text: "int lib = 2;\n" }], ticks: TICK }] },
    });
    const plan = toPlan(SPEC, s.appRepo.base, [false], []);
    const docs = { ...renderLevel(KEY, "Add the feature", "card", plan, "small"), version: 1, parsed: plan, approved: true };
    s.db.query("UPDATE task SET docs_json = $d WHERE id = $id").run({ d: JSON.stringify(docs), id: s.task });
    writeFileSync(join(s.root, "check.ts"), "console.log('1 pass');\n");
    const env = gitEnv(join(s.root, "identity.gitconfig"));
    const email = (v: string) => git(["-C", join(s.root, "clone"), "config", "user.email", v], { env });
    await email("");
    s.loop.build(s.db, s.task);
    await s.loop.idle(s.task);
    expect(s.blocked()?.text).toContain("user.email");
    await email(WHO.email);
    expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
    await s.loop.idle(s.task);
    expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
    expect(s.flow().filter((x) => x.startsWith("commit:build"))).toEqual(["commit:build:ok"]);
    expect(s.flow().filter((x) => x.startsWith("review:"))).toContain("review:review:ok");
    const lib = (await s.trees()).find((t) => t.row.id === s.libRow)?.wt;
    expect(await git([`--git-dir=${lib?.admin}`, "show", "HEAD:lib.c"], { env })).toBe("int lib = 2;\n");
    expect(taskDto(s.db, s.t()).prs.map((p) => p.repo)).toContain("lib");
  },
  SLOW,
);

const SECOND = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const second = 1;\n" };
for (const [when, second, third, text, left] of [
  ["the run", { hang: true }, {}, "Stopped. The fix changed nothing.", FIXED.text],
  ["the own review", {}, { hang: true }, "Stopped after the commit. The own review did not run.", SECOND.text],
] as const)
  test(
    `Stop of a second Fix all in ${when}: the Log says if a commit exists`,
    async () => {
      const minor = review([point("minor")]);
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [{ writes: [FIXED] }, { writes: [SECOND], ...second }],
          review: [{ review: minor }, { review: minor }, { review: minor, ...third }],
        },
      });
      await s.build();
      const fix = () => expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: s.t().version }).status).toBe(202);
      fix();
      await s.loop.idle(s.task);
      expect(s.flow().filter((x) => x === "commit:points:ok")).toHaveLength(1);
      fix();
      const f = join((await s.wt()).repo, "src/feature.ts");
      await until(
        () =>
          existsSync(f) &&
          readFileSync(f, "utf8").includes("second") &&
          (when === "the run" || s.steps().at(-1)?.kind === "review") &&
          s.steps().at(-1)?.state === "running",
      );
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const last = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1);
      const notes = JSON.parse(last?.detail_json ?? "{}").notes as string[];
      expect(notes.filter((n) => n.startsWith("Stopped"))).toEqual([text]);
      expect(readFileSync(f, "utf8")).toBe(left);
    },
    SLOW,
  );

test(
  "Stop of a second Fix it anyway says that nothing changed",
  async () => {
    const ECHO = { summary: "s", done: true, tests: [], question: null, specChange: "", notes: [], coverage: NO_COVERAGE, points: [] };
    const back = { verdict: "pushback" as const, why: "plan", reason: "The plan keeps a fixed value.", cite: "spec/card.md#Feature" };
    const s = await setup({
      seq: {
        "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
        "implement:fix": [
          { implement: ECHO, pointVerdicts: [back] },
          { writes: [SECOND], hang: true },
        ],
        review: [{ review: review([point("blocker")]) }],
      },
    });
    await s.build();
    expect(s.blocked()).toMatchObject({ kind: "question", cause: "claude" });
    // The commit of an earlier "Fix it anyway" of this part.
    s.db.query("UPDATE task_step SET item = 'pushback' WHERE kind = 'commit' AND item = 'build'").run();
    const q = taskDto(s.db, s.t()).questions.find((x) => x.source === "loop");
    const answers = [{ question: q?.id as number, choice: 1 }];
    expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers }).status).toBe(202);
    const f = join((await s.wt()).repo, "src/feature.ts");
    await until(() => readFileSync(f, "utf8").includes("second"));
    expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
    await s.loop.idle(s.task);
    const last = s.steps().find((x) => x.kind === "fix" && x.item === "pushback");
    const notes = JSON.parse(last?.detail_json ?? "{}").notes as string[];
    expect(notes.filter((n) => n.startsWith("Stopped"))).toEqual(["Stopped. The fix changed nothing."]);
    expect(readFileSync(f, "utf8")).toBe(WORKS.text);
  },
  SLOW,
);
