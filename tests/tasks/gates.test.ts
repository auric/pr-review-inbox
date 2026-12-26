// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.10, 6.20.7, and 6.20.11 (WP-ST5, AC-B84): the part gate from the synced PR rows, the part
// events of the sync, LAST_PR_OPEN and ALL_MERGED, and the start rule of the loop. SQLite only: no forge, no Jira, no CLI.
import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../src/server/storage/db";
import { partGate, startable, syncParts } from "../../src/server/tasks/gates";
import { claimTaskEvents, noteTaskWaits } from "../../src/server/tasks/notify";
import { defaultReviewers, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";

for (const m of ["tasks/gates", "tasks/tasks"])
  console.log(`gates.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const ZERO = { successful: 0, inProgress: 0, failed: 0, cancelled: 0, unknown: 0 };

const dir = mkdtempSync(join(tmpdir(), "rl-gates-"));
const db: Database = openDb(join(dir, "gates.sqlite"));
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

let prSeq = 0;
// A followed PR of PROJ/repo. reviewers: [name, status] pairs.
function pr(state: string, reviewers: [string, string][] = [], head = HEAD): number {
  prSeq++;
  const json = JSON.stringify(reviewers.map(([name, status]) => ({ slug: name.toLowerCase(), name, login: null, status })));
  return (
    db
      .query(`INSERT INTO pull_request (project, repo, pr_id, title, source_branch, target_branch, state, source_head, reviewers_json)
        VALUES ('PROJ', 'repo', $n, 'x', $branch, 'main', $state, $head, $json) RETURNING id`)
      .get({ n: prSeq, branch: `feature/ABC-${prSeq}-x`, state, head, json }) as { id: number }
  ).id;
}
const build = (id: number, counts: Partial<typeof ZERO>, head = HEAD) =>
  db
    .query("INSERT OR REPLACE INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $head, $stats, NULL, 1)")
    .run({ pr: id, head, stats: JSON.stringify({ ...ZERO, ...counts }) });

// A task with sub-tasks in state implementing, and one part per entry. after: the index of the lower part in the list.
function task(
  parts: { state: string; pr?: number | null; start?: string; after?: number; kind?: string }[],
  o: { approvals?: number; buildsAtOnce?: number } = {},
) {
  const id = (
    db
      .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, settings_json, subtasks, created_at,
          updated_at)
        VALUES ('PROJ', 'repo', $key, 'T', 'implementing', 'small', 'main', 'specs/K/', $settings, 1, 1, 1) RETURNING id`)
      .get({ key: `ABC-${1000 + prSeq++}`, settings: JSON.stringify(o) }) as {
      id: number;
    }
  ).id;
  const ids: number[] = [];
  parts.forEach((p, i) => {
    const row = db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pr, state, keys_json, start_mode, after_part,
          created_at, updated_at)
        VALUES ($task, $ord, $kind, 'P', $branch, 'main', $pr, $state, $keys, $start, $after, 1, 1) RETURNING id`)
      .get({
        task: id,
        kind: p.kind ?? "single",
        ord: i + 1,
        branch: `feature/ABC-${i + 11}-p`,
        pr: p.pr ?? null,
        state: p.state,
        keys: JSON.stringify([`ABC-${i + 11}`]),
        start: p.start ?? "base",
        after: p.after === undefined ? null : (ids[p.after] as number),
      }) as { id: number };
    ids.push(row.id);
  });
  return { id, parts: ids };
}
const stateOf = (part: number) => (db.query("SELECT state FROM task_part WHERE id = $part").get({ part }) as { state: string }).state;

test("the default reviewers come from the newest own PR, not from an older PR that the app stored later (spec.md section 6.9)", () => {
  const { id } = task([]);
  const own = (n: number, slug: string) =>
    db
      .query(`INSERT INTO pull_request (project, repo, pr_id, title, my_role, state, reviewers_json)
        VALUES ('PROJ', 'late', $n, 'x', 'AUTHOR', 'MERGED', $json)`)
      .run({ n, json: JSON.stringify([{ slug }]) });
  own(20, "newest");
  own(3, "older");
  expect(defaultReviewers(db, taskRow(db, id) as TaskRow, "PROJ", "late")).toEqual(["newest"]);
});

describe("partGate (spec.md sections 6.10 and 6.20.11, AC-B84)", () => {
  test("approvals and NEEDS_WORK decide; a failed or running build passes and why names it", () => {
    const one = pr("OPEN", [["Anna", "APPROVED"]]);
    build(one, { successful: 2 });
    expect(partGate(db, { pr: one }, 1)).toEqual({ pass: true, why: "Approved. The builds passed." });
    expect(partGate(db, { pr: one }, 2)).toEqual({ pass: false, why: "Waits for approvals: 1 of 2." });

    // NEEDS_WORK blocks the gate, whatever the approvals say.
    const asks = pr("OPEN", [
      ["Anna", "APPROVED"],
      ["Ben", "NEEDS_WORK"],
    ]);
    build(asks, {});
    expect(partGate(db, { pr: asks }, 1)).toEqual({ pass: false, why: "Ben asks for changes." });

    const failed = pr("OPEN", [["Anna", "APPROVED"]]);
    build(failed, { successful: 1, failed: 1 });
    expect(partGate(db, { pr: failed }, 1)).toEqual({ pass: true, why: "Approved. A build failed." });
    expect(partGate(db, { pr: failed }, 2)).toEqual({ pass: false, why: "Waits for approvals: 1 of 2." });
    const running = pr("OPEN", [["Anna", "APPROVED"]]);
    build(running, { successful: 1, inProgress: 1 });
    expect(partGate(db, { pr: running }, 1)).toEqual({ pass: true, why: "Approved. A build runs." });
  });

  test("no build statuses, a read of an older head, and no read pass too; why names the difference", () => {
    const none = pr("OPEN", [["Anna", "APPROVED"]]);
    build(none, {});
    expect(partGate(db, { pr: none }, 1)).toEqual({ pass: true, why: "Approved. No builds reported." });
    const old = pr("OPEN", [["Anna", "APPROVED"]]);
    build(old, { successful: 1 }, OLD);
    const notRead = { pass: true, why: "Approved. The app has not read the builds of the newest commit yet." };
    expect(partGate(db, { pr: old }, 1)).toEqual(notRead);
    const unread = pr("OPEN", [["Anna", "APPROVED"]]);
    expect(partGate(db, { pr: unread }, 1)).toEqual(notRead);
  });

  // spec-pr-path.md section 3.5 (AC-SP7): the spec gate counts approvals and NEEDS_WORK and reads no build.
  test("AC-SP7: the spec gate passes on the approvals alone, also with a failed, running, or unread build; NEEDS_WORK fails it", () => {
    const failed = pr("OPEN", [["Anna", "APPROVED"]]);
    build(failed, { successful: 1, failed: 1 });
    expect(partGate(db, { pr: failed, kind: "spec" }, 1)).toEqual({ pass: true, why: "Approved." });
    const running = pr("OPEN", [["Anna", "APPROVED"]]);
    build(running, { inProgress: 1 });
    expect(partGate(db, { pr: running, kind: "spec" }, 1)).toEqual({ pass: true, why: "Approved." });
    expect(partGate(db, { pr: pr("OPEN", [["Anna", "APPROVED"]]), kind: "spec" }, 1)).toEqual({ pass: true, why: "Approved." });
    expect(partGate(db, { pr: pr("OPEN", [["Anna", "APPROVED"]]), kind: "spec" }, 2)).toEqual({
      pass: false,
      why: "Waits for approvals: 1 of 2.",
    });
    const asks = pr("OPEN", [
      ["Anna", "APPROVED"],
      ["Ben", "NEEDS_WORK"],
    ]);
    expect(partGate(db, { pr: asks, kind: "spec" }, 1)).toEqual({ pass: false, why: "Ben asks for changes." });
    expect(partGate(db, { pr: pr("MERGED", [["Anna", "APPROVED"]]), kind: "spec" }, 1)).toBeNull();
  });

  test("no gate result without an open PR", () => {
    expect(partGate(db, { pr: null }, 1)).toBeNull();
    const merged = pr("MERGED", [["Anna", "APPROVED"]]);
    expect(partGate(db, { pr: merged }, 1)).toBeNull();
  });

  test("the part DTO carries the gate, and the task settings set the approvals", () => {
    const open = pr("OPEN", [["Anna", "APPROVED"]]);
    build(open, {});
    const t = task([{ state: "pr_open", pr: open }, { state: "planned" }], { approvals: 2 });
    const dto = taskDto(db, taskRow(db, t.id) as NonNullable<ReturnType<typeof taskRow>>);
    expect(dto.parts.map((p) => p.gate)).toEqual([{ pass: false, why: "Waits for approvals: 1 of 2." }, null]);
  });
});

describe("syncParts (spec.md sections 6.20.7 and 6.20.11)", () => {
  test("GATE_PASSED, CHANGES_REQUESTED, and GATE_PASSED again after the reviewer approves", () => {
    const p = pr("OPEN", [["Anna", "APPROVED"]]);
    build(p, {});
    const t = task([
      { state: "pr_open", pr: p },
      { state: "planned", start: "stack", after: 0 },
    ]);
    expect(syncParts(db, [p], 5)).toEqual([t.id]);
    expect(stateOf(t.parts[0] as number)).toBe("approved");
    // Nothing changed: no event, no task change.
    expect(syncParts(db, [p], 6)).toEqual([]);

    db.query("UPDATE pull_request SET reviewers_json = $json WHERE id = $id").run({
      id: p,
      json: JSON.stringify([{ slug: "anna", name: "Anna", login: null, status: "NEEDS_WORK" }]),
    });
    expect(syncParts(db, [p], 7)).toEqual([t.id]);
    expect(stateOf(t.parts[0] as number)).toBe("changes_requested");
    db.query("UPDATE pull_request SET reviewers_json = $json WHERE id = $id").run({
      id: p,
      json: JSON.stringify([{ slug: "anna", name: "Anna", login: null, status: "APPROVED" }]),
    });
    expect(syncParts(db, [p], 8)).toEqual([t.id]);
    expect(stateOf(t.parts[0] as number)).toBe("approved");
  });

  test("AC-SP7: the sync passes the spec gate of a spec part with a failed build, and its merge sends MERGED", () => {
    const p = pr("OPEN", [["Anna", "APPROVED"]]);
    build(p, { failed: 1 });
    const t = task([
      { state: "pr_open", pr: p, kind: "spec" },
      { state: "planned", start: "stack", after: 0 },
    ]);
    expect(syncParts(db, [p], 5)).toEqual([t.id]);
    expect(stateOf(t.parts[0] as number)).toBe("approved");
    db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: p });
    expect(syncParts(db, [p], 6)).toEqual([t.id]);
    expect(stateOf(t.parts[0] as number)).toBe("merged");
  });

  test("a withdrawn Needs work with a failing gate moves changes_requested to pr_open (part-session.md G3, AC-B249)", () => {
    const anna = (status: string) => JSON.stringify([{ slug: "anna", name: "Anna", login: null, status }]);
    const p = pr("OPEN", [["Anna", "NEEDS_WORK"]]);
    build(p, {});
    const t = task([{ state: "pr_open", pr: p }]);
    const part = t.parts[0] as number;
    expect(syncParts(db, [p], 5)).toEqual([t.id]);
    expect(stateOf(part)).toBe("changes_requested");
    // The reviewer withdraws "Needs work" and gives no approval: the gate waits for 1 approval.
    db.query("UPDATE pull_request SET reviewers_json = $json WHERE id = $id").run({ id: p, json: anna("UNAPPROVED") });
    expect(syncParts(db, [p], 6)).toEqual([t.id]);
    expect(stateOf(part)).toBe("pr_open");
    expect(syncParts(db, [p], 7)).toEqual([]);
  });

  test("an approved part whose gate fails later goes back to pr_open, and the part on top of it waits again", () => {
    const anna = (status: string) => JSON.stringify([{ slug: "anna", name: "Anna", login: null, status }]);
    const p = pr("OPEN", [["Anna", "APPROVED"]]);
    build(p, {});
    const t = task([
      { state: "pr_open", pr: p },
      { state: "planned", start: "stack", after: 0 },
    ]);
    const lower = t.parts[0] as number;
    const dto = () => taskDto(db, taskRow(db, t.id) as NonNullable<ReturnType<typeof taskRow>>);
    expect(syncParts(db, [p], 5)).toEqual([t.id]);
    expect(stateOf(lower)).toBe("approved");
    expect(startable(db, t.id)).toBe(true);

    // The reviewer removes the approval.
    db.query("UPDATE pull_request SET reviewers_json = $json WHERE id = $id").run({ id: p, json: anna("UNAPPROVED") });
    expect(syncParts(db, [p], 6)).toEqual([t.id]);
    expect(stateOf(lower)).toBe("pr_open");
    expect(startable(db, t.id)).toBe(false);
    expect(dto().parts[1]?.wait).toBe(`Waits for a review of ${dto().parts[0]?.keys[0]}.`);

    // No build moves the approved part: a failed one, a running one, and a new commit whose builds the app has not read yet.
    db.query("UPDATE pull_request SET reviewers_json = $json WHERE id = $id").run({ id: p, json: anna("APPROVED") });
    expect(syncParts(db, [p], 7)).toEqual([t.id]);
    expect(stateOf(lower)).toBe("approved");
    build(p, { failed: 1 });
    expect(syncParts(db, [p], 8)).toEqual([]);
    build(p, { inProgress: 1 });
    expect(syncParts(db, [p], 9)).toEqual([]);
    db.query("UPDATE pull_request SET source_head = $head WHERE id = $id").run({ id: p, head: OLD });
    expect(syncParts(db, [p], 10)).toEqual([]);
    expect(stateOf(lower)).toBe("approved");
    expect(startable(db, t.id)).toBe(true);
  });

  test("a failed gate sends no event; a PR that is not in the list is not read", () => {
    const p = pr("OPEN", []);
    build(p, {});
    const t = task([{ state: "pr_open", pr: p }]);
    expect(syncParts(db, [p], 5)).toEqual([]);
    expect(stateOf(t.parts[0] as number)).toBe("pr_open");
    const other = pr("MERGED");
    const u = task([{ state: "pr_open", pr: other }]);
    expect(syncParts(db, [p], 6)).toEqual([]);
    expect(stateOf(u.parts[0] as number)).toBe("pr_open");
    expect(syncParts(db, [], 7)).toEqual([]);
  });

  test("MERGED and DECLINED; ALL_MERGED when every part merged or was dropped", () => {
    const a = pr("MERGED");
    const b = pr("DECLINED");
    const t = task([
      { state: "approved", pr: a },
      { state: "pr_open", pr: b },
    ]);
    db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: t.id });
    expect(syncParts(db, [a, b], 5)).toEqual([t.id]);
    expect([stateOf(t.parts[0] as number), stateOf(t.parts[1] as number)]).toEqual(["merged", "declined"]);
    expect(taskRow(db, t.id)?.state).toBe("ready");

    const c = pr("MERGED");
    const u = task([{ state: "pr_open", pr: c }, { state: "abandoned" }]);
    db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: u.id });
    expect(syncParts(db, [c], 6)).toEqual([u.id]);
    expect(taskRow(db, u.id)?.state).toBe("done");
  });

  test("add-repo.md section 12.4: each cycle ends the ready tasks whose parts all ended, also without a changed PR", () => {
    const ended = task([{ state: "merged" }, { state: "abandoned" }]);
    const building = task([{ state: "merged" }]);
    const left = task([{ state: "merged" }, { state: "declined" }]);
    const none = task([]);
    for (const { id } of [ended, left, none]) db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id });
    expect(syncParts(db, [], 5)).toEqual([ended.id]);
    expect([ended, building, left, none].map((t) => taskRow(db, t.id)?.state)).toEqual(["done", "implementing", "ready", "ready"]);
    expect(syncParts(db, [], 6)).toEqual([]);
  });

  test("AC-PRG116: a declined PR that somebody opened again moves its part to pr_open, and a merge of it ends the part", () => {
    const open = pr("OPEN");
    const approved = pr("OPEN", [["Anna", "APPROVED"]]);
    const t = task([
      { state: "declined", pr: open },
      { state: "declined", pr: approved },
    ]);
    db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: t.id });
    expect(syncParts(db, [open, approved], 5)).toEqual([t.id]);
    expect(t.parts.map((x) => stateOf(x as number))).toEqual(["pr_open", "approved"]);

    const merged = pr("MERGED");
    const u = task([{ state: "declined", pr: merged }]);
    db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: u.id });
    expect(syncParts(db, [merged], 6)).toEqual([u.id]);
    expect([stateOf(u.parts[0] as number), taskRow(db, u.id)?.state]).toEqual(["merged", "done"]);
  });

  test("LAST_PR_OPEN only when no part waits for its PR; a done task gets no event", () => {
    const a = pr("MERGED");
    const t = task([{ state: "pr_open", pr: a }, { state: "planned" }]);
    expect(syncParts(db, [a], 5)).toEqual([t.id]);
    expect(taskRow(db, t.id)?.state).toBe("implementing");

    const b = pr("MERGED");
    const c = pr("OPEN");
    const u = task([
      { state: "pr_open", pr: b },
      { state: "pr_open", pr: c },
    ]);
    expect(syncParts(db, [b], 6)).toEqual([u.id]);
    expect(taskRow(db, u.id)?.state).toBe("ready");

    const d = pr("MERGED");
    const v = task([{ state: "pr_open", pr: d }]);
    db.query("UPDATE task SET state = 'done' WHERE id = $id").run({ id: v.id });
    expect(syncParts(db, [d], 7)).toEqual([]);
    expect(stateOf(v.parts[0] as number)).toBe("pr_open");
  });
});

describe("startable: the sync kicks the loop only for a task with a startable part (AC-B84)", () => {
  // User decision of 2026-12-24: a build of the lower part never holds the next part.
  const BUILDS: [string, Partial<typeof ZERO> | null][] = [
    ["no reported", {}],
    ["failed", { successful: 1, failed: 1 }],
    ["running", { inProgress: 1 }],
    ["not read", null],
  ];
  test.each(BUILDS)(
    "%s builds: the next part starts after the approvals, not before, and not while a reviewer asks for changes",
    (_, counts) => {
      const at = (...reviewers: [string, string][]) => {
        const p = pr("OPEN", reviewers);
        if (counts) build(p, counts);
        const t = task(
          [
            { state: "pr_open", pr: p },
            { state: "planned", start: "stack", after: 0 },
          ],
          { approvals: 2 },
        );
        const before = startable(db, t.id);
        syncParts(db, [p], 5);
        return [before, startable(db, t.id), stateOf(t.parts[0] as number)];
      };
      expect(at(["Anna", "APPROVED"], ["Ben", "APPROVED"])).toEqual([false, true, "approved"]);
      expect(at(["Anna", "APPROVED"], ["Ben", "UNAPPROVED"])).toEqual([false, false, "pr_open"]);
      expect(at(["Anna", "APPROVED"], ["Ben", "APPROVED"], ["Cleo", "NEEDS_WORK"])).toEqual([false, false, "changes_requested"]);
    },
  );

  test("a failed build of an approved part lets the next part start and still gives the notice", () => {
    const p = pr("OPEN", [["Anna", "APPROVED"]]);
    build(p, { failed: 1 });
    const t = task([
      { state: "pr_open", pr: p },
      { state: "planned", start: "stack", after: 0 },
    ]);
    syncParts(db, [p], 5);
    expect(startable(db, t.id)).toBe(true);
    noteTaskWaits(db, [t.id], 6, { me: null });
    expect(
      claimTaskEvents(db, 7, null)
        .filter((e) => e.task === t.id)
        .map((e) => [e.kind, e.text]),
    ).toEqual([["needs_you", "Needs you: the PR build failed"]]);
  });

  test("no kick while a part builds, at the limit, for a blocked task, or for a task in another state", () => {
    // spec.md section 6.20.6: buildsAtOnce 1 builds one part after the other. The default of 2 starts a second part beside it.
    expect(startable(db, task([{ state: "implementing" }, { state: "planned" }], { buildsAtOnce: 1 }).id)).toBe(false);
    expect(startable(db, task([{ state: "implementing" }, { state: "planned" }]).id)).toBe(true);
    expect(startable(db, task([{ state: "implementing" }, { state: "implementing" }, { state: "planned" }]).id)).toBe(false);
    const open = Array.from({ length: 3 }, () => ({ state: "pr_open", pr: pr("OPEN") }));
    expect(startable(db, task([...open, { state: "planned" }]).id)).toBe(false);
    const blocked = task([{ state: "planned" }]);
    expect(startable(db, blocked.id)).toBe(true);
    db.query(`UPDATE task SET blocked_json = '{"kind":"needs_you","text":"x"}' WHERE id = $id`).run({ id: blocked.id });
    expect(startable(db, blocked.id)).toBe(false);
    const ready = task([{ state: "planned" }]);
    db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: ready.id });
    expect(startable(db, ready.id)).toBe(false);
  });
});
