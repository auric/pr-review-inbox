// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/build-record.md sections 4 and 14 (BR1): context/build-record.md from stored rows. A temp database with the
// migrations and hand-written rows. No test starts a run, the real CLI, or a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNTRUSTED } from "../../src/server/review/workspace";
import { openDb } from "../../src/server/storage/db";
import { buildRecord, DECISIONS_HEAD, notRecorded, prRecord, RECORD_BYTES, RECORD_FILE, RECORD_SINCE } from "../../src/server/tasks/record";
import type { ReplyPayload } from "../../src/shared/review";

console.log(`record.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/record", import.meta.dir)}`);

const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

// A live task with two parts. Part 1 has the main PR #7 and a submodule PR #3 (a task_pr row). Part 2 has no PR.
function seed() {
  const dir = mkdtempSync(join(tmpdir(), "rl-record-"));
  dirs.push(dir);
  const db = openDb(join(dir, "db.sqlite"));
  dbs.push(db);
  const one = <T>(sql: string, p: Record<string, unknown> = {}) => db.query(sql).get(p as never) as T;
  const prRow = (repo: string, n: number) =>
    one<{ id: number }>(
      `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, source_head, target_head, meta_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', $repo, $n, 'T', 'u', 'U', 'AUTHOR', 'OPEN', 'a', 'b', 'a:b', 'feature/KEY-1', 'main', 1, 1, 1) RETURNING id`,
      { repo, n },
    ).id;
  const main = prRow("repo", 7);
  const sub = prRow("sub", 3);
  const task = one<{ id: number }>(
    `INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
    VALUES ('PROJ', 'repo', 'KEY-1', 'Add the feature', 'implementing', 'main', 'specs/KEY-1/', 1, 1) RETURNING id`,
  ).id;
  const partRow = (ord: number, pr: number | null) =>
    one<{ id: number }>(
      `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pr, state, created_at, updated_at)
      VALUES ($task, $ord, 'part', 'Part', 'feature/KEY-1', 'main', $pr, $state, 1, 1) RETURNING id`,
      { task, ord, pr, state: pr === null ? "planned" : "pr_open" },
    ).id;
  const part = partRow(1, main);
  const other = partRow(2, null);
  const repo = one<{ id: number }>(
    `INSERT INTO task_repo (task, role, project, repo, depth, access, created_at) VALUES ($task, 'submodule', 'PROJ', 'sub', 1, 'edit', 1)
    RETURNING id`,
    { task },
  ).id;
  db.query(
    `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, pr, remote_pr, state)
    VALUES ($part, $repo, 'feature/KEY-1', 'main', 'c', $sub, 3, 'pr_open')`,
  ).run({ part, repo, sub });
  let ord = 0;
  const ask = (o: { part: number | null; text: string; why: string; options: object[]; recommended: number | null; state?: string }) =>
    db
      .query(
        `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, part, asked_at, state, blocking)
        VALUES ($task, 'loop', 1, $ord, $text, $why, 'choice', $options, $recommended, $part, 1, $state, 0)`,
      )
      .run({
        task,
        ord: ++ord,
        text: o.text,
        why: o.why,
        options: JSON.stringify(o.options),
        recommended: o.recommended,
        part: o.part,
        state: o.state ?? "assumed",
      });
  let stepOrd = 0;
  const step = (o: { part: number; kind: string; detail: object; run?: number | null }) =>
    one<{ id: number }>(
      `INSERT INTO task_step (task, part, ord, kind, run, state, item, detail_json, started_at, ended_at)
      VALUES ($task, $part, $ord, $kind, $run, 'ok', 'x', $detail, 1, 2) RETURNING id`,
      { task, part: o.part, ord: ++stepOrd, kind: o.kind, run: o.run ?? null, detail: JSON.stringify(o.detail) },
    ).id;
  // One reply run of a PR with one judged draft per thread.
  const sort = (pr: number, drafts: Partial<ReplyPayload>[], kind = "reply") => {
    const run = one<{ id: number }>(
      `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
      VALUES ($pr, $kind, 'general', '', $key, 'a', 'b', 'completed', 1, 1) RETURNING id`,
      { pr, kind, key: `k${pr}-${Math.random()}` },
    ).id;
    for (const d of drafts)
      db.query(
        "INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'b', 'new', $thread)",
      ).run({
        run,
        p: JSON.stringify({ action: "reply", body: "b", reason: "r", evidenceStatus: "code", replyTo: d.thread, ...d }),
        thread: d.thread as number,
      });
  };
  return { db, task, main, sub, part, other, ask, step, sort };
}

const ASSUMPTION = {
  text: "The flag stays on by default.",
  why: "The task keeps the old behavior.",
  options: [{ label: "Instead", detail: "Turn the flag off by default." }],
  recommended: null,
};
const LEVEL = {
  text: "Which log level does the new call use?",
  why: "The task does not say.",
  options: [
    { label: "info", detail: "Logs each call." },
    { label: "debug", detail: "Logs only in debug mode." },
  ],
  recommended: 0,
};

describe("context/build-record.md (build-record.md sections 4 and 14)", () => {
  test("the record lists an open assumption with its reason and the other way", () => {
    const h = seed();
    h.ask({ part: h.part, ...ASSUMPTION });
    h.ask({ part: h.part, ...LEVEL });
    h.ask({ part: h.part, ...ASSUMPTION, text: "An answered question.", state: "answered" });
    const r = buildRecord(h.db, h.part);
    expect(r.name).toBe(RECORD_FILE);
    expect(r.text).toContain(`## Decisions that Claude took alone\n\n${DECISIONS_HEAD}\n`);
    expect(r.text).toContain(
      [
        "- Part 1: The flag stays on by default.",
        "  - Reason: The task keeps the old behavior.",
        "  - Other way: Turn the flag off by default.",
        "- Part 1: Which log level does the new call use?",
        "  - Reason: The task does not say.",
        "  - Claude took: info. Logs each call.",
        "  - Other way: debug. Logs only in debug mode.",
      ].join("\n"),
    );
    expect(r.text).not.toContain("An answered question.");
  });

  test("the record lists a decision of another part with its part", () => {
    const h = seed();
    h.ask({ part: h.other, ...ASSUMPTION, text: "Part 2 keeps the old table." });
    h.ask({ part: null, ...ASSUMPTION, text: "The interview keeps the old API." });
    const r = buildRecord(h.db, h.part).text;
    expect(r).toContain("- Part 2: Part 2 keeps the old table.");
    expect(r).toContain("- Task: The interview keeps the old API.");
    // Sections 2 and 3 stay per part: a run note of part 2 is not in the record of part 1.
    h.step({ part: h.other, kind: "implement", detail: { summary: "Built part 2." } });
    expect(buildRecord(h.db, h.part).text).not.toContain("Built part 2.");
    expect(buildRecord(h.db, h.other).text).toContain("Built part 2.");
  });

  test("a submodule PR of the part gets the same record", () => {
    const h = seed();
    h.ask({ part: h.part, ...ASSUMPTION });
    h.sort(h.main, [{ thread: 101, judgement: "valid", proof: { path: "src/a.ts", line: 3, quote: "export const a = 1;", found: true } }]);
    h.sort(h.sub, [
      { thread: 201, judgement: "invalid", verdict: "already", proof: { path: "lib/b.c", line: 9, quote: "return b;", found: false } },
      { thread: 202, judgement: "question" },
      // A session push-back draft of the same run has no verdict, so the sort verdict of the thread stays.
      { thread: 202, judgement: null, origin: "nofix" },
    ]);
    const main = prRecord(h.db, h.main);
    expect(main).not.toBeNull();
    expect(prRecord(h.db, h.sub)).toEqual(main as NonNullable<typeof main>);
    expect(main).toEqual(buildRecord(h.db, h.part));
    const text = main?.text ?? "";
    expect(text).toContain("### Sort of PR #7\n\n- Thread 101: Valid. Quote found at src/a.ts:3.\n");
    expect(text).toContain(
      "### Sort of PR #3 of PROJ/sub\n\n- Thread 201: Already done. Proof not found.\n- Thread 202: Question. No proof recorded.\n",
    );
    // Section 14 D: a closed task gets no record.
    h.db.query("UPDATE task SET state = 'done' WHERE id = $id").run({ id: h.task });
    expect(prRecord(h.db, h.sub)).toBeNull();
    expect(prRecord(h.db, h.main)).toBeNull();
  });

  // docs/plans/review-v2/verdict-talk.md section 5. Else the next sort reads the verdict that the user replaced.
  test("the record gives the verdict of a talk that the user took, and no verdict that waits or that he kept out", () => {
    const h = seed();
    h.sort(
      h.main,
      [101, 102, 103].map((thread) => ({ thread, judgement: "invalid" as const })),
    );
    const sorted = prRecord(h.db, h.main);
    // A waiting verdict, a dropped verdict, and the reply of a talk about a posted finding change nothing.
    h.sort(h.main, [{ thread: 102, judgement: "valid", origin: "discuss", revises: 1 }], "discuss");
    h.sort(h.main, [{ thread: 103, judgement: "valid", origin: "discuss", revises: 1, dropped: true }], "discuss");
    h.sort(h.main, [{ thread: 104, judgement: "settled", origin: "discuss" }], "discuss");
    expect(prRecord(h.db, h.main)).toEqual(sorted as NonNullable<typeof sorted>);
    h.sort(h.main, [{ thread: 101, judgement: "valid", origin: "discuss", revisionOf: 1 }], "discuss");
    const lines = (prRecord(h.db, h.main)?.text ?? "").split("\n").filter((l) => l.startsWith("- Thread "));
    expect(lines).toEqual([101, 102, 103].map((t) => `- Thread ${t}: ${t === 101 ? "Valid" : "Not valid"}. No proof recorded.`));
    // A newer sort wins over the talk.
    h.sort(h.main, [{ thread: 101, judgement: "partly" }]);
    expect(prRecord(h.db, h.main)?.text).toContain("- Thread 101: Partly valid.");
  });

  test("an empty section says not recorded since its date", () => {
    const h = seed();
    const r = buildRecord(h.db, h.part).text;
    expect(r).toContain(`## Decisions that Claude took alone\n\n${notRecorded(RECORD_SINCE.decisions)}\n`);
    expect(r).toContain(`## Earlier verdicts on PR comments\n\n${notRecorded(RECORD_SINCE.verdicts)}\n`);
    expect(r).toContain(`## Run notes\n\n${notRecorded(RECORD_SINCE.notes)}\n`);
    expect(notRecorded("2026-12-13")).toBe("Not recorded: the app stores these since 2026-12-13.");
    expect(r).not.toContain(DECISIONS_HEAD);
  });

  test("the record drops the oldest run notes first", () => {
    const h = seed();
    const big = "x".repeat(2000);
    const ids: number[] = [];
    for (let i = 0; i < 30; i++)
      ids.push(h.step({ part: h.part, kind: i % 2 ? "fix" : "implement", detail: { summary: `Run ${i}.`, notes: [`Note ${i}: ${big}`] } }));
    // A plan change keeps its reason in its notes.
    const plan = h.step({
      part: h.part,
      kind: "spec_change",
      detail: { specChange: { paths: ["specs/KEY-1/plan.md"] }, notes: ["The comment showed a wrong limit."] },
    });
    const r = buildRecord(h.db, h.part).text;
    expect(Buffer.byteLength(UNTRUSTED + r)).toBeLessThanOrEqual(RECORD_BYTES);
    expect(r).toContain(
      `### Step ${plan}: plan change\n\n- Plan files: specs/KEY-1/plan.md\n\n- Why Claude changed the plan:\n\n    The comment showed a wrong limit.\n`,
    );
    expect(r).toContain(`### Step ${ids[29]}: fix\n\n- Summary:\n\n    Run 29.\n`);
    expect(r).not.toContain(`### Step ${ids[0]}:`);
    expect(r).not.toContain("Run 0.");
    // Newest first, and the kept steps are the newest ones without a gap.
    const shown = [...r.matchAll(/^### Step (\d+):/gm)].map((m) => Number(m[1]));
    expect(shown).toEqual([...shown].sort((a, b) => b - a));
    const kept = ids.filter((id) => shown.includes(id));
    expect(kept).toEqual(ids.slice(ids.length - kept.length));
    expect(r).toContain(`${ids.length - kept.length} older run notes are left out.`);
  });
});
