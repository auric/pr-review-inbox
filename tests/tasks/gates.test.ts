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
import { endsDue, followOthers, partGate, startable, syncParts } from "../../src/server/tasks/gates";
import { claimTaskEvents, noteTaskWaits } from "../../src/server/tasks/notify";
import { defaultReviewers, rowDto, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";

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

// merged-below.md: the parts A (ABC-11), B (ABC-12, on A), and C (ABC-13, on B). The PR of B merged into the branch of A.
describe("a stacked PR that merged into the branch below (AC-PRG151 to AC-PRG158)", () => {
  const MERGE = "c".repeat(40);
  const OWN = "d".repeat(40);
  const TIP = "e".repeat(40);
  const [IN_A, IN_B] = ["feature/ABC-11-p", "feature/ABC-12-p"];
  type PrSet = { state?: string; target?: string; merge?: string; meta?: string | null; commits?: string[] };
  const set = (id: number, o: PrSet) => {
    if (o.state) db.query("UPDATE pull_request SET state = $v WHERE id = $id").run({ id, v: o.state });
    if (o.target) db.query("UPDATE pull_request SET target_branch = $v WHERE id = $id").run({ id, v: o.target });
    if (o.merge) db.query("INSERT INTO pr_merge_commit (pr, hash) VALUES ($id, $v)").run({ id, v: o.merge });
    if (o.meta !== undefined) db.query("UPDATE pull_request SET meta_head = $v WHERE id = $id").run({ id, v: o.meta });
    for (const [ord, hash] of (o.commits ?? []).entries())
      db.query(
        "INSERT INTO pr_commit (pr, hash, ord, message, author_slug, author_name, ts) VALUES ($id, $hash, $ord, 'm', NULL, 'A', 1)",
      ).run({
        id,
        hash,
        ord,
      });
  };
  // The sync read the commit list of the PR at its heads.
  const read = (id: number, commits: string[]) => {
    db.query("UPDATE pull_request SET target_head = $t WHERE id = $id").run({ id, t: TIP });
    set(id, { meta: `${HEAD}:${TIP}`, commits });
  };
  function stack(b: { state?: string; merge?: string | null } = {}, c: { state: string; start?: string } = { state: "planned" }) {
    const prA = pr("OPEN");
    const prB = pr("MERGED", [["Anna", "APPROVED"]], OWN);
    set(prB, { target: IN_A });
    if (b.merge !== null) db.query("INSERT INTO pr_merge_commit (pr, hash) VALUES ($id, $v)").run({ id: prB, v: b.merge ?? MERGE });
    const t = task([
      { state: "pr_open", pr: prA },
      { state: b.state ?? "approved", pr: prB, start: "stack", after: 0 },
      { start: "stack", ...c, after: 1 },
    ]);
    db.query("UPDATE task_part SET remote_pr = 7, pushed = $h, head = $h WHERE id = $id").run({ id: t.parts[1] as number, h: OWN });
    return { ...t, a: t.parts[0] as number, b: t.parts[1] as number, c: t.parts[2] as number, prA, prB };
  }
  const row = (id: number) =>
    db.query("SELECT state, pr, remote_pr FROM task_part WHERE id = $id").get({ id }) as {
      state: string;
      pr: number | null;
      remote_pr: number | null;
    };
  const dto = (id: number) => taskDto(db, taskRow(db, id) as TaskRow);
  const num = (id: number) => (db.query("SELECT pr_id AS n FROM pull_request WHERE id = $id").get({ id }) as { n: number }).n;
  const WAIT = `Waits for ABC-12. Its PR merged into ${IN_A}, and main does not have it yet.`;
  const GONE = { state: "self_reviewed", pr: null, remote_pr: null };
  const setTask = (id: number, state: string) => db.query("UPDATE task SET state = $state WHERE id = $id").run({ id, state });

  test("AC-PRG151: while the PR of A is open, B keeps its state, no cycle changes it, and C waits, also when Jira says Done", () => {
    for (const state of ["pr_open", "changes_requested", "approved", "declined"]) {
      const t = stack({ state });
      expect(syncParts(db, [t.prA, t.prB], 5)).toEqual([]);
      expect(syncParts(db, [], 6)).toEqual([]);
      expect(row(t.b)).toEqual({ state, pr: t.prB, remote_pr: 7 });
      expect(dto(t.id).parts.map((p) => [p.away ?? null, p.wait])).toEqual([
        [null, null],
        [{ pr: num(t.prB), into: IN_A, lower: "ABC-11", state: "waits" }, null],
        [null, WAIT],
      ]);
      db.query(`INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, found_json, read_at, status_at)
        VALUES ($t, 'ABC-12', 1, 'x', 'Done', 'done', NULL, '[]', '[]', 1, 1)`).run({ t: t.id });
      expect(dto(t.id).parts[2]?.wait).toBe(WAIT);
      expect(startable(db, t.id)).toBe(false);
    }
  });

  test("AC-PRG152: A merged with the code: the list holds the head of B or its merge commit. B ends in the same cycle, and C starts from main", () => {
    for (const commits of [
      [OWN, OLD],
      [MERGE, OLD],
    ]) {
      const t = stack();
      set(t.prA, { state: "MERGED" });
      read(t.prA, commits);
      expect(syncParts(db, [t.prA], 5)).toEqual([t.id]);
      expect([stateOf(t.a), stateOf(t.b), row(t.b).pr]).toEqual(["merged", "merged", t.prB]);
      expect(dto(t.id).parts[1]?.away ?? null).toBeNull();
      expect(startable(db, t.id)).toBe(true);
    }
  });

  test("AC-PRG152: without a list for the current heads of A, or without the merge commit of B, no event goes out", () => {
    const unread = stack();
    set(unread.prA, { state: "MERGED" });
    read(unread.prA, [OLD]);
    set(unread.prA, { meta: `${OLD}:${TIP}` });
    const none = stack();
    set(none.prA, { state: "MERGED" });
    const noMerge = stack({ merge: null });
    set(noMerge.prA, { state: "MERGED" });
    read(noMerge.prA, [OLD]);
    for (const t of [unread, none, noMerge]) {
      syncParts(db, [t.prA, t.prB], 5);
      expect([row(t.b).state, row(t.b).pr, dto(t.id).parts[1]?.away?.state]).toEqual(["approved", t.prB, "checks"]);
      expect(dto(t.id).parts[2]?.wait).toBe(WAIT);
    }
    // An app stop lost the event: the next cycle sends it, also without a changed PR.
    db.query("INSERT INTO pr_commit (pr, hash, ord, message, author_slug, author_name, ts) VALUES ($id, $h, 9, 'm', NULL, 'A', 1)").run({
      id: unread.prA,
      h: MERGE,
    });
    set(unread.prA, { meta: `${HEAD}:${TIP}` });
    expect(syncParts(db, [], 6)).toEqual([unread.id]);
    expect(stateOf(unread.b)).toBe("merged");
  });

  test("AC-PRG153: A merged without the code: MISSED takes B from each state to its PR step, and a ready task builds again", () => {
    for (const state of ["pr_open", "changes_requested", "approved", "declined", "merged"])
      for (const merge of [MERGE, ""]) {
        const t = stack({ state, merge }, { state: "abandoned" });
        setTask(t.id, "ready");
        set(t.prA, { state: "MERGED" });
        read(t.prA, [OLD]);
        expect(syncParts(db, [], 5)).toEqual([]);
        db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: t.a });
        expect(syncParts(db, [], 6)).toEqual([t.id]);
        expect(row(t.b)).toEqual(GONE);
        expect(taskRow(db, t.id)?.state).toBe("implementing");
        // The merged PR stays known by the branch of B until B moves.
        db.query("UPDATE pull_request SET source_branch = $b WHERE id = $id").run({ b: IN_B, id: t.prB });
        db.query("UPDATE task_part SET base_branch = $b WHERE id = $id").run({ b: IN_A, id: t.b });
        expect(dto(t.id).parts[1]?.away).toEqual({ pr: num(t.prB), into: IN_A, lower: "ABC-11", state: "gone" });
        db.query("UPDATE task_part SET base_branch = 'main' WHERE id = $id").run({ id: t.b });
        expect(dto(t.id).parts[1]?.away ?? null).toBeNull();
        expect(syncParts(db, [], 7)).toEqual([]);
      }
  });

  test("AC-PRG153: no MISSED while a step of B waits or runs, or in a stopped task; it comes in the next cycle after that", () => {
    const t = stack();
    set(t.prA, { state: "MERGED" });
    read(t.prA, [OLD]);
    const step = (
      db
        .query("INSERT INTO task_step (task, part, kind, state, ord, started_at) VALUES ($t, $p, 'push', 'running', 1, 1) RETURNING id")
        .get({
          t: t.id,
          p: t.b,
        }) as { id: number }
    ).id;
    expect(syncParts(db, [t.prA], 5)).toEqual([t.id]);
    expect([stateOf(t.a), stateOf(t.b)]).toEqual(["merged", "approved"]);
    db.query("UPDATE task_step SET state = 'waiting' WHERE id = $step").run({ step });
    expect(syncParts(db, [], 6)).toEqual([]);
    db.query("UPDATE task_step SET state = 'ok' WHERE id = $step").run({ step });
    setTask(t.id, "stopped");
    expect(syncParts(db, [], 7)).toEqual([]);
    expect(row(t.b)).toEqual({ state: "approved", pr: t.prB, remote_pr: 7 });
    setTask(t.id, "implementing");
    expect(syncParts(db, [], 8)).toEqual([t.id]);
    expect(row(t.b)).toEqual(GONE);
  });

  test("AC-PRG153: a stop inside MISSED changes nothing, and the next cycle sends it", () => {
    const t = stack({}, { state: "abandoned" });
    set(t.prA, { state: "MERGED" });
    read(t.prA, [OLD]);
    db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: t.a });
    setTask(t.id, "ready");
    db.exec("CREATE TEMP TRIGGER cut BEFORE UPDATE OF state ON task WHEN NEW.state = 'implementing' BEGIN SELECT RAISE(ABORT, 'cut'); END");
    const version = taskRow(db, t.id)?.version;
    expect(() => syncParts(db, [], 5)).toThrow("cut");
    db.exec("DROP TRIGGER cut");
    expect([row(t.b), taskRow(db, t.id)?.version]).toEqual([{ state: "approved", pr: t.prB, remote_pr: 7 }, version]);
    expect(syncParts(db, [], 6)).toEqual([t.id]);
    expect(row(t.b)).toEqual(GONE);
  });

  test("AC-PRG155: B went into A, and A went into the branch of a part below: each part asks only the part that took it", () => {
    const [low, mid, top] = [pr("OPEN", [], TIP), pr("MERGED"), pr("MERGED", [], OWN)];
    set(mid, { target: IN_A, merge: OLD });
    set(top, { target: IN_B, merge: MERGE });
    const t = task([
      { state: "pr_open", pr: low },
      { state: "pr_open", pr: mid, start: "stack", after: 0 },
      { state: "pr_open", pr: top, start: "stack", after: 1 },
    ]);
    read(mid, [HEAD, MERGE]);
    expect(syncParts(db, [low, mid, top], 5)).toEqual([]);
    expect(dto(t.id).parts.map((p) => p.away?.state ?? null)).toEqual([null, "waits", "waits"]);
    set(low, { state: "MERGED" });
    db.query("UPDATE pull_request SET target_head = $t WHERE id = $id").run({ id: low, t: HEAD });
    set(low, { meta: `${TIP}:${HEAD}`, commits: [HEAD, OLD, MERGE] });
    expect(syncParts(db, [low], 6)).toEqual([t.id]);
    expect(t.parts.map((p) => stateOf(p))).toEqual(["merged", "merged", "merged"]);
  });

  test("AC-PRG156: a tracked PR that is gone declines its part, and C waits for it; a tracked part that is merged already holds nothing", () => {
    const t = stack();
    db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: t.b });
    set(t.prA, { state: "MERGED" });
    read(t.prA, [OLD]);
    expect(syncParts(db, [t.prA], 5)).toEqual([t.id]);
    expect(row(t.b)).toEqual({ state: "declined", pr: t.prB, remote_pr: 7 });
    expect(dto(t.id).parts[2]?.wait).toBe(WAIT);
    expect(syncParts(db, [], 6)).toEqual([]);

    const old = stack({ state: "merged" });
    db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: old.b });
    expect(syncParts(db, [], 7)).toEqual([]);
    expect([stateOf(old.b), startable(db, old.id)]).toEqual(["merged", true]);
  });

  test("AC-PRG157: a task from before this rule: B stays merged and holds C while A is open, and the task does not end before the check", () => {
    const t = stack({ state: "merged", merge: null });
    expect(syncParts(db, [], 5)).toEqual([]);
    expect([stateOf(t.b), dto(t.id).parts[1]?.away?.state, dto(t.id).parts[2]?.wait]).toEqual(["merged", "waits", WAIT]);

    db.query("UPDATE task_part SET state = 'abandoned' WHERE id = $id").run({ id: t.c });
    setTask(t.id, "ready");
    set(t.prA, { state: "MERGED" });
    expect(syncParts(db, [t.prA], 6)).toEqual([t.id]);
    expect([stateOf(t.a), stateOf(t.b), taskRow(db, t.id)?.state]).toEqual(["merged", "merged", "ready"]);
    set(t.prB, { merge: MERGE });
    read(t.prA, [MERGE]);
    expect(syncParts(db, [], 7)).toEqual([t.id]);
    expect(taskRow(db, t.id)?.state).toBe("done");

    const ended = stack({ state: "merged" }, { state: "abandoned" });
    setTask(ended.id, "done");
    expect(syncParts(db, [ended.prA, ended.prB], 8)).toEqual([]);
    expect(dto(ended.id).parts[1]?.away?.state).toBe("waits");
  });

  test("AC-PRG158: the Tasks row counts no away part as merged, and the notice of a missed part asks for the move", () => {
    const t = stack({}, { state: "abandoned" });
    const progress = () => rowDto(db, taskRow(db, t.id) as TaskRow, null).progress;
    db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: t.a });
    set(t.prA, { state: "MERGED" });
    setTask(t.id, "ready");
    expect(progress()).toMatchObject({ merged: false, part: 2 });
    db.query("UPDATE pull_request SET source_branch = $b WHERE id = $id").run({ b: IN_B, id: t.prB });
    db.query("UPDATE task_part SET base_branch = $b WHERE id = $id").run({ b: IN_A, id: t.b });
    read(t.prA, [OLD]);
    expect(syncParts(db, [], 5)).toEqual([t.id]);
    expect(progress()?.waits.map((w) => w.kind)).toEqual(["lower"]);
  });

  test("AC-PRG159: Done in Jira frees C above a part that never started and above a tracked PR, not above a part that the app built", () => {
    const free = (state: string, adopted: number) => {
      const t = task([
        { state, pr: state === "planned" ? null : pr("OPEN") },
        { state: "planned", start: "merge", after: 0 },
      ]);
      db.query("UPDATE task_part SET adopted = $a WHERE id = $id").run({ a: adopted, id: t.parts[0] as number });
      db.query(`INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, found_json, read_at, status_at)
        VALUES ($t, 'ABC-11', 1, 'x', 'Done', 'done', NULL, '[]', '[]', 1, 1)`).run({ t: t.id });
      return dto(t.id).parts[1]?.wait ?? null;
    };
    expect([free("planned", 0), free("pr_open", 1)]).toEqual([null, null]);
    for (const state of ["self_reviewed", "pr_open"]) expect([state, free(state, 0)]).toEqual([state, "Waits for ABC-11 to merge."]);
    expect(free("implementing", 0)).toBe("Waits for ABC-11 to merge.");
  });

  test("the PR of a part into a branch of no other part ends the part, as before", () => {
    const p = pr("MERGED");
    set(p, { target: "release/1.0" });
    const t = task([
      { state: "pr_open", pr: p },
      { state: "planned", start: "stack", after: 0 },
    ]);
    expect(syncParts(db, [p], 5)).toEqual([t.id]);
    expect([stateOf(t.parts[0] as number), startable(db, t.id)]).toEqual(["merged", true]);
  });
});

// docs/plans/review-v2/no-main-pr.md section 6: a part whose main repository has no change follows the PRs of its other repositories.
describe("a part without a main PR", () => {
  type Lib = { pr?: number; state?: string; role?: string; pointer?: string; landed?: object };
  // main: the head of the main repository. HEAD is a change, OLD is the base commit.
  function aside(state: string, libs: Lib[], o: { task?: string; main?: string; step?: { notes: string[]; landed?: object } } = {}) {
    const t = task([{ state }]);
    const part = t.parts[0] as number;
    db.query("UPDATE task SET state = $s, base_commit = $b WHERE id = $id").run({ id: t.id, s: o.task ?? "ready", b: OLD });
    db.query("UPDATE task_part SET head = $h WHERE id = $part").run({ part, h: o.main ?? OLD });
    const step = (item: string, detail: object) =>
      db
        .query(`INSERT INTO task_step (task, part, ord, kind, item, state, detail_json, started_at)
        VALUES ($id, $part, 1, 'push', $item, 'failed', $detail, 1)`)
        .run({ id: t.id, part, item, detail: JSON.stringify(detail) });
    if (o.step) step("PROJ/repo", o.step);
    const repo = (role: string, name: string) =>
      (
        db
          .query(`INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, created_at)
            VALUES ($id, $role, 'PROJ', $name, 0, 'edit', 'main', $b, 1) RETURNING id`)
          .get({ id: t.id, role, name, b: OLD }) as { id: number }
      ).id;
    repo("main", "repo");
    libs.forEach((l, i) => {
      if (l.landed) step(`PROJ/lib${i + 1}`, { notes: ["Empty."], landed: l.landed });
      db.query(`INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, state, pr, remote_pr, pointer_state)
        VALUES ($part, $repo, 'b', 'main', $b, $h, $pushed, $state, $pr, $n, $pointer)`).run({
        pointer: l.pointer ?? null,
        part,
        repo: repo(l.role ?? "added", `lib${i + 1}`),
        b: OLD,
        h: HEAD,
        pushed: l.pr === undefined ? null : HEAD,
        state: l.state ?? "pr_open",
        pr: l.pr ?? null,
        n: l.pr === undefined ? null : i + 7,
      });
    });
    const now = () => [stateOf(part), taskRow(db, t.id)?.state] as [string, string];
    // A sync cycle, then the base check that it asks for (loop.ts endParts) when that check finds nothing against the end.
    const sync = () => {
      syncParts(db, []);
      if (endsDue(db).includes(t.id)) {
        expect(stateOf(part)).not.toBe("merged");
        followOthers(db, t.id, part, 1, true);
        syncParts(db, []);
      }
      return now();
    };
    return { ...t, part, now, sync };
  }
  // StepDetail.landed: main has the change of the head already.
  const MARK = { head: HEAD, to: "main", onto: OLD };
  const LANDED: Lib = { state: "pushed", landed: MARK };
  const waits = () => pr("OPEN", [["Anna", "UNAPPROVED"]]);
  const passes = () => pr("OPEN", [["Anna", "APPROVED"]]);
  const asks = () =>
    pr("OPEN", [
      ["Anna", "APPROVED"],
      ["Ben", "NEEDS_WORK"],
    ]);
  const merged = (): Lib => ({ pr: pr("MERGED"), state: "merged" });
  const declined = (): Lib => ({ pr: pr("DECLINED"), state: "declined" });
  const none = (state = "changed"): Lib => ({ state });
  const libs = (...ids: number[]): Lib[] => ids.map((id) => ({ pr: id }));

  // The state before, the other repositories, and the state of the part and the task after one sync.
  const cases: [string, string, () => Lib[], [string, string]][] = [
    ["the first PR opens the part", "self_reviewed", () => libs(waits()), ["pr_open", "ready"]],
    ["one PR of two opens the part", "self_reviewed", () => [...libs(waits()), none("failed")], ["pr_open", "ready"]],
    ["no PR leaves the part", "self_reviewed", () => [none(), none("failed")], ["self_reviewed", "implementing"]],
    ["the only PR merged before the first sync", "self_reviewed", () => [merged()], ["merged", "done"]],
    ["a reviewer asks", "pr_open", () => libs(asks()), ["changes_requested", "ready"]],
    ["a reviewer of one PR of two asks", "pr_open", () => libs(passes(), asks()), ["changes_requested", "ready"]],
    ["a reviewer asks after the approval", "approved", () => libs(asks()), ["changes_requested", "ready"]],
    ["the PR passes", "pr_open", () => libs(passes()), ["approved", "ready"]],
    ["each PR passes", "changes_requested", () => libs(passes(), passes()), ["approved", "ready"]],
    ["one PR of two passes", "pr_open", () => libs(passes(), waits()), ["pr_open", "ready"]],
    ["a merged PR does not count for the gate", "pr_open", () => [merged(), ...libs(passes())], ["approved", "ready"]],
    ["the gate fails after the approval", "approved", () => libs(passes(), waits()), ["pr_open", "ready"]],
    ["the reviewer takes Needs work back", "changes_requested", () => libs(waits()), ["pr_open", "ready"]],
    ["the PR merged", "approved", () => [merged()], ["merged", "done"]],
    ["one PR merged, and the other one is open", "pr_open", () => [merged(), ...libs(waits())], ["pr_open", "ready"]],
    ["one PR merged, and the other repository has no PR yet", "pr_open", () => [merged(), none("failed")], ["pr_open", "ready"]],
    ["one PR merged, and the other one was declined", "pr_open", () => [merged(), declined()], ["merged", "done"]],
    ["one PR merged, and the target of the other repository has the change", "pr_open", () => [merged(), LANDED], ["merged", "ready"]],
    ["the PR was declined", "pr_open", () => [declined()], ["declined", "ready"]],
    ["each PR was declined", "approved", () => [declined(), declined()], ["declined", "ready"]],
    ["a declined PR is open again", "declined", () => [declined(), ...libs(waits())], ["pr_open", "ready"]],
    ["a declined PR merged later", "declined", () => [merged(), declined()], ["merged", "done"]],
  ];
  test.each(cases)("%s", (_, state, make, want) => {
    const t = aside(state, make(), { task: state === "self_reviewed" ? "implementing" : "ready" });
    expect(t.sync()).toEqual(want);
    // The same facts send no second event.
    expect(syncParts(db, [])).not.toContain(t.id);
    expect(t.now()).toEqual(want);
  });

  test("a change in the main repository sends no event, and its undo or an empty PR of the same head sends it again", () => {
    const t = aside("pr_open", [merged()], { main: HEAD });
    expect(t.sync()).toEqual(["pr_open", "ready"]);
    db.query("UPDATE task_part SET head = $h WHERE id = $part").run({ part: t.part, h: OLD });
    expect(t.sync()).toEqual(["merged", "done"]);
    const marked = (x: object) =>
      aside("pr_open", [merged()], { main: HEAD, step: { notes: ["Empty."], landed: { ...MARK, ...x } } }).sync();
    expect(marked({})).toEqual(["merged", "done"]);
    // A commit after the refusal is a change again. AC-PRG213: also a mark for another target branch, and one that the base check ended.
    for (const x of [{ head: "c".repeat(40) }, { to: "release" }, { end: "over" }]) expect(marked(x)).toEqual(["pr_open", "ready"]);
  });

  test("AC-PRG213 to AC-PRG215: the holds of MERGED, and each way out", () => {
    const step = { notes: ["Empty."], landed: MARK };
    const set = (table: string, column: string, id: number, value: string | null) =>
      db.query(`UPDATE ${table} SET ${column} = $value WHERE id = $id`).run({ id, value });
    const reason = JSON.stringify({ kind: "question", step: null, text: "Which name?" });
    type T = ReturnType<typeof aside>;
    const holds: [string, () => T, (t: T) => void, (t: T) => void][] = [
      [
        "a reason of the task",
        () => aside("pr_open", [merged()]),
        (t) => set("task", "blocked_json", t.id, reason),
        (t) => set("task", "blocked_json", t.id, null),
      ],
      [
        "a reason that waits in the part",
        () => aside("pr_open", [merged()]),
        (t) => set("task_part", "blocked_json", t.part, reason),
        (t) => set("task_part", "blocked_json", t.part, null),
      ],
      [
        "the pointer of a merged submodule",
        () => aside("pr_open", [{ ...merged(), role: "submodule", pointer: "task_branch" }], { main: HEAD, step }),
        () => {},
        () => db.query("UPDATE task_pr SET pointer_state = 'merged_commit'").run(),
      ],
      [
        "a mark for the branch of another part",
        () => aside("pr_open", [merged()], { main: HEAD, step }),
        (t) =>
          db
            .query(
              `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
                VALUES ($id, 2, 'part', 'Low', 'main', 'x', 'abandoned', 1, 1)`,
            )
            .run({ id: t.id }),
        (t) => db.query("DELETE FROM task_part WHERE task = $id AND ord = 2").run({ id: t.id }),
      ],
    ];
    for (const [name, make, hold, release] of holds) {
      const t = make();
      hold(t);
      expect([name, ...t.sync()]).toEqual([name, "pr_open", "ready"]);
      expect(endsDue(db)).not.toContain(t.id);
      release(t);
      expect([name, ...t.sync()]).toEqual([name, "merged", "done"]);
    }
    // At its base commit, the main repository has no pointer to move.
    expect(aside("pr_open", [{ ...merged(), role: "submodule", pointer: "task_branch" }]).sync()).toEqual(["merged", "done"]);
    // The reason of another part holds nothing.
    const t = aside("pr_open", [merged()]);
    set("task", "blocked_json", t.id, JSON.stringify({ kind: "question", step: null, text: "x", part: t.part + 1000 }));
    expect(t.sync()[0]).toBe("merged");
  });

  test("AC-PRG216: a marked repository of a merged part keeps the task open until the base check confirms the mark", () => {
    const t = aside("merged", [merged(), LANDED]);
    syncParts(db, []);
    expect([t.now(), endsDue(db).includes(t.id)]).toEqual([["merged", "ready"], true]);
    const mark = (end: string) =>
      db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.landed.end', $end) WHERE task = $id").run({ id: t.id, end });
    // Over: the repository needs its PR.
    mark("over");
    syncParts(db, []);
    expect([t.now(), endsDue(db).includes(t.id)]).toEqual([["merged", "ready"], false]);
    mark("final");
    syncParts(db, []);
    expect([t.now(), endsDue(db).includes(t.id)]).toEqual([["merged", "done"], false]);
  });

  test("a task that got stuck before this rule, with a failed step of the main repository, moves at the next sync", () => {
    expect(aside("self_reviewed", libs(waits()), { task: "implementing", step: { notes: ["Empty."] } }).sync()).toEqual([
      "pr_open",
      "ready",
    ]);
    // A changed main repository whose PR failed keeps its part.
    const real = aside("self_reviewed", libs(waits()), { task: "implementing", main: HEAD, step: { notes: ["Refused."] } });
    expect(real.sync()).toEqual(["self_reviewed", "implementing"]);
  });

  test("a step of the part holds MERGED, and a stopped or closed task takes no PR_OPENED", () => {
    const t = aside("pr_open", [merged()]);
    const { id: step } = db
      .query("INSERT INTO task_step (task, part, ord, kind, state, started_at) VALUES ($id, $part, 1, 'fix', 'running', 1) RETURNING id")
      .get({ id: t.id, part: t.part }) as { id: number };
    expect(t.sync()).toEqual(["pr_open", "ready"]);
    db.query("UPDATE task_step SET state = 'ok' WHERE id = $step").run({ step });
    expect(t.sync()).toEqual(["merged", "done"]);
    for (const state of ["stopped", "done"])
      expect(aside("self_reviewed", libs(waits()), { task: state }).sync()).toEqual(["self_reviewed", state]);
  });

  test("the gate of the DTO names each open PR that fails, and waiting has each reviewer once", () => {
    const dto = (t: { id: number }) => taskDto(db, taskRow(db, t.id) as TaskRow).parts[0];
    expect(dto(aside("pr_open", libs(waits())))).toMatchObject({
      gate: { pass: false, why: "Waits for approvals: 0 of 1." },
      waiting: ["Anna"],
      prState: null,
      remotePr: null,
    });
    const two = dto(aside("changes_requested", libs(waits(), asks())));
    expect(two?.gate).toEqual({ pass: false, why: "PROJ/lib1 #7: Waits for approvals: 0 of 1. PROJ/lib2 #8: Ben asks for changes." });
    expect(two?.waiting).toEqual(["Anna", "Ben"]);
    expect(dto(aside("self_reviewed", libs(waits())))).toMatchObject({ gate: null, waiting: [] });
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
