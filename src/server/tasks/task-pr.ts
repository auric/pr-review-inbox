// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task part of a PR (docs/plans/review-v2/ps6-ps7-plan.md section 1 item 11).
import type { Database } from "bun:sqlite";
import type { PartCommentsDto, TaskPartDto } from "../../shared/dto";
import { isMe } from "../../shared/me";
import { proofState, replyVerdict } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { type PartKind, TASK_DOCS, type TaskDoc, type TaskSize } from "../../shared/task";
import { byThread, newestLive, type TurnMsg, threadTurn } from "../../shared/turn";
import { threadPlace } from "../review/context-files";
import { currentDrafts, revisions } from "../review/drafts";
import type { ItemRow } from "../review/run-rows";
import type { ContextFile } from "../review/workspace";
import { docsLevel, levelDocs, sizeLevel } from "./plan";
import { committedPlan, partDocsOf, sliced, taskRow } from "./tasks";

// A live task PR: the PR of a task_part or task_pr row whose part is not adopted and whose task is not done or failed. The newest
// part wins. main: the PR is task_part.pr, so its branch holds the plan files. plan: the repository paths of the plan files.
export type LiveTaskPart = { task: number; key: string; part: number; main: boolean; plan: string[] };

// docs: the plan file names that task.docs_json holds, as a JSON array.
const LIVE = `SELECT t.id AS task, t.key, p.id AS part, p.kind, p.pr = $pr AS main, COALESCE(p.spec_dir, t.spec_dir) AS specDir, t.size,
    t.subtasks, t.settings_json, (SELECT json_group_array(d.key) FROM json_each(t.docs_json) d) AS docs
  FROM task_part p JOIN task t ON t.id = p.task
  WHERE p.adopted = 0 AND t.state NOT IN ('done', 'failed')
    AND (p.pr = $pr OR EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id AND x.pr = $pr))
  ORDER BY p.id DESC LIMIT 1`;

// The same path as "<spec_dir>/<name>.md" in tasks/loop.ts specPath.
const specPath = (specDir: string, name: string) => `${specDir.replace(/\/+$/, "")}/${name}.md`;

export function liveTaskPart(db: Database, pr: number): LiveTaskPart | null {
  const r = db.query(LIVE).get({ pr }) as {
    task: number;
    key: string;
    part: number;
    kind: PartKind;
    main: number | null;
    specDir: string;
    size: TaskSize | null;
    subtasks: number;
    settings_json: string;
    docs: string;
  } | null;
  if (!r) return null;
  // A task without a size has no plan files yet. part-session.md section 2.19: the card of a small level is in no branch. A part of a parts
  // plan holds the card of its slice, or the plan.md that it committed before PS9. The stored files give the level, else the size.
  // spec-pr-path.md section 4.1: the spec part and the code part of a medium plan hold the plan files of the task.
  const keys = (JSON.parse(r.docs) as string[]).filter((k): k is TaskDoc => (TASK_DOCS as readonly string[]).includes(k));
  const docs = Object.fromEntries(keys.map((k) => [k, true])) as Partial<Record<TaskDoc, true>>;
  const level = sliced(r, r)
    ? committedPlan(db, r.part)
      ? "plan"
      : "card"
    : keys.length || r.size === null
      ? docsLevel(docs)
      : sizeLevel(r.size);
  const plan = r.size === null || level === "card" ? [] : levelDocs(level).map((n) => specPath(r.specDir, n));
  return { task: r.task, key: r.key, part: r.part, main: r.main === 1, plan };
}

// AC-B386: the stored card of a live part, the text that the task view shows. A PR run reads it, because no branch holds the card
// (part-session.md section 2.19). null: the part has no card.
export const liveCard = (db: Database, live: LiveTaskPart): string | null => liveDocs(db, live)?.docs.card || null;

function liveDocs(db: Database, live: LiveTaskPart) {
  const t = taskRow(db, live.task);
  const part = db
    .query(
      `SELECT p.id, p.ord, p.kind, p.keys_json, p.title, r.pr_id AS main FROM task_part p LEFT JOIN pull_request r ON r.id = p.pr
        WHERE p.id = $id`,
    )
    .get({ id: live.part }) as {
    id: number;
    ord: number;
    kind: PartKind;
    keys_json: string | null;
    title: string;
    main: number | null;
  } | null;
  const docs = t && part && partDocsOf(db, t, part);
  return docs ? { docs, main: part.main } : null;
}

// build-record.md section 14 A: the approved plan of a live part from task.docs_json, else its card. The cache of a submodule PR has no
// plan file. No branch holds the card, so it gets no head line.
export function storedPlan(db: Database, live: LiveTaskPart): ContextFile[] {
  const d = liveDocs(db, live);
  if (!d) return [];
  const head = `(As approved${d.main === null ? "" : `; the branch of PR #${d.main} may hold a newer copy`}.)\n\n`;
  return levelDocs(docsLevel(d.docs)).flatMap((n) => {
    const text = d.docs[n];
    return text ? [{ name: `${n}.md`, text: n === "card" ? text : head + text }] : [];
  });
}

// AC-B396: the refusal of Fix and of the Apply of a fix run on a live task PR.
export const taskPrText = (key: string) => `This PR belongs to task ${key}. Fix its comments from the Task view.`;

// ---------- PR comments of a task part (docs/plans/review-v2/ps6-ps7-plan.md section 4, PS6-B) ----------

// build-record.md section 15.1: a PR of a part whose comments the Task view handles. pr: the pull_request row. prId: its number on the
// forge.
export type PartPr = { pr: number; project: string; repo: string; prId: number };

const PART_PRS = `SELECT r.id AS pr, r.project, r.repo, r.pr_id AS prId
  FROM task_pr x JOIN pull_request r ON r.id = x.pr JOIN task_repo t ON t.id = x.task_repo
  WHERE x.part = $part AND r.state = 'OPEN' AND x.state NOT IN ('merged', 'declined') ORDER BY t.depth DESC, t.id`;

// The open PRs of the other repositories of a part, submodules deepest first, then its main PR. []: the part has no live main PR.
// early: before the main PR opens, the open PRs of the other repositories. A send still needs the main PR.
export function partPrs(db: Database, part: number, early = false): PartPr[] {
  const main = db
    .query("SELECT r.id AS pr, r.project, r.repo, r.pr_id AS prId FROM task_part p JOIN pull_request r ON r.id = p.pr WHERE p.id = $part")
    .get({ part }) as PartPr | null;
  const others = () => (db.query(PART_PRS).all({ part }) as PartPr[]).filter((r) => liveTaskPart(db, r.pr)?.part === part);
  if (!main) return early ? others() : [];
  const live = liveTaskPart(db, main.pr);
  return live?.main && live.part === part ? [...others(), main] : [];
}

// Item 8: the newest reply run of the PR. An instruct row of the part whose comments name that run sent it.
const SORT = {
  newest: `SELECT id FROM review_run WHERE pr = $pr AND kind = 'reply' AND status IN ('completed', 'incomplete') ORDER BY id DESC LIMIT 1`,
  sent: `SELECT 1 FROM task_step WHERE part = $part AND kind = 'instruct' AND (json_extract(detail_json, '$.instruct.comments.run') = $run
    OR EXISTS (SELECT 1 FROM json_each(detail_json, '$.instruct.comments.more') m WHERE json_extract(m.value, '$.run') = $run))`,
  items: `SELECT id, thread, body, payload_json FROM review_item
    WHERE run = $run AND kind = 'reply' AND status IN ('new', 'accepted') AND thread IS NOT NULL ORDER BY thread, id`,
  role: "SELECT my_role FROM pull_request WHERE id = $pr",
  turns: `SELECT comment_id AS id, root_id AS rootId, author_slug AS authorSlug, author_login AS authorLogin, created_at AS createdAt,
      tombstoned_at IS NOT NULL AS deleted, thread_resolved AS threadResolved FROM comment WHERE pr = $pr`,
  message: "SELECT author_name AS author, text FROM comment WHERE pr = $pr AND comment_id = $id",
  root: "SELECT anchor_json, excerpt_json FROM comment WHERE pr = $pr AND comment_id = $thread",
};

// The groups of a sort, by number. A thread without a group gets its own number after the highest group, in thread order.
export function groupsOf<T extends { group: number | null }>(threads: readonly T[]): { n: number; threads: T[] }[] {
  let next = Math.max(0, ...threads.map((t) => t.group ?? 0));
  const out = new Map<number, T[]>();
  for (const t of threads) {
    const n = t.group ?? ++next;
    out.set(n, [...(out.get(n) ?? []), t]);
  }
  return [...out].sort((a, b) => a[0] - b[0]).map(([n, list]) => ({ n, threads: list }));
}

// A thread of the sorted run: its open reply draft of that run. One draft per thread: the newest.
export type SortedThread = { thread: number; item: number; body: string; payload: ReplyPayload };

// The sorted run of a PR of a part that no comment run sent yet, with its open drafts. null: none.
export function sortedRun(db: Database, part: number, pr: number): { run: number; threads: SortedThread[] } | null {
  const r = db.query(SORT.newest).get({ pr }) as { id: number } | null;
  if (!r || db.query(SORT.sent).get({ part, run: r.id })) return null;
  const rows = db.query(SORT.items).all({ run: r.id }) as { id: number; thread: number; body: string; payload_json: string }[];
  const by = new Map<number, SortedThread>();
  for (const x of rows)
    by.set(x.thread, { thread: x.thread, item: x.id, body: x.body, payload: JSON.parse(x.payload_json) as ReplyPayload });
  return { run: r.id, threads: [...by.values()] };
}

// TaskPartDto.comments of one part. me: the user slug of the settings.
export function partComments(db: Database, part: { id: number }, me: string | null): TaskPartDto["comments"] {
  const prs = partPrs(db, part.id, true);
  return prs.length ? prs.map((p) => prComments(db, part.id, p, me)) : null;
}

function prComments(db: Database, part: number, at: PartPr, me: string | null): PartCommentsDto {
  const { pr, project, repo, prId } = at;
  const author = (db.query(SORT.role).get({ pr }) as { my_role: string } | null)?.my_role === "AUTHOR";
  type Row = Omit<TurnMsg, "deleted" | "threadResolved"> & { deleted: number; threadResolved: number };
  const rows = (db.query(SORT.turns).all({ pr }) as Row[]).map((m) => ({
    ...m,
    deleted: m.deleted === 1,
    threadResolved: m.threadResolved === 1,
  }));
  const threads = byThread(rows);
  // The newest message of another person, which the user decides on. null: the server deleted them all.
  const comment = (thread: number) => {
    const others = (threads.get(thread) ?? []).filter((m) => !isMe({ slug: m.authorSlug, login: m.authorLogin }, me));
    const id = newestLive(others)?.id;
    return id === undefined ? null : (db.query(SORT.message).get({ pr, id }) as { author: string; text: string } | null);
  };
  const yours = [...threads].filter(([, t]) => threadTurn(t, me, author) === "your");
  const current = currentDrafts(db, pr);
  const revs = revisions(db, pr);
  const answers = (d: ItemRow | undefined, last: number | undefined) =>
    !!d && (JSON.parse(d.payload_json) as ReplyPayload).replyTo === last;
  const fresh = yours.filter(([root, t]) => {
    const d = current.get(root);
    const last = newestLive(t)?.id;
    return !answers(d, last) && !answers(d && revs.get(d.id), last);
  }).length;
  const count = (status: ItemRow["status"]) => [...current.values()].filter((d) => d.status === status).length;
  const s = sortedRun(db, part, pr);
  const sorted = s && {
    run: s.run,
    groups: groupsOf(s.threads.map((t) => ({ ...t, group: t.payload.group ?? null }))).map((g) => ({
      n: g.n,
      threads: g.threads.map((t) => {
        const root = db.query(SORT.root).get({ pr, thread: t.thread }) as {
          anchor_json: string | null;
          excerpt_json: string | null;
        } | null;
        return {
          thread: t.thread,
          comment: comment(t.thread),
          place: threadPlace(root?.anchor_json ?? null, root?.excerpt_json ?? null).place,
          judgement: t.payload.judgement ?? null,
          verdict: replyVerdict(t.payload),
          proof: proofState(t.payload),
          at: t.payload.proof?.found ? `${t.payload.proof.path}:${t.payload.proof.line}` : null,
          basis: t.payload.basis ?? null,
          body: t.body,
          item: t.item,
        };
      }),
    })),
  };
  return { pr, project, repo, prId, turn: yours.length, sorted, accepted: count("accepted"), fresh, drafts: count("new") };
}

// ps6-ps7-plan.md section 3: the refusal of a part route that needs the main PR of a live task part.
export const NO_TASK_PR = "This part has no PR of the app.";
