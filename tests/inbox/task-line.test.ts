// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// PrRow.taskLine (docs/plans/review-v2/spec.md section 6.12, Inbox; AC-UX9): the task PR row of My PRs gets the part and the task status.
import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPrs } from "../../src/server/inbox/queries";
import { openDb } from "../../src/server/storage/db";

console.log(`task-line.test.ts imported from ${Bun.resolveSync("../../src/server/inbox/queries", import.meta.dir)}`);

const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "rl-task-line-"));
  dirs.push(dir);
  const db = openDb(join(dir, "db.sqlite"));
  dbs.push(db);
  const pr = (n: number) =>
    (
      db
        .query(
          "INSERT INTO pull_request (project, repo, pr_id, followed, my_role, state) VALUES ('PROJ1', 'repo', $n, 1, 'AUTHOR', 'OPEN') RETURNING id",
        )
        .get({ n }) as { id: number }
    ).id;
  const { id: task } = db
    .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES ('PROJ1', 'repo', 'ABC-1', 'Add a flag', 'implementing', 'main', 'specs/ABC-1/', 1, 1) RETURNING id`)
    .get() as { id: number };
  const part = (ord: number, kind: string, state: string, pr: number | null) =>
    db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, pr, created_at, updated_at)
        VALUES ($task, $ord, $kind, 'Part', $branch, 'main', $state, $pr, 1, 1)`)
      .run({ task, ord, kind, branch: `feature/ABC-1-${ord}-${kind}`, state, pr });
  const row = (id: number) => listPrs(db, "me").find((r) => r.id === id);
  return { db, task, pr, part, row };
}

test("a task PR row gets its part of the code parts and the status of the task; another PR gets none", () => {
  const h = setup();
  const [spec, one, two, other] = [h.pr(1), h.pr(2), h.pr(3), h.pr(4)];
  h.part(0, "spec", "merged", spec);
  h.part(1, "part", "merged", one);
  h.part(2, "part", "implementing", two);
  h.part(3, "part", "planned", null);
  expect(h.row(two)?.taskLine).toEqual({ task: h.task, key: "ABC-1", part: 2, parts: 3, status: "Building part 2 of 3", needsYou: false });
  expect(h.row(one)?.taskLine?.part).toBe(1);
  // The spec PR has no part number.
  expect(h.row(spec)?.taskLine).toMatchObject({ part: null, parts: 3 });
  expect(h.row(other)?.taskLine).toBeNull();
  // A wait of the task shows on every PR of it.
  h.db
    .query("UPDATE task SET blocked_json = $b WHERE id = $id")
    .run({ id: h.task, b: JSON.stringify({ kind: "red", step: 4, text: "The tests stay red." }) });
  expect(h.row(two)?.taskLine).toMatchObject({ status: "Needs you: tests stay red", needsYou: true });
  // liveTaskPart: a done task has no live PR.
  h.db.query("UPDATE task SET state = 'done' WHERE id = $id").run({ id: h.task });
  expect(h.row(two)?.taskLine).toBeNull();
});
