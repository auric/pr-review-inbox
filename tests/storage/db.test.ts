// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../src/server/storage/db";

console.log(`db.test.ts imported from ${Bun.resolveSync("../../src/server/storage/db", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const dir = mkdtempSync(join(tmpdir(), "rl-db-"));
process.env.REVIEW_LOOP_DATA_DIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The user_version after the last migration of db.ts.
const LATEST = 80;

// One transaction per setup: a commit per statement is slow on Windows CI disks.
const migrate = (db: Database, files: string[]) =>
  db.transaction(() => {
    for (const f of files) db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations", f), "utf8"));
  })();

const schema = (path: string) => {
  const db = openDb(path);
  try {
    return {
      version: (db.query("PRAGMA user_version").get() as { user_version: number }).user_version,
      journal: (db.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode,
      fk: (db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys,
      busy: (db.query("PRAGMA busy_timeout").get() as { timeout: number }).timeout,
      objects: db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all() as { type: string; name: string; sql: string }[],
    };
  } finally {
    db.close();
  }
};

test("migration runs on an empty file and creates every M1 table", () => {
  const s = schema(join(dir, "empty.sqlite"));
  expect(s.version).toBe(LATEST);
  expect(s.journal).toBe("wal");
  expect(s.fk).toBe(1);
  expect(s.busy).toBe(5000);
  const tables = s.objects.filter((o) => o.type === "table").map((o) => o.name);
  expect(tables).toEqual(
    expect.arrayContaining([
      "pull_request",
      "comment",
      "sync_checkpoint",
      "event",
      "pr_brief",
      "review_run",
      "run_event",
      "review_item",
      "post",
      "pr_commit",
      "pr_change",
      "task_context",
      "repo_clone",
      "fix_edit",
      "fix_commit",
      "pr_note",
      "task_attachment",
      "pr_branch_link",
      "task",
      "task_question",
      "task_part",
      "task_step",
      "task_event",
      "repo_task_settings",
    ]),
  );
  const indexes = s.objects.filter((o) => o.type === "index" && o.sql).map((o) => o.name);
  expect(indexes).toEqual(expect.arrayContaining(["comment_thread", "event_unclaimed"]));
  expect(s.objects.find((o) => o.name === "pull_request")?.sql).toContain("seen_at INTEGER");
  // 006_forge.sql runs last (db.ts list order).
  expect(s.objects.find((o) => o.name === "pull_request")?.sql).toContain("meta_head TEXT");
  expect(s.objects.find((o) => o.name === "comment")?.sql).toContain("excerpt_json TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("profile_revision TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("answer TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("tasks_json TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("effort TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("effort_default TEXT");
  expect(s.objects.find((o) => o.name === "review_run")?.sql).toContain("explain_json TEXT");
});

// The db.ts list order up to version 9.
const V9 = [
  "001_m1.sql",
  "002_reviewers.sql",
  "003_author_login.sql",
  "004_v3.sql",
  "005_tasks.sql",
  "007_review.sql",
  "008_post.sql",
  "009_reply.sql",
  "006_forge.sql",
];

const R2_COLUMNS = { since_head: null, range_base: null, question: null, answer: null };
// 014_r3_runs.sql, 018_run_effort.sql, 019_run_effort_default.sql, 020_instructions.sql, 021_run_skills.sql, and 025_session.sql.
const R3_COLUMNS = {
  fix_json: null,
  tasks_json: null,
  effort: null,
  effort_default: null,
  instructions_json: null,
  skills_json: null,
  consult_json: null,
};
// 030_review_v2.sql, 032_ask_parent.sql, 033_task.sql, 058_run_related.sql, 059_run_describe.sql, 060_run_log_cleared.sql,
// 072_run_judge.sql, and 073_fix_input.sql.
const V2_COLUMNS = {
  prompt_version: null,
  item: null,
  discuss_json: null,
  explain_json: null,
  parent_run: null,
  task: null,
  related_json: null,
  describe_json: null,
  log_cleared_at: null,
  judge_json: null,
  fix_input_json: null,
  fix_base: null,
  setup_json: null,
};
const V2_NAMES = Object.keys(V2_COLUMNS);

test("migration from a version-9 database keeps every run", () => {
  const path = join(dir, "v9.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, V9);
  old.exec("PRAGMA user_version = 9");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1),
             (7, 1, 'reply', 'explain', '', 'k2', 'a', 'b', 'failed', 2);`);
  const before = old.query("SELECT * FROM review_run ORDER BY id").all() as Record<string, unknown>[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM review_run ORDER BY id").all()).toEqual(
      before.map((r) => ({ ...r, profile_name: null, profile_revision: null, explain: null, ...R2_COLUMNS, ...R3_COLUMNS, ...V2_COLUMNS })),
    );
  } finally {
    db.close();
  }
});

test("a second run changes nothing", () => {
  const path = join(dir, "rerun.sqlite");
  const first = schema(path);
  const second = schema(path);
  expect(second).toEqual(first);
});

test("foreign keys and the event key hold", () => {
  const db = openDb(join(dir, "keys.sqlite"));
  try {
    expect(() => db.run("INSERT INTO event (pr, kind, ref, created_at) VALUES (99, 'comment_new', '1', 0)")).toThrow();
    db.run("INSERT INTO pull_request (project, repo, pr_id) VALUES ('P', 'r', 1)");
    db.run("INSERT INTO event (pr, kind, ref, created_at) VALUES (1, 'comment_new', '1', 0)");
    expect(() => db.run("INSERT INTO event (pr, kind, ref, created_at) VALUES (1, 'comment_new', '1', 1)")).toThrow();
  } finally {
    db.close();
  }
});

// ---------- Release 2: the review_run rebuild (012_r2_runs.sql) ----------

const V11 = [...V9, "010_profiles.sql", "011_run_explain.sql"];
const CHILDREN = ["run_event", "review_item", "post"];

// A version-11 database. foreign_keys is off unless the caller turns it on.
function v11(path: string) {
  const db = new Database(path, { create: true, strict: true });
  migrate(db, V11);
  db.exec("PRAGMA user_version = 11");
  return db;
}

// 027_post_resolve.sql adds the resolve columns to post. 028_run_event_agent.sql adds the subagent columns to run_event.
const LATER: Record<string, Record<string, null | number>> = {
  post: { resolve_root: null, resolve_state: null, resolve_error: null },
  run_event: { model: null, tokens: null, builtin: 0 },
};
const later = (t: string, rows: unknown) => (rows as Record<string, unknown>[]).map((r) => ({ ...r, ...LATER[t] }));

const dump = (db: Database) =>
  Object.fromEntries(["review_run", ...CHILDREN].map((t) => [t, db.query(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]));
const columns = (db: Database, t: string) => (db.query(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);

test("migration from a version-11 database keeps every run, event, item, and post", () => {
  const path = join(dir, "v11.sqlite");
  const old = v11(path);
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, profile_name, profile_revision, explain)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, 'General', 'rev', 0),
             (7, 1, 'reply', 'explain', '', 'k2', 'a', 'b', 'running', 2, NULL, NULL, NULL),
             (9, 2, 'review', 'general', '', 'k3', 'a', 'b', 'failed', 3, NULL, NULL, 1);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at)
      VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1), (4, 't2', 2, 'Agent', 'x', 'ok', 1), (7, 't3', 1, 'Grep', 'y', 'running', 2);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread)
      VALUES (11, 4, 'finding', '{}', 'f', 'accepted', NULL), (12, 7, 'reply', '{}', 'r', 'new', 100), (13, 9, 'question', '{}', 'q', 'posted', NULL);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1), (22, 1, NULL, 'reply', 'reply:1:x', 'r', '{}', '[]', 'pending', 1, 1);`);
  const before = dump(old);
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "review_run")).toEqual([
      ...oldColumns,
      "since_head",
      "range_base",
      "question",
      "answer",
      "fix_json",
      "tasks_json",
      "effort",
      "effort_default",
      "instructions_json",
      "skills_json",
      "consult_json",
      ...V2_NAMES,
    ]);
    const after = dump(db);
    expect(after.review_run).toEqual(
      (before.review_run as Record<string, unknown>[]).map((r) => ({ ...r, ...R2_COLUMNS, ...R3_COLUMNS, ...V2_COLUMNS })),
    );
    for (const t of CHILDREN) expect(after[t]).toEqual(later(t, before[t]));
    for (const t of CHILDREN)
      expect((db.query(`PRAGMA foreign_key_list(${t})`).all() as { table: string }[]).map((k) => k.table)).toContain("review_run");

    const insert = (id: number, kind: string, key: string) =>
      db.run(
        `INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, question)
        VALUES (${id}, 2, '${kind}', 'general', '', '${key}', 'a', 'b', 'running', 5, 'Why?')`,
      );
    insert(30, "ask", "k4");
    expect(() => insert(31, "bogus", "k5")).toThrow(/CHECK/);
    // review_run_running: one running run per key.
    expect(() => insert(32, "ask", "k4")).toThrow(/UNIQUE/);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);
    // The children still cascade from the rebuilt table.
    db.run("DELETE FROM review_run WHERE id = 4");
    expect(db.query("SELECT COUNT(*) AS n FROM run_event WHERE run = 4").get()).toEqual({ n: 0 });
    expect(db.query("SELECT id FROM review_item ORDER BY id").all()).toEqual([{ id: 12 }, { id: 13 }]);
    expect(db.query("SELECT id FROM post ORDER BY id").all()).toEqual([{ id: 22 }]);
  } finally {
    db.close();
  }

  const rows = () => {
    const d = new Database(path, { readonly: true });
    try {
      return dump(d);
    } finally {
      d.close();
    }
  };
  const first = { ...schema(path), rows: rows() };
  const second = { ...schema(path), rows: rows() };
  expect(second).toEqual(first);
});

test("an orphan row in a table that no migration touches does not block the upgrade", () => {
  const path = join(dir, "orphan.sqlite");
  const old = v11(path);
  old.exec("INSERT INTO pr_task (pr, key, source, url, ord) VALUES (99, 'ABC-1', 'branch', NULL, 0)");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([
      { table: "pr_task", rowid: expect.anything(), parent: "pull_request", fkid: 0 },
    ]);
  } finally {
    db.close();
  }
});

test("a migration that leaves a broken foreign key rolls back and throws", () => {
  const path = join(dir, "broken.sqlite");
  const old = v11(path);
  old.exec("INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (99, 't1', 1, 'Read', 'a.ts', 'ok', 1)");
  old.close();

  expect(() => openDb(path)).toThrow(/foreign key/);
  const db = new Database(path, { readonly: true });
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(11);
    expect(columns(db, "review_run")).not.toContain("since_head");
    expect(db.query("SELECT run, id FROM run_event").all()).toEqual([{ run: 99, id: "t1" }]);
  } finally {
    db.close();
  }
});

// ---------- Release 3: the review_run rebuild (014_r3_runs.sql) and the new tables ----------

const V13 = [...V11, "012_r2_runs.sql", "013_task_context.sql"];

test("migration from a version-13 database keeps every run, event, item, and post", () => {
  const path = join(dir, "v13.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, V13);
  old.exec("PRAGMA user_version = 13");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, profile_name, explain,
        since_head, range_base, question, answer)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, 'General', 0, 'h0', 'rb', NULL, NULL),
             (7, 1, 'reply', 'general', '', 'k2', 'a', 'b', 'running', 2, NULL, NULL, NULL, NULL, NULL, NULL),
             (9, 2, 'ask', 'general', '', 'k3', 'a', 'b', 'completed', 3, 'General', 0, NULL, NULL, 'Why?', 'Because.');
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at)
      VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1), (7, 't2', 1, 'Grep', 'y', 'running', 2), (9, 't3', 1, 'Read', 'b.ts', 'ok', 3);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread)
      VALUES (11, 4, 'finding', '{}', 'f', 'accepted', NULL), (12, 7, 'reply', '{}', 'r', 'new', 100), (13, 4, 'question', '{}', 'q', 'posted', NULL);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1), (22, 1, 7, 'reply', 'run:1:7:12@0', 'r', '{}', '[]', 'pending', 1, 1);
    INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES (1, 'ABC-1', 'jira', '{}', 5);`);
  const before = dump(old);
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "review_run")).toEqual([
      ...oldColumns,
      "fix_json",
      "tasks_json",
      "effort",
      "effort_default",
      "instructions_json",
      "skills_json",
      "consult_json",
      ...V2_NAMES,
    ]);
    const after = dump(db);
    expect(after.review_run).toEqual((before.review_run as Record<string, unknown>[]).map((r) => ({ ...r, ...R3_COLUMNS, ...V2_COLUMNS })));
    for (const t of CHILDREN) expect(after[t]).toEqual(later(t, before[t]));

    const insert = (id: number, kind: string, key: string) =>
      db.run(
        `INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, fix_json, tasks_json)
        VALUES (${id}, 2, '${kind}', 'general', '', '${key}', 'a', 'b', 'running', 5, '[]', '[{"key":"ABC-1","fetchedAt":5}]')`,
      );
    insert(30, "fix", "k4");
    expect(() => insert(31, "bogus", "k5")).toThrow(/CHECK/);
    expect(() => insert(32, "fix", "k4")).toThrow(/UNIQUE/);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);

    // The new tables: an undone fix commit frees its key, and the rows cascade from their parents.
    db.run(
      `INSERT INTO fix_edit (id, run, ord, thread, path, old, new, start, rows_json) VALUES (1, 30, 0, 100, 'a.ts', 'x', 'y', 0, '[]')`,
    );
    const commit = (id: number, state: string) =>
      db.run(
        `INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
        VALUES (${id}, 2, 30, '30:clone:1', '[1]', 'clone', 'a', '${state}', 'm', 1, 1)`,
      );
    commit(1, "undone");
    commit(2, "committed");
    expect(() => commit(3, "staged")).toThrow(/UNIQUE/);
    expect(() =>
      db.run(`INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
        VALUES (4, 2, 30, 'k', '[]', 'push', 'a', 'committed', 'm', 1, 1)`),
    ).toThrow(/CHECK/);
    db.run("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('P', 'r', '/clone', 1)");
    db.run(`INSERT INTO task_attachment (pr, key, att_id, filename, mime, size, file, sha256, image, text, downloaded_at)
      VALUES (1, 'ABC-1', '10001', 'a.png', 'image/png', 3, 'f', 'h', 1, 0, 1)`);
    expect(() =>
      db.run(`INSERT INTO task_attachment (pr, key, att_id, filename, mime, size, file, sha256, image, text, downloaded_at)
        VALUES (1, 'ABC-9', '10002', 'b.txt', NULL, 3, 'f', 'h', 0, 1, 1)`),
    ).toThrow(/FOREIGN KEY/);
    db.run("DELETE FROM review_run WHERE id = 30");
    expect(db.query("SELECT (SELECT COUNT(*) FROM fix_edit) + (SELECT COUNT(*) FROM fix_commit) AS n").get()).toEqual({ n: 0 });
    db.run("DELETE FROM task_context WHERE pr = 1 AND key = 'ABC-1'");
    expect(db.query("SELECT COUNT(*) AS n FROM task_attachment").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }

  const rows = () => {
    const d = new Database(path, { readonly: true });
    try {
      return dump(d);
    } finally {
      d.close();
    }
  };
  const first = { ...schema(path), rows: rows() };
  const second = { ...schema(path), rows: rows() };
  expect(second).toEqual(first);
});

// ---------- fix-ux WP3: the fix_edit rebuild (023_fix_finding.sql) ----------

const V22 = [
  ...V13,
  "014_r3_runs.sql",
  "015_fix.sql",
  "016_task_attachment.sql",
  "017_branch_links.sql",
  "018_run_effort.sql",
  "019_run_effort_default.sql",
  "020_instructions.sql",
  "021_run_skills.sql",
  "022_author_link.sql",
];

test("migration from a version-22 database keeps every fix edit; an edit names exactly one thread or one finding", () => {
  const path = join(dir, "v22.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, V22);
  old.exec("PRAGMA user_version = 22");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (4, 1, 'review', 'general', '', 'k1', 'a', 'b', 'completed', 1), (7, 1, 'fix', 'general', '', 'k2', 'a', 'b', 'completed', 2);
    INSERT INTO review_item (id, run, kind, payload_json, body, status) VALUES (11, 4, 'finding', '{}', 'f', 'accepted');
    INSERT INTO fix_edit (id, run, ord, thread, path, old, new, start, rows_json)
      VALUES (3, 7, 0, 100, 'a.ts', 'x', 'y', 0, '[]'), (5, 7, 1, 200, 'b.ts', '', 'z', 0, '[{"kind":"add"}]');
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
      VALUES (1, 1, 7, '7:clone:3,5', '[3,5]', 'clone', 'a', 'committed', 'm', 1, 1);`);
  const before = old.query("SELECT * FROM fix_edit ORDER BY id").all() as Record<string, unknown>[];
  const commits = old.query("SELECT * FROM fix_commit").all();
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "fix_edit")).toEqual(["id", "run", "ord", "thread", "path", "old", "new", "start", "rows_json", "item"]);
    expect(db.query("SELECT * FROM fix_edit ORDER BY id").all()).toEqual(before.map((r) => ({ ...r, item: null })));
    expect(db.query("SELECT * FROM fix_commit").all()).toEqual(
      (commits as object[]).map((r) => ({ ...r, copy_hash: null, pr_head: null })),
    );
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'fix_edit' AND type = 'index'").all()).toEqual([
      { name: "fix_edit_run" },
    ]);

    const insert = (id: number, thread: number | null, item: number | null) =>
      db
        .query(
          "INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES ($id, 7, 2, $thread, $item, 'c.ts', 'x', 'y', 0, '[]')",
        )
        .run({ id, thread, item });
    insert(8, null, 11);
    expect(() => insert(9, null, null)).toThrow(/CHECK/);
    expect(() => insert(9, 100, 11)).toThrow(/CHECK/);
    expect(() => insert(9, null, 99)).toThrow(/FOREIGN KEY/);
    // The edits still cascade from their run.
    db.run("DELETE FROM review_run WHERE id = 7");
    expect(db.query("SELECT COUNT(*) AS n FROM fix_edit").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- Session consult: the review_run rebuild (024_consult.sql) ----------

const V23 = [...V22, "023_fix_finding.sql"];

test("migration from a version-23 database keeps every run and child row; kind consult is new", () => {
  const path = join(dir, "v23.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, V23);
  old.exec("PRAGMA user_version = 23");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, effort, skills_json)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, 'high', '[]'),
             (7, 1, 'fix', 'general', '', 'k2', 'a', 'b', 'completed', 2, NULL, NULL);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status) VALUES (11, 4, 'finding', '{}', 'f', 'accepted');
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1);
    INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES (3, 7, 0, NULL, 11, 'a.ts', 'x', 'y', 0, '[]');
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
      VALUES (1, 1, 7, '7:clone:3', '[3]', 'clone', 'a', 'committed', 'm', 1, 1);`);
  const before = dump(old);
  const fixes = old
    .query("SELECT (SELECT json_group_array(id) FROM fix_edit) AS e, (SELECT json_group_array(id) FROM fix_commit) AS c")
    .get();
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    // 025_session.sql adds consult_json. 030_review_v2.sql adds the review v2 columns.
    expect(columns(db, "review_run")).toEqual([...oldColumns, "consult_json", ...V2_NAMES]);
    const after = dump(db);
    expect(after.review_run).toEqual(
      (before.review_run as Record<string, unknown>[]).map((r) => ({ ...r, consult_json: null, ...V2_COLUMNS })),
    );
    for (const t of CHILDREN) expect(after[t]).toEqual(later(t, before[t]));
    expect(
      db.query("SELECT (SELECT json_group_array(id) FROM fix_edit) AS e, (SELECT json_group_array(id) FROM fix_commit) AS c").get(),
    ).toEqual(fixes);
    const insert = (id: number, kind: string) =>
      db.run(`INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES (${id}, 1, '${kind}', '', '', 'consult:${id}', 'a', 'b', 'completed', 5)`);
    insert(30, "consult");
    expect(() => insert(31, "bogus")).toThrow(/CHECK/);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);
    // The children still cascade from their run.
    db.run("DELETE FROM review_run WHERE id = 7");
    expect(db.query("SELECT (SELECT COUNT(*) FROM fix_edit) + (SELECT COUNT(*) FROM fix_commit) AS n").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- Ask your session: the review_run rebuild (025_session.sql) ----------

test("migration from a version-24 database keeps every run and child row; kind session and consult_json are new", () => {
  const path = join(dir, "v24.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V23, "024_consult.sql"]);
  old.exec("PRAGMA user_version = 24");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, raw_output)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, NULL),
             (5, 1, 'consult', '', '', 'consult:1:5', 'a', 'b', 'completed', 2, '[]');
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 4, 'finding', '{}', 'f', 'accepted', NULL),
      (12, 5, 'reply', '{}', 'r', 'new', 100);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1);`);
  const before = dump(old);
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "review_run")).toEqual([...oldColumns, "consult_json", ...V2_NAMES]);
    const after = dump(db);
    expect(after.review_run).toEqual(
      (before.review_run as Record<string, unknown>[]).map((r) => ({ ...r, consult_json: null, ...V2_COLUMNS })),
    );
    for (const t of CHILDREN) expect(after[t]).toEqual(later(t, before[t]));
    db.run(`INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, consult_json)
      VALUES (30, 1, 'session', '', '', 'session:30', 'a', 'b', 'running', 5, '{}')`);
    expect(() =>
      db.run(`INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES (31, 1, 'bogus', '', '', 'x', 'a', 'b', 'completed', 5)`),
    ).toThrow(/CHECK/);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);
    db.run("DELETE FROM review_run WHERE id = 4");
    expect(db.query("SELECT (SELECT COUNT(*) FROM run_event) + (SELECT COUNT(*) FROM post) AS n").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- Thread resolver (026_thread_resolver.sql) ----------

test("migration from a version-25 database keeps every comment; the resolver columns are new and NULL", () => {
  const path = join(dir, "v25.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V23, "024_consult.sql", "025_session.sql"]);
  old.exec("PRAGMA user_version = 25");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO comment (pr, comment_id, version, root_id, author_slug, text, thread_resolved, created_at, updated_at)
      VALUES (1, 10, 0, 10, 'alex', 'Root.', 1, 1, 1), (1, 11, 0, 10, 'jdoe', 'Reply.', 0, 2, 2);`);
  const before = old.query("SELECT * FROM comment ORDER BY comment_id").all() as Record<string, unknown>[];
  const oldColumns = columns(old, "comment");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    // 029_draft_stale.sql adds orphaned_at.
    expect(columns(db, "comment")).toEqual([...oldColumns, "thread_resolver_json", "thread_resolved_at", "orphaned_at"]);
    expect(db.query("SELECT * FROM comment ORDER BY comment_id").all()).toEqual(
      before.map((r) => ({ ...r, thread_resolver_json: null, thread_resolved_at: null, orphaned_at: null })),
    );
  } finally {
    db.close();
  }
});

// ---------- Resolve after posting (027_post_resolve.sql) ----------

test("migration from a version-26 database keeps every post; the resolve columns are new, NULL, and checked", () => {
  const path = join(dir, "v26.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V23, "024_consult.sql", "025_session.sql", "026_thread_resolver.sql"]);
  old.exec("PRAGMA user_version = 26");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO post (pr, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (1, 'reply', 'reply:1:k', 'Text.', '{"kind":"reply","parentId":5}', '[]', 'confirmed', 1, 1);`);
  const before = old.query("SELECT * FROM post ORDER BY id").all() as Record<string, unknown>[];
  const oldColumns = columns(old, "post");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(columns(db, "post")).toEqual([...oldColumns, "resolve_root", "resolve_state", "resolve_error"]);
    expect(db.query("SELECT * FROM post ORDER BY id").all()).toEqual(later("post", before));
    db.run("UPDATE post SET resolve_root = 5, resolve_state = 'pending'");
    expect(() => db.run("UPDATE post SET resolve_state = 'bogus'")).toThrow(/CHECK/);
  } finally {
    db.close();
  }
});

// ---------- Out-of-date draft alerts (029_draft_stale.sql) ----------

test("migration from a version-28 database keeps every event and comment; kind draft_stale and orphaned_at are new", () => {
  const path = join(dir, "v28.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V23,
    "024_consult.sql",
    "025_session.sql",
    "026_thread_resolver.sql",
    "027_post_resolve.sql",
    "028_run_event_agent.sql",
  ]);
  old.exec("PRAGMA user_version = 28");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO event (id, pr, kind, ref, created_at, digest, claimed_at)
      VALUES (3, 1, 'comment_new', '10', 1, 0, NULL), (5, 1, 'commits_pushed', 'abc', 2, 1, 7), (9, 2, 'reviewer_added', '4', 3, 0, NULL);
    INSERT INTO comment (pr, comment_id, version, root_id, author_slug, text, anchor_json, created_at, updated_at)
      VALUES (1, 10, 0, 10, 'alex', 'Root.', '{"path":"a.ts","orphaned":true}', 1, 1);`);
  const events = old.query("SELECT * FROM event ORDER BY id").all();
  const comments = old.query("SELECT * FROM comment").all() as Record<string, unknown>[];
  const eventColumns = columns(old, "event");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "event")).toEqual(eventColumns);
    expect(db.query("SELECT * FROM event ORDER BY id").all()).toEqual(events);
    expect(db.query("SELECT * FROM comment").all()).toEqual(comments.map((r) => ({ ...r, orphaned_at: null })));
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'event' AND type = 'index' AND sql IS NOT NULL").all()).toEqual([
      { name: "event_unclaimed" },
    ]);
    const insert = (kind: string, ref: string) =>
      db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES (1, $kind, $ref, 4)").run({ kind, ref });
    insert("draft_stale", "12:out-of-date:11");
    expect(() => insert("bogus", "x")).toThrow(/CHECK/);
    expect(() => insert("draft_stale", "12:out-of-date:11")).toThrow(/UNIQUE/);
    expect(() => db.run("INSERT INTO event (pr, kind, ref, created_at) VALUES (99, 'draft_stale', 'y', 4)")).toThrow(/FOREIGN KEY/);
    // A new row gets the next ID, and the rows still cascade from their PR.
    expect(db.query("SELECT MAX(id) AS id FROM event").get()).toEqual({ id: 10 });
    db.run("DELETE FROM pull_request WHERE id = 2");
    expect(db.query("SELECT id FROM event ORDER BY id").all()).toEqual([{ id: 3 }, { id: 5 }, { id: 10 }]);
  } finally {
    db.close();
  }
});

// ---------- Review v2: the review_run rebuild (030_review_v2.sql, docs/plans/review-v2/spec.md section 8) ----------

test("migration from a version-29 database keeps every run and child row; kinds explain and discuss and the review v2 columns are new", () => {
  const path = join(dir, "v29.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V23,
    "024_consult.sql",
    "025_session.sql",
    "026_thread_resolver.sql",
    "027_post_resolve.sql",
    "028_run_event_agent.sql",
    "029_draft_stale.sql",
  ]);
  old.exec("PRAGMA user_version = 29");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json, consult_json)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, '{"summary":"s"}', NULL),
             (5, 1, 'consult', '', '', 'consult:1:5', 'a', 'b', 'completed', 2, NULL, NULL),
             (6, 1, 'session', '', '', 'session:6', 'a', 'b', 'completed', 3, NULL, '{"session":"x"}'),
             (7, 1, 'fix', 'general', '', 'k2', 'a', 'b', 'completed', 4, NULL, NULL);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at, agent) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1, 'rl-reviewer');
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 4, 'finding', '{}', 'f', 'accepted', NULL),
      (12, 5, 'reply', '{}', 'r', 'new', 100);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1);
    INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES (3, 7, 0, NULL, 11, 'a.ts', 'x', 'y', 0, '[]');
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
      VALUES (1, 1, 7, '7:clone:3', '[3]', 'clone', 'a', 'committed', 'm', 1, 1);`);
  const before = dump(old);
  const fixes = old
    .query("SELECT (SELECT json_group_array(id) FROM fix_edit) AS e, (SELECT json_group_array(id) FROM fix_commit) AS c")
    .get();
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "review_run")).toEqual([...oldColumns, ...V2_NAMES]);
    const after = dump(db);
    expect(after.review_run).toEqual((before.review_run as Record<string, unknown>[]).map((r) => ({ ...r, ...V2_COLUMNS })));
    for (const t of CHILDREN) expect(after[t]).toEqual(before[t]);
    expect(
      db.query("SELECT (SELECT json_group_array(id) FROM fix_edit) AS e, (SELECT json_group_array(id) FROM fix_commit) AS c").get(),
    ).toEqual(fixes);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);

    const insert = (id: number, kind: string, item: number | null) =>
      db
        .query(`INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, item, prompt_version)
          VALUES ($id, 1, $kind, 'general', '', $key, 'a', 'b', 'completed', 5, $item, '2.0')`)
        .run({ id, kind, key: `k${id}`, item });
    insert(30, "explain", null);
    insert(31, "discuss", 11);
    insert(32, "discuss", 11);
    expect(() => insert(33, "bogus", null)).toThrow(/CHECK/);
    expect(() => insert(34, "discuss", 99)).toThrow(/FOREIGN KEY/);
    expect(db.query("SELECT id FROM review_run WHERE item = 11 ORDER BY id").all()).toEqual([{ id: 31 }, { id: 32 }]);
    // A deleted finding leaves its talk: the discuss runs keep their rows with item NULL.
    db.run("DELETE FROM review_item WHERE id = 11");
    expect(db.query("SELECT id, item FROM review_run WHERE kind = 'discuss' ORDER BY id").all()).toEqual([
      { id: 31, item: null },
      { id: 32, item: null },
    ]);
    // The children still cascade from their run.
    db.run("DELETE FROM review_run WHERE id = 7");
    expect(db.query("SELECT (SELECT COUNT(*) FROM fix_edit) + (SELECT COUNT(*) FROM fix_commit) AS n").get()).toEqual({ n: 0 });
    db.run("DELETE FROM review_run WHERE id = 4");
    expect(db.query("SELECT (SELECT COUNT(*) FROM run_event) + (SELECT COUNT(*) FROM post) AS n").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }

  // A second open changes nothing.
  const rows = () => {
    const d = new Database(path, { readonly: true });
    try {
      return dump(d);
    } finally {
      d.close();
    }
  };
  const first = { ...schema(path), rows: rows() };
  const second = { ...schema(path), rows: rows() };
  expect(second).toEqual(first);
});

// Bun 1.4.3 and earlier dropped a runtime error in any statement but the last of db.exec(). The DROP TABLE then lost the runs.
test("a migration statement that fails before the last one rolls back the whole migration and keeps every run", () => {
  const path = join(dir, "v29-bad-row.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V23,
    "024_consult.sql",
    "025_session.sql",
    "026_thread_resolver.sql",
    "027_post_resolve.sql",
    "028_run_event_agent.sql",
    "029_draft_stale.sql",
  ]);
  old.exec("PRAGMA user_version = 29");
  old.exec("PRAGMA ignore_check_constraints = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'bogus', 1)`);
  old.close();

  expect(() => openDb(path)).toThrow(/CHECK/);
  const db = new Database(path, { readonly: true });
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(29);
    expect(db.query("SELECT id, status FROM review_run").all()).toEqual([{ id: 4, status: "bogus" }]);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'review_run_new'").all()).toEqual([]);
  } finally {
    db.close();
  }
});

// ---------- PR notes (031_pr_notes.sql, docs/plans/review-v2/spec.md sections 2.9 and 8) ----------

// The review_run rows of a dump after 032_ask_parent.sql and 033_task.sql.
const withParent = (d: object) =>
  ((d as Record<string, unknown>).review_run as Record<string, unknown>[]).map((r) => ({
    ...r,
    parent_run: null,
    task: null,
    related_json: null,
    describe_json: null,
    log_cleared_at: null,
    judge_json: null,
    fix_input_json: null,
    fix_base: null,
    setup_json: null,
  }));

const V30 = [
  ...V23,
  "024_consult.sql",
  "025_session.sql",
  "026_thread_resolver.sql",
  "027_post_resolve.sql",
  "028_run_event_agent.sql",
  "029_draft_stale.sql",
  "030_review_v2.sql",
];

test("migration from a version-30 database keeps every row and adds pr_note with its checks", () => {
  const path = join(dir, "v30.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, V30);
  old.exec("PRAGMA user_version = 30");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, consult_json)
      VALUES (4, 1, 'reply', 'general', '', 'k1', 'a', 'b', 'completed', 1, NULL),
             (5, 1, 'consult', '', '', 'consult:1:5', 'a', 'b', 'completed', 2, NULL),
             (6, 1, 'fix', 'general', '', 'k2', 'a', 'b', 'completed', 3, NULL);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 4, 'reply', '{}', 'r', 'new', 100);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'reply', 'reply:11@0', 'r', '{}', '[]', 'confirmed', 1, 1);
    INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES (3, 6, 0, 100, NULL, 'a.ts', 'x', 'y', 0, '[]');
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
      VALUES (1, 1, 6, '6:clone:3', '[3]', 'clone', 'a', 'committed', 'm', 1, 1);`);
  const before = { ...dump(old), fix: old.query("SELECT * FROM fix_edit, fix_commit").all() };
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect({ ...dump(db), fix: db.query("SELECT * FROM fix_edit, fix_commit").all() } as Record<string, unknown>).toEqual({
      ...before,
      review_run: withParent(before),
      fix: before.fix.map((r) => ({ ...(r as object), copy_hash: null, pr_head: null })),
    });
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'pr_note' AND type = 'index'").all()).toEqual([
      { name: "pr_note_pr" },
    ]);
    const add = (o: Record<string, unknown>) =>
      db
        .query(`INSERT INTO pr_note (pr, text, source, state, thread, run, item, ref_project, ref_repo, ref_pr, ref_state, created_at, updated_at)
          VALUES ($pr, $text, $source, $state, $thread, $run, $item, $rp, $rr, $rn, $rs, 1, 1) RETURNING id`)
        .get({
          pr: 1,
          text: "Callers retry.",
          source: "user",
          state: "kept",
          thread: null,
          run: null,
          item: null,
          rp: null,
          rr: null,
          rn: null,
          rs: null,
          ...o,
        }) as { id: number };
    const kept = add({}).id;
    const proposed = add({ source: "claude", state: "proposed", thread: 100, run: 4, item: 11 }).id;
    add({ rp: "P", rr: "r", rn: 2, rs: "MERGED" });
    expect(() => add({ text: "" })).toThrow(/CHECK/);
    // 049_note_text.sql drops the length limit.
    add({ text: "x".repeat(2000) });
    expect(() => add({ source: "bot" })).toThrow(/CHECK/);
    expect(() => add({ state: "proposed" })).toThrow(/CHECK/);
    expect(() => add({ source: "claude", state: "gone" })).toThrow(/CHECK/);
    expect(() => add({ rn: 2 })).toThrow(/CHECK/);
    expect(() => add({ rp: "P", rr: "r", rn: 2, rs: "CLOSED" })).toThrow(/CHECK/);
    expect(() => add({ pr: 99 })).toThrow(/FOREIGN KEY/);
    expect(() => add({ source: "claude", state: "proposed", run: 99 })).toThrow(/FOREIGN KEY/);
    // A removed draft or run leaves the suggestion with NULL links.
    db.run("DELETE FROM review_item WHERE id = 11");
    db.run("DELETE FROM review_run WHERE id = 4");
    expect(db.query("SELECT id, run, item FROM pr_note WHERE id = $id").get({ id: proposed })).toEqual({
      id: proposed,
      run: null,
      item: null,
    });
    // A removed PR removes its notes.
    db.run("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM pr_note WHERE id IN ($a, $b)").get({ a: kept, b: proposed })).toEqual({ n: 0 });
  } finally {
    db.close();
  }

  // A second open changes nothing.
  const first = schema(path);
  expect(schema(path)).toEqual(first);
});

// ---------- Ask follow-ups (032_ask_parent.sql, docs/plans/review-v2/spec.md sections 2.15 and 8) ----------

test("migration from a version-31 database keeps every row and adds parent_run with one follow-up per ask run", () => {
  const path = join(dir, "v31.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V30, "031_pr_notes.sql"]);
  old.exec("PRAGMA user_version = 31");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, question, answer)
      VALUES (4, 1, 'ask', 'general', '', 'k1', 'a', 'b', 'completed', 1, 'Q1', 'A1'),
             (5, 1, 'reply', 'general', '', 'k2', 'a', 'b', 'completed', 2, NULL, NULL),
             (6, 1, 'fix', 'general', '', 'k3', 'a', 'b', 'completed', 3, NULL, NULL);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 5, 'reply', '{}', 'r', 'new', 100);
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 5, 'reply', 'reply:11@0', 'r', '{}', '[]', 'confirmed', 1, 1);
    INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES (3, 6, 0, 100, NULL, 'a.ts', 'x', 'y', 0, '[]');
    INSERT INTO pr_note (id, pr, text, source, state, run, created_at, updated_at) VALUES (1, 1, 'Callers retry.', 'claude', 'proposed', 5, 1, 1);`);
  const before = { ...dump(old), notes: old.query("SELECT * FROM pr_note").all(), fix: old.query("SELECT * FROM fix_edit").all() };
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    const after = { ...dump(db), notes: db.query("SELECT * FROM pr_note").all(), fix: db.query("SELECT * FROM fix_edit").all() };
    expect(after as Record<string, unknown>).toEqual({ ...before, review_run: withParent(before) });
    expect(columns(db, "review_run").slice(-9)).toEqual([
      "parent_run",
      "task",
      "related_json",
      "describe_json",
      "log_cleared_at",
      "judge_json",
      "fix_input_json",
      "fix_base",
      "setup_json",
    ]);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'review_run_parent'").all()).toEqual([{ name: "review_run_parent" }]);

    const ask = (id: number, parent: number | null) =>
      db
        .query(`INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, question, parent_run)
          VALUES ($id, 1, 'ask', 'general', '', $key, 'a', 'b', 'completed', 5, 'Q', $parent)`)
        .run({ id, key: `k${id}`, parent });
    ask(7, 4);
    ask(8, 7);
    ask(9, null);
    ask(10, null);
    // AC-F5: a conversation is one straight chain. A second follow-up of run 4 fails in the database.
    expect(() => ask(12, 4)).toThrow(/UNIQUE/);
    expect(() => ask(13, 99)).toThrow(/FOREIGN KEY/);
    // A removed parent leaves its follow-up as the first turn of the conversation.
    db.run("DELETE FROM review_run WHERE id = 7");
    expect(db.query("SELECT id, parent_run FROM review_run WHERE id = 8").get()).toEqual({ id: 8, parent_run: null });
  } finally {
    db.close();
  }

  // A second open changes nothing.
  const first = schema(path);
  expect(schema(path)).toEqual(first);
});

// ---------- Build a Jira task (033_task.sql, docs/plans/review-v2/spec.md sections 6.3 and 8) ----------

test("migration from a version-32 database keeps every row and child row; task runs and the task tables are new", () => {
  const path = join(dir, "v32.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V30, "031_pr_notes.sql", "032_ask_parent.sql"]);
  old.exec("PRAGMA user_version = 32");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, question, parent_run, item)
      VALUES (4, 1, 'review', 'general', 'n', 'k1', 'a', 'b', 'completed', 1, NULL, NULL, NULL),
             (5, 1, 'ask', 'general', '', 'k2', 'a', 'b', 'completed', 2, 'Q1', NULL, NULL),
             (6, 1, 'ask', 'general', '', 'k3', 'a', 'b', 'running', 3, 'Q2', 5, NULL),
             (7, 1, 'fix', 'general', '', 'k4', 'a', 'b', 'completed', 4, NULL, NULL, NULL);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (4, 't1', 1, 'Read', 'a.ts', 'ok', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 4, 'finding', '{}', 'f', 'accepted', NULL),
      (12, 7, 'reply', '{}', 'r', 'new', 100);
    UPDATE review_run SET item = 11 WHERE id = 4;
    INSERT INTO post (id, pr, run, kind, idem_key, body, destination_json, items_json, state, created_at, updated_at)
      VALUES (21, 1, 4, 'inline', 'run:1:4:11@0', 'f', '{}', '[]', 'confirmed', 1, 1);
    INSERT INTO fix_edit (id, run, ord, thread, item, path, old, new, start, rows_json) VALUES (3, 7, 0, NULL, 11, 'a.ts', 'x', 'y', 0, '[]');
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, before_head, state, message, created_at, updated_at)
      VALUES (1, 1, 7, '7:clone:3', '[3]', 'clone', 'a', 'committed', 'm', 1, 1);
    INSERT INTO pr_note (id, pr, text, source, state, run, created_at, updated_at) VALUES (1, 1, 'Callers retry.', 'claude', 'proposed', 7, 1, 1);`);
  const extra = (d: Database) => ({
    fix: d.query("SELECT * FROM fix_edit, fix_commit").all(),
    notes: d.query("SELECT * FROM pr_note").all(),
  });
  const before: Record<string, unknown> = { ...dump(old), ...extra(old) };
  const oldColumns = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "review_run")).toEqual([
      ...oldColumns,
      "task",
      "related_json",
      "describe_json",
      "log_cleared_at",
      "judge_json",
      "fix_input_json",
      "fix_base",
      "setup_json",
    ]);
    expect({ ...dump(db), ...extra(db) } as Record<string, unknown>).toEqual({
      ...before,
      fix: (before.fix as object[]).map((r) => ({ ...r, copy_hash: null, pr_head: null })),
      review_run: (before.review_run as Record<string, unknown>[]).map((r) => ({
        ...r,
        task: null,
        related_json: null,
        describe_json: null,
        log_cleared_at: null,
        judge_json: null,
        fix_input_json: null,
        fix_base: null,
        setup_json: null,
      })),
    });
    expect(
      (db.query("PRAGMA table_info(review_run)").all() as { name: string; notnull: number }[]).find((c) => c.name === "pr")?.notnull,
    ).toBe(0);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual([
      { name: "review_run_item" },
      { name: "review_run_parent" },
      { name: "review_run_pr" },
      { name: "review_run_running" },
      { name: "review_run_task" },
    ]);

    const task = (o: Record<string, unknown> = {}) =>
      (
        db
          .query(`INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, spec_dir, created_at, updated_at)
            VALUES ($project, 'r', $key, 'T', $state, $size, $by, 'main', 'specs/ABC-1/', 1, 1) RETURNING id`)
          .get({ project: "P", key: "ABC-1", state: "interview", size: null, by: null, ...o }) as { id: number }
      ).id;
    const t = task();
    expect(db.query("SELECT settings_json, version, blocked_json FROM task WHERE id = $t").get({ t })).toEqual({
      settings_json: "{}",
      version: 0,
      blocked_json: null,
    });
    // task_open: one open task per repository and key. A done or failed task frees the key.
    expect(() => task()).toThrow(/UNIQUE/);
    task({ project: "Q" });
    db.run(`UPDATE task SET state = 'done' WHERE project = 'Q'`);
    task({ project: "Q" });
    expect(() => task({ key: "ABC-2", state: "bogus" })).toThrow(/CHECK/);
    expect(() => task({ key: "ABC-3", size: "huge" })).toThrow(/CHECK/);
    expect(() => task({ key: "ABC-4", by: "bot" })).toThrow(/CHECK/);

    const run = (id: number, pr: number | null, taskId: number | null, kind: string) =>
      db
        .query(`INSERT INTO review_run (id, pr, task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
          VALUES ($id, $pr, $task, $kind, 'general', '', $key, 'a', 'b', 'completed', 5)`)
        .run({ id, pr, task: taskId, kind, key: `k${id}` });
    for (const [id, kind] of [
      [30, "interview"],
      [31, "spec"],
      [32, "implement"],
      [33, "review"],
    ] as const)
      run(id, null, t, kind);
    expect(() => run(34, null, null, "review")).toThrow(/CHECK/);
    expect(() => run(35, null, t, "bogus")).toThrow(/CHECK/);
    expect(() => run(36, null, 999, "spec")).toThrow(/FOREIGN KEY/);
    run(37, 1, null, "review");

    const part = db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
        VALUES ($t, 1, 'single', 'One', 'feature/ABC-1-one', 'main', 'planned', 1, 1) RETURNING id`)
      .get({ t }) as { id: number };
    expect(() =>
      db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
        VALUES ($t, 1, 'part', 'Two', 'b', 'main', 'planned', 1, 1)`)
        .run({ t }),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
        VALUES ($t, 2, 'part', 'Two', 'b', 'main', 'gone', 1, 1)`)
        .run({ t }),
    ).toThrow(/CHECK/);
    const step = (kind: string, state: string, runId: number | null) =>
      db
        .query(`INSERT INTO task_step (task, part, ord, kind, run, state, started_at) VALUES ($t, $part, 1, $kind, $run, $state, 1)`)
        .run({ t, part: part.id, kind, run: runId, state });
    step("implement", "running", 32);
    step("check", "ok", null);
    expect(() => step("bogus", "ok", null)).toThrow(/CHECK/);
    expect(() => step("check", "done", null)).toThrow(/CHECK/);
    expect(db.query("SELECT detail_json, attempt FROM task_step WHERE run = 32").get()).toEqual({ detail_json: "{}", attempt: 1 });
    const question = (source: string, kind: string) =>
      db
        .query(
          `INSERT INTO task_question (task, source, round, ord, text, why, kind, asked_at) VALUES ($t, $source, 1, 1, 'Q?', 'W', $kind, 1)`,
        )
        .run({ t, source, kind });
    question("interview", "choice");
    expect(() => question("chat", "choice")).toThrow(/CHECK/);
    expect(() => question("loop", "radio")).toThrow(/CHECK/);
    const event = (kind: string, ref: string) =>
      db.query("INSERT INTO task_event (task, kind, ref, created_at) VALUES ($t, $kind, $ref, 1)").run({ t, kind, ref });
    event("needs_you", "7");
    expect(() => event("needs_you", "7")).toThrow(/UNIQUE/);
    expect(() => event("draft_stale", "8")).toThrow(/CHECK/);
    db.run("INSERT INTO repo_task_settings (project, repo, updated_at) VALUES ('P', 'r', 1)");
    expect(db.query("SELECT * FROM repo_task_settings").get()).toEqual({
      project: "P",
      repo: "r",
      spec_dir: "specs/{key}/",
      branch_prefix: "feature/",
      line_budget: 400,
      max_open: 2,
      approvals: 1,
      commands_json: "[]",
      test_globs_json: null,
      exclude_globs_json: null,
      isolate_home: 1,
      warned_at: null,
      // 034_task_base.sql runs after 033_task.sql in openDb.
      last_base: null,
      updated_at: 1,
      // 044_task_shell.sql.
      shell_mode: "allowlist",
      allow_json: "[]",
      shell_warned_at: null,
      bash_timeout_sec: 600,
      // 045_task_setup.sql.
      task_cache: 0,
      // 046_task_run_checks.sql.
      run_checks: 0,
    });
    expect(() => db.run("INSERT INTO repo_task_settings (project, repo, updated_at) VALUES ('P', 'r', 2)")).toThrow(/UNIQUE/);

    // A removed run leaves its step with run NULL. A removed task removes its runs, parts, steps, questions, and events.
    db.run("DELETE FROM review_run WHERE id = 32");
    expect(db.query("SELECT run FROM task_step WHERE kind = 'implement'").get()).toEqual({ run: null });
    db.query("DELETE FROM task WHERE id = $t").run({ t });
    expect(
      db
        .query(`SELECT (SELECT COUNT(*) FROM review_run WHERE task IS NOT NULL) + (SELECT COUNT(*) FROM task_part)
          + (SELECT COUNT(*) FROM task_step) + (SELECT COUNT(*) FROM task_question) + (SELECT COUNT(*) FROM task_event) AS n`)
        .get(),
    ).toEqual({ n: 0 });
    // The PR runs and their children stay.
    expect(db.query("SELECT id FROM review_run ORDER BY id").all()).toEqual([{ id: 4 }, { id: 5 }, { id: 6 }, { id: 7 }, { id: 37 }]);
    db.run("DELETE FROM review_run WHERE id = 4");
    expect(db.query("SELECT (SELECT COUNT(*) FROM run_event) + (SELECT COUNT(*) FROM post) AS n").get()).toEqual({ n: 0 });
    db.run("DELETE FROM review_run WHERE id = 5");
    expect(db.query("SELECT parent_run FROM review_run WHERE id = 6").get()).toEqual({ parent_run: null });
  } finally {
    db.close();
  }

  // A second open changes nothing.
  const rows = () => {
    const d = new Database(path, { readonly: true });
    try {
      return dump(d);
    } finally {
      d.close();
    }
  };
  const first = { ...schema(path), rows: rows() };
  const second = { ...schema(path), rows: rows() };
  expect(second).toEqual(first);
});

test("migration from a version-33 database keeps every task setting; last_base is new and NULL; branch_prefix stays", () => {
  const path = join(dir, "v33.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V30, "031_pr_notes.sql", "032_ask_parent.sql", "033_task.sql"]);
  old.exec("PRAGMA user_version = 33");
  old.exec(
    `INSERT INTO repo_task_settings (project, repo, branch_prefix, commands_json, updated_at) VALUES ('P', 'r', 'users/me/', '[]', 1)`,
  );
  const before = old.query("SELECT * FROM repo_task_settings").all();
  const oldColumns = columns(old, "repo_task_settings");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    // 044_task_shell.sql, 045_task_setup.sql, and 046_task_run_checks.sql.
    const shell = { shell_mode: "allowlist", allow_json: "[]", shell_warned_at: null, bash_timeout_sec: 600, task_cache: 0, run_checks: 0 };
    expect(columns(db, "repo_task_settings")).toEqual([...oldColumns, "last_base", ...Object.keys(shell)]);
    expect(db.query("SELECT * FROM repo_task_settings").all()).toEqual(
      (before as Record<string, unknown>[]).map((r) => ({ ...r, last_base: null, ...shell })),
    );
  } finally {
    db.close();
  }
});

test("migration from a version-34 database adds task_repo with a main row per task, and task_pr", () => {
  const path = join(dir, "v34.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [...V30, "031_pr_notes.sql", "032_ask_parent.sql", "033_task.sql", "034_task_base.sql"]);
  old.exec("PRAGMA user_version = 34");
  old.exec(`INSERT INTO task (project, repo, key, title, state, target_branch, base_commit, spec_dir, created_at, updated_at)
    VALUES ('P', 'r', 'ABC-1', 'One', 'implementing', 'develop', 'abc', 'specs/ABC-1/', 7, 7)`);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT task, role, project, repo, depth, access, base_branch, base_commit, created_at FROM task_repo").all()).toEqual([
      {
        task: 1,
        role: "main",
        project: "P",
        repo: "r",
        depth: 0,
        access: "edit",
        base_branch: "develop",
        base_commit: "abc",
        created_at: 7,
      },
    ]);
    // task_repo_one: a repository once per task; a submodule without a Bitbucket repository has project NULL.
    const sub = (project: string | null, repo: string | null) =>
      db
        .query(`INSERT INTO task_repo (task, role, project, repo, parent, path, depth, access, created_at)
          VALUES (1, 'submodule', $project, $repo, 1, 'x', 1, 'none', 1)`)
        .run({ project, repo });
    expect(() => sub("P", "r")).toThrow(/UNIQUE/);
    sub(null, null);
    sub(null, null);
    expect(() => db.run("INSERT INTO task_repo (task, role, depth, access, created_at) VALUES (1, 'other', 0, 'edit', 1)")).toThrow(
      /CHECK/,
    );
    expect(() => db.run("INSERT INTO task_repo (task, role, depth, access, created_at) VALUES (1, 'added', 0, 'write', 1)")).toThrow(
      /CHECK/,
    );
    db.run(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (1, 1, 'single', 'One', 'b', 'develop', 'implementing', 1, 1)`);
    const pr = (state: string) =>
      db
        .query(`INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, state) VALUES (1, 2, 'b', 'main', 'c', $state)`)
        .run({ state });
    expect(() => pr("open")).toThrow(/CHECK/);
    pr("changed");
    expect(() => pr("changed")).toThrow(/UNIQUE/);
    // A removed task removes its repositories and their PR rows.
    db.run("DELETE FROM task WHERE id = 1");
    expect(db.query("SELECT (SELECT COUNT(*) FROM task_repo) + (SELECT COUNT(*) FROM task_pr) AS n").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

test("migration from a version-36 database keeps every task step with its ID; instruct, update, resolve, and pr_merge_result are new", () => {
  const path = join(dir, "v36.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
  ]);
  old.exec("PRAGMA user_version = 36");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'ABC-1', 'One', 'implementing', 'main', 'specs/ABC-1/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'One', 'b', 'main', 'implementing', 1, 1);
    INSERT INTO task_step (id, task, part, ord, kind, state, attempt, item, detail_json, started_at, ended_at)
      VALUES (7, 1, 1, 1, 'rebase', 'ok', 2, 'P1', '{"notes":["x"]}', 3, 4), (9, 1, NULL, 2, 'commit', 'running', 1, NULL, '{}', 5, NULL);`);
  const before = old.query("SELECT * FROM task_step ORDER BY id").all();
  const columnsBefore = columns(old, "task_step");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    // Migration 053 adds task_step.cut_json.
    expect(columns(db, "task_step")).toEqual([...columnsBefore, "cut_json"]);
    expect(db.query("SELECT * FROM task_step ORDER BY id").all()).toEqual(before.map((r) => ({ ...(r as object), cut_json: null })));
    for (const kind of ["instruct", "update", "resolve"])
      db.query("INSERT INTO task_step (task, part, ord, kind, state, started_at) VALUES (1, 1, 3, $kind, 'running', 1)").run({ kind });
    expect(() => db.run("INSERT INTO task_step (task, ord, kind, state, started_at) VALUES (1, 4, 'other', 'ok', 1)")).toThrow(/CHECK/);
    // pull_request keeps its columns. The merge result has its own table; a removed PR removes its row.
    db.run(`INSERT INTO pr_merge_result (pr, merge_result) VALUES (1, '{"outcome":"CLEAN","current":true}')`);
    expect(() => db.run("INSERT INTO pr_merge_result (pr, merge_result) VALUES (2, NULL)")).toThrow(/FOREIGN KEY/);
    db.run("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM pr_merge_result").get()).toEqual({ n: 0 });
    // The rebuilt table keeps its foreign keys: a removed task removes its steps.
    db.run("DELETE FROM task WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM task_step").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

test("migration from a version-38 database keeps the code PR rows; their file counts start NULL", () => {
  const path = join(dir, "v38.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
  ]);
  old.exec("PRAGMA user_version = 38");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'ABC-1', 'One', 'implementing', 'main', 'specs/ABC-1/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, lines, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'One', 'b', 'main', 'self_reviewed', 42, 1, 1);
    INSERT INTO task_repo (id, task, role, project, repo, depth, access, created_at) VALUES (2, 1, 'submodule', 'P', 'lib', 1, 'edit', 1);
    INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, lines, state)
      VALUES (1, 2, 'b', 'main', 'a', 'c', 7, 'changed');`);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT lines, files FROM task_part").get()).toEqual({ lines: 42, files: null });
    expect(db.query("SELECT lines, files FROM task_pr").get()).toEqual({ lines: 7, files: null });
  } finally {
    db.close();
  }
});

// docs/plans/ci-builds.md, Layer A: 041_build_status.sql rebuilds event as 029_draft_stale.sql did.
test("migration from a version-40 database keeps every event with its ID; the build kinds and pr_build are new", () => {
  const path = join(dir, "v40.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
  ]);
  old.exec("PRAGMA user_version = 40");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO event (id, pr, kind, ref, created_at, digest, claimed_at)
      VALUES (3, 1, 'comment_new', '10', 1, 0, NULL), (5, 1, 'draft_stale', '12:out-of-date:11', 2, 1, 7), (9, 2, 'reviewer_added', '4', 3, 0, NULL);`);
  const events = old.query("SELECT * FROM event ORDER BY id").all();
  const eventColumns = columns(old, "event");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "event")).toEqual(eventColumns);
    expect(db.query("SELECT * FROM event ORDER BY id").all()).toEqual(events);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'event' AND type = 'index' AND sql IS NOT NULL").all()).toEqual([
      { name: "event_unclaimed" },
    ]);
    const insert = (kind: string, ref: string) =>
      db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES (1, $kind, $ref, 4)").run({ kind, ref });
    insert("build_failed", "a".repeat(40));
    insert("build_passed", "a".repeat(40));
    expect(() => insert("build_failed", "a".repeat(40))).toThrow(/UNIQUE/);
    expect(() => insert("bogus", "x")).toThrow(/CHECK/);
    expect(db.query("SELECT MAX(id) AS id FROM event").get()).toEqual({ id: 11 });
    expect(columns(db, "pr_build")).toEqual(["pr", "head", "stats_json", "builds_json", "read_at"]);
    db.run("INSERT INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES (2, 'b', '{}', NULL, 1)");
    expect(() => db.run("INSERT INTO pr_build (pr, head, stats_json, read_at) VALUES (99, 'b', '{}', 1)")).toThrow(/FOREIGN KEY/);
    expect(() => db.run("INSERT INTO pr_build (pr, head, read_at) VALUES (1, 'b', 1)")).toThrow(/NOT NULL/);
    // A removed PR removes its build row and its events.
    db.run("DELETE FROM pull_request WHERE id = 2");
    expect(db.query("SELECT COUNT(*) AS n FROM pr_build").get()).toEqual({ n: 0 });
    expect(db.query("SELECT id FROM event ORDER BY id").all()).toEqual([{ id: 3 }, { id: 5 }, { id: 10 }, { id: 11 }]);
  } finally {
    db.close();
  }
});

// docs/plans/review-v2/spec.md section 6.20.8: 042_task_subtasks.sql adds task.subtasks, task_subtask, the part columns of several
// parts, and task_file.issue. Existing rows keep their values and get the defaults.
test("migration from a version-41 database keeps the task rows; the sub-task columns and task_subtask are new", () => {
  const path = join(dir, "v41.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
  ]);
  old.exec("PRAGMA user_version = 41");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'ABC-1', 'One', 'implementing', 'main', 'specs/ABC-1/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, lines, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'One', 'b', 'main', 'self_reviewed', 42, 1, 1);
    INSERT INTO task_file (task, att_id, filename, size, file, sha256, image, text, pdf, include, downloaded_at)
      VALUES (1, '7', 'a.png', 3, 'f', 's', 1, 0, 0, 1, 1);`);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT subtasks FROM task").get()).toEqual({ subtasks: 0 });
    expect(
      db.query("SELECT lines, keys_json, start_mode, after_part, base_commit, spec_dir, adopted, override FROM task_part").get(),
    ).toEqual({
      lines: 42,
      keys_json: null,
      start_mode: null,
      after_part: null,
      base_commit: null,
      spec_dir: null,
      adopted: 0,
      override: 0,
    });
    expect(db.query("SELECT att_id, issue FROM task_file").get()).toEqual({ att_id: "7", issue: null });
    expect(columns(db, "task_subtask")).toEqual([
      "task",
      "key",
      "ord",
      "summary",
      "status",
      "category",
      "issue_json",
      "links_json",
      "found_json",
      "read_at",
      "status_at",
      "added_at",
      "removed_at",
    ]);
    db.run("INSERT INTO task_subtask (task, key, ord, summary, category, read_at) VALUES (1, 'ABC-2', 1, 'Two', 'new', 1)");
    expect(db.query("SELECT links_json, found_json FROM task_subtask").get()).toEqual({ links_json: "[]", found_json: "[]" });
    expect(() => db.run("INSERT INTO task_subtask (task, key, ord, summary, read_at) VALUES (1, 'ABC-2', 2, 'Again', 1)")).toThrow(
      /UNIQUE/,
    );
    expect(() =>
      db.run("INSERT INTO task_subtask (task, key, ord, summary, category, read_at) VALUES (1, 'ABC-3', 2, 'x', 'odd', 1)"),
    ).toThrow(/CHECK/);
    expect(() => db.run("UPDATE task_part SET start_mode = 'later' WHERE id = 1")).toThrow(/CHECK/);
    // A part that starts after another part loses the link when that part goes. A removed task removes its sub-tasks.
    db.run(`INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, start_mode, after_part, created_at, updated_at)
      VALUES (2, 1, 2, 'single', 'Two', 'c', 'b', 'planned', 'stack', 1, 1, 1)`);
    db.run("DELETE FROM task_part WHERE id = 1");
    expect(db.query("SELECT after_part FROM task_part WHERE id = 2").get()).toEqual({ after_part: null });
    db.run("DELETE FROM task WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM task_subtask").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// 043_run_events.sql rebuilds event as 041_build_status.sql did, with the run kinds.
test("migration from a version-42 database keeps every event with its ID; the run kinds are new", () => {
  const path = join(dir, "v42.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
  ]);
  old.exec("PRAGMA user_version = 42");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1);
    INSERT INTO event (id, pr, kind, ref, created_at, digest, claimed_at)
      VALUES (3, 1, 'comment_new', '10', 1, 0, NULL), (6, 1, 'build_failed', 'abc', 2, 0, 7);`);
  const events = old.query("SELECT * FROM event ORDER BY id").all();
  const eventColumns = columns(old, "event");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(columns(db, "event")).toEqual(eventColumns);
    expect(db.query("SELECT * FROM event ORDER BY id").all()).toEqual(events);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'event' AND type = 'index' AND sql IS NOT NULL").all()).toEqual([
      { name: "event_unclaimed" },
    ]);
    const insert = (kind: string, ref: string) =>
      db.query("INSERT INTO event (pr, kind, ref, created_at) VALUES (1, $kind, $ref, 4)").run({ kind, ref });
    insert("run_finished", "12");
    insert("run_failed", "13");
    expect(() => insert("run_finished", "12")).toThrow(/UNIQUE/);
    expect(() => insert("run_cancelled", "14")).toThrow(/CHECK/);
    expect(db.query("SELECT MAX(id) AS id FROM event").get()).toEqual({ id: 8 });
  } finally {
    db.close();
  }
});

// 044_task_shell.sql: spec.md section 6.21, the commands that Claude may run with the Bash tool.
test("migration from a version-43 database keeps the repository settings; the shell columns take their defaults", () => {
  const path = join(dir, "v43.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
  ]);
  old.exec("PRAGMA user_version = 43");
  old.exec(`INSERT INTO repo_task_settings (project, repo, commands_json, warned_at, updated_at) VALUES ('P', 'r', '[]', 5, 6)`);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT warned_at, shell_mode, allow_json, shell_warned_at, bash_timeout_sec FROM repo_task_settings").get()).toEqual({
      warned_at: 5,
      shell_mode: "allowlist",
      allow_json: "[]",
      shell_warned_at: null,
      bash_timeout_sec: 600,
    });
    expect(() => db.run("UPDATE repo_task_settings SET shell_mode = 'all'")).toThrow(/CHECK/);
    expect(() => db.run("UPDATE repo_task_settings SET bash_timeout_sec = 3601")).toThrow(/CHECK/);
    db.run("UPDATE repo_task_settings SET shell_mode = 'any', bash_timeout_sec = 3600");
  } finally {
    db.close();
  }
});

// 045_task_setup.sql: spec.md section 6.3, the shared task folder and the setup time limit of 60 min.
test("migration from a version-44 database: task_cache is off, and a setup command with the old default gets 60 min", () => {
  const path = join(dir, "v44.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
    "044_task_shell.sql",
  ]);
  old.exec("PRAGMA user_version = 44");
  const cmd = (id: string, kind: string, timeoutSec: number) => ({ id, name: id, kind, argv: [id], timeoutSec });
  const list = [cmd("venv", "setup", 600), cmd("test", "test", 600), cmd("deps", "setup", 900)];
  const insert = old.query(`INSERT INTO repo_task_settings (project, repo, commands_json, updated_at) VALUES ('P', $repo, $commands, 6)`);
  insert.run({ repo: "a", commands: JSON.stringify(list) });
  insert.run({ repo: "b", commands: "[]" });
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    const rows = db.query("SELECT repo, commands_json, task_cache FROM repo_task_settings ORDER BY repo").all() as {
      repo: string;
      commands_json: string;
      task_cache: number;
    }[];
    expect(rows.map((r) => [r.repo, r.task_cache])).toEqual([
      ["a", 0],
      ["b", 0],
    ]);
    expect(JSON.parse(rows[0]?.commands_json ?? "")).toEqual([
      cmd("venv", "setup", 3600),
      cmd("test", "test", 600),
      cmd("deps", "setup", 900),
    ]);
    expect(rows[1]?.commands_json).toBe("[]");
    expect(() => db.run("UPDATE repo_task_settings SET task_cache = 2")).toThrow(/CHECK/);
    // 046_task_run_checks.sql: "Claude may run the approved checks" is off for each stored row.
    expect(db.query("SELECT run_checks FROM repo_task_settings ORDER BY repo").all()).toEqual([{ run_checks: 0 }, { run_checks: 0 }]);
    expect(() => db.run("UPDATE repo_task_settings SET run_checks = 2")).toThrow(/CHECK/);
  } finally {
    db.close();
  }
});

// 047_task_unrestricted.sql: spec.md section 6.21.1, the shell mode unrestricted. The rebuild keeps each row and the column order.
test("migration from a version-46 database: each settings row stays, and shell_mode takes unrestricted", () => {
  const path = join(dir, "v46.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
    "044_task_shell.sql",
    "045_task_setup.sql",
    "046_task_run_checks.sql",
  ]);
  old.exec("PRAGMA user_version = 46");
  old.exec(`INSERT INTO repo_task_settings (project, repo, commands_json, warned_at, updated_at, last_base, shell_mode, allow_json,
    shell_warned_at, bash_timeout_sec, task_cache, run_checks) VALUES ('P', 'a', '[]', 5, 6, 'main', 'any', '[{"id":"a1"}]', 7, 900, 1, 1)`);
  old.exec("INSERT INTO repo_task_settings (project, repo, updated_at) VALUES ('P', 'b', 8)");
  const before = old.query("SELECT * FROM repo_task_settings ORDER BY repo").all();
  const oldColumns = columns(old, "repo_task_settings");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(columns(db, "repo_task_settings")).toEqual(oldColumns);
    expect(db.query("SELECT * FROM repo_task_settings ORDER BY repo").all()).toEqual(before);
    db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted' WHERE repo = 'b'");
    expect(() => db.run("UPDATE repo_task_settings SET shell_mode = 'all'")).toThrow(/CHECK/);
    expect(() => db.run("UPDATE repo_task_settings SET bash_timeout_sec = 0")).toThrow(/CHECK/);
    expect(() => db.run("INSERT INTO repo_task_settings (project, repo, updated_at) VALUES ('P', 'a', 9)")).toThrow(/UNIQUE/);
  } finally {
    db.close();
  }
});

// 048_task_part_blocked.sql: spec.md section 6.25.2 (AC-B155). A stored reason stays the first reason, and each part row reads NULL.
test("migration from a version-47 database: task.blocked_json stays, and task_part.blocked_json is NULL", () => {
  const path = join(dir, "v47.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
    "044_task_shell.sql",
    "045_task_setup.sql",
    "046_task_run_checks.sql",
    "047_task_unrestricted.sql",
  ]);
  old.exec("PRAGMA user_version = 47");
  const reason = JSON.stringify({ kind: "question", step: 3, text: "Needs you: Claude asks: Keep the old name?" });
  old
    .query(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, blocked_json, subtasks, created_at, updated_at)
      VALUES (1, 'P', 'a', 'ABC-10', 'Speed up the cache', 'implementing', 'main', 'specs/ABC-10/', $b, 1, 1, 1)`)
    .run({ b: reason });
  old.exec(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
    VALUES (1, 1, 'single', 'One', 'feature/ABC-11', 'main', 'implementing', 1, 1), (1, 2, 'single', 'Two', 'feature/ABC-12', 'main', 'implementing', 1, 1)`);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT blocked_json FROM task").all()).toEqual([{ blocked_json: reason }]);
    expect(db.query("SELECT blocked_json FROM task_part ORDER BY ord").all()).toEqual([{ blocked_json: null }, { blocked_json: null }]);
  } finally {
    db.close();
  }
});

// ---------- Notes without limits (049_note_text.sql) ----------

test("migration from a version-48 database keeps every note, its index, and its checks, and drops the length limit", () => {
  const path = join(dir, "v48.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
    "044_task_shell.sql",
    "045_task_setup.sql",
    "046_task_run_checks.sql",
    "047_task_unrestricted.sql",
    "048_task_part_blocked.sql",
  ]);
  old.exec("PRAGMA user_version = 48");
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 1), (2, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (4, 1, 'reply', 'general', '', 'k1', 'a', 'b', 'completed', 1);
    INSERT INTO review_item (id, run, kind, payload_json, body, status, thread) VALUES (11, 4, 'reply', '{}', 'r', 'new', 100);
    INSERT INTO pr_note (id, pr, text, source, state, thread, run, item, ref_project, ref_repo, ref_pr, ref_title, ref_state,
        ref_checked_at, version, created_at, updated_at, deleted_at)
      VALUES (1, 1, 'Callers retry.', 'user', 'kept', NULL, NULL, NULL, 'P', 'r', 2, 'Mac build', 'OPEN', 7, 3, 1, 2, NULL),
             (2, 1, 'Keep the cache.', 'claude', 'proposed', 100, 4, 11, NULL, NULL, NULL, NULL, NULL, NULL, 0, 3, 3, NULL),
             (3, 1, 'Old.', 'user', 'kept', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 2, 4, 5, 6);`);
  const before = old.query("SELECT * FROM pr_note ORDER BY id").all();
  // 031_pr_notes.sql still holds the length limit.
  const long = old.query("INSERT INTO pr_note (pr, text, source, state, created_at, updated_at) VALUES (1, $t, 'user', 'kept', 1, 1)");
  expect(() => long.run({ t: "x".repeat(501) })).toThrow(/CHECK/);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT * FROM pr_note ORDER BY id").all()).toEqual(before);
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'pr_note' AND type = 'index'").all()).toEqual([
      { name: "pr_note_pr" },
    ]);
    const add = (o: Record<string, unknown>) =>
      db
        .query(`INSERT INTO pr_note (pr, text, source, state, run, ref_project, ref_repo, ref_pr, created_at, updated_at)
          VALUES ($pr, $text, $source, $state, $run, $rp, $rr, $rn, 1, 1) RETURNING id`)
        .get({ pr: 1, text: "A note.", source: "user", state: "kept", run: null, rp: null, rr: null, rn: null, ...o }) as { id: number };
    expect(add({ text: "x".repeat(100_000) }).id).toBe(4);
    expect(() => add({ text: "" })).toThrow(/CHECK/);
    expect(() => add({ source: "bot" })).toThrow(/CHECK/);
    expect(() => add({ state: "proposed" })).toThrow(/CHECK/);
    expect(() => add({ rn: 2 })).toThrow(/CHECK/);
    expect(() => add({ pr: 99 })).toThrow(/FOREIGN KEY/);
    expect(() => add({ source: "claude", state: "proposed", run: 99 })).toThrow(/FOREIGN KEY/);
    db.run("DELETE FROM review_item WHERE id = 11");
    expect(db.query("SELECT item FROM pr_note WHERE id = 2").get()).toEqual({ item: null });
    db.run("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM pr_note").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- Part sessions (052_part_session.sql) ----------

// part-session.md section 5.3 (AC-B303): a side table. The rows of task and task_part stay, a part has no session row, and the delete
// of a part deletes its session row.
test("AC-B303: migration from a version-49 database keeps the task and part rows and adds task_part_session", () => {
  const path = join(dir, "v49.sqlite");
  const old = new Database(path, { create: true, strict: true });
  migrate(old, [
    ...V30,
    "031_pr_notes.sql",
    "032_ask_parent.sql",
    "033_task.sql",
    "034_task_base.sql",
    "035_task_repos.sql",
    "036_task_file.sql",
    "037_task_update.sql",
    "038_task_profile.sql",
    "039_task_files.sql",
    "040_task_base_changed.sql",
    "041_build_status.sql",
    "042_task_subtasks.sql",
    "043_run_events.sql",
    "044_task_shell.sql",
    "045_task_setup.sql",
    "046_task_run_checks.sql",
    "047_task_unrestricted.sql",
    "048_task_part_blocked.sql",
    "049_note_text.sql",
  ]);
  old.exec("PRAGMA user_version = 49");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'a', 'ABC-10', 'Speed up the cache', 'implementing', 'main', 'specs/ABC-10/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (7, 1, 1, 'single', 'One', 'feature/ABC-10', 'main', 'implementing', 1, 1);
    INSERT INTO task_step (task, part, ord, kind, state, item, started_at) VALUES (1, 7, 1, 'implement', 'ok', 'T1.1', 1);`);
  const before = ["task", "task_part", "task_step"].map((n) => old.query(`SELECT * FROM ${n} ORDER BY id`).all());
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    // Migration 053 adds task_step.cut_json, and migration 063 adds task.closed_from.
    const after = ["task", "task_part", "task_step"].map((n) => db.query(`SELECT * FROM ${n} ORDER BY id`).all());
    const [task, part, steps] = before as [object[], object[], object[]];
    expect(after).toEqual([
      task.map((r) => ({ ...r, closed_from: null, workflow_json: null, note: null, commands_json: null, closed_as: null })),
      part.map((r) => ({ ...r, pin_wait: null })),
      steps.map((r) => ({ ...r, cut_json: null })),
    ]);
    expect(db.query("SELECT COUNT(*) AS n FROM task_part_session").get()).toEqual({ n: 0 });
    db.run(
      "INSERT INTO task_part_session (part, session_id, file, file_sha256, context_tokens, runs, updated_at) VALUES (7, 's', 'f', 'h', 10, 1, 1)",
    );
    expect(db.query("SELECT heads_json, totals_json, ci_fix_left, ci_fix_max FROM task_part_session").get()).toEqual({
      heads_json: "[]",
      totals_json: null,
      ci_fix_left: null,
      ci_fix_max: null,
    });
    expect(() => db.run("INSERT INTO task_part_session (part, updated_at) VALUES (99, 1)")).toThrow(/FOREIGN KEY/);
    expect(() => db.run("INSERT INTO task_part_session (part, updated_at) VALUES (7, 2)")).toThrow(/UNIQUE|PRIMARY KEY/);
    db.run("DELETE FROM task_part WHERE id = 7");
    expect(db.query("SELECT COUNT(*) AS n FROM task_part_session").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- The snapshot of a cut run (053_step_cut.sql) ----------

// part-session.md section 2.5 (AC-B321): the start transaction of a Claude run writes its snapshot to the step row, not to a file.
test("AC-B321: migration from a version-50 database keeps the step rows and adds task_step.cut_json with NULL", () => {
  const path = join(dir, "v50.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "053");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 50");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'a', 'ABC-10', 'Speed up the cache', 'implementing', 'main', 'specs/ABC-10/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (7, 1, 1, 'single', 'One', 'feature/ABC-10', 'main', 'implementing', 1, 1);
    INSERT INTO task_step (id, task, part, ord, kind, state, item, started_at) VALUES (3, 1, 7, 1, 'implement', 'running', 'T1.1', 1);`);
  const before = old.query("SELECT * FROM task_step").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT * FROM task_step").all()).toEqual(before.map((r) => ({ ...r, cut_json: null })));
    db.run("UPDATE task_step SET cut_json = '{}' WHERE id = 3");
    expect(db.query("SELECT cut_json FROM task_step WHERE id = 3").get()).toEqual({ cut_json: "{}" });
  } finally {
    db.close();
  }
});

// ---------- The point of a push-back question (054_task_question_point.sql) ----------

// ps4-plan.md section 5 (AC-B338): the questions stay, point starts NULL, and the delete of its review item sets it NULL again.
test("AC-B338: migration from a version-51 database keeps the question rows and adds task_question.point with NULL", () => {
  const path = join(dir, "v51.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "054");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 51");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'a', 'ABC-10', 'Speed up the cache', 'implementing', 'main', 'specs/ABC-10/', 1, 1);
    INSERT INTO task_question (id, task, source, round, ord, text, why, kind, step, asked_at)
      VALUES (4, 1, 'loop', 1, 0, 'Which name?', 'Callers use it.', 'text', 9, 1);
    INSERT INTO task_question (id, task, source, round, ord, text, why, kind, answer_json, asked_at, answered_at)
      VALUES (5, 1, 'interview', 1, 1, 'Keep it?', 'Old callers.', 'choice', '{"choice":0,"text":""}', 1, 2);`);
  const before = old.query("SELECT * FROM task_question ORDER BY id").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    // 065_task_question_ask.sql adds the ask columns. Row 5 has an answer, so it is answered.
    const ask = { cause: null, part: null, blocking: 1, payload_json: null, advice_json: null };
    expect(db.query("SELECT * FROM task_question ORDER BY id").all()).toEqual([
      { ...(before[0] as object), point: null, ...ask, state: "open" },
      { ...(before[1] as object), point: null, ...ask, state: "answered" },
    ]);
    db.run(`INSERT INTO review_run (id, task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (3, 1, 'review', 'general', '', 'k', '', '', 'completed', 1)`);
    db.run("INSERT INTO review_item (id, run, kind, payload_json, body) VALUES (8, 3, 'finding', '{}', 'f')");
    db.run("UPDATE task_question SET point = 8 WHERE id = 4");
    expect(() => db.run("UPDATE task_question SET point = 99 WHERE id = 5")).toThrow(/FOREIGN KEY/);
    db.run("DELETE FROM review_item WHERE id = 8");
    expect(db.query("SELECT id, point FROM task_question ORDER BY id").all()).toEqual([
      { id: 4, point: null },
      { id: 5, point: null },
    ]);
  } finally {
    db.close();
  }
});

// ---------- The fetch state of a task key (056_task_fetch.sql) ----------

// jira-context.md section 4.3: the task_context rows stay, task_fetch starts empty, its checks hold, and a PR delete cascades.
test("migration from a version-52 database keeps the task_context rows and adds an empty task_fetch", () => {
  const path = join(dir, "v52.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "055");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 52");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'a', 1);
    INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES (1, 'ABC-1', 'jira', '{}', 5);`);
  const before = old.query("SELECT * FROM task_context").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT * FROM task_context").all()).toEqual(before);
    expect(db.query("SELECT COUNT(*) AS n FROM task_fetch").get()).toEqual({ n: 0 });
    const add = (key: string, state: string, kind: string | null) =>
      db.query("INSERT INTO task_fetch (pr, key, state, kind, at) VALUES (1, $key, $state, $kind, 9)").run({ key, state, kind });
    add("ABC-1", "failed", "timeout");
    add("ABC-2", "skipped", null);
    expect(() => add("ABC-3", "failed", null)).toThrow(/CHECK/);
    expect(() => add("ABC-4", "skipped", "auth")).toThrow(/CHECK/);
    expect(() => add("ABC-5", "fetched", null)).toThrow(/CHECK/);
    expect(() => db.run("INSERT INTO task_fetch (pr, key, state, kind, at) VALUES (99, 'ABC-6', 'skipped', NULL, 1)")).toThrow(
      /FOREIGN KEY/,
    );
    db.run("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM task_fetch").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- The checklist of steps outside Claude (057_task_external.sql) ----------

// docs/plans/task-builder-v2.md section 5.2: the task rows stay, task_external starts empty, its checks hold, a moved plan task has one
// row, and a task delete cascades.
test("migration from a version-53 database keeps the task rows and adds an empty task_external", () => {
  const path = join(dir, "v53.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "057");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 53");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
    VALUES (1, 'P', 'r', 'ABC-1', 'One', 'implementing', 'main', 'specs/ABC-1/', 1, 1);`);
  const before = old.query("SELECT * FROM task").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT * FROM task").all()).toEqual(
      before.map((r) => ({ ...r, closed_from: null, workflow_json: null, note: null, commands_json: null, closed_as: null })),
    );
    expect(db.query("SELECT COUNT(*) AS n FROM task_external").get()).toEqual({ n: 0 });
    const add = (ord: number, state: string, planTask: string | null, by: string | null = null, task = 1) =>
      db
        .query(
          `INSERT INTO task_external (task, part, ord, kind, title, plan_task, state, by, created_at)
          VALUES ($task, 1, $ord, 'merge', 'Merge the PR', $planTask, $state, $by, 9)`,
        )
        .run({ task, ord, state, planTask, by });
    add(1, "open", null);
    add(2, "done", null, "user");
    add(3, "waived", "T1.2", "app");
    expect(() => add(4, "closed", null)).toThrow(/CHECK/);
    expect(() => add(5, "open", null, "bot")).toThrow(/CHECK/);
    expect(() => add(1, "open", null)).toThrow(/UNIQUE/);
    expect(() => add(6, "open", "T1.2")).toThrow(/UNIQUE/);
    expect(() => add(7, "open", null, null, 99)).toThrow(/FOREIGN KEY/);
    expect(db.query("SELECT why, host FROM task_external WHERE ord = 1").get()).toEqual({ why: "", host: "" });
    db.run("DELETE FROM task WHERE id = 1");
    expect(db.query("SELECT COUNT(*) AS n FROM task_external").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

// ---------- The related context line of a run (058_run_related.sql) ----------

// docs/plans/review-v2/submodule-prs.md section 6 (WP-RP0): an old run row stays and has no related_json value.
test("migration from a version-54 database keeps the run rows and adds related_json as NULL", () => {
  const path = join(dir, "v54.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "058");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 54");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, profile_name, explain, note, idem_key, source_head, target_head, merge_base, status, started_at)
    VALUES (1, 1, 'review', 'general', 'General', 0, '', 'k', 'h', 't', 'm', 'completed', 1);`);
  const before = old.query("SELECT * FROM review_run").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(
      before.map((r) => ({
        ...r,
        related_json: null,
        describe_json: null,
        log_cleared_at: null,
        judge_json: null,
        fix_input_json: null,
        fix_base: null,
        setup_json: null,
      })),
    );
  } finally {
    db.close();
  }
});

// ---------- Write description (059_run_describe.sql) ----------

// The rebuild keeps every run row with its ID and its child rows, adds describe_json as NULL, and takes kind describe.
test("migration from a version-55 database keeps the run rows and child rows, adds describe_json as NULL, and takes kind describe", () => {
  const path = join(dir, "v55.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "059");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 55");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, profile_name, explain, note, idem_key, source_head, target_head, merge_base, status, started_at,
      related_json)
    VALUES (7, 1, 'ask', 'general', 'General', 0, '', 'k', 'h', 't', 'm', 'completed', 1, '[]');
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (7, 'e1', 1, 'Read', 'a.ts', 'done', 1);`);
  const before = old.query("SELECT * FROM review_run").all() as object[];
  const events = old.query("SELECT * FROM run_event").all();
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(
      before.map((r) => ({
        ...r,
        describe_json: null,
        log_cleared_at: null,
        judge_json: null,
        fix_input_json: null,
        fix_base: null,
        setup_json: null,
      })),
    );
    expect(db.query("SELECT * FROM run_event").all()).toEqual(events);
    // 060_run_log_cleared.sql runs after the rebuild, so the rebuild cannot drop log_cleared_at.
    expect(columns(db, "review_run").slice(-6)).toEqual([
      "describe_json",
      "log_cleared_at",
      "judge_json",
      "fix_input_json",
      "fix_base",
      "setup_json",
    ]);
    db.exec(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (1, 'describe', 'general', '', 'd', 'h', 't', 'running', 2)`);
    expect(() =>
      db.exec(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES (1, 'other', 'general', '', 'o', 'h', 't', 'running', 2)`),
    ).toThrow();
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual(
      ["review_run_item", "review_run_parent", "review_run_pr", "review_run_running", "review_run_task"].map((name) => ({ name })),
    );
  } finally {
    db.close();
  }
});

test("migration from a version-57 database keeps the instruction settings; read_json takes the empty list", () => {
  const path = join(dir, "v57.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "061");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 57");
  old.exec(`INSERT INTO repo_instructions (project, repo, target, local_json, extra, updated_at)
    VALUES ('PROJ', 'tests', 0, '["CLAUDE.md"]', 'KEEP', 5)`);
  const before = old.query("SELECT * FROM repo_instructions").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM repo_instructions").all()).toEqual(before.map((r) => ({ ...r, read_json: "[]", title_format: "" })));
  } finally {
    db.close();
  }
});

// ---------- Linked repositories stage 2 (062_read_ref.sql) ----------

test("migration from a version-58 database keeps the PR and instruction rows; pr_read_ref is new and empty, and a PR delete clears its rows", () => {
  const path = join(dir, "v58.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "062");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 58");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'PROJ', 'tests', 2), (2, 'PROJ', 'tests', 3);
    INSERT INTO repo_instructions (project, repo, target, local_json, extra, read_json, updated_at)
    VALUES ('PROJ', 'tests', 1, '[]', '', '[{"project":"PROJ","repo":"app"}]', 5)`);
  const prs = old.query("SELECT * FROM pull_request ORDER BY id").all() as object[];
  const instructions = old.query("SELECT * FROM repo_instructions").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM pull_request ORDER BY id").all()).toEqual(prs);
    expect(db.query("SELECT * FROM repo_instructions").all()).toEqual(instructions.map((r) => ({ ...r, title_format: "" })));
    expect(db.query("SELECT * FROM pr_read_ref").all()).toEqual([]);
    expect(columns(db, "pr_read_ref")).toEqual(["pr", "project", "repo", "branch"]);
    db.exec(`INSERT INTO pr_read_ref (pr, project, repo, branch) VALUES (1, 'PROJ', 'app', 'feature/x'), (2, 'PROJ', 'app', 'dev')`);
    expect(() => db.exec("INSERT INTO pr_read_ref (pr, project, repo, branch) VALUES (1, 'PROJ', 'app', 'other')")).toThrow();
    expect(() => db.exec("INSERT INTO pr_read_ref (pr, project, repo, branch) VALUES (9, 'PROJ', 'app', 'x')")).toThrow();
    db.exec("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT pr, branch FROM pr_read_ref").all()).toEqual([{ pr: 2, branch: "dev" }]);
  } finally {
    db.close();
  }
});

// ---------- Reopen a closed task (063_task_closed_from.sql) ----------

test("AC-B471: migration from a version-59 database keeps the task rows with closed_from null; closed_from takes only a state that CLOSE leaves", () => {
  const path = join(dir, "v59.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "063");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 59");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at, closed_at)
    VALUES (1, 'PROJ', 'app', 'ABC-1', 'T', 'done', 'main', 'specs/ABC-1/', 1, 1, 2)`);
  const tasks = old.query("SELECT * FROM task").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM task").all()).toEqual(
      tasks.map((t) => ({ ...t, closed_from: null, workflow_json: null, note: null, commands_json: null, closed_as: null })),
    );
    for (const state of ["spec_pr_open", "ready", "stopped"]) db.query("UPDATE task SET closed_from = $state WHERE id = 1").run({ state });
    for (const state of ["done", "implementing", "interview"])
      expect(() => db.query("UPDATE task SET closed_from = $state WHERE id = 1").run({ state })).toThrow();
  } finally {
    db.close();
  }
});

// ---------- The ask columns of a question (065_task_question_ask.sql) ----------

// docs/plans/task-builder-v2.md section 7.1 (TB-5a): every stored question stays. A row with an answer is answered, and the others are
// open and blocking. state and blocking take only the values of the ask machine, and a part delete clears part.
test("migration from a version-61 database keeps the question rows; an answered row gets state answered, the others open", () => {
  const path = join(dir, "v61.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "065");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 61");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'PROJ', 'app', 'ABC-1', 'T', 'implementing', 'main', 'specs/ABC-1/', 1, 1);
    INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (2, 1, 1, 'single', 'T', 'feature/ABC-1', 'main', 'implementing', 1, 1);
    INSERT INTO task_question (id, task, source, round, ord, text, why, kind, options_json, recommended, step, asked_at)
      VALUES (4, 1, 'loop', 2, 0, 'Which name?', 'Callers use it.', 'choice', '[{"label":"a","detail":""},{"label":"b","detail":""}]', 0, 9, 1);
    INSERT INTO task_question (id, task, source, round, ord, text, why, kind, answer_json, asked_at, answered_at)
      VALUES (5, 1, 'interview', 1, 0, 'Keep it?', 'Old callers.', 'text', '{"choice":null,"text":"Yes."}', 1, 2);`);
  const before = old.query("SELECT * FROM task_question ORDER BY id").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    const ask = { cause: null, part: null, blocking: 1, payload_json: null, advice_json: null };
    expect(db.query("SELECT * FROM task_question ORDER BY id").all()).toEqual([
      { ...(before[0] as object), ...ask, state: "open" },
      { ...(before[1] as object), ...ask, state: "answered" },
    ]);
    expect(columns(db, "task_question").slice(-6, -1)).toEqual(["cause", "state", "part", "blocking", "payload_json"]);
    expect(() => db.run("UPDATE task_question SET state = 'closed' WHERE id = 4")).toThrow(/CHECK/);
    expect(() => db.run("UPDATE task_question SET blocking = 2 WHERE id = 4")).toThrow(/CHECK/);
    db.run("UPDATE task_question SET part = 2, state = 'assumed', blocking = 0 WHERE id = 4");
    db.run("DELETE FROM task_part WHERE id = 2");
    expect(db.query("SELECT id, part, state FROM task_question WHERE id = 4").get()).toEqual({ id: 4, part: null, state: "assumed" });
  } finally {
    db.close();
  }
});

// ---------- The note of a task (066_task_note.sql) ----------

test("migration from a version-62 database keeps the task rows with note null, and note takes a text", () => {
  const path = join(dir, "v62.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "066");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 62");
  old.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
    VALUES (1, 'PROJ', 'app', 'ABC-1', 'T', 'interview', 'main', 'specs/ABC-1/', 1, 1)`);
  const tasks = old.query("SELECT * FROM task").all() as object[];
  expect(tasks.every((t) => !("note" in t))).toBe(true);
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM task").all()).toEqual(tasks.map((t) => ({ ...t, note: null, commands_json: null, closed_as: null })));
    db.query("UPDATE task SET note = $note WHERE id = 1").run({ note: "Read the ponytail skill first." });
    expect(db.query("SELECT note FROM task WHERE id = 1").get()).toEqual({ note: "Read the ponytail skill first." });
  } finally {
    db.close();
  }
});

// ---------- The PR title format of a repository (067_title_format.sql) ----------

test("migration from a version-63 database keeps the instruction rows with an empty title format", () => {
  const path = join(dir, "v63.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "067");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 63");
  old.exec(`INSERT INTO repo_instructions (project, repo, target, local_json, extra, updated_at) VALUES ('PROJ', 'app', 1, '[]', 'x', 1)`);
  const rows = old.query("SELECT * FROM repo_instructions").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM repo_instructions").all()).toEqual(rows.map((r) => ({ ...r, title_format: "" })));
  } finally {
    db.close();
  }
});

// ---------- Second opinion on push-backs (069_pushback_advice.sql) ----------

// The rebuild keeps every run row with its ID, its describe_json, and its log_cleared_at, and takes kind advice.
test("migration from a version-65 database keeps the run rows, takes kind advice, and adds task_question.advice_json as NULL", () => {
  const path = join(dir, "v65.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "069");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 65");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, describe_json, log_cleared_at)
    VALUES (7, 1, 'describe', 'general', '', 'k', 'h', 't', 'completed', 1, '{"title":"T"}', 5);
    INSERT INTO run_event (run, id, seq, tool, target, status, started_at) VALUES (7, 'e1', 1, 'Read', 'a.ts', 'done', 1);`);
  const before = old.query("SELECT * FROM review_run").all() as object[];
  const events = old.query("SELECT * FROM run_event").all();
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(
      before.map((r) => ({ ...r, judge_json: null, fix_input_json: null, fix_base: null, setup_json: null })),
    );
    expect(db.query("SELECT * FROM run_event").all()).toEqual(events);
    expect(columns(db, "task_question").at(-1)).toBe("advice_json");
    db.exec(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
      VALUES (1, 'advice', 'general', '', 'a', 'h', 't', 'running', 2)`);
    expect(() =>
      db.exec(`INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES (1, 'other', 'general', '', 'o', 'h', 't', 'running', 2)`),
    ).toThrow();
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name = 'review_run' AND type = 'index' ORDER BY name").all()).toEqual(
      ["review_run_item", "review_run_parent", "review_run_pr", "review_run_running", "review_run_task"].map((name) => ({ name })),
    );
  } finally {
    db.close();
  }
});

// ---------- The cleared box of a PR attachment (071_attachment_excluded.sql) ----------

test("migration from a version-67 database keeps the attachment rows with excluded 0", () => {
  const path = join(dir, "v67.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "071");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 67");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES (1, 'ABC-1', 'jira', '{}', 1);
    INSERT INTO task_attachment (pr, key, att_id, filename, mime, size, file, sha256, image, text, include, downloaded_at)
    VALUES (1, 'ABC-1', '10', 'a.png', 'image/png', 3, 'x/a.png', 's', 1, 0, 1, 1);`);
  const rows = old.query("SELECT * FROM task_attachment").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM task_attachment").all()).toEqual(rows.map((r) => ({ ...r, excluded: 0 })));
  } finally {
    db.close();
  }
});

// ---------- The Judge comments chain step of a run (072_run_judge.sql) ----------

test("migration from a version-68 database keeps the run rows with judge_json NULL", () => {
  const path = join(dir, "v68.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "072");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 68");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, summary_json)
    VALUES (7, 1, 'reply', 'general', '', 'k', 'h', 't', 'completed', 1, '{"judge":{"root":7,"step":"judge"}}');`);
  const before = old.query("SELECT * FROM review_run").all() as object[];
  const columnsBefore = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(columns(db, "review_run")).toEqual([...columnsBefore, "judge_json", "fix_input_json", "fix_base", "setup_json"]);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(
      before.map((r) => ({ ...r, judge_json: null, fix_input_json: null, fix_base: null, setup_json: null })),
    );
  } finally {
    db.close();
  }
});

// ---------- The input of a follow-up fix run (073_fix_input.sql) ----------

test("migration from a version-69 database keeps the run rows with fix_input_json NULL", () => {
  const path = join(dir, "v69.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "073");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 69");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, fix_json)
    VALUES (7, 1, 'fix', 'general', '', 'k', 'h', 't', 'completed', 1, '[{"thread":5,"fixed":true,"reason":"R.","why":null,"reply":""}]');`);
  const before = old.query("SELECT * FROM review_run").all() as object[];
  const columnsBefore = columns(old, "review_run");
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(columns(db, "review_run")).toEqual([...columnsBefore, "fix_input_json", "fix_base", "setup_json"]);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(
      before.map((r) => ({ ...r, fix_input_json: null, fix_base: null, setup_json: null })),
    );
  } finally {
    db.close();
  }
});

// ---------- The fix commit that a fix run reads (074_fix_base.sql) ----------

test("migration from a version-70 database keeps the run and fix commit rows with the new columns NULL", () => {
  const path = join(dir, "v70.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "074");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 70");
  old.exec(`INSERT INTO pull_request (id, project, repo, pr_id) VALUES (1, 'P', 'r', 2);
    INSERT INTO review_run (id, pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
    VALUES (7, 1, 'fix', 'general', '', 'k', 'h', 't', 'completed', 1);
    INSERT INTO fix_commit (id, pr, run, idem_key, edits_json, mode, clone_path, branch, before_head, commit_hash, short_hash, state, message,
      created_at, updated_at) VALUES (3, 1, 7, 'k', '[]', 'clone', 'C:/clone', 'b', 'h', 'x', 'x', 'committed', 'm', 1, 1);`);
  const runs = old.query("SELECT * FROM review_run").all() as object[];
  const commits = old.query("SELECT * FROM fix_commit").all() as object[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    expect(db.query("SELECT * FROM review_run").all()).toEqual(runs.map((r) => ({ ...r, fix_base: null, setup_json: null })));
    expect(db.query("SELECT * FROM fix_commit").all()).toEqual(commits.map((r) => ({ ...r, copy_hash: null, pr_head: null })));
  } finally {
    db.close();
  }
});

// ---------- The grants from before the switch (078_grant_clear.sql, spec.md AC-PRG66) ----------

test("migration from a version-73 database takes autoOpen out of each task and keeps every other setting", () => {
  const path = join(dir, "v73.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "077");
  migrate(old, [...V30, ...files.sort()]);
  old.exec("PRAGMA user_version = 73");
  const other = {
    lineBudget: 400,
    branchPrefix: "feature/",
    note: 'Größe "1.50" \\ 日本',
    nested: { autoOpen: true, list: [1, 2.5, null] },
  };
  const cases: [string, object, object][] = [
    ["implementing", { autoOpen: true, ...other }, other],
    ["done", { ...other, autoOpen: false }, other],
    ["stopped", { autoOpen: null }, {}],
    ["implementing", { autoOpen: true }, {}],
    ["ready", other, other],
    ["interview", {}, {}],
  ];
  const add =
    old.query(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, settings_json, version, created_at,
    updated_at) VALUES ($id, 'P', 'r', $key, 'T', $state, 'main', 'specs/', $s, 5, 1, 2)`);
  for (const [i, [state, settings]] of cases.entries()) add.run({ id: i + 1, key: `K-${i + 1}`, state, s: JSON.stringify(settings) });
  const before = old.query("SELECT * FROM task ORDER BY id").all() as { settings_json: string }[];
  old.close();

  const db = openDb(path);
  try {
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST);
    const rows = db.query("SELECT * FROM task ORDER BY id").all() as { settings_json: string }[];
    expect(rows.map((r) => r.settings_json)).toEqual(cases.map(([, , left]) => JSON.stringify(left)));
    // Only the settings changed, and a row without the key kept its text.
    expect(rows.map((r) => ({ ...r, settings_json: "" }))).toMatchObject(before.map((r) => ({ ...r, settings_json: "" })));
  } finally {
    db.close();
  }
});

test("078_grant_clear.sql keeps a row with NULL settings", () => {
  const db = new Database(":memory:", { strict: true });
  db.exec("CREATE TABLE task (id INTEGER PRIMARY KEY, settings_json TEXT); INSERT INTO task VALUES (1, NULL), (2, '{\"autoOpen\":true}')");
  db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/078_grant_clear.sql"), "utf8"));
  expect(db.query("SELECT settings_json AS s FROM task ORDER BY id").all()).toEqual([{ s: null }, { s: "{}" }]);
  db.close();
});

test("080_task_part_start.sql: a part has one start commit per repository, and a delete of the part or the repository clears it", () => {
  const db = openDb(join(dir, "part-start.sqlite"));
  try {
    db.exec(`INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'K-1', 'T', 'implementing', 'main', 's/', 1, 1);
      INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'A', 'a', 'main', 'planned', 1, 1), (2, 1, 2, 'single', 'B', 'b', 'main', 'planned', 1, 1);
      INSERT INTO task_repo (id, task, role, project, repo, depth, access, created_at)
      VALUES (1, 1, 'added', 'P', 'x', 0, 'edit', 1), (2, 1, 'added', 'P', 'y', 0, 'edit', 1);
      INSERT INTO task_part_start VALUES (1, 1, 'a1'), (1, 2, 'a2'), (2, 1, 'b1')`);
    expect(() => db.exec("INSERT INTO task_part_start VALUES (1, 1, 'z')")).toThrow(/UNIQUE/);
    db.exec("DELETE FROM task_part WHERE id = 2; DELETE FROM task_repo WHERE id = 2");
    expect(db.query("SELECT * FROM task_part_start").all()).toEqual([{ part: 1, task_repo: 1, base_commit: "a1" }]);
  } finally {
    db.close();
  }
});

test("080_task_part_start.sql: a picked base stays a mark of each started part, and only a submodule keeps it for a later part", () => {
  const db = openDb(join(dir, "base-change.sqlite"));
  try {
    db.exec(`DROP TABLE task_part_start; DROP TABLE task_base_change;
      INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'K-1', 'T', 'implementing', 'main', 's/', 1, 1), (2, 'P', 'r', 'K-2', 'T', 'implementing', 'main', 's/', 1, 1);
      INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, adopted, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'A', 'a', 'main', 'pr_open', 0, 1, 1), (2, 1, 2, 'single', 'B', 'b', 'main', 'implementing', 0, 1, 1),
        (3, 1, 3, 'single', 'C', 'c', 'main', 'planned', 0, 1, 1), (4, 1, 4, 'single', 'D', 'd', 'main', 'pr_open', 1, 1, 1),
        (5, 2, 1, 'single', 'E', 'e', 'main', 'implementing', 0, 1, 1);
      INSERT INTO task_repo (id, task, role, project, repo, depth, access, base_changed, created_at)
      VALUES (1, 1, 'main', 'P', 'r', 0, 'edit', 1, 1), (2, 1, 'added', 'P', 'x', 0, 'edit', 0, 1),
        (3, 1, 'submodule', 'P', 'y', 1, 'edit', 1, 1), (4, 2, 'main', 'P', 'r', 0, 'edit', 0, 1);`);
    db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/080_task_part_start.sql"), "utf8"));
    expect(db.query("SELECT part, task_repo FROM task_base_change ORDER BY part, task_repo").values()).toEqual([
      [1, 1],
      [1, 3],
      [2, 1],
      [2, 3],
    ]);
    expect(db.query("SELECT id FROM task_repo WHERE base_changed = 1").values()).toEqual([[3]]);
    db.exec("DELETE FROM task_part WHERE id = 2; DELETE FROM task_repo WHERE id = 3");
    expect(db.query("SELECT part, task_repo FROM task_base_change").values()).toEqual([[1, 1]]);
  } finally {
    db.close();
  }
});

test("081_task_pr_earlier.sql: a row of an older version has no earlier PR and keeps its values", () => {
  const db = openDb(join(dir, "earlier.sqlite"));
  try {
    db.exec(`ALTER TABLE task_pr DROP COLUMN earlier_json;
      ALTER TABLE task_pr DROP COLUMN other_head;
      INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
      VALUES (1, 'P', 'r', 'K-1', 'T', 'implementing', 'main', 's/', 1, 1);
      INSERT INTO task_part (id, task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES (1, 1, 1, 'single', 'A', 'a', 'main', 'pr_open', 1, 1);
      INSERT INTO task_repo (id, task, role, project, repo, depth, access, created_at) VALUES (1, 1, 'added', 'P', 'x', 0, 'edit', 1);
      INSERT INTO task_pr (id, part, task_repo, branch, base_branch, base_commit, head, pushed, remote_pr, state)
      VALUES (1, 1, 1, 'a', 'main', 'b0', 'n', 'p', 101, 'merged')`);
    db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/081_task_pr_earlier.sql"), "utf8"));
    expect(db.query("SELECT branch, base_commit, head, pushed, remote_pr, state, earlier_json, other_head FROM task_pr").values()).toEqual([
      ["a", "b0", "n", "p", 101, "merged", null, null],
    ]);
  } finally {
    db.close();
  }
});

test("AC-PRG309: 082_task_closed_as.sql keeps an old closed task with NULL and refuses another value", () => {
  const db = openDb(join(dir, "closed-as.sqlite"));
  try {
    db.exec(`ALTER TABLE task DROP COLUMN closed_as;
      INSERT INTO task (id, project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at, closed_at, closed_from)
      VALUES (1, 'P', 'r', 'K-1', 'T', 'done', 'main', 's/', 1, 1, 2, 'ready')`);
    db.exec(readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/082_task_closed_as.sql"), "utf8"));
    const row = () => db.query("SELECT state, closed_at, closed_from, closed_as FROM task").values();
    expect(row()).toEqual([["done", 2, "ready", null]]);
    const set = (as: string | null) => db.query("UPDATE task SET closed_as = $as").run({ as });
    for (const as of ["finished", "abandoned", null]) {
      set(as);
      expect(row()).toEqual([["done", 2, "ready", as]]);
    }
    for (const as of ["done", "closed", ""]) expect(() => set(as)).toThrow();
  } finally {
    db.close();
  }
});

test("083_suggested_checks.sql: migration from a version-79 database keeps its rows, and the new tables refuse a wrong state", () => {
  const path = join(dir, "v79.sqlite");
  const old = new Database(path, { create: true, strict: true });
  const files = readdirSync(join(import.meta.dir, "../../src/server/storage/migrations")).filter((f) => f >= "031" && f < "083");
  migrate(old, [...V30, ...files.sort()]);
  old.exec(`PRAGMA user_version = 79;
    INSERT INTO pull_request (id, project, repo, pr_id, state) VALUES (1, 'P', 'r', 1, 'MERGED');
    INSERT INTO repo_instructions (project, repo, extra, updated_at) VALUES ('P', 'r', 'Text', 1)`);
  old.close();
  const db = openDb(path);
  try {
    expect(db.query("PRAGMA user_version").values()).toEqual([[LATEST]]);
    expect(db.query("SELECT p.id, i.extra FROM pull_request p JOIN repo_instructions i USING (project, repo)").values()).toEqual([
      [1, "Text"],
    ]);
    const search = (status: string, end: number | null, repo = "r") =>
      db
        .query("INSERT INTO check_search (project, repo, status, counts_json, started_at, finished_at) VALUES ('P', ?, ?, '{}', 1, ?)")
        .run(repo, status, end);
    search("running", null);
    expect(() => search("running", null)).toThrow(/UNIQUE/);
    expect(() => search("waiting", 2, "x")).toThrow(/CHECK/);
    expect(() => search("running", 2, "x")).toThrow(/CHECK/);
    expect(() => search("done", null, "x")).toThrow(/CHECK/);
    const check = (text: string, status: string, decided: number | null) =>
      db
        .query(
          `INSERT INTO repo_check (project, repo, text, why, status, sources_json, created_at, decided_at)
          VALUES ('P', 'r', ?, 'w', ?, '[]', 1, ?)`,
        )
        .run(text, status, decided);
    for (const s of ["kept", "dismissed", "dismissed", "replaced"]) check("A", s, 2);
    check("A", "proposed", null);
    expect(() => check("A", "kept", 2)).toThrow(/UNIQUE/);
    expect(() => check("B", "kept", null)).toThrow(/CHECK/);
    expect(() => check("B", "proposed", 2)).toThrow(/CHECK/);
    expect(() => check("B", "other", 2)).toThrow(/CHECK/);
  } finally {
    db.close();
  }
});

test("079_merge_commit.sql: a merged PR has no stored commit after the upgrade, empty is a value, and a PR delete clears its row", () => {
  const db = openDb(join(dir, "merge-commit.sqlite"));
  try {
    db.exec("INSERT INTO pull_request (id, project, repo, pr_id, state) VALUES (1, 'P', 'r', 1, 'MERGED'), (2, 'P', 'r', 2, 'MERGED')");
    const all = () => db.query("SELECT p.id, m.hash FROM pull_request p LEFT JOIN pr_merge_commit m ON m.pr = p.id ORDER BY p.id").all();
    expect(all()).toEqual([
      { id: 1, hash: null },
      { id: 2, hash: null },
    ]);
    db.exec("INSERT INTO pr_merge_commit (pr, hash) VALUES (1, '')");
    expect(() => db.exec("INSERT INTO pr_merge_commit (pr, hash) VALUES (2, NULL)")).toThrow(/NOT NULL/);
    expect(all()[0]).toEqual({ id: 1, hash: "" });
    db.exec("DELETE FROM pull_request WHERE id = 1");
    expect(db.query("SELECT * FROM pr_merge_commit").all()).toEqual([]);
  } finally {
    db.close();
  }
});
