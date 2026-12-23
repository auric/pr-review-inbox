// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { afterEach, describe, expect, test } from "bun:test";
// docs/plans/review-v2/pushback.md section 6.23.12: "Ask for a second opinion" on the open push-backs of a part. One read-only run gets
// all open push-backs, its result passes the schema, and the advice goes to the questions. It moves no task state and answers nothing.
// The fake CLI gives the results. No test starts the real CLI or reaches a forge.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADVICE_RULES } from "../../src/server/review/catalog";
import { SQL as RUN_SQL } from "../../src/server/review/run-rows";
import { openDb } from "../../src/server/storage/db";
import { ADVICE_RUNNING, startAdvice, storeAdvice } from "../../src/server/tasks/advice";
import { recoverTasks, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { callKey } from "../support/fake-claude";
import { type Call, cleanupAll, FIXED, NO_COVERAGE, point, review, SLOW, setup, TEST_FILE, TICK, WORKS } from "./loop-fixture";

for (const m of ["tasks/advice", "tasks/tasks", "review/jobs"])
  console.log(`advice.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const PLAN = { verdict: "pushback" as const, why: "plan", reason: "The plan keeps a fixed value.", cite: "spec/card.md#Feature" };
const LOST = { verdict: "pushback" as const, why: "already", reason: "The guard handles it.", cite: "src/missing.ts:3" };
const onTest = { ...point("major"), path: "tests/feature.test.ts", anchorText: "test('feature works', () => {});", body: "A test point." };

describe("second opinion on push-backs (pushback.md section 6.23.12)", () => {
  test(
    "one run gets every open push-back, stores valid advice on the questions, refuses a second run, and the answers still move the task on",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          review: [{ review: review([point("blocker"), onTest]) }, { review: review([]) }],
          "implement:fix": [{ writes: [FIXED], pointVerdicts: [PLAN, LOST] }],
          // The first run is slow, so the second start finds it running. The second run gives a result that fails the schema.
          advice: [
            { delayMs: 1500 },
            { advice: { advice: [{ id: 1, recommend: "maybe", reason: "x", cite: "" }], coverage: NO_COVERAGE } },
            // The third run is slow, so the answers come while it runs.
            { delayMs: 4000 },
          ],
        },
      });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "claude" });
      const part = s.part().id;
      const open = taskDto(s.db, s.t()).questions.filter((q) => q.source === "loop" && q.answer === null);
      expect(open).toHaveLength(2);
      const before = { version: s.t().version, state: s.t().state, blocked: s.blocked(), steps: s.steps().length };
      const deps = { review: s.jobs, settings: s.settings };

      const first = startAdvice(s.db, deps, s.task, part);
      if (first.status !== 202) throw new Error(JSON.stringify(first));
      expect(startAdvice(s.db, deps, s.task, part)).toEqual({ status: 409, error: ADVICE_RUNNING });
      expect(taskDto(s.db, s.t()).advice).toMatchObject([{ run: first.run, part, status: "running", current: true }]);
      await first.done;

      // The run reads the part head after the fix commit, not the head of the own review.
      const head = (run: number) =>
        (s.db.query("SELECT source_head FROM review_run WHERE id = $run").get({ run }) as { source_head: string }).source_head;
      const own = s.steps().find((x) => x.kind === "review" && x.item === "review")?.run as number;
      expect(head(first.run)).toBe(s.part().head as string);
      expect(head(first.run)).not.toBe(head(own));
      // The Log tab opens its run log, which holds the usage.
      expect(s.jobs.taskRunLog(s.db, s.task, first.run)?.run.usage).not.toBeNull();
      // The run is read-only advice: no task version, state, reason, or step changes.
      expect({ version: s.t().version, state: s.t().state, blocked: s.blocked(), steps: s.steps().length }).toEqual(before);
      const call = s.runCalls().find((x) => callKey(x.argv, x.stdin) === "advice") as Call;
      for (const q of open) expect(call.context["pushbacks.md"]).toContain(`## Push-back ${q.id}: ${q.text}`);
      expect(call.context["pushbacks.md"]).toContain(`- Push-back (plan): ${PLAN.reason}`);
      expect(call.context["pushbacks.md"]).toContain(`- Proof: ${LOST.cite}`);
      expect(call.context["pushbacks.md"]).toContain("- Check: Echo: the code shows candidate");
      expect(call.context["task.md"]).toContain("# The plan of the task");
      expect(call.stdin).toContain("Judge each push-back in ./context/pushbacks.md");
      expect(JSON.stringify(call)).toContain(ADVICE_RULES[0] as string);
      expect(call.argv).toContain("--tools");
      expect(call.argv[call.argv.indexOf("--advisor") + 1]).toBe("fable");
      const tools = call.argv[call.argv.indexOf("--tools") + 1] ?? "";
      for (const w of ["Write", "Edit", "Bash"]) expect(tools.split(",")).not.toContain(w);

      const after = taskDto(s.db, s.t());
      expect(after.advice).toMatchObject([{ run: first.run, status: "completed", current: true }]);
      for (const q of after.questions.filter((x) => x.source === "loop")) {
        expect(q.advice).toEqual({
          recommend: "fix",
          reason: `Echo: the code still shows point ${q.id}.`,
          cite: "README.md:1",
          run: first.run,
        });
        expect(q.answer).toBeNull();
      }

      // A result that fails the schema ends the run failed with its reason. The stored advice stays.
      const second = startAdvice(s.db, deps, s.task, part);
      if (second.status !== 202) throw new Error(JSON.stringify(second));
      await second.done;
      const failed = taskDto(s.db, s.t());
      expect(failed.advice[0]).toMatchObject({ run: second.run, status: "failed", current: true });
      expect(failed.advice[0]?.error).toContain("second opinion schema");
      expect(failed.questions.filter((q) => q.advice?.run === first.run)).toHaveLength(2);

      // The answers move the task on as before. The old runs are no longer current.
      // The answers come while a third run runs. They pass at once and move the task on as before.
      const third = startAdvice(s.db, deps, s.task, part);
      if (third.status !== 202) throw new Error(JSON.stringify(third));
      await s.loop.settle(s.task);
      expect(s.db.query("SELECT status FROM review_run WHERE id = $id").get({ id: third.run })).toEqual({ status: "running" });
      const answers = open.map((q) => ({ question: q.id, choice: 0 }));
      expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers }).status).toBe(202);
      await Promise.all([s.loop.idle(s.task), third.done]);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(taskDto(s.db, s.t()).advice.every((r) => !r.current)).toBe(true);
    },
    SLOW,
  );

  test("storeAdvice keeps only valid entries for the questions of the run", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-advice-"));
    const db = openDb(join(dir, "t.sqlite"));
    try {
      const task = (
        db
          .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
            VALUES ('P', 'r', 'A-1', 'T', 'implementing', 'small', 'main', 'specs/A-1/', 1, 1) RETURNING id`)
          .get() as { id: number }
      ).id;
      const q = () =>
        (
          db
            .query(`INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, asked_at)
              VALUES ($task, 'loop', 1, 0, 'Q', 'W', 'choice', '[]', 1) RETURNING id`)
            .get({ task }) as { id: number }
        ).id;
      const [a, b, c] = [q(), q(), q()];
      storeAdvice(
        db,
        task,
        7,
        [a, b],
        [
          { id: a, recommend: "accept", reason: "Right.", cite: "src/a.ts:1" },
          { id: b, recommend: "maybe", reason: "Bad.", cite: "" },
          { id: c, recommend: "fix", reason: "Not in the run.", cite: "" },
        ],
      );
      const advice = (id: number) =>
        (db.query("SELECT advice_json FROM task_question WHERE id = $id").get({ id }) as { advice_json: string | null }).advice_json;
      expect(JSON.parse(advice(a) as string)).toEqual({ recommend: "accept", reason: "Right.", cite: "src/a.ts:1", run: 7 });
      expect([advice(b), advice(c)]).toEqual([null, null]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  test("a running second opinion does not mark its task as working at a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-advice-recover-"));
    const db = openDb(join(dir, "t.sqlite"));
    try {
      const task = (key: string, kind: string) => {
        const id = (
          db
            .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
              VALUES ('P', 'r', $key, 'T', 'interview', 'small', 'main', 'specs/K/', 1, 1) RETURNING id`)
            .get({ key }) as { id: number }
        ).id;
        db.query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
          VALUES ($id, $kind, 'general', '', $key, '', '', 'running', 1)`).run({ id, kind, key });
        return id;
      };
      const advised = task("R-1", "advice");
      // Control: a running step run stops the task.
      const interviewed = task("R-2", "interview");
      recoverTasks(db, 2);
      db.query(RUN_SQL.recover).run({ text: "The app stopped during the run.", now: 2 });
      expect([taskRow(db, advised)?.state, taskRow(db, interviewed)?.state]).toEqual(["interview", "stopped"]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
