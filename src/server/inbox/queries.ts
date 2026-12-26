// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Inbox reads and writes (plan G5). Unread: followed, not tombstoned (D8), and ack_version IS NULL OR ack_version < version.
import type { Database } from "bun:sqlite";
import type {
  Cause,
  ChangedFile,
  CheckpointDto,
  CheckpointReason,
  ClaimedEvent,
  ClaimedRun,
  CommentDto,
  CommitDto,
  ExcerptLine,
  FollowState,
  Group,
  JudgeChainDto,
  PrDetail,
  PrRow,
  PrTask,
} from "../../shared/dto";
import { mdSnippet } from "../../shared/outcome";
import { rowStatus } from "../../shared/task-status";
import { byThread, newestLive, type TurnMsg, threadTurn } from "../../shared/turn";
import type { Reviewer, Role, User } from "../../shared/types";
import { byArchive, byInbox } from "../../shared/views";
import { DESCRIPTION_COLUMNS, type DescriptionRow, descriptionStale } from "../review/description-head";
import { prReadRepos } from "../review/instructions";
import { OPEN_FINDINGS } from "../review/run-rows";
import { commentPart, liveTaskPart, takenThreads } from "../tasks/task-pr";
import { rowDto, type TaskRow, taskRow } from "../tasks/tasks";
import { BUILD_COLUMNS, type RawBuild, toBuild } from "./builds";
import { openDrafts, staleCount } from "./stale";
import { openItems, openReplies } from "./to-check";

const CLAIMED_TTL_MS = 30 * 86_400_000;
const UNREAD = "c.pr = p.id AND p.followed = 1 AND c.tombstoned_at IS NULL AND (c.ack_version IS NULL OR c.ack_version < c.version)";
const LISTED = "p.archived_at IS NULL AND (p.followed = 1 OR p.on_dashboard = 1)";
// The complement of LISTED, so each PR shows in one list (views.ts archived).
const ARCHIVED = "p.archived_at IS NOT NULL OR (p.followed = 0 AND p.on_dashboard = 0)";
// lr: web/review/model.ts latestReview. The condition is rereviewState without the brief checks: the run ended with a result, it was
// no Explain run, and the source head moved since.
export const hasResult = (r: string) =>
  `${r}.status <> 'running' AND ${r}.summary_json IS NOT NULL AND COALESCE(${r}.explain, ${r}.profile = 'explain') = 0`;
const REREVIEW = `${hasResult("lr")}
      AND p.source_head IS NOT NULL AND p.source_head <> lr.source_head`;
// Your newest posted review comment on PR p. The outbox checks the heads of a run post, but not of a reply (outbox.ts D14), so a reply
// proves no reviewed head.
const reviewPost = (col: string) => `(SELECT ${col} FROM post o JOIN review_run r ON r.id = o.run
  WHERE o.pr = p.id AND o.state = 'confirmed' AND o.kind <> 'reply' AND r.kind IN ('review', 'explain') ORDER BY o.id DESC LIMIT 1)`;
// The head of your last review of PR p: the newer one of that post and your verdict (docs/plans/diff-since-review.md section 3). ord 0 is
// the newest commit. The commit list can be older than source_head, so a head equal to source_head comes first.
const REVIEWED_HEAD = `(SELECT h.head FROM (SELECT ${reviewPost("r.source_head")} AS head, 0 AS pick UNION ALL SELECT p.last_reviewed_commit, 1) h
  LEFT JOIN pr_commit c ON c.pr = p.id AND c.hash = h.head WHERE h.head IS NOT NULL
  ORDER BY h.head IS NOT p.source_head, c.ord IS NULL, c.ord, h.pick LIMIT 1)`;
// Bitbucket has no re-request call. The one sign is that someone added you as a reviewer again after your post.
const ASKED_AGAIN = `EXISTS (SELECT 1 FROM event e WHERE e.pr = p.id AND e.kind = 'reviewer_added' AND e.created_at > ${reviewPost("o.created_at")})`;
// prototype/v3 snippet(): the default length.
const SNIPPET = 110;

// The rows, their comments, and their tasks in one scope. $id limits each query to one PR.
function scoped(scope: string) {
  const where = `(${scope}) AND ($id IS NULL OR p.id = $id)`;
  return {
    rows: `SELECT p.id, p.project, p.repo, p.pr_id, p.title, p.author_slug, p.author_name, p.my_role, p.state, p.my_status,
      ${REVIEWED_HEAD} AS last_reviewed, p.last_reviewed_commit, ${ASKED_AGAIN} AS asked_again, p.source_head, p.target_head, p.source_branch, p.target_branch, p.web_url, b.source_url AS source_branch_url, b.target_url AS target_branch_url, b.author_url,
      p.on_dashboard, p.followed, p.archived_at, p.reviewers_json, p.seen_at,
      (SELECT COUNT(*) FROM comment c WHERE ${UNREAD}) AS unread,
      MAX(COALESCE(p.updated_date, 0), COALESCE((SELECT MAX(c.updated_at) FROM comment c WHERE c.pr = p.id), 0)) AS last_activity,
      k.scope IS NOT NULL AS has_checkpoint, k.last_complete_at, k.incomplete_reason, k.last_error, ${BUILD_COLUMNS},
      ${REREVIEW} AS rereview, (SELECT NULLIF(pc.ord, 0) FROM pr_commit pc WHERE pc.pr = p.id AND pc.hash = lr.source_head) AS rereview_commits,
      lr.status = 'running' AS reviewing, (SELECT MAX(r.source_head = p.source_head) FROM review_run r
        WHERE r.pr = p.id AND r.kind = 'review' AND ${hasResult("r")}) AS reviewed_head,
      EXISTS (SELECT 1 FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.kind = 'review' AND s.item = 'review'
        AND r.source_head = p.source_head AND ${hasResult("r")}) AS task_reviewed
    FROM pull_request p LEFT JOIN sync_checkpoint k ON k.scope = 'pr:' || p.id LEFT JOIN pr_branch_link b ON b.pr = p.id
      LEFT JOIN pr_build pb ON pb.pr = p.id
      LEFT JOIN review_run lr ON lr.id = (SELECT r.id FROM review_run r WHERE r.pr = p.id AND r.kind = 'review'
        ORDER BY r.status IN ('cancelled', 'failed'), r.id DESC LIMIT 1)
    WHERE ${where}`,
    // One query for the comments of all PRs in the scope.
    turns: `SELECT c.pr, c.comment_id, c.root_id, c.author_slug, c.author_name, c.author_login, c.text, c.thread_resolved, c.created_at,
      c.tombstoned_at IS NOT NULL AS deleted, p.followed = 1 AND c.tombstoned_at IS NULL AND (c.ack_version IS NULL OR c.ack_version < c.version) AS unread
    FROM comment c JOIN pull_request p ON p.id = c.pr WHERE ${where}`,
    tasks: `SELECT t.pr, t.key, t.source, t.url FROM pr_task t JOIN pull_request p ON p.id = t.pr WHERE ${where} ORDER BY t.pr, t.ord`,
  };
}

type Scope = ReturnType<typeof scoped>;
// "any": the detail opens a PR of either list.
const SCOPE = { listed: scoped(LISTED), archived: scoped(ARCHIVED), any: scoped("1") };

// ClaimedRun.made. A revision of your draft is stored as discarded, so the reply count reads no status.
const MADE = `CASE r.kind
  WHEN 'reply' THEN (SELECT COUNT(*) FROM review_item i WHERE i.run = r.id AND i.kind = 'reply' AND (trim(i.body) <> ''
    OR json_extract(i.payload_json, '$.resolve') OR json_extract(i.payload_json, '$.resolveTick')))
  WHEN 'fix' THEN (SELECT COUNT(DISTINCT IIF(e.item IS NULL, 't' || e.thread, 'i' || e.item)) FROM fix_edit e WHERE e.run = r.id) END`;

const SQL = {
  comments: `SELECT comment_id, version, parent_id, root_id, author_slug, author_name, author_login, text, anchor_json, thread_resolved, created_at, updated_at,
      ack_version, tombstoned_at, severity, task_state, excerpt_json, thread_resolver_json, thread_resolved_at, orphaned_at
    FROM comment WHERE pr = $pr ORDER BY created_at, comment_id`,
  commits: "SELECT hash, message, author_name AS author, ts AS at FROM pr_commit WHERE pr = $pr ORDER BY ord",
  files: "SELECT path, src_path AS srcPath, type FROM pr_change WHERE pr = $pr ORDER BY path",
  // A2: the ack never rises above the stored version, and never falls.
  read: `UPDATE comment SET ack_version = MIN(version, $version)
    WHERE pr = $pr AND comment_id = $id AND (ack_version IS NULL OR ack_version < MIN(version, $version))`,
  follow: "UPDATE pull_request SET followed = $followed, archived_at = IIF($followed = 1, NULL, archived_at) WHERE id = $id",
  reviewTarget: "SELECT project, repo, pr_id, my_role, state FROM pull_request WHERE id = $id",
  myStatus: "UPDATE pull_request SET my_status = $status, last_reviewed_commit = $commit WHERE id = $id",
  archive: "UPDATE pull_request SET archived_at = IIF($archived = 1, COALESCE(archived_at, $now), NULL) WHERE id = $id",
  followState: "SELECT id, followed, archived_at FROM pull_request WHERE id = $id",
  seen: "UPDATE pull_request SET seen_at = $now WHERE id = $id",
  // Mark unread: the newest message of another author that UNREAD can count loses its ack. The app stores no ack time, so it cannot find
  // the messages of the last visit. The sync acks your own messages (reconcile.ts), so they never count. lower() folds A to Z, as isMe.
  unreadNewest: `UPDATE comment SET ack_version = NULL WHERE pr = $id AND comment_id = (
    SELECT c.comment_id FROM comment c JOIN pull_request p ON p.id = c.pr
    WHERE c.pr = $id AND p.followed = 1 AND c.tombstoned_at IS NULL AND lower(c.author_slug) <> lower($me)
      AND lower(COALESCE(c.author_login, '')) <> lower($me) ORDER BY c.updated_at DESC, c.comment_id DESC LIMIT 1)`,
  unseen: "UPDATE pull_request SET seen_at = NULL WHERE id = $id",
  prExists: "SELECT followed FROM pull_request WHERE id = $id",
  followKey: `INSERT INTO pull_request (project, repo, pr_id, followed, archived_at, initialized_at) VALUES ($project, $repo, $pr_id, 1, NULL, NULL)
    ON CONFLICT (project, repo, pr_id) DO UPDATE SET followed = 1, archived_at = NULL RETURNING id`,
  // One statement, so two concurrent claims never return the same event.
  claim: `UPDATE event SET claimed_at = $now WHERE claimed_at IS NULL
    RETURNING id, pr, kind, ref, created_at, digest,
      (SELECT project FROM pull_request WHERE id = event.pr) AS project, (SELECT repo FROM pull_request WHERE id = event.pr) AS repo,
      (SELECT pr_id FROM pull_request WHERE id = event.pr) AS pr_id, (SELECT title FROM pull_request WHERE id = event.pr) AS title,
      (SELECT event.kind IN ('run_finished', 'run_failed') OR (followed = 1 AND archived_at IS NULL) FROM pull_request WHERE id = event.pr) AS shown,
      IIF(event.kind IN ('run_finished', 'run_failed'), (SELECT json_object('kind', r.kind, 'rereview', r.since_head IS NOT NULL, 'status', r.status,
        'findings', ${OPEN_FINDINGS}, 'error', r.error_text, 'chain', json_extract(r.judge_json, '$.chain'), 'made', ${MADE}) FROM review_run r WHERE r.id = CAST(event.ref AS INTEGER)), NULL) AS run_json`,
  // What a finished Judge comments chain leaves for the user. An accepted reply, a reply that the chain drafted and the user posted, and
  // a resolved thread need no decision. last: the newest step.
  judgeWaits: `SELECT l.status, l.error_text AS error, (SELECT COUNT(DISTINCT e.thread) FROM fix_edit e WHERE e.run = $fix) AS fixes,
      (SELECT COUNT(*) FROM json_each($threads) t
        WHERE NOT EXISTS (SELECT 1 FROM fix_edit e WHERE e.run = $fix AND e.thread = t.value)
          AND NOT EXISTS (SELECT 1 FROM comment c WHERE c.pr = r.pr AND c.comment_id = t.value AND c.thread_resolved = 1)
          AND NOT EXISTS (SELECT 1 FROM review_item i JOIN review_run ir ON ir.id = i.run WHERE ir.pr = r.pr AND i.kind = 'reply'
            AND i.thread = t.value AND (i.status = 'accepted' OR (i.status = 'posted' AND i.run >= $root)))) AS decide
    FROM review_run r LEFT JOIN review_run l ON l.id = $last WHERE r.id = $root`,
  // ASKED_AGAIN reads the reviewer_added rows of the open PRs.
  cleanup: `DELETE FROM event WHERE claimed_at IS NOT NULL AND claimed_at < $cutoff
    AND (kind <> 'reviewer_added' OR (SELECT state FROM pull_request WHERE id = event.pr) IS NOT 'OPEN')`,
  // part_ready and spec_approved dedupe by their row, so their claimed rows stay until the task closes. After a restart, the newest
  // needs_you row gives the last wait (tasks/notify.ts), so it also stays until the task closes.
  cleanupTask: `DELETE FROM task_event WHERE claimed_at IS NOT NULL AND claimed_at < $cutoff
    AND ((SELECT closed_at FROM task WHERE id = task_event.task) IS NOT NULL
      OR (kind = 'needs_you' AND id < (SELECT MAX(e.id) FROM task_event e WHERE e.task = task_event.task AND e.kind = 'needs_you')))`,
  description: `SELECT p.description, ${DESCRIPTION_COLUMNS} FROM pull_request p WHERE p.id = $id`,
  // Plan v3 WP13: confirmed outbox rows link a remote comment to its source.
  posted: "SELECT remote_id, run IS NOT NULL AS run, kind FROM post WHERE pr = $pr AND state = 'confirmed' AND remote_id IS NOT NULL",
  reviewedHead: `SELECT ${REVIEWED_HEAD} AS head FROM pull_request p WHERE p.id = $id`,
  checkpoint: "SELECT last_complete_at, incomplete_reason, last_error FROM sync_checkpoint WHERE scope = $scope",
  part: "SELECT ord, kind FROM task_part WHERE id = $id",
};

type RawRow = RawBuild & {
  id: number;
  project: string;
  repo: string;
  pr_id: number;
  title: string | null;
  author_slug: string | null;
  author_name: string | null;
  my_role: Role | null;
  state: string | null;
  my_status: string | null;
  // REVIEWED_HEAD, not the column last_reviewed_commit.
  last_reviewed: string | null;
  last_reviewed_commit: string | null;
  asked_again: number;
  source_head: string | null;
  target_head: string | null;
  source_branch: string | null;
  target_branch: string | null;
  web_url: string | null;
  source_branch_url: string | null;
  target_branch_url: string | null;
  author_url: string | null;
  reviewers_json: string | null;
  seen_at: number | null;
  on_dashboard: number;
  followed: number;
  archived_at: number | null;
  unread: number;
  last_activity: number;
  has_checkpoint: number;
  last_complete_at: number | null;
  incomplete_reason: string | null;
  last_error: string | null;
  rereview: number | null;
  rereview_commits: number | null;
  reviewing: number | null;
  // null: no review result. 1: a result at the current head. 0: results at other heads only.
  reviewed_head: number | null;
  task_reviewed: number;
};

type TurnRow = {
  pr: number;
  comment_id: number;
  root_id: number;
  author_slug: string;
  author_name: string | null;
  author_login: string | null;
  text: string;
  thread_resolved: number;
  created_at: number;
  deleted: number;
  unread: number;
};
type Msg = TurnMsg & { authorName: string | null; text: string; unread: boolean };
type Turns = { yourTurn: number; cause: Cause | null; waitSince: number | null };

// prototype/v3 derive(): the cause is the newest unread your-turn thread, else the newest your-turn thread, else the newest unread thread.
function turnsOf(msgs: Msg[], me: string, prAuthor: boolean): Turns {
  type T = { root: number; msgs: Msg[]; last: Msg; unread: Msg | undefined };
  const your: T[] = [];
  const unread: T[] = [];
  let waitSince: number | null = null;
  for (const [root, t] of byThread(msgs)) {
    const last = newestLive(t);
    if (!last) continue;
    const first = t.filter((m) => m.unread).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)[0];
    const th = { root, msgs: t, last, unread: first };
    const turn = threadTurn(t, me, prAuthor);
    if (turn === "your") your.push(th);
    if (turn === "wait" && (waitSince === null || last.createdAt < waitSince)) waitSince = last.createdAt;
    if (first) unread.push(th);
  }
  const newest = (a: T, b: T) => b.last.createdAt - a.last.createdAt || b.last.id - a.last.id;
  const c = [...your.filter((t) => t.unread).sort(newest), ...your.sort(newest), ...unread.sort(newest)][0];
  return {
    yourTurn: your.length,
    cause: c
      ? {
          thread: c.root,
          msg: (c.unread ?? c.last).id,
          author: c.last.authorName ?? c.last.authorSlug,
          snippet: mdSnippet(c.last.text, SNIPPET),
        }
      : null,
    waitSince,
  };
}

// Your review of the PR of another person is due: the first one, or one for new commits. BRIEF.md section 7, "Review due".
function dueOf(r: RawRow): "review" | "commits" | null {
  if (r.state !== "OPEN" || r.my_role !== "REVIEWER") return null;
  if (r.my_status === "UNAPPROVED" && (!r.last_reviewed || r.asked_again)) return "review";
  // Without a commit from Bitbucket, no head tells what the status covers. An older post would then make the review due for ever.
  if (r.my_status !== "UNAPPROVED" && !r.last_reviewed_commit) return null;
  return r.last_reviewed && r.last_reviewed !== r.source_head ? "commits" : null;
}

function toReviewOf(r: RawRow, liveTask: boolean): PrRow["toReview"] {
  const counts = r.state === "OPEN" && (r.my_role === "AUTHOR" || dueOf(r) !== null);
  if (!counts || !r.source_head || !r.target_head || r.reviewing || r.reviewed_head) return null;
  return { kind: r.reviewed_head === null ? "review" : "rereview", taskReviewed: liveTask && r.task_reviewed === 1 };
}

// prototype/v3 derive() p.group. D1: a closed PR keeps a your-turn or unread reason. "triage" needs review drafts (M2).
function groupOf(r: RawRow, t: Turns): Group {
  const closed = r.state === "MERGED" || r.state === "DECLINED";
  if (t.yourTurn) return "your";
  if (closed) return r.unread ? "comments" : "closed";
  const due = dueOf(r);
  if (due) return due;
  if (r.unread) return "comments";
  // User decision 2026-11-26: my open PR is not done while it waits for review.
  return t.waitSince !== null || (r.state === "OPEN" && r.my_role === "AUTHOR") ? "waiting" : "quiet";
}

type RawCheckpoint = { last_complete_at: number | null; incomplete_reason: string | null; last_error: string | null };

const toCheckpoint = (k: RawCheckpoint): CheckpointDto => ({
  lastCompleteAt: k.last_complete_at,
  reason: k.incomplete_reason as CheckpointReason | null,
  error: k.last_error,
});

type TaskLineStatus = Pick<NonNullable<PrRow["taskLine"]>, "status" | "needsYou" | "parts">;

// PrRow.taskLine. byTask: the status of each task, so one list reads each task once.
function taskLineOf(db: Database, pr: number, me: string | null, byTask: Map<number, TaskLineStatus>): PrRow["taskLine"] {
  const live = liveTaskPart(db, pr);
  if (!live) return null;
  let s = byTask.get(live.task);
  if (!s) {
    // liveTaskPart joins the task row, so it exists.
    const row = rowDto(db, taskRow(db, live.task) as TaskRow, me);
    const st = rowStatus(row);
    s = { status: st.text, needsYou: st.needsYou, parts: row.progress.parts };
    byTask.set(live.task, s);
  }
  const p = db.query(SQL.part).get({ id: live.part }) as { ord: number; kind: string };
  return { task: live.task, key: live.key, part: p.kind === "spec" ? null : p.ord, ...s };
}

type Counts = Pick<PrRow, "staleDrafts" | "toCheck">;

const toRow = (r: RawRow, t: Turns, tasks: PrTask[], counts: Counts, taskLine: PrRow["taskLine"]): PrRow => ({
  id: r.id,
  project: r.project,
  repo: r.repo,
  prId: r.pr_id,
  title: r.title,
  authorSlug: r.author_slug,
  authorName: r.author_name,
  role: r.my_role,
  state: r.state,
  status: r.my_status,
  sourceBranch: r.source_branch,
  targetBranch: r.target_branch,
  webUrl: r.web_url,
  sourceBranchUrl: r.source_branch_url,
  targetBranchUrl: r.target_branch_url,
  authorUrl: r.author_url,
  synced: r.source_head !== null && r.target_head !== null,
  reviewers:
    r.reviewers_json === null
      ? []
      : (JSON.parse(r.reviewers_json) as (Omit<Reviewer, "login"> & { login?: string })[]).map((x) => ({ ...x, login: x.login ?? null })),
  onDashboard: r.on_dashboard === 1,
  followed: r.followed === 1,
  archivedAt: r.archived_at,
  unread: r.unread,
  group: groupOf(r, t),
  yourTurn: t.yourTurn,
  ...counts,
  cause: t.cause,
  waitSince: t.waitSince,
  seenAt: r.seen_at,
  tasks,
  taskLine,
  lastActivity: r.last_activity,
  checkpoint: r.has_checkpoint ? toCheckpoint(r) : null,
  build: toBuild(r, r.source_head),
  rereview: r.rereview ? { commits: r.rereview_commits } : null,
  toReview: toReviewOf(r, taskLine !== null),
});

function selectRows(db: Database, me: string, sql: Scope, id: number | null): PrRow[] {
  const msgs = new Map<number, Msg[]>();
  for (const c of db.query(sql.turns).all({ id }) as TurnRow[]) {
    const m: Msg = {
      id: c.comment_id,
      rootId: c.root_id,
      authorSlug: c.author_slug,
      authorName: c.author_name,
      authorLogin: c.author_login,
      createdAt: c.created_at,
      deleted: c.deleted === 1,
      threadResolved: c.thread_resolved === 1,
      text: c.text,
      unread: c.unread === 1,
    };
    const list = msgs.get(c.pr);
    if (list) list.push(m);
    else msgs.set(c.pr, [m]);
  }
  const tasks = Map.groupBy(db.query(sql.tasks).all({ id }) as (PrTask & { pr: number })[], (t) => t.pr);
  const drafts = openDrafts(db, id);
  const items = openItems(db, id);
  const byTask = new Map<number, TaskLineStatus>();
  return (db.query(sql.rows).all({ id }) as RawRow[]).map((r) => {
    const open = drafts.get(r.id) ?? [];
    // The task counts the drafts that it takes, so the row and the PR leave them out.
    const taken = open.length ? takenThreads(db, r.id, me)?.threads : undefined;
    const replies = open.filter((d) => !taken?.has(d.thread as number));
    const threads = byThread(msgs.get(r.id) ?? []);
    return toRow(
      r,
      turnsOf(msgs.get(r.id) ?? [], me, r.my_role === "AUTHOR"),
      (tasks.get(r.id) ?? []).map(({ key, source, url }) => ({ key, source, url })),
      { staleDrafts: staleCount(replies, threads), toCheck: (items.get(r.id) ?? 0) + openReplies(replies, threads) },
      taskLineOf(db, r.id, me, byTask),
    );
  });
}

export function listPrs(db: Database, me: string): PrRow[] {
  return selectRows(db, me, SCOPE.listed, null).sort(byInbox);
}

export function listArchived(db: Database, me: string): PrRow[] {
  return selectRows(db, me, SCOPE.archived, null).sort(byArchive);
}

export const reviewedHead = (db: Database, id: number) =>
  (db.query(SQL.reviewedHead).get({ id }) as { head: string | null } | null)?.head ?? null;

// null for an unknown PR. An archived PR opens from the Archive view.
export function prDetail(db: Database, me: string, id: number): PrDetail | null {
  const pr = selectRows(db, me, SCOPE.any, id)[0];
  if (!pr) return null;
  type Raw = {
    comment_id: number;
    version: number;
    parent_id: number | null;
    root_id: number;
    author_slug: string;
    author_name: string | null;
    author_login: string | null;
    text: string;
    anchor_json: string | null;
    thread_resolved: number;
    created_at: number;
    updated_at: number;
    ack_version: number | null;
    tombstoned_at: number | null;
    severity: string | null;
    task_state: string | null;
    excerpt_json: string | null;
    thread_resolver_json: string | null;
    thread_resolved_at: number | null;
    orphaned_at: number | null;
  };
  const posted = new Map(
    (db.query(SQL.posted).all({ pr: id }) as { remote_id: number; run: number; kind: string }[]).map(
      (p) => [p.remote_id, !p.run ? "reply" : p.kind === "reply" ? "draft" : "run"] as const,
    ),
  );
  const comments = (db.query(SQL.comments).all({ pr: id }) as Raw[]).map((c): CommentDto => {
    const deleted = c.tombstoned_at !== null;
    const by = posted.get(c.comment_id);
    return {
      id: c.comment_id,
      version: c.version,
      parentId: c.parent_id,
      rootId: c.root_id,
      authorSlug: c.author_slug,
      authorName: c.author_name,
      authorLogin: c.author_login,
      text: deleted ? null : c.text,
      anchor: c.anchor_json === null ? null : JSON.parse(c.anchor_json),
      threadResolved: c.thread_resolved === 1,
      ...(c.thread_resolved === 1 && c.thread_resolver_json !== null && { resolver: JSON.parse(c.thread_resolver_json) as User }),
      ...(c.thread_resolved === 1 && c.thread_resolved_at !== null && { resolvedAt: c.thread_resolved_at }),
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      unread: pr.followed && !deleted && (c.ack_version === null || c.ack_version < c.version),
      deleted,
      ...(c.excerpt_json !== null && { excerpt: JSON.parse(c.excerpt_json) as ExcerptLine[] }),
      ...(c.orphaned_at !== null && { orphanedAt: c.orphaned_at }),
      // Gate v3 U14: a task is a BLOCKER comment. RESOLVED marks it done.
      ...(c.severity === "BLOCKER" && { task: c.task_state === "RESOLVED" ? "done" : "open" }),
      ...(by && { posted: by }),
    };
  });
  const d = db.query(SQL.description).get({ id }) as DescriptionRow & { description: string | null };
  const commits = db.query(SQL.commits).all({ pr: id }) as CommitDto[];
  const files = db.query(SQL.files).all({ pr: id }) as ChangedFile[];
  const live = commentPart(db, id);
  const taken = live && takenThreads(db, id, me);
  const takes = taken && { threads: [...taken.threads], waits: taken.waits };
  const task = live && { id: live.task, key: live.key, part: live.part, takes };
  const read = prReadRepos(db, { id, project: pr.project, repo: pr.repo });
  return {
    pr,
    description: d.description,
    sourceHead: d.source_head,
    reviewedHead: pr.role === "AUTHOR" ? null : reviewedHead(db, id),
    descriptionStale: descriptionStale(d),
    comments,
    files,
    commits,
    task,
    read,
  };
}

// null for an unknown PR.
export function markSeen(db: Database, id: number, now: number): { id: number; seenAt: number } | null {
  return db.query(SQL.seen).run({ id, now }).changes ? { id, seenAt: now } : null;
}

// Mark unread: the seen time goes back to never, and the newest message of another author is unread again. null: no such PR. "none": the
// PR is not followed or has no message of another author, so no message can be unread.
export function markUnread(db: Database, id: number, me: string): { id: number; seenAt: null } | null | "none" {
  return db.transaction(() => {
    const pr = db.query(SQL.prExists).get({ id }) as { followed: number } | null;
    if (!pr) return null;
    if (!db.query(SQL.unreadNewest).run({ id, me }).changes) return "none";
    db.query(SQL.unseen).run({ id });
    return { id, seenAt: null };
  })();
}

export function markRead(db: Database, pr: number, items: { id: number; version: number }[]): number {
  return db.transaction(() => {
    let changed = 0;
    const q = db.query(SQL.read);
    for (const it of items) changed += q.run({ pr, id: it.id, version: it.version }).changes;
    return changed;
  })();
}

function followState(db: Database, id: number): FollowState | null {
  const r = db.query(SQL.followState).get({ id }) as { id: number; followed: number; archived_at: number | null } | null;
  return r && { id: r.id, followed: r.followed === 1, archivedAt: r.archived_at };
}

// Follow also clears archived_at. The sync engine clears initialized_at of unwatched PRs itself.
export function setFollowed(db: Database, id: number, followed: boolean): FollowState | null {
  db.query(SQL.follow).run({ id, followed: followed ? 1 : 0 });
  return followState(db, id);
}

export type ReviewTarget = { project: string; repo: string; pr_id: number; my_role: string | null; state: string | null };

export const reviewTarget = (db: Database, id: number) => db.query(SQL.reviewTarget).get({ id }) as ReviewTarget | null;

// The status and its commit that Bitbucket reported after a review status change. The next sync writes the full reviewer list.
export function setMyStatus(db: Database, id: number, status: string | null, commit: string | null): void {
  db.query(SQL.myStatus).run({ id, status, commit });
}

export function setArchived(db: Database, id: number, archived: boolean, now: number): FollowState | null {
  db.query(SQL.archive).run({ id, archived: archived ? 1 : 0, now });
  return followState(db, id);
}

export function followKey(db: Database, key: { project: string; repo: string; pr_id: number }): FollowState {
  const { id } = db.query(SQL.followKey).get(key) as { id: number };
  return followState(db, id) as FollowState;
}

type RawRun = Omit<ClaimedRun, "rereview" | "made"> & { rereview: number; chain: JudgeChainDto | null; made: number | null };

// ref: the ID of the run. chain: the record of a Judge comments chain. Its last step gives the reason of an early end.
function runOf(db: Database, ref: number, { chain, made, ...r }: RawRun): ClaimedRun {
  const run = { ...r, rereview: r.rereview === 1 };
  if (!chain) return made === null ? run : { ...run, made };
  const last = db.query(SQL.judgeWaits).get({
    root: ref,
    last: chain.runs.fix ?? chain.runs.second ?? ref,
    fix: chain.runs.fix,
    threads: JSON.stringify(chain.threads),
  }) as { status: string | null; error: string | null; fixes: number; decide: number };
  const none = chain.notJudged.length === chain.threads.length;
  const error = chain.stopped ?? (last.status === "failed" ? last.error : null) ?? (none ? (chain.notJudged[0]?.reason ?? null) : null);
  const status = none ? "failed" : error ? "incomplete" : "completed";
  return { ...run, kind: "judge", status, error, judge: { fixes: last.fixes, decide: last.decide } };
}

export function claimEvents(db: Database, now: number): ClaimedEvent[] {
  type Raw = Omit<ClaimedEvent, "createdAt" | "digest" | "prId" | "run"> & {
    created_at: number;
    digest: number;
    pr_id: number;
    shown: number;
    run_json: string | null;
  };
  // Events of archived or unfollowed PRs stay claimed, so they never notify later. A run that the user started always notifies.
  return (db.query(SQL.claim).all({ now }) as Raw[])
    .filter((e) => e.shown === 1)
    .map(({ created_at, digest, pr_id, shown: _, run_json, ...e }) => {
      const out: ClaimedEvent = { ...e, createdAt: created_at, digest: digest === 1, prId: pr_id };
      if (e.kind === "run_finished" || e.kind === "run_failed")
        out.run = run_json === null ? null : runOf(db, Number(e.ref), JSON.parse(run_json));
      return out;
    })
    .sort((a, b) => a.id - b.id);
}

export function cleanupEvents(db: Database, now: number) {
  db.query(SQL.cleanup).run({ cutoff: now - CLAIMED_TTL_MS });
  db.query(SQL.cleanupTask).run({ cutoff: now - CLAIMED_TTL_MS });
}

export function dashboardCheckpoint(db: Database): CheckpointDto | null {
  const k = db.query(SQL.checkpoint).get({ scope: "dashboard" }) as RawCheckpoint | null;
  return k && toCheckpoint(k);
}
