// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// skip-check.md C11: while a skip of a check counts, the PR grant opens no PR. The loop writes the check and review rows. Temp bare
// remotes and the fake Bitbucket. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { insertStep, patchStep, stepDetailOf } from "../../src/server/tasks/implement";
import { endSkip, partSkips, setSkip } from "../../src/server/tasks/skips";
import { createTaskService, setGrantHold, taskDto } from "../../src/server/tasks/tasks";
import { checkList, shownView } from "../../src/web/tasks/model";
import {
  checksAgain,
  creates,
  held,
  multiTask,
  NEEDS,
  opening,
  poke,
  reviewed,
  type S,
  setGrant,
  version,
  wire,
  words,
} from "./grant-fixture";
import { cleanup, remoteCommit, SLOW } from "./update-fixture";

console.log(`grant-skips.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/grant", import.meta.dir)}`);

afterEach(cleanup);

const HOLD = "You skipped test in this part. Look at the change, then open the PR.";
const click = async (s: S, skip: boolean) => {
  const r = s.loop.skipCheck(s.db, s.task, s.part().id, {
    ...version(s),
    command: "t",
    skip,
    ...(skip && { step: s.blocked()?.step ?? 1 }),
  });
  expect(r.status).toBe(202);
  await s.loop.idle(s.task);
};
const gate = (s: S, part = s.part().id) =>
  (
    s.db
      .query("SELECT MAX(id) AS id FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base')")
      .get({ part }) as {
      id: number;
    }
  ).id;
// A skipped failure on the newest check row of a part, without the click.
const mark = (s: S, part: number) => {
  const row = gate(s, part);
  patchStep(s.db, row, { commands: stepDetailOf(s.db, row).commands.map((c) => ({ ...c, exit: 1, tail: "error: a" })) });
  setSkip(s.db, part, row, "t");
};

// skip-check.md C15: the texts of the Task view after an update and its Undo.
describe("a skipped check and an update", () => {
  const page = (s: S) => {
    const t = taskDto(s.db, s.t());
    const { part, view } = shownView(t, null, { runner: "Claude", forge: "Bitbucket", now: 1, tracker: "Jira" });
    return { status: view.status, rows: checkList(t, part, view)?.rows.map((r) => r.lines.join(" ")) ?? [] };
  };
  const update = async (s: Awaited<ReturnType<typeof multiTask>>) => {
    await remoteCommit(s.m.app, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
    await s.loop.idle(s.task);
  };
  const undo = async (s: S) => expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, version(s))).status).toBe(200);

  test(
    "the checks of an undone update do not make the part green",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      s.mode("red");
      await checksAgain(s);
      await click(s, true);
      expect(page(s).status).toContain("checks green except test (skipped)");
      s.mode("feature");
      await update(s);
      expect(page(s).status).toContain("checks green.");
      s.mode("red");
      await undo(s);
      // The green run ended the skip, so nothing says how the checks of the old commits stand.
      expect([page(s).status.includes("is ready"), page(s).status.includes("green"), page(s).rows]).toEqual([true, false, []]);
    },
    SLOW,
  );

  test(
    "at the stop of an update, a check that passed before the part does not blame the change alone",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      s.mode("red");
      await update(s);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "update" });
      const row = gate(s);
      const { commands } = stepDetailOf(s.db, row);
      patchStep(s.db, row, { commands: commands.map((c) => (c.exit === 0 ? c : { ...c, base: "passed" })) });
      expect(page(s).rows[0]).toContain("It passed before this part, so the change or the update of the branch can be the cause.");
    },
    SLOW,
  );
});

describe("the PR grant and a skipped check", () => {
  test(
    "a part with a skip opens no PR, also after Reopen, and after Undo and green checks the grant goes on",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      s.mode("red");
      await checksAgain(s);
      expect(s.blocked()?.cause).toBe("checks");
      await click(s, true);
      expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
      setGrant(s, true);
      poke(s);
      await w.rest();
      expect([held(s), words(s), creates(s), opening(s)]).toEqual([HOLD, NEEDS, [], []]);

      const tasks = createTaskService({ review: s.jobs, settings: s.settings, live: s.live });
      const end = { ...version(s), as: "finished" as const };
      expect((await s.loop.endWork(s.db, s.task, end, (v) => tasks.close(s.db, s.task, { version: v, as: "finished" }))).status).toBe(200);
      expect(tasks.reopen(s.db, s.task, version(s)).status).toBe(200);
      // The end stopped the task first, so Continue brings it back.
      expect(s.t().state).toBe("stopped");
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.t().state, s.blocked()]).toEqual(["implementing", null]);
      // The old hold is in memory.
      setGrantHold(s.db, s.part().id, null);
      setGrant(s, true);
      poke(s);
      await w.rest();
      expect([held(s), creates(s), opening(s)]).toEqual([HOLD, [], []]);

      // Undo runs the checks, and they are still red.
      await click(s, false);
      await w.rest();
      expect([s.blocked()?.cause, creates(s), opening(s)]).toEqual(["checks", [], []]);
      s.mode("feature");
      expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks" }).status).toBe(200);
      await s.loop.idle(s.task);
      await w.rest(() => s.part().state === "pr_open");
      expect(creates(s).length).toBe(2);
    },
    SLOW,
  );

  test(
    "a skip that comes during the opening pushes nothing",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let act = false;
      const w = wire(s, {
        lookup: () => {
          if (!act) return;
          act = false;
          mark(s, s.part().id);
        },
      });
      act = true;
      setGrant(s, true);
      poke(s);
      await w.rest(() => !act);
      poke(s);
      await w.rest();
      expect([held(s), creates(s), opening(s)]).toEqual([HOLD, [], []]);
    },
    SLOW,
  );

  test(
    "a part above a part with a skip opens no PR",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      const part = s.part().id;
      const { id: low } = s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($t, 2, 'single', 'Low', 'feature/low', 'main', 'pr_open', 1, 1) RETURNING id`,
        )
        .get({ t: s.task }) as { id: number };
      const step = insertStep(s.db, { task: s.task, part: low, kind: "check", item: "checks", attempt: 1 }, 1);
      patchStep(s.db, step, { commands: stepDetailOf(s.db, gate(s, part)).commands });
      s.db.query("UPDATE task_step SET state = 'ok' WHERE id = $step").run({ step });
      mark(s, low);
      // S1: the skip is of one part.
      expect([low, part].map((p) => partSkips(s.db, s.task, p).size)).toEqual([1, 0]);
      s.db.query("UPDATE task_part SET base_branch = 'feature/low', after_part = $low WHERE id = $part").run({ low, part });
      setGrant(s, true);
      poke(s);
      await w.rest();
      expect([held(s), creates(s), opening(s)]).toEqual([
        "You skipped test in part 2, which this part builds on. Look at the change, then open the PR.",
        [],
        [],
      ]);
      // Control: the skip was the only hold.
      endSkip(s.db, low, "t");
      s.db.query("UPDATE task_part SET base_branch = 'main', after_part = NULL WHERE id = $part").run({ part });
      s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $low").run({ low });
      poke(s);
      await w.rest(() => creates(s).length === 2);
    },
    SLOW,
  );
});
