// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/test-pass-more.md section 4: the extra pass over the changed tests in the own review of a task part. Temp git
// remotes, the fake Bitbucket, and the fake CLI. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHIPPED_PROFILES, TEST_PASS_LINES, TEST_PASS_MIN_LINES } from "../../src/server/review/catalog";
import { CRITIC_TASK } from "../../src/server/review/prompt";
import { repoChecks } from "../../src/server/review/repo-checks";
import { renderLevel, toPlan } from "../../src/server/tasks/plan";
import { taskDto } from "../../src/server/tasks/tasks";
import type { ProfileInput, RunDetail, Variant } from "../../src/shared/dto";
import { runningText, testPassText } from "../../src/web/review/model";
import { taskView } from "../../src/web/tasks/model";
import { CHECKS_SECTION, NOT_IN_USE, seedChecks } from "../support/kept-checks";
import { addedTask, creates, held, poke, setGrant, wire } from "./grant-fixture";
import { type Call, CLEAN, cleanupAll, FIXED, MAX_TURNS, review, type Setup, SLOW, setup, TICK, until, WORKS } from "./loop-fixture";
import { cleanup, implement, KEY, SPEC } from "./update-fixture";

console.log(`own-test-pass.test.ts imported from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanupAll);
afterEach(cleanup);

const TESTS = "tests/feature.test.ts";
const line = (n: number) => `check(${n});`;
const testFile = (n: number, path = `repo/${TESTS}`) => ({
  path,
  text: `${Array.from({ length: n }, (_, i) => line(i + 1)).join("\n")}\n`,
});
const point = (at: number, severity: string, body: string) => ({
  path: TESTS,
  side: "new",
  line: at,
  lineEnd: null,
  anchorText: line(at),
  severity,
  category: "test",
  title: body,
  body,
  evidence: "",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: `The product returns a wrong value ${at}, and the test passes.`,
});
const general = SHIPPED_PROFILES[0] as ProfileInput;
type AnyCall = Pick<Call, "argv" | "stdin">;
const kindOf = (c: AnyCall) => {
  const props = JSON.parse(c.argv[c.argv.indexOf("--json-schema") + 1] as string).properties;
  if (props.verdicts) return "verify";
  if (props.findings) return !props.summary ? "tests" : c.stdin.includes(CRITIC_TASK) ? "critic" : "find";
  return null;
};
const reviewCalls = <C extends AnyCall>(s: { runCalls: () => C[] }) => s.runCalls().filter((c) => kindOf(c) !== null);
const kinds = (s: { runCalls: () => AnyCall[] }) => reviewCalls(s).map(kindOf);
type S = Awaited<ReturnType<typeof setup>>;
const ownSteps = (s: Pick<S, "db" | "t">) => taskDto(s.db, s.t()).steps.filter((x) => x.kind === "review" && x.item === "review");
const runOf = (s: Pick<S, "jobs" | "db" | "task">, run: number | null) => s.jobs.taskRunLog(s.db, s.task, run as number) as RunDetail;

const small = (reviews: NonNullable<Setup["seq"]>[string], lines = TEST_PASS_MIN_LINES, variants?: Variant[]) =>
  setup({
    budget: 5000,
    ...(variants && { profiles: [{ ...general, variants }] }),
    seq: {
      "implement:build": [{ writes: [testFile(lines), WORKS], ticks: TICK }],
      "implement:fix": [{ writes: [FIXED] }, { writes: [{ ...FIXED, text: `${FIXED.text}// again\n` }] }],
      review: reviews,
    },
  });

// A small task with an added repository. Its build run writes these files, and its checks always pass.
async function added(writes: { path: string; text: string }[], reviews: NonNullable<Setup["seq"]>[string]) {
  const s = await addedTask({
    seq: { "implement:build": [{ writes, ticks: { path: "*", ids: ["*"] }, implement: implement() }], review: reviews },
  });
  const parsed = toPlan(SPEC, s.appRepo.base, [false], []);
  const docs = { ...renderLevel(KEY, "Add the feature", "card", parsed, "small"), version: 1, parsed, approved: true };
  s.db.query("UPDATE task SET docs_json = $docs WHERE id = $task").run({ task: s.task, docs: JSON.stringify(docs) });
  writeFileSync(join(s.root, "check.ts"), "process.exit(0);\n");
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
  return s;
}

describe("the test pass in an own review (test-pass-more.md section 4)", () => {
  // Row "done, confirmed major point".
  test(
    "AC-TM1: a confirmed major point of the pass gets a fix round, and the next own review has its own pass and no old point",
    async () => {
      const minor = point(5, "minor", "MINOR");
      const s = await small([
        { review: review([]) },
        { review: review([point(3, "major", "MAJOR"), minor]) },
        { review: review([]) },
        { review: review([minor]) },
      ]);
      await s.build();
      expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
      // AC-TM3: the critic starts no pass.
      expect(kinds(s)).toEqual(["critic", "find", "tests", "verify", "find", "tests", "verify"]);
      expect(s.flow().filter((f) => /^(fix|review):/.test(f))).toEqual([
        "review:critic:ok",
        "review:review:ok",
        "fix:review:ok",
        "review:review:ok",
      ]);
      const t = reviewCalls(s).find((c) => kindOf(c) === "tests") as Call;
      expect(t.agents?.["rl-main"]?.prompt.startsWith(TEST_PASS_LINES.join("\n"))).toBe(true);
      expect(Object.keys(t.agents ?? {})).toEqual(["rl-main"]);
      expect(t.stdin).toContain("Review the changed tests of the change ");
      expect(t.context["task.md"]).toContain("# The plan of the task");
      // The minor point waits under the part once, from the newest own review.
      expect(taskDto(s.db, s.t()).parts[0]?.points.map((p) => p.text)).toEqual(["MINOR"]);
      const [last, first] = ownSteps(s);
      expect(first?.testPass).toEqual({ lines: 200, min: 200, found: 2, costUsd: expect.any(Number) });
      expect(last?.testPass).toMatchObject({ found: 1 });
      const d = runOf(s, last?.run ?? null);
      expect(d.run.status).toBe("completed");
      expect(testPassText(d.run.summary)).toBe("The test pass found 1 more candidate before the check.");
      expect(d.events.some((e) => e.id === "test:start")).toBe(true);
      expect(d.run.summary?.phases?.map((p) => p.name)).toEqual(["find", "check"]);
    },
    SLOW,
  );

  test(
    "a pass that finds a major point each time stops after two fix rounds",
    async () => {
      const again = { review: review([point(3, "major", "MAJOR")]) };
      const s = await small([{ review: CLEAN }, again, { review: CLEAN }, again, { review: CLEAN }, again]);
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "blocker" });
      expect(s.flow().filter((f) => f === "fix:review:ok")).toHaveLength(2);
      expect(kinds(s).filter((k) => k === "tests")).toHaveLength(3);
    },
    SLOW,
  );

  // Row "off, or too small", and T5.
  test(
    "a small test change and a profile without the switch get no pass, and the finder call is the same as with it",
    async () => {
      const few = await small([{ review: CLEAN }], TEST_PASS_MIN_LINES - 1);
      await few.build();
      expect(kinds(few)).toEqual(["critic", "find"]);
      const [step] = ownSteps(few);
      expect(step?.testPass).toEqual({ lines: 199, min: 200 });
      const off = await small([{ review: CLEAN }], TEST_PASS_MIN_LINES, ["show-unsure"]);
      await off.build();
      expect(kinds(off)).toEqual(["critic", "find"]);
      expect(ownSteps(off)[0]?.testPass).toBeUndefined();
      const on = await small([{ review: CLEAN }]);
      await on.build();
      expect(kinds(on)).toEqual(["critic", "find", "tests"]);
      const call = (s: S, k: string) => {
        const c = reviewCalls(s).find((x) => kindOf(x) === k) as Call;
        return [c.stdin.replace(/\b[0-9a-f]{40}\b/g, "<sha>"), c.agents];
      };
      for (const k of ["critic", "find"]) expect(call(on, k)).toEqual(call(off, k));
    },
    SLOW,
  );

  // docs/plans/review-v2/suggested-checks.md section 10, criterion 5.
  test(
    "the build step, the critic, and the own review with its pass and its check get the kept checks and no suggestion, and the counts leave them out",
    async () => {
      const s = await small([{ review: CLEAN }, { review: review([point(3, "minor", "MINOR")]) }]);
      const ids = seedChecks(s.db);
      await s.build();
      expect(kinds(s)).toEqual(["critic", "find", "tests", "verify"]);
      expect(s.runCalls().length).toBeGreaterThan(4);
      for (const c of s.runCalls()) {
        expect(c.stdin).toContain(`\n${CHECKS_SECTION}`);
        expect(c.stdin).not.toMatch(NOT_IN_USE);
      }
      expect(runOf(s, ownSteps(s)[0]?.run ?? null).run.instructions?.checks).toEqual(ids);
      expect(repoChecks(s.db, { project: "PROJ", repo: "repo" }).kept.map((c) => c.counts)).toEqual([undefined, undefined]);
    },
    SLOW,
  );

  test(
    "AC-TM3: with Thorough review on, the own review runs once and has the pass",
    async () => {
      const s = await small([{ review: CLEAN }], TEST_PASS_MIN_LINES, ["test-pass", "twice"]);
      await s.build();
      expect(kinds(s)).toEqual(["critic", "find", "tests"]);
      expect(runOf(s, ownSteps(s)[0]?.run ?? null).run.summary?.testPassOff).toBeUndefined();
    },
    SLOW,
  );

  // Row "Stop". The page and the Log name the pass while it works.
  test(
    "AC-TM4: Stop in the pass stops the part, the usage of the finder counts, and Resume reviews again",
    async () => {
      const s = await small([{ review: CLEAN }, { hang: true }, { review: CLEAN }]);
      s.loop.build(s.db, s.task);
      await until(() => kinds(s).includes("tests"), 120_000);
      const [live] = ownSteps(s);
      expect(live?.testPass).toBe("running");
      expect(taskView(taskDto(s.db, s.t()), { runner: "Claude", forge: "Bitbucket", now: Date.now() }).status).toContain(
        "A second Claude run reads the changed tests of your change.",
      );
      const running = runOf(s, live?.run ?? null).run;
      expect([running.phase, runningText(running)]).toEqual(["testing", "Reading the changed tests…"]);
      // One run row, so one run slot.
      expect(s.db.query("SELECT COUNT(*) AS n FROM review_run WHERE status = 'running'").get()).toEqual({ n: 1 });
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.t().state).toBe("stopped");
      const [step] = ownSteps(s);
      expect([step?.state, step?.testPass]).toEqual(["cancelled", undefined]);
      const { run } = runOf(s, step?.run ?? null);
      expect(run.status).toBe("cancelled");
      expect(run.usage?.turns).toBeGreaterThan(0);
      expect(kinds(s)).toEqual(["critic", "find", "tests"]);
    },
    SLOW,
  );

  // Row "failed". A run that is not complete holds the grant (grant.ts G12), so this test turns red when the pass adds a gap.
  test(
    "AC-TM2: a failed pass leaves the own review completed, the Log names it, and the grant opens the PR",
    async () => {
      const s = await added([WORKS, testFile(200)], [{ review: CLEAN }, { fixture: MAX_TURNS }]);
      const [step] = ownSteps(s);
      expect(step?.testPass).toMatchObject({ lines: 200, found: 0, failed: "max_turns" });
      const { run } = runOf(s, step?.run ?? null);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
      expect([held(s), s.part().state, creates(s).length]).toEqual([undefined, "pr_open", 1]);
      expect(run.status).toBe("completed");
      const c = run.summary?.coverage;
      expect(c?.notChecked).toContain("The test pass failed: max_turns. Its findings are missing.");
      expect([...(c?.skipped ?? []), ...(c?.unavailable ?? [])]).toEqual([]);
      expect(testPassText(run.summary)).toBe("The test pass failed (max_turns). The findings of the review stay.");
    },
    SLOW,
  );

  test(
    "each repository of the part counts its own changed test lines",
    async () => {
      const lib = [{ path: "repos/PROJ/lib/lib.c", text: "int lib = 2;\n" }, testFile(150, "repos/PROJ/lib/tests/lib.test.ts")];
      const s = await added([WORKS, testFile(200), ...lib], [{ review: CLEAN }]);
      const [second, first] = ownSteps(s);
      expect(first?.testPass).toMatchObject({ lines: 200, found: 0 });
      expect(second?.testPass).toEqual({ lines: 150, min: 200 });
      expect(kinds(s).filter((k) => k !== "critic")).toEqual(["find", "tests", "find"]);
    },
    SLOW,
  );
});
