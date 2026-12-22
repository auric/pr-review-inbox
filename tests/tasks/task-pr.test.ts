// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/ps6-ps7-plan.md PS6-A: the live task part of a PR, the PR detail link, "Fixed in" drafts of a task commit
// (fix.id null), the reply group, and the context files of a task PR. No test reaches a forge or the CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prDetail } from "../../src/server/inbox/queries";
import { blockedDrafts } from "../../src/server/publish/outbox";
import { COMMENTS_BYTES, commentsFile, PLAN_CONTEXT_BYTES, type PrContextThread, planSection } from "../../src/server/review/context-files";
import { currentDrafts } from "../../src/server/review/drafts";
import { threadHistory } from "../../src/server/review/history";
import { toItemDto } from "../../src/server/review/run-rows";
import { reviewStats } from "../../src/server/review/stats";
import { UNTRUSTED } from "../../src/server/review/workspace";
import { openDb } from "../../src/server/storage/db";
import { RESET_COMMENTS } from "../../src/server/tasks/plan-changes";
import { type LiveTaskPart, liveCard, liveTaskPart, partComments, storedPlan } from "../../src/server/tasks/task-pr";
import { threadOutcome, type Verdict } from "../../src/shared/outcome";
import { type ReplyPayload, replyDraft, replyResult } from "../../src/shared/review";
import { commentSums, partWait, unsorted } from "../../src/shared/task-status";

for (const m of ["tasks/task-pr", "publish/outbox", "inbox/queries", "review/context-files", "review/history"])
  console.log(`task-pr.test.ts imports ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

const S = "a".repeat(40);
const T = "b".repeat(40);
const C = "c".repeat(40);
const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "rl-task-pr-"));
  dirs.push(dir);
  const db = openDb(join(dir, "test.db"));
  dbs.push(db);
  const prRow = (prId: number) =>
    (
      db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, source_head, target_head,
            meta_head, source_branch, target_branch, updated_date, on_dashboard, followed)
          VALUES ('PROJ', 'repo', $prId, 'T', 'me', 'Me', 'AUTHOR', 'OPEN', $s, $t, $s || ':' || $t, 'feature', 'main', 1, 1, 1) RETURNING id`,
        )
        .get({ prId, s: S, t: T }) as { id: number }
    ).id;
  const task = (state = "implementing", size: string | null = "small") =>
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', 'repo', 'T-' || (SELECT COUNT(*) + 1 FROM task), 'Task', $state, $size, 'main', 'plans/x/', 1, 1) RETURNING id, key`,
      )
      .get({ state, size }) as { id: number; key: string };
  const part = (t: number, pr: number | null, o: { adopted?: number; ord?: number; specDir?: string } = {}) =>
    (
      db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pr, state, adopted, spec_dir, created_at, updated_at)
          VALUES ($t, $ord, 'single', 'P', 'b', 'main', $pr, 'pr_open', $adopted, $spec, 1, 1) RETURNING id`,
        )
        .get({ t, pr, ord: o.ord ?? 1, adopted: o.adopted ?? 0, spec: o.specDir ?? null }) as { id: number }
    ).id;
  const subPr = (t: number, p: number, pr: number) => {
    const { id: repo } = db
      .query(`INSERT INTO task_repo (task, role, project, repo, depth, access, created_at) VALUES ($t, 'added', 'PROJ', 'lib', 0, 'edit', 1)
        RETURNING id`)
      .get({ t }) as { id: number };
    db.query(
      `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, pr, state) VALUES ($p, $repo, 'b', 'main', 'c', $pr, 'pr_open')`,
    ).run({ p, repo, pr });
  };
  return { db, prRow, task, part, subPr };
}

describe("liveTaskPart (ps6-ps7-plan.md section 1 item 11)", () => {
  test("the main PR and a task_pr PR of a live part; an adopted part and a done or failed task give null", () => {
    const h = setup();
    const [main, sub, other] = [h.prRow(1), h.prRow(2), h.prRow(3)];
    const t = h.task();
    const p = h.part(t.id, main);
    h.subPr(t.id, p, sub);
    // part-session.md section 2.19: the card of a small task is in no branch.
    expect(liveTaskPart(h.db, main)).toEqual({ task: t.id, key: t.key, part: p, main: true, plan: [] });
    expect(liveTaskPart(h.db, sub)).toEqual({ task: t.id, key: t.key, part: p, main: false, plan: [] });
    expect(liveTaskPart(h.db, other)).toBeNull();
    for (const state of ["done", "failed"]) {
      h.db.query("UPDATE task SET state = $state WHERE id = $id").run({ state, id: t.id });
      expect(liveTaskPart(h.db, main)).toBeNull();
      expect(liveTaskPart(h.db, sub)).toBeNull();
    }
    h.db.query("UPDATE task SET state = 'stopped' WHERE id = $id").run({ id: t.id });
    expect(liveTaskPart(h.db, main)?.part).toBe(p);
    h.db.query("UPDATE task_part SET adopted = 1 WHERE id = $id").run({ id: p });
    expect(liveTaskPart(h.db, main)).toBeNull();
    expect(liveTaskPart(h.db, sub)).toBeNull();
  });

  test("the part spec_dir wins; the stored files give the plan files, else the size; a task without a size has none", () => {
    const h = setup();
    const a = h.task("implementing", "medium");
    const pa = h.prRow(1);
    h.part(a.id, pa, { specDir: "specs/A/" });
    expect(liveTaskPart(h.db, pa)?.plan).toEqual(["specs/A/brief.md"]);
    // A medium task of before PS9 has three plan files, and a small one has plan.md.
    const docs = (d: Record<string, string>) =>
      h.db.query("UPDATE task SET docs_json = $d WHERE id = $id").run({ id: a.id, d: JSON.stringify(d) });
    docs({ design: "", spec: "", tasks: "" });
    expect(liveTaskPart(h.db, pa)?.plan).toEqual(["specs/A/design.md", "specs/A/spec.md", "specs/A/tasks.md"]);
    docs({ plan: "" });
    expect(liveTaskPart(h.db, pa)?.plan).toEqual(["specs/A/plan.md"]);
    expect(liveCard(h.db, liveTaskPart(h.db, pa) as LiveTaskPart)).toBeNull();
    // AC-B386: no branch holds the card, so a PR run reads the stored card.
    docs({ card: "# Card: CARD-CANARY" });
    expect(liveTaskPart(h.db, pa)?.plan).toEqual([]);
    expect(liveCard(h.db, liveTaskPart(h.db, pa) as LiveTaskPart)).toBe("# Card: CARD-CANARY");
    h.db.query("UPDATE task SET size = 'large', docs_json = NULL WHERE id = $id").run({ id: a.id });
    expect(liveTaskPart(h.db, pa)?.plan).toEqual(["specs/A/design.md", "specs/A/spec.md", "specs/A/tasks.md"]);
    const b = h.task("implementing", null);
    const pb = h.prRow(2);
    h.part(b.id, pb);
    expect(liveTaskPart(h.db, pb)?.plan).toEqual([]);
  });

  test("the PR detail DTO names the live task part (AC-B397)", () => {
    const h = setup();
    const pr = h.prRow(1);
    expect(prDetail(h.db, "me", pr)?.task).toBeNull();
    const t = h.task();
    const p = h.part(t.id, pr);
    expect(prDetail(h.db, "me", pr)?.task).toEqual({ id: t.id, key: t.key, part: p, takes: { threads: [], waits: 0 } });
    h.db.query("UPDATE task_part SET adopted = 1").run();
    expect(prDetail(h.db, "me", pr)?.task).toBeNull();
  });
});

// task-comments.md section 3.8. A reviewer (alex) starts each thread. Your answer to 104 makes it wait for the reviewer.
describe("the replies that a live task takes from the PR view", () => {
  function comments(h: ReturnType<typeof setup>, pr: number) {
    const say = (id: number, root: number, by: string) =>
      h.db
        .query(
          `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
            updated_at) VALUES ($pr, $id, 0, $parent, $root, $by, $by, 'Text.', 0, $id, $id)`,
        )
        .run({ pr, id, parent: id === root ? null : root, root, by });
    const { id: run } = h.db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
        VALUES ($pr, 'reply', 'general', '', 'k' || $pr, $s, $t, 'completed', 1, 1) RETURNING id`,
      )
      .get({ pr, s: S, t: T }) as { id: number };
    const draft = (thread: number, status: string, origin: "reply" | "fix", replyTo = thread) =>
      h.db
        .query("INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'B', $status, $thread)")
        .run({
          ...{ run, status, thread },
          p: JSON.stringify({
            thread,
            action: "reply",
            body: "B",
            reason: "r",
            evidenceStatus: "code",
            judgement: "valid",
            replyTo,
            origin,
          }),
        });
    for (const t of [101, 102, 103, 104]) say(t, t, "alex");
    say(105, 104, "me");
    // 101 waits for a choice, 102 is accepted, 103 has no draft, and the app wrote a reply for 104, which waits for the reviewer.
    draft(101, "new", "reply");
    draft(102, "accepted", "reply");
    draft(104, "new", "fix", 105);
  }
  const at = (h: ReturnType<typeof setup>, pr: number) => {
    const d = prDetail(h.db, "me", pr);
    return { takes: d?.task?.takes ?? null, toCheck: d?.pr.toCheck };
  };

  test("the task takes each thread that it lists or sorts, once. The other drafts stay on the PR and in the count of its row", () => {
    const h = setup();
    const pr = h.prRow(1);
    comments(h, pr);
    expect(at(h, pr)).toEqual({ takes: null, toCheck: 2 });
    const t = h.task();
    const p = h.part(t.id, pr);
    expect(at(h, pr)).toEqual({ takes: { threads: [103, 101, 102], waits: 3 }, toCheck: 1 });
    const listed = partComments(h.db, { id: p }, "me")?.[0];
    expect([...(listed?.fresh ?? []), ...(listed?.groups.flatMap((g) => g.threads.map((x) => x.thread)) ?? [])]).toEqual([103, 101, 102]);
  });

  test("Close and Drop give the PR its cards back, and Reopen takes them again. No draft changes", () => {
    const h = setup();
    const [main, sub, other] = [h.prRow(1), h.prRow(2), h.prRow(3)];
    for (const pr of [main, sub, other]) comments(h, pr);
    const t = h.task();
    const p = h.part(t.id, main);
    h.subPr(t.id, p, sub);
    const items = () => h.db.query("SELECT * FROM review_item ORDER BY id").all();
    const before = items();
    const task = { takes: { threads: [103, 101, 102], waits: 3 }, toCheck: 1 };
    const normal = { takes: null, toCheck: 2 };
    const both = () => [at(h, main), at(h, sub)];
    const set = (sql: string) => h.db.query(sql).run();
    expect(both()).toEqual([task, task]);
    for (const [out, back] of [
      ["UPDATE task SET state = 'done'", "UPDATE task SET state = 'implementing'"],
      ["UPDATE task SET state = 'failed'", "UPDATE task SET state = 'stopped'"],
      ["UPDATE task_part SET state = 'abandoned'", "UPDATE task_part SET state = 'pr_open'"],
      ["UPDATE task_part SET state = 'merged'", "UPDATE task_part SET state = 'pr_open'"],
    ] as const) {
      set(out);
      expect(both()).toEqual([normal, normal]);
      set(back);
      expect(both()).toEqual([task, task]);
    }
    expect(at(h, other)).toEqual(normal);
    expect(items()).toEqual(before);
  });
});

describe("a Fixed in draft of a task commit (AC-B394)", () => {
  function fixedDraft(h: ReturnType<typeof setup>, pr: number) {
    const comment = (id: number, parent: number | null, at: number) =>
      h.db
        .query(
          `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
            updated_at) VALUES ($pr, $id, 0, $parent, 101, 'alex', 'Alex', 'Please change it.', 0, $at, $at)`,
        )
        .run({ pr, id, parent, at });
    comment(101, null, 1);
    const { id: run } = h.db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
        VALUES ($pr, 'reply', 'general', '', 'k', $s, $t, 'completed', $now, $now) RETURNING id`,
      )
      .get({ pr, s: S, t: T, now: Date.now() }) as { id: number };
    const payload: ReplyPayload = {
      thread: 101,
      action: "reply",
      body: `Fixed in ${C.slice(0, 7)}: the cache flush.`,
      reason: "The task committed the fix.",
      evidenceStatus: "code",
      judgement: null,
      replyTo: 101,
      fix: { id: null, commit: C },
      resolve: false,
      resolveEvidence: "",
      origin: "fix",
    };
    h.db
      .query(`INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, $body, 'accepted', 101)`)
      .run({ run, p: JSON.stringify(payload), body: payload.body });
    return currentDrafts(h.db, pr).get(101);
  }

  test("it stays unpushed until pr_commit of the current heads holds its commit", async () => {
    const h = setup();
    const pr = h.prRow(1);
    const row = fixedDraft(h, pr);
    expect(row).toBeDefined();
    const items = [toItemDto(row as NonNullable<typeof row>)];
    expect(await blockedDrafts(h.db, pr, items)).toEqual([
      { item: items[0]?.id as number, revision: 0, thread: 101, reason: "unpushed", commit: C.slice(0, 7) },
    ]);
    h.db.query("INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES ($pr, $hash, 0, 'm', 'Me', 1)").run({ pr, hash: C });
    expect(await blockedDrafts(h.db, pr, items)).toEqual([]);
  });

  test("currentDrafts, threadHistory, threadOutcome, and reviewStats accept the null ID", () => {
    const h = setup();
    const pr = h.prRow(1);
    const row = fixedDraft(h, pr) as NonNullable<ReturnType<typeof fixedDraft>>;
    const draft = toItemDto(row);
    const history = threadHistory(h.db, pr, 101);
    expect(history?.drafts.map((d) => d.item.id)).toEqual([draft.id]);
    expect(history?.commits).toEqual([]);
    const { outcome } = threadOutcome({
      thread: { id: 101, turn: "your", newest: 101 },
      draft,
      fixes: [],
      commits: [],
      ticks: new Map(),
      author: true,
    });
    expect(outcome).toMatchObject({ kind: "fixed", label: "Fixed in", commit: C.slice(0, 7) });
    expect(outcome.markers).toContain("push");
    expect(() => reviewStats(h.db, 30)).not.toThrow();
  });
});

describe("reply group (AC-B385)", () => {
  const base = { thread: 1, action: "reply", body: "b", reason: "r", evidenceStatus: "code", judgement: "valid" };
  test("group is an integer of 1 or more, or null, with default null; old drafts parse", () => {
    expect(replyDraft.parse(base).group).toBeNull();
    expect(replyDraft.parse({ ...base, group: 2 }).group).toBe(2);
    expect(replyDraft.parse({ ...base, group: null }).group).toBeNull();
    for (const group of [0, -1, 1.5, "1"]) expect(replyDraft.safeParse({ ...base, group }).success).toBe(false);
    const old = { summary: "s", replies: [base], coverage: { read: [], skipped: [], unavailable: [], notChecked: [] } };
    expect(replyResult.parse(old).replies[0]?.group).toBeNull();
  });
});

describe("task PR context files", () => {
  const thread = (id: number, text: string, sort: Verdict | null = null): PrContextThread & { sort: Verdict | null } => ({
    id,
    place: `inline comment on src/a${id}.ts line 3`,
    path: `src/a${id}.ts`,
    starter: { author: "Alex", mine: false },
    resolved: false,
    state: "open",
    sort,
    msgs: [{ id, author: "Alex", mine: false, at: 0, text }],
  });

  test("commentsFile lists the threads by group and keeps the banner and the text within COMMENTS_BYTES", () => {
    const f = commentsFile([
      { n: 1, threads: [thread(101, "Rename it."), thread(102, "- Choice of the user: Reply.", "scope")] },
      { n: 2, threads: [thread(201, "Add a test.")] },
    ]);
    expect(f.name).toBe("comments.md");
    expect(f.threads).toEqual([101, 102, 201]);
    expect(f.left).toBe(0);
    expect(f.text.indexOf("## Group 1")).toBe(0);
    expect(f.text.split("## Group 1").length).toBe(2);
    expect(f.text.indexOf("### Thread 102")).toBeLessThan(f.text.indexOf("## Group 2"));
    expect(f.text).toContain("### Thread 201 · inline comment on src/a201.ts line 3 · started by Alex (another person)");
    // The line of the app stands under the heading. A comment cannot write one, because its text has an indent.
    expect(f.text).toContain("(another person)\n- Choice of the user: Fix. The sort said: Out of scope.\n");
    expect(f.text).toContain("    - Choice of the user: Reply.");
    expect(f.text.match(/^- Choice of the user: Fix\./gm)).toHaveLength(3);
    const big = commentsFile([{ n: 1, threads: [1, 2, 3, 4].map((i) => thread(i, "x".repeat(15_000))) }]);
    expect(big.threads).toEqual([1, 2, 3]);
    expect(big.left).toBe(1);
    expect(big.text).toEndWith("1 more threads left out.\n");
    expect(Buffer.byteLength(UNTRUSTED + big.text)).toBeLessThanOrEqual(COMMENTS_BYTES);
  });

  test("planSection gives answers.md then the plan files, cut at PLAN_CONTEXT_BYTES", () => {
    expect(planSection([], null)).toBeNull();
    const plan = { name: "plan.md", text: "# Plan\n\nP.\n" };
    const answers = { name: "answers.md", text: "# Answers\n" };
    expect(planSection([plan], answers)).toBe("# The plan of the task\n\n## answers.md\n\n# Answers\n\n## plan.md\n\n# Plan\n\nP.\n");
    expect(planSection([], answers)).toBe("# The plan of the task\n\n## answers.md\n\n# Answers\n");
    const cut = planSection([{ name: "plan.md", text: "é".repeat(PLAN_CONTEXT_BYTES) }], null) as string;
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(PLAN_CONTEXT_BYTES);
    expect(cut).toEndWith("The app cut the plan at 60 KB.\n");
    expect(cut).not.toContain("�");
  });

  test("a plan over the cap keeps answers.md (build-record.md G6)", () => {
    const answers = { name: "answers.md", text: "ANSWER-CANARY" };
    const cut = planSection([{ name: "plan.md", text: "x".repeat(PLAN_CONTEXT_BYTES) }], answers) as string;
    expect(cut).toContain("## answers.md\n\nANSWER-CANARY\n\n## plan.md");
    expect(cut).toEndWith("The app cut the plan at 60 KB.\n");
  });

  test("storedPlan gives the plan files of the stored level with the head line of the main PR; a card has no head line", () => {
    const h = setup();
    const [main, sub] = [h.prRow(7), h.prRow(8)];
    const t = h.task();
    const p = h.part(t.id, main);
    h.subPr(t.id, p, sub);
    const stored = (docs: Record<string, string> | null) => {
      h.db.query("UPDATE task SET docs_json = $d WHERE id = $id").run({ id: t.id, d: docs && JSON.stringify(docs) });
      return storedPlan(h.db, liveTaskPart(h.db, sub) as LiveTaskPart);
    };
    expect(stored(null)).toEqual([]);
    expect(stored({ card: "# Card" })).toEqual([{ name: "card.md", text: "# Card" }]);
    const head = "(As approved; the branch of PR #7 may hold a newer copy.)\n\n";
    expect(stored({ design: "D", spec: "S", tasks: "" })).toEqual([
      { name: "design.md", text: `${head}D` },
      { name: "spec.md", text: `${head}S` },
    ]);
    // The submodule PR can open before the main PR.
    h.db.query("UPDATE task_part SET pr = NULL").run();
    expect(stored({ plan: "P" })).toEqual([{ name: "plan.md", text: "(As approved.)\n\nP" }]);
  });
});

// docs/plans/review-v2/task-comments.md section 3, UC1. comments.test.ts has the states after a real comment run.
describe("the state of each thread (task-comments.md section 3)", () => {
  // A part with the threads 101 (valid, group 1), 102 (invalid, group 2), and 103 (question, group 3) of one sort run.
  function sorted() {
    const h = setup();
    const pr = h.prRow(1);
    const t = h.task();
    const p = h.part(t.id, pr);
    const wrote = (id: number, root = id, who = "alex") =>
      h.db
        .query(
          `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
            updated_at) VALUES ($pr, $id, 0, IIF($id = $root, NULL, $root), $root, $who, $who, 'Text', 0, $id, $id)`,
        )
        .run({ pr, id, root, who });
    const run = (kind = "reply", status = "completed", error: string | null = null) =>
      (
        h.db
          .query(
            `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, error_text, started_at)
            VALUES ($pr, $kind, 'general', '', '1:reply:' || (SELECT COUNT(*) FROM review_run) || ':101@201:105@105', $s, $t, $status, $error, 5) RETURNING id`,
          )
          .get({ pr, kind, s: S, t: T, status, error }) as { id: number }
      ).id;
    const draft = (r: number, thread: number, o: Partial<ReplyPayload> = {}, status = "new") => {
      const payload = { thread, action: "reply", body: "B", reason: "r", evidenceStatus: "code", replyTo: thread, origin: "reply", ...o };
      h.db.query("UPDATE review_item SET status = 'discarded' WHERE thread = $thread AND status = 'new'").run({ thread });
      return (
        h.db
          .query(
            "INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($r, 'reply', $p, 'B', $status, $thread) RETURNING id",
          )
          .get({ r, p: JSON.stringify(payload), status, thread }) as { id: number }
      ).id;
    };
    // An ended comment run of these threads.
    const sent = (r: number, threads: number[], o: { verdicts?: object[] | null; result?: string; notes?: string[]; drafted?: boolean }) =>
      h.db
        .query(
          `INSERT INTO task_step (task, part, ord, kind, item, state, detail_json, started_at)
          VALUES ($t, $p, 1, 'instruct', 'C1', 'ok', $d, 1)`,
        )
        .run({
          t: t.id,
          p,
          d: JSON.stringify({
            notes: o.notes ?? [],
            instruct: {
              text: "x",
              part: p,
              blockedBefore: null,
              result: o.result ?? null,
              purpose: "comments",
              comments: {
                pr,
                run: r,
                threads: threads.map((thread) => ({ thread, replyTo: thread, group: null })),
                verdicts: o.verdicts ?? null,
                drafted: o.drafted ?? true,
              },
            },
          }),
        });
    const set = (thread: number, sql: string) =>
      h.db.query(`UPDATE review_item SET ${sql} WHERE thread = $thread AND status = 'new'`).run({ thread });
    for (const id of [101, 102, 103]) wrote(id);
    const first = run();
    draft(first, 101, { judgement: "valid", group: 1 });
    draft(first, 102, { judgement: "invalid", group: 2 });
    draft(first, 103, { judgement: "question", group: 3 });
    const dto = () => {
      const c = partComments(h.db, { id: p }, "me")?.[0];
      if (!c) throw new Error("no list");
      return c;
    };
    const states = () => dto().groups.map((g) => [g.n, ...g.threads.map((x) => `${x.thread} ${x.state}${x.back ? ` ${x.back}` : ""}`)]);
    return { ...h, pr, first, wrote, run, draft, sent, set, dto, states };
  }

  test("a Draft reply run keeps the other groups", () => {
    const h = sorted();
    h.draft(h.run(), 103, { judgement: "question", group: 1 });
    expect(h.states()).toEqual([
      [1, "101 choose"],
      [2, "102 choose"],
      [3, "103 choose"],
    ]);
  });

  test("a new message moves only its own thread, and your own answer closes it", () => {
    const h = sorted();
    h.wrote(201, 101);
    expect(h.states()).toEqual([
      [2, "102 choose"],
      [3, "103 choose"],
    ]);
    expect(h.dto().fresh).toEqual([101]);
    h.wrote(202, 101, "me");
    expect(h.dto().fresh).toEqual([]);
    expect(h.states()).toHaveLength(2);
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE root_id = 102").run();
    expect(h.states()).toEqual([[3, "103 choose"]]);
  });

  // task-comments.md section 3.2: the thread is back with the reason of the run. An old push-back wrote its reply itself.
  test("a thread that Claude could not fix comes back with the reason and a new key, and a new sort ends that state", () => {
    const h = sorted();
    const verdict = (thread: number, v: string) => ({ thread, verdict: v, reason: `R${thread}.` });
    h.sent(h.first, [101, 102, 103], { result: "done", verdicts: [verdict(101, "cannot"), verdict(102, "pushback")] });
    const step = (h.db.query("SELECT MAX(id) AS id FROM task_step").get() as { id: number }).id;
    expect(h.dto().groups.map((g) => [g.key, g.threads[0]?.back, g.threads[0]?.backReason])).toEqual([
      [`${h.first}:t101:${step}`, "cannot", "R101."],
      [`${h.first}:t102`, null, null],
      [`${h.first}:t103:${step}`, "no-answer", null],
    ]);
    const next = h.run();
    h.draft(next, 101, { judgement: "valid", group: 1 });
    expect(h.dto().groups.at(-1)).toMatchObject({ key: `${next}:t101`, threads: [{ thread: 101, back: null, backReason: null }] });
  });

  // verdict-talk.md section 4.1: the row keeps the answer of the talk and the text that the user types.
  test("a thread with a talk about its draft stays in the list after a new message, and a newer sort ends that", () => {
    const h = sorted();
    const item = (thread: number) =>
      (h.db.query("SELECT MAX(id) AS id FROM review_item WHERE thread = $thread").get({ thread }) as { id: number }).id;
    const talk = (thread: number, status = "completed") => {
      const id = h.run("discuss", status);
      h.db.query("UPDATE review_run SET item = $item WHERE id = $id").run({ id, item: item(thread) });
      return id;
    };
    talk(101);
    expect(h.dto().talks).toEqual([]);
    const runs = talk(102, "running");
    expect(h.dto().talks).toEqual([{ run: runs, thread: 102, place: "general comment", startedAt: 5 }]);
    for (const id of [101, 102, 103]) h.wrote(id + 100, id);
    expect(h.states()).toEqual([
      [1, "101 again"],
      [2, "102 again"],
    ]);
    expect(h.dto().fresh).toEqual([103]);
    // A resolved thread leaves the list. Its running talk stays, so the page can show its log and stop it.
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE root_id = 102").run();
    expect(h.states()).toEqual([[1, "101 again"]]);
    expect(h.dto().talks).toHaveLength(1);
    h.draft(h.run(), 101, { judgement: "valid", replyTo: 201 });
    h.wrote(301, 101);
    expect(h.dto().fresh).toEqual([101, 103]);
  });

  // verdict-talk.md section 4.1: a new message ends a verdict that waits, so it holds no reply back.
  test("a verdict of a talk for an older message is no decision after the reply moves to the newest one", () => {
    const h = sorted();
    const d = (h.db.query("SELECT id FROM review_item WHERE thread = 102 AND status = 'new'").get() as { id: number }).id;
    const talk = h.run("discuss");
    h.db.query("UPDATE review_run SET item = $d WHERE id = $talk").run({ d, talk });
    const rev = h.draft(talk, 102, { origin: "discuss", judgement: "valid", revises: d }, "discarded");
    h.db.query("UPDATE review_item SET status = 'new' WHERE id = $d").run({ d });
    expect(h.states()[1]).toEqual([2, "102 decide"]);
    h.wrote(202, 102);
    expect(h.states()[1]).toEqual([2, "102 again"]);
    // The confirm moves the draft to the newest message and accepts it (postReplies).
    h.db
      .query("UPDATE review_item SET status = 'accepted', payload_json = json_set(payload_json, '$.replyTo', 202) WHERE id = $d")
      .run({ d });
    expect(h.states().flat()).toContain("102 ready");
    // A verdict for the newest message waits as before.
    h.db.query("UPDATE review_item SET payload_json = json_set(payload_json, '$.replyTo', 202) WHERE id = $rev").run({ rev });
    expect(h.states().flat()).toContain("102 decide");
  });

  test("a discarded draft asks for no sort until a reviewer writes", () => {
    const h = sorted();
    for (const id of [101, 102, 103]) h.set(id, "status = 'discarded'");
    // Each one folds with Restore, and it never counts as waiting.
    expect(h.states()).toEqual([
      [1, "101 none"],
      [2, "102 none"],
      [3, "103 none"],
    ]);
    expect(h.dto().fresh).toEqual([]);
    expect(commentSums([h.dto()])).toEqual({ groups: 0, replies: 0, fresh: 0 });
    expect(unsorted([h.dto()])).toEqual([]);
    h.wrote(201, 101);
    expect(unsorted([h.dto()]).map((c) => c.fresh)).toEqual([[101]]);
    expect(h.states().flat()).not.toContain("101 none");
    // Restore gives the row back.
    h.db.query("UPDATE review_item SET status = 'new' WHERE thread = 102").run();
    expect(h.states().flat()).toContain("102 choose");
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE root_id = 103").run();
    expect(h.states().flat()).not.toContain("103 none");
  });

  // task-comments.md section 3.5: the outbox posts after the click, so its rows show what became of each reply.
  test("a reply shows its post until the server confirms it, and a failed one counts as a reply to post", () => {
    const h = sorted();
    const item = h.draft(h.first, 102, {}, "posted");
    const post = (state: string, error: string | null = null) => {
      h.db.query("DELETE FROM post").run();
      h.db
        .query(
          `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, last_error, created_at, updated_at)
          VALUES ($pr, $run, 'reply', 'k', 'Sent text.', '{}', $items, $state, $error, 1, 1)`,
        )
        .run({ pr: h.pr, run: h.first, items: JSON.stringify([{ id: item, revision: 1 }]), state, error });
      const x = h.dto().groups.find((g) => g.threads[0]?.thread === 102)?.threads[0];
      return x && [x.state, x.post?.body, x.post?.error, x.post?.unknown, commentSums([h.dto()]).replies];
    };
    expect(post("pending")).toEqual(["posting", "Sent text.", null, false, 0]);
    expect(post("sent")).toEqual(["posting", "Sent text.", null, false, 0]);
    expect(post("failed", "HTTP 500")).toEqual(["failed", "Sent text.", "HTTP 500", false, 1]);
    expect(post("unknown", "No answer.")).toEqual(["failed", "Sent text.", "No answer.", true, 1]);
    expect(post("confirmed")).toBeUndefined();
  });

  // task-comments.md section 3.2: a newer message ends the retry. An unknown post waits for its check in every turn.
  test("a failed reply leaves when the user answered, and it posts no more when a reviewer wrote again", () => {
    const list = (state: string, who: string | null) => {
      const h = sorted();
      const item = h.draft(h.first, 102, {}, "posted");
      h.db
        .query(
          `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, last_error, created_at, updated_at)
          VALUES ($pr, $run, 'reply', 'k', 'Sent text.', '{}', $items, $state, 'E', 1, 1)`,
        )
        .run({ pr: h.pr, run: h.first, items: JSON.stringify([{ id: item, revision: 1 }]), state });
      if (who) h.wrote(201, 102, who);
      const c = h.dto();
      const x = c.groups.flatMap((g) => g.threads).find((t) => t.thread === 102);
      return [x?.state ?? null, commentSums([c]).replies, c.fresh];
    };
    expect(list("failed", null)).toEqual(["failed", 1, []]);
    expect(list("failed", "me")).toEqual([null, 0, []]);
    expect(list("failed", "alex")).toEqual(["late", 0, [102]]);
    expect(list("unknown", "me")).toEqual(["late", 0, []]);
    expect(list("unknown", "alex")).toEqual(["late", 0, [102]]);
    expect(list("pending", "alex")).toEqual(["posting", 0, [102]]);
  });

  test("a reply that went out stays in the list while its resolve failed, and it never counts as a reply to post", () => {
    const list = (body: string, resolve: string, who: string | null) => {
      const h = sorted();
      const item = h.draft(h.first, 102, { resolveTick: true }, "posted");
      h.db
        .query(
          `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, resolve_root, resolve_state, resolve_error,
            created_at, updated_at) VALUES ($pr, $run, 'reply', 'k', $body, '{}', $items, 'confirmed', 102, $resolve, 'Refused.', 1, 1)`,
        )
        .run({ pr: h.pr, run: h.first, body, items: JSON.stringify([{ id: item, revision: 1 }]), resolve });
      if (who) h.wrote(201, 102, who);
      const x = h
        .dto()
        .groups.flatMap((g) => g.threads)
        .find((t) => t.thread === 102);
      return x && [x.state, x.post?.body, x.post?.error, commentSums([h.dto()]).replies];
    };
    expect(list("Sent text.", "failed", null)).toEqual(["unresolved", "Sent text.", "Refused.", 0]);
    expect(list("Sent text.", "failed", "me")).toEqual(["unresolved", "Sent text.", "Refused.", 0]);
    expect(list("", "failed", null)).toEqual(["unresolved", "", "Refused.", 0]);
    expect(list("Sent text.", "done", "me")).toBeUndefined();
    // The reviewer wrote after the reply, so the thread needs a new answer first.
    expect(list("Sent text.", "failed", "alex")).toBeUndefined();
  });

  // The page keeps the choice by the key. Two threads of one send come back with the same step.
  test("a thread that comes back later gets another key than the thread of its group that came back first", () => {
    const h = sorted();
    const next = h.run();
    for (const id of [101, 102]) h.draft(next, id, { judgement: "valid", group: 1 });
    const keys = () =>
      h
        .dto()
        .groups.filter((g) => g.threads.some((t) => t.thread < 103 && t.state === "choose"))
        .map((g) => g.key);
    expect(keys()).toEqual([`${next}:t101-102`]);
    h.set(101, "status = 'discarded'");
    const second = keys();
    h.db.query("UPDATE review_item SET status = 'new' WHERE thread = 101 AND run = $next").run({ next });
    h.set(102, "status = 'discarded'");
    expect([second, keys()]).toEqual([[`${next}:t102`], [`${next}:t101`]]);
  });

  // A choice of the page goes with the key, and the confirm compares last and head.
  test("a group with a new message gets a new key, and each thread names its newest message", () => {
    const h = sorted();
    h.sent(h.first, [101], { verdicts: [], result: "no_change" });
    const key = () => h.dto().groups.find((g) => g.threads.some((x) => x.thread === 101));
    const before = key();
    h.wrote(201, 101);
    const after = key();
    expect([before?.threads[0]?.last, after?.threads[0]?.last]).toEqual([101, 201]);
    expect(after?.key).toBe(`${before?.key}:m201`);
    h.wrote(202, 101);
    expect(key()?.key).toBe(`${before?.key}:m202`);
    expect(h.dto().head).toBe(S);
  });

  test("an accepted draft that is out of date counts as no reply", () => {
    const h = sorted();
    h.set(102, "status = 'accepted'");
    h.set(103, "status = 'accepted', body = ''");
    // 103 has no text and no tick, so it posts nothing.
    const replies = () => commentSums([h.dto()]).replies;
    expect(replies()).toBe(1);
    expect(h.states()).toEqual([
      [1, "101 choose"],
      [2, "102 ready"],
      [3, "103 ready"],
    ]);
    h.wrote(201, 102);
    expect([replies(), h.dto().fresh]).toEqual([0, []]);
    expect(h.states()[1]).toEqual([2, "102 again"]);
    h.db
      .query(
        "UPDATE review_item SET payload_json = json_set(payload_json, '$.replyTo', 201, '$.threadOpen', json('true')) WHERE thread = 102",
      )
      .run();
    expect(replies()).toBe(1);
    h.db.query("UPDATE comment SET thread_resolved = 1 WHERE root_id = 102").run();
    expect(replies()).toBe(0);
  });

  test("the final drafts, a revision, and a proposal on a thread that waits for a reviewer", () => {
    const h = sorted();
    h.draft(h.first, 101, { origin: "nofix" });
    const mine = h.draft(h.first, 102, {}, "accepted");
    h.draft(h.first, 102, { revises: mine }, "discarded");
    h.wrote(104, 104, "me");
    h.draft(h.first, 104, { origin: "resolve" });
    expect(h.states()).toEqual([
      [3, "103 choose"],
      [4, "102 decide"],
      [5, "101 ready"],
    ]);
    // The PR view keeps the proposal, also after the accept, so it posts there (task-comments.md section 3.8).
    h.set(104, "status = 'accepted'");
    expect(h.states().flat()).not.toContain("104 ready");
    // A push-back never goes to a sort.
    h.wrote(201, 101);
    expect(h.dto().fresh).toEqual([]);
    expect(h.states()).toContainEqual([4, "101 again"]);
  });

  test("a returned thread says why it came back, and a newer draft forgets it", () => {
    const fixed = [{ thread: 101, verdict: "fixed", reason: "r" }];
    const cases: [Parameters<ReturnType<typeof sorted>["sent"]>[2], string][] = [
      [{ drafted: false }, "101 choose stopped"],
      [{ verdicts: fixed, drafted: false }, "101 claude"],
      [{ verdicts: fixed, result: "stopped" }, "101 choose stopped"],
      [{ verdicts: fixed, notes: [RESET_COMMENTS] }, "101 choose stopped"],
      [{ verdicts: fixed, result: "no_change" }, "101 choose no-change"],
      [{ verdicts: [], result: "no_change" }, "101 choose no-answer"],
    ];
    for (const [o, state] of cases) {
      const h = sorted();
      h.sent(h.first, [101], o);
      expect(h.states().flat()).toContain(state);
      if (state === "101 claude") continue;
      // Claude read the thread, so a new message asks for your decision and not for a sort.
      h.wrote(201, 101);
      expect(h.dto().fresh).toEqual([]);
      expect(h.states().flat()).toContain(state.replace("choose", "again"));
      h.draft(h.run(), 101, { replyTo: 201 });
      expect(h.states().flat()).toContain("101 choose");
    }
  });

  test("the sort of the PR: running, failed while a thread waits, else none", () => {
    const h = sorted();
    h.run("reply", "failed", "It broke.");
    expect(h.dto().sort).toBeNull();
    h.wrote(105);
    expect(h.dto().sort).toEqual({ run: expect.any(Number), state: "failed", threads: 2, startedAt: 5, error: "It broke." });
    const r = h.run("reply", "running");
    expect(h.dto().sort).toEqual({ run: r, state: "running", threads: 2, startedAt: 5, error: null });
    h.db.query("UPDATE review_run SET status = 'cancelled' WHERE id = $r").run({ r });
    expect(h.dto().sort).toBeNull();
  });

  test("the part waits for the groups before the replies, and for the replies before a sort", () => {
    const h = sorted();
    const wait = () =>
      partWait({
        id: 1,
        ord: 1,
        kind: "single",
        state: "pr_open",
        adopted: false,
        head: S,
        pushed: S,
        prState: "OPEN",
        bases: [],
        busy: false,
        lower: false,
        prs: [],
        asked: false,
        comments: [h.dto()],
        build: null,
      });
    h.set(102, "status = 'accepted'");
    h.wrote(105);
    expect(wait()).toMatchObject({ kind: "sorted", n: 2 });
    for (const id of [101, 103]) h.set(id, "status = 'discarded'");
    expect(wait()).toMatchObject({ kind: "replies", n: 1 });
    h.db.query("UPDATE review_item SET status = 'posted' WHERE thread = 102 AND status = 'accepted'").run();
    expect(wait()).toMatchObject({ kind: "comments", n: 1 });
  });
});
