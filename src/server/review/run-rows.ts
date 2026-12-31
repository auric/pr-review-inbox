// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The stored form of review runs and items (jobs.ts): the rows, the SQL, and the DTOs that the routes send.
import type { Database } from "bun:sqlite";
import type { ConsultGroup, SessionMode } from "../../shared/consult";
import type { DiffRowDto, FixEditDto, ReviewItemDto, RunDto, RunKind, RunSetup, RunSummary, RunUsage } from "../../shared/dto";
import type { AnchoredFinding, Question, ReplyPayload } from "../../shared/review";
import type { RunErrorKind, RunStatus } from "../../shared/run-log";
import { textBytes } from "../../shared/task";
import type { Comment, ExcerptLine, PullRequest } from "../../shared/types";
import { FORMER_NAMES } from "./catalog";
import { runEffort } from "./defaults";

export type PrRow = {
  id: number;
  project: string;
  repo: string;
  pr_id: number;
  title: string | null;
  description: string | null;
  author_slug: string | null;
  author_name: string | null;
  my_role: string | null;
  state: string | null;
  pr_version: number | null;
  source_head: string | null;
  target_head: string | null;
  source_branch: string | null;
  target_branch: string | null;
  web_url: string | null;
  updated_date: number | null;
  description_ask: string | null;
};

export type Heads = PrRow & { source_head: string; target_head: string };

export type RunRow = {
  id: number;
  pr: number;
  kind: RunDto["kind"];
  profile: string;
  // null for runs made before M4.
  profile_name: string | null;
  explain: number | null;
  note: string;
  source_head: string;
  target_head: string;
  merge_base: string | null;
  fetch_via: RunDto["via"];
  status: RunStatus;
  error_kind: RunErrorKind | null;
  error_text: string | null;
  session_id: string | null;
  cli_version: string | null;
  model: string | null;
  effort: string | null;
  effort_default: string | null;
  usage_json: string | null;
  summary_json: string | null;
  has_raw: number;
  log_cleared_at: number | null;
  started_at: number;
  finished_at: number | null;
  pr_source: string | null;
  pr_target: string | null;
  since_head: string | null;
  range_base: string | null;
  question: string | null;
  answer: string | null;
  // A fix run only: the thread notes.
  fix_json: string | null;
  // null for runs made before Release 3.
  tasks_json: string | null;
  // null for runs made before project instructions.
  instructions_json: string | null;
  // null for runs made before the run skills were stored.
  skills_json: string | null;
  // null for runs made before WP-RP0, and for runs that read no related context.
  related_json: string | null;
  // A session run only: SessionRecord.
  consult_json: string | null;
  // An ask run only: the ask run that it follows (docs/plans/review-v2/spec.md section 2.15).
  parent_run: number | null;
  // The run key. The parts after the profile revision name the threads and findings of a reply or fix run (againOf).
  idem_key: string;
  // A step of a Judge comments chain: RunDto.judge. null: no chain step, or a run from before migration 072 (summary_json has it).
  judge_json: string | null;
  // The option "Then propose fixes" of the chain that the run belongs to. null: no chain step.
  chain_fix: number | null;
  // A follow-up fix run only: FixInput. null: any other run, or a run from before migration 073.
  fix_input_json: string | null;
  // A fix run only: the fix_commit row that it read (docs/plans/judge-feedback.md section 4.3). null: the PR head.
  fix_base: number | null;
  // A review run only: RunSetup. null: the run used its profile as it was.
  setup_json: string | null;
  findings: number;
};

// review_run.fix_input_json of a follow-up fix run (docs/plans/judge-feedback.md section 4.2). output: the pasted text, "" for none.
// base: the head that the run reads: the PR head, or the cache commit of FixBase.
export type FixInput = { text: string; output: string; threads: number[]; findings: number[]; anyway: boolean; base: string };

// docs/plans/session-consult.md part C. path: the transcript; it stays on the server and out of the database. prompt: the text of
// part A with SESSION_RULES. snapshot: the item keys of the text at the start, for the change check of the preview.
// Part D: mode fix also proposes edits. asked: the IDs of the items in the text that need a verdict. tag: the tag suffix of prompt.
export type SessionStart = {
  path: string;
  id: string;
  title: string | null;
  bytes: number;
  prompt: string;
  tag: string;
  snapshot: Record<string, string>;
  groups: ConsultGroup[];
  items: number;
  textBytes: number;
  mode: SessionMode;
  asked: string[];
  // docs/plans/judge-comments.md: profile: the ID of the profile that the run records. Absent: the default profile. proof: its
  // variant "judge-proof" is on.
  profile?: string;
  proof?: boolean;
};
// consult_json of a session run. No transcript text. mode: absent before part D. A fix run that an import made from the proposal of a
// session run (consult.ts) holds a copy with run: the session run, and paste: the consult run of the import.
export type SessionRecord = Omit<SessionStart, "path" | "prompt" | "tag" | "id" | "asked" | "mode" | "profile"> & {
  session: string;
  tokens: number;
  mode?: SessionMode;
  run?: number;
  paste?: number;
};

export type ItemRow = {
  id: number;
  run: number;
  kind: ReviewItemDto["kind"];
  payload_json: string;
  body: string;
  path: string | null;
  side: "new" | "old" | null;
  line: number | null;
  line_end: number | null;
  anchor_state: AnchoredFinding["anchor"]["state"] | null;
  excerpt_json: string | null;
  status: ReviewItemDto["status"];
  revision: number;
  edited: number;
  // Reply items only: the root comment ID.
  thread: number | null;
  // RUN_COLS. A reply DTO gets drafted only from a row that selects them.
  run_kind?: RunKind;
  run_started?: number;
  run_finished?: number | null;
  run_head?: string;
};
export type NewItem = Omit<ItemRow, "id" | "run" | "revision" | "run_kind" | "run_started" | "run_finished" | "run_head">;
// The run of an item row, joined as r. Every SQL that builds a reply DTO selects them, because the client replaces its cached
// item with the DTO of an item action.
export const RUN_COLS = "r.kind AS run_kind, r.started_at AS run_started, r.finished_at AS run_finished, r.source_head AS run_head";

// A finding of a fix run (SQL.fixFinding).
export type FindingRow = ItemRow & { run_pr: number; run_head: string; run_base: string | null; copy: number | null };

export const NO_ANCHOR = { path: null, side: null, line: null, line_end: null, anchor_state: null, excerpt_json: null } as const;

// docs/plans/review-v2/spec.md section 2.2: a revision of a finding (payload revises) is no finding of its own. The item is joined as i.
export const NOT_REVISION = "json_extract(i.payload_json, '$.revises') IS NULL";
// The open findings of review_run r. RunDto.findings and the run notifications count them.
export const OPEN_FINDINGS = `(SELECT COUNT(*) FROM review_item i WHERE i.run = r.id AND i.kind = 'finding'
        AND COALESCE(json_extract(i.payload_json, '$.carried.verdict'), 'open') = 'open'
        AND COALESCE(json_extract(i.payload_json, '$.discardedBy'), '') <> 'verify' AND ${NOT_REVISION})`;

export const SQL = {
  pr: `SELECT id, project, repo, pr_id, title, description, author_slug, author_name, my_role, state, pr_version, source_head, target_head, source_branch,
      target_branch, web_url, updated_date, (SELECT ask FROM pr_description WHERE pr = pull_request.id) AS description_ask
      FROM pull_request WHERE id = $id`,
  comments: `SELECT comment_id, version, parent_id, root_id, author_slug, author_name, author_login, text, anchor_json, thread_resolved, created_at,
      updated_at, excerpt_json, severity, task_state FROM comment WHERE pr = $pr AND tombstoned_at IS NULL`,
  tasks: "SELECT key, source, url FROM pr_task WHERE pr = $pr ORDER BY ord",
  brief: "SELECT note, profile, updated_at FROM pr_brief WHERE pr = $pr",
  saveBrief: `INSERT INTO pr_brief (pr, note, profile, updated_at) VALUES ($pr, $note, $profile, $now)
    ON CONFLICT (pr) DO UPDATE SET note = excluded.note, profile = excluded.profile, updated_at = excluded.updated_at`,
  // model: the --model value until the init event gives the model that ran.
  // item: the finding of a discuss run (docs/plans/review-v2/spec.md section 2.2).
  insert: `INSERT INTO review_run (pr, kind, profile, profile_name, profile_revision, explain, note, idem_key, source_head, target_head, status, started_at,
      since_head, question, tasks_json, model, effort, effort_default, prompt_version, parent_run, item)
    VALUES ($pr, $kind, $profile, $profile_name, $profile_revision, $explain, $note, $key, $source, $target, 'running', $now, $since, $question, $tasks,
      $model, $effort, $effort_default, $prompt_version, $parent, $item)
    RETURNING id`,
  // Plan r3 Feature C: the fetched tasks at the start of a run, in the order of task.md.
  fetched: "SELECT key, fetched_at AS fetchedAt FROM task_context WHERE pr = $pr ORDER BY key",
  // docs/plans/review-v2/jira-context.md section 4.1: the fetched tasks after the reads at the run start (AC-JC11).
  setTasks: "UPDATE review_run SET tasks_json = $tasks WHERE id = $id",
  run: `SELECT r.id, r.pr, r.kind, r.profile, r.profile_name, r.explain, r.note, r.source_head, r.target_head, r.merge_base, r.fetch_via, r.status, r.error_kind, r.error_text,
      r.session_id, r.cli_version, r.model, r.effort, r.effort_default, r.usage_json, r.summary_json, r.raw_output IS NOT NULL AS has_raw, r.log_cleared_at, r.started_at, r.finished_at,
      p.source_head AS pr_source, p.target_head AS pr_target, r.since_head, r.range_base, r.question, r.answer, r.fix_json, r.tasks_json, r.instructions_json, r.skills_json,
      r.consult_json, r.related_json, r.parent_run, r.judge_json, r.fix_input_json, r.fix_base, r.setup_json, r.idem_key,
      (SELECT json_extract(j.judge_json, '$.chain.fix') FROM review_run j WHERE j.id = json_extract(r.judge_json, '$.root')) AS chain_fix,
      ${OPEN_FINDINGS} AS findings
    FROM review_run r JOIN pull_request p ON p.id = r.pr`,
  workspace: "UPDATE review_run SET merge_base = $base, range_base = $range, fetch_via = $via WHERE id = $id",
  instructions: "UPDATE review_run SET instructions_json = $json WHERE id = $id",
  skills: "UPDATE review_run SET skills_json = $json WHERE id = $id",
  related: "UPDATE review_run SET related_json = $json WHERE id = $id",
  setup: "UPDATE review_run SET setup_json = $json WHERE id = $id",
  fixInput: "UPDATE review_run SET fix_input_json = $json WHERE id = $id",
  end: `UPDATE review_run SET status = $status, error_kind = $kind, error_text = $text, session_id = $session, cli_version = $cli, model = COALESCE($model, model),
      effort_default = CASE WHEN $init_effort THEN $effort_default ELSE effort_default END, usage_json = $usage, summary_json = $summary, answer = $answer, fix_json = $fix,
      explain_json = $explain, describe_json = $describe, raw_output = $raw, finished_at = $now
    WHERE id = $id AND status = 'running'`,
  fixEdit: `INSERT INTO fix_edit (run, ord, thread, item, path, old, new, start, rows_json)
    VALUES ($run, $ord, $thread, $item, $path, $old, $new, $start, $rows)`,
  fixEdits: "SELECT id, thread, item, path, rows_json FROM fix_edit WHERE run = $run ORDER BY ord",
  // A finding of a fix run with the heads of its run. copy: the newest re-review copy of the finding.
  fixFinding: `SELECT i.*, r.pr AS run_pr, r.source_head AS run_head, r.merge_base AS run_base,
      (SELECT MAX(c.id) FROM review_item c WHERE c.kind = 'finding' AND json_extract(c.payload_json, '$.carried.from') = i.id) AS copy
    FROM review_item i JOIN review_run r ON r.id = i.run WHERE i.id = $id`,
  fixCommits: "SELECT c.*, p.pr_id FROM fix_commit c JOIN pull_request p ON p.id = c.pr WHERE c.run = $run ORDER BY c.id",
  fixInputOf: "SELECT fix_input_json FROM review_run WHERE id = $id AND pr = $pr AND kind = 'fix' AND fix_input_json IS NOT NULL",
  fixBase: "UPDATE review_run SET fix_base = $base WHERE id = $id",
  // The follow-ups do not count, so they never push the fix that they are about out of view. A run with a live commit always stays: its
  // fix card has the Undo.
  fixes: `WHERE r.pr = $pr AND r.kind = 'fix' AND (
      r.id >= COALESCE((SELECT n.id FROM review_run n WHERE n.pr = $pr AND n.kind = 'fix' AND n.fix_input_json IS NULL
        ORDER BY n.id DESC LIMIT 1 OFFSET 9), 0)
      OR EXISTS (SELECT 1 FROM fix_commit c WHERE c.run = r.id AND c.state <> 'undone')) ORDER BY r.id DESC`,
  // A run that was running at the last stop has no process now.
  recover: `UPDATE review_run SET status = 'failed', error_kind = 'restart', error_text = $text, raw_output = COALESCE(raw_output, $text),
      finished_at = $now WHERE status = 'running'`,
  event: `INSERT INTO run_event (run, id, seq, parent, tool, target, status, note, agent, model, tokens, builtin, started_at, ended_at)
    VALUES ($run, $id, $seq, $parent, $tool, $target, $status, $note, $agent, $model, $tokens, $builtin, $started, $ended)
    ON CONFLICT (run, id) DO UPDATE SET status = excluded.status, note = excluded.note, agent = excluded.agent, model = excluded.model,
      tokens = excluded.tokens, ended_at = excluded.ended_at`,
  events: `SELECT id, seq, parent, tool, target, status, note, agent, model, tokens, builtin, started_at AS startedAt, ended_at AS endedAt
    FROM run_event WHERE run = $run ORDER BY seq`,
  item: `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, line_end, anchor_state, excerpt_json, status, thread, edited)
    VALUES ($run, $kind, $payload_json, $body, $path, $side, $line, $line_end, $anchor_state, $excerpt_json, $status, $thread, $edited)`,
  // docs/plans/review-v2/spec.md section 1.8: the item that a duplicate verdict names.
  duplicateOf: "UPDATE review_item SET payload_json = json_set(payload_json, '$.verify.duplicateOf', $target) WHERE id = $id",
  items: `SELECT i.*, ${RUN_COLS} FROM review_item i JOIN review_run r ON r.id = i.run WHERE i.run = $run ORDER BY i.id`,
  itemById: "SELECT * FROM review_item WHERE id = $id",
  // Plan r2 S-RR. An Explain run has no findings. A run from before M4 has no explain value.
  baseRun: `WHERE r.pr = $pr AND r.kind = 'review' AND r.status IN ('completed', 'incomplete') AND COALESCE(r.explain, r.profile = 'explain') = 0
    ORDER BY r.id DESC LIMIT 1`,
  // docs/plans/review-v2/stale-drafts.md F2: also the accepted items of the earlier review runs. run_head, run_base: the heads that
  // the lines of the item count on.
  carry: `SELECT i.*, r.source_head AS run_head, r.merge_base AS run_base FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.kind IN ('finding', 'question') AND ((i.run = $base AND i.status IN ('new', 'accepted'))
      OR (i.status = 'accepted' AND i.run IN (SELECT id FROM review_run WHERE pr = $pr AND kind = 'review' AND id < $base)))
    ORDER BY i.id`,
  // An inline post holds one finding. Its confirmed comment starts the thread. The newest findings come first.
  posted: `SELECT i.*, p.remote_id AS root, r.source_head AS run_head, r.merge_base AS run_base FROM review_item i
    JOIN review_run r ON r.id = i.run
    JOIN post p ON p.pr = r.pr AND p.kind = 'inline' AND p.state = 'confirmed' AND p.remote_id IS NOT NULL
      AND json_extract(p.items_json, '$[0].id') = i.id
    JOIN comment c ON c.pr = r.pr AND c.comment_id = p.remote_id AND c.parent_id IS NULL AND c.tombstoned_at IS NULL AND c.thread_resolved = 0
    WHERE r.pr = $pr AND i.kind = 'finding' AND i.status = 'posted' ORDER BY i.id DESC LIMIT $limit`,
  // A copy has a higher ID than its source, so rereview.ts copyOf ends.
  copyOf: `SELECT c.id FROM review_item i JOIN review_item c ON c.kind = i.kind AND c.id > i.id
    AND json_extract(c.payload_json, '$.carried.from') = i.id WHERE i.id = $id AND i.kind IN ('finding', 'question') AND i.status = 'discarded'
    ORDER BY c.id DESC LIMIT 1`,
  // The copy in the re-review replaces the source.
  carried: "UPDATE review_item SET status = 'discarded', revision = revision + 1 WHERE id = $id",
  // Deleted messages too: the turn rule reads them.
  turns: `SELECT comment_id AS id, root_id AS rootId, author_slug AS authorSlug, author_login AS authorLogin, created_at AS createdAt,
      tombstoned_at IS NOT NULL AS deleted, thread_resolved AS threadResolved FROM comment WHERE pr = $pr`,
  // SQL.run joins the PR, so the routes of PR runs give 404 for a task run. raw follows them.
  raw: "SELECT raw_output FROM review_run WHERE id = $id AND pr IS NOT NULL",
  asks: "WHERE r.pr = $pr AND r.kind = 'ask' ORDER BY r.id DESC LIMIT 20",
  // docs/plans/review-v2/spec.md section 3.2: the newest explain run, and the newest one with a result. $key: any key, or one run key.
  explainNewest: "WHERE r.pr = $pr AND r.kind = 'explain' ORDER BY r.id DESC LIMIT 1",
  explainDone: `WHERE r.pr = $pr AND r.kind = 'explain' AND r.status IN ('completed', 'incomplete') AND r.explain_json IS NOT NULL
    AND ($key IS NULL OR r.idem_key = $key) ORDER BY r.id DESC LIMIT 1`,
  explainJson: "SELECT explain_json FROM review_run WHERE id = $id",
  // Write description: the newest describe run, its result, and the end of its proposal.
  describeNewest: "WHERE r.pr = $pr AND r.kind = 'describe' ORDER BY r.id DESC LIMIT 1",
  describeJson: "SELECT describe_json FROM review_run WHERE id = $id",
  describeHead: "SELECT source_head FROM review_run WHERE id = $id AND pr = $pr AND kind = 'describe'",
  describeClose: "UPDATE review_run SET describe_json = NULL WHERE id = $id AND pr = $pr AND kind = 'describe'",
  prText: "UPDATE pull_request SET title = $title, description = $description, pr_version = $version WHERE id = $id",
  historyAsks:
    "WHERE r.pr = $pr AND r.kind = 'ask' AND r.status IN ('completed', 'incomplete') AND r.answer IS NOT NULL ORDER BY r.id DESC",
  historyItems: `SELECT * FROM review_item i WHERE run = $run AND kind = 'finding' AND ${NOT_REVISION} ORDER BY id`,
  // A re-review also discards each row that it carried, and its copy then holds the state (rereview.ts carryOver).
  rejected: `SELECT i.*, r.source_head AS run_head, r.merge_base AS run_base FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE r.pr = $pr AND r.kind = 'review' AND i.kind = 'finding' AND i.status = 'discarded' AND ${NOT_REVISION}
      AND i.id NOT IN (SELECT json_extract(k.payload_json, '$.carried.from') FROM review_item k JOIN review_run q ON q.id = k.run
        WHERE q.pr = $pr AND q.kind = 'review' AND json_extract(k.payload_json, '$.carried.from') IS NOT NULL)
    ORDER BY i.id DESC`,
  // docs/plans/review-v2/spec.md section 2.15: the parent of a follow-up, and the follow-up that a run already has.
  askParent: "SELECT id, pr, kind, profile, status FROM review_run WHERE id = $id",
  // docs/plans/review-v2/spec.md section 2.21: the draft that the user made from an ask answer, and the drafts of all ask runs of a PR.
  // A revision of such a draft rides on its item (drafts.ts withRevision).
  askDraft: "SELECT * FROM review_item WHERE run = $run AND json_extract(payload_json, '$.fromAsk') = $run ORDER BY id LIMIT 1",
  askItems: `SELECT i.*, r.pr FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE r.pr = $pr AND r.kind = 'ask' AND json_extract(i.payload_json, '$.fromAsk') = r.id AND ${NOT_REVISION} ORDER BY i.id`,
  followUp: "SELECT id FROM review_run WHERE parent_run = $id",
  // The earlier turns of an ask run, newest first. UNION drops a repeated ID, so a parent loop ends the walk.
  chain: `WITH RECURSIVE up(id) AS (
      SELECT parent_run FROM review_run WHERE id = $run AND parent_run IS NOT NULL
      UNION SELECT r.parent_run FROM review_run r JOIN up ON r.id = up.id WHERE r.parent_run IS NOT NULL)
    SELECT r.id, r.status, r.source_head, r.question, r.answer FROM up JOIN review_run r ON r.id = up.id ORDER BY r.id DESC`,
  // docs/plans/review-v2/spec.md section 6.3: a task run has pr NULL. Its heads are known only after the fetch (taskHeads).
  taskInsert: `INSERT INTO review_run (task, kind, profile, profile_name, profile_revision, explain, note, idem_key, source_head, target_head,
      status, started_at, model, effort, effort_default)
    VALUES ($task, $kind, $profile, $profile_name, $profile_revision, 0, '', $key, '', '', 'running', $now, $model, $effort, $effort_default)
    RETURNING id`,
  taskHeads: `UPDATE review_run SET source_head = $head, target_head = $head, merge_base = $head, range_base = $head, fetch_via = 'branch'
    WHERE id = $id`,
  // The own review of a task part: head is the part commit, base the commit that the part starts from.
  taskReviewHeads: `UPDATE review_run SET source_head = $head, target_head = $base, merge_base = $base, range_base = $base,
      fetch_via = 'branch' WHERE id = $id`,
  // A session run uses no profile and no --model or --effort flag.
  sessionInsert: `INSERT INTO review_run (pr, kind, profile, profile_name, note, idem_key, source_head, target_head, status, started_at, effort, consult_json)
    VALUES ($pr, 'session', $profile, $profileName, '', $key, $source, $target, 'running', $now, 'default', $consult) RETURNING id`,
  sessionAnswer: "SELECT answer, consult_json FROM review_run WHERE id = $run AND pr = $pr AND kind = 'session' AND answer IS NOT NULL",
};

// Audit S2: clears the raw output and the tool calls of the ended runs of PRs archived before `before`. The run row, its summary,
// and its items stay, so the run list and Review quality still count the run.
export function clearRunLogs(db: Database, before: number, now = Date.now()) {
  const runs = `SELECT r.id FROM review_run r JOIN pull_request p ON p.id = r.pr
    WHERE p.archived_at IS NOT NULL AND p.archived_at < $before AND r.status <> 'running' AND r.log_cleared_at IS NULL
      AND (r.raw_output IS NOT NULL OR EXISTS (SELECT 1 FROM run_event e WHERE e.run = r.id))`;
  db.transaction(() => {
    db.query(`UPDATE review_run SET log_cleared_at = $now WHERE id IN (${runs})`).run({ before, now });
    db.query("DELETE FROM run_event WHERE run IN (SELECT id FROM review_run WHERE log_cleared_at = $now)").run({ now });
    db.query("UPDATE review_run SET raw_output = NULL WHERE log_cleared_at = $now").run({ now });
  })();
}

export function toPullRequest(r: PrRow & { source_head: string; target_head: string }): PullRequest {
  const author = r.author_slug ?? "";
  return {
    ref: { project: r.project, repo: r.repo, id: r.pr_id },
    version: r.pr_version ?? 0,
    title: r.title ?? "",
    description: r.description ?? undefined,
    state: r.state ?? "",
    author: { slug: author, name: r.author_name ?? author, login: author },
    reviewers: [],
    sourceHead: r.source_head,
    targetHead: r.target_head,
    sourceBranch: r.source_branch ?? "",
    targetBranch: r.target_branch ?? "",
    webUrl: r.web_url ?? undefined,
    updatedDate: r.updated_date ?? 0,
  };
}

export function commentsOf(db: Database, pr: number): Comment[] {
  type Row = {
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
    excerpt_json: string | null;
    severity: string | null;
    task_state: string | null;
  };
  return (db.query(SQL.comments).all({ pr }) as Row[]).map((c) => {
    let anchor: unknown;
    let excerpt: ExcerptLine[] | undefined;
    try {
      anchor = c.anchor_json ? JSON.parse(c.anchor_json) : undefined;
      excerpt = c.excerpt_json ? JSON.parse(c.excerpt_json) : undefined;
    } catch {}
    return {
      id: c.comment_id,
      version: c.version,
      parentId: c.parent_id,
      rootId: c.root_id,
      author: { slug: c.author_slug, name: c.author_name ?? c.author_slug, login: c.author_login ?? c.author_slug },
      text: c.text,
      anchor,
      threadResolved: c.thread_resolved === 1,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      ...(excerpt && { excerpt }),
      ...(c.severity !== null && { severity: c.severity }),
      ...(c.task_state !== null && { state: c.task_state }),
    };
  });
}

export type FixEditRow = { id: number; thread: number | null; item: number | null; path: string; rows_json: string };

export function toFixEditDto(r: FixEditRow): FixEditDto {
  const rows = JSON.parse(r.rows_json) as DiffRowDto[];
  const count = (kind: DiffRowDto["kind"]) => rows.filter((x) => x.kind === kind).length;
  return {
    id: r.id,
    ...(r.thread !== null && { thread: r.thread }),
    ...(r.item !== null && { finding: r.item }),
    path: r.path,
    added: count("add"),
    removed: count("del"),
    rows,
  };
}

// The default effort of a run without --effort, resolved now (defaults.ts runEffort). It resolves each model once.
export function effortsNow() {
  const seen = new Map<string, string | null>();
  return (model: string | null) => {
    const k = model ?? "";
    if (!seen.has(k)) seen.set(k, runEffort(model));
    return seen.get(k) ?? null;
  };
}

// RunDto.again, from the key that jobs.ts startReplies and startFix write: pull request, kind, two heads, profile, profile revision, then
// "<thread>@<message>" and "finding<item>" for each target. "all" and "anyway" are the bulk and anyway options.
function againOf(r: RunRow): RunDto["again"] {
  if (r.status !== "cancelled" || (r.kind !== "reply" && r.kind !== "fix") || r.consult_json !== null) return undefined;
  const parts = r.idem_key.split(":").slice(6);
  const ids = (re: RegExp) => parts.flatMap((x) => re.exec(x)?.[1] ?? []).map(Number);
  const threads = ids(/^(\d+)@\d+$/);
  const findings = ids(/^finding(\d+)$/);
  if (!threads.length && !findings.length) return undefined;
  if (r.kind === "fix") return { threads, findings, ...(parts.includes("anyway") && { anyway: true as const }) };
  // A judge run from before migration 072 has no chain record on its row.
  if (parts.includes("judge")) return r.chain_fix === null ? undefined : { threads, findings, judge: { fix: r.chain_fix === 1 } };
  return { threads, findings, ...(parts.includes("all") && { bulk: true as const }) };
}

// A run without --effort and without a stored default (for example, from before migration 019) gets the default effort of now.
// A run from before migration 018 has effort null and ran without --effort.
export function toRunDto(r: RunRow, resolve = effortsNow()): RunDto {
  const noFlag = r.effort === null || r.effort === "default";
  const resolved = noFlag && r.effort_default === null ? resolve(r.model) : null;
  const source = r.pr_source !== null && r.pr_source !== r.source_head;
  const target = r.pr_target !== null && r.pr_target !== r.target_head;
  const summary = r.summary_json ? (JSON.parse(r.summary_json) as RunSummary) : null;
  const judge = r.judge_json ? (JSON.parse(r.judge_json) as NonNullable<RunDto["judge"]>) : summary?.judge;
  const tell = r.fix_input_json ? (JSON.parse(r.fix_input_json) as FixInput) : null;
  const again = againOf(r);
  return {
    id: r.id,
    pr: r.pr,
    kind: r.kind,
    profile: r.profile,
    profileName: r.profile_name ?? FORMER_NAMES[r.profile] ?? r.profile,
    explain: r.explain === null ? null : r.explain === 1,
    note: r.note,
    ...(r.setup_json && { setup: JSON.parse(r.setup_json) as RunSetup }),
    status: r.status,
    errorKind: r.error_kind,
    errorText: r.error_text,
    sourceHead: r.source_head,
    targetHead: r.target_head,
    mergeBase: r.merge_base,
    via: r.fetch_via,
    sessionId: r.session_id,
    cliVersion: r.cli_version,
    model: r.model,
    effort: r.effort,
    effortDefault: noFlag ? (r.effort_default ?? resolved) : null,
    effortNow: resolved !== null,
    usage: r.usage_json ? (JSON.parse(r.usage_json) as RunUsage) : null,
    summary,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    stale: source || target ? { source, target } : null,
    hasRaw: r.has_raw === 1,
    ...(r.log_cleared_at !== null && { logCleared: true as const }),
    since: r.since_head === null ? null : { head: r.since_head, incremental: r.range_base !== null && r.range_base !== r.merge_base },
    question: r.question,
    ...(r.tasks_json !== null && { tasks: JSON.parse(r.tasks_json) as NonNullable<RunDto["tasks"]> }),
    ...(r.instructions_json !== null && { instructions: JSON.parse(r.instructions_json) as NonNullable<RunDto["instructions"]> }),
    ...(r.skills_json !== null && { skills: JSON.parse(r.skills_json) as NonNullable<RunDto["skills"]> }),
    ...(r.related_json !== null && { related: JSON.parse(r.related_json) as NonNullable<RunDto["related"]> }),
    findings: r.findings,
    ...(judge && { judge }),
    ...(again && { again }),
    ...(tell && {
      tell: { text: tell.text, output: textBytes(tell.output), threads: tell.threads, findings: tell.findings, anyway: tell.anyway },
    }),
    ...(r.consult_json !== null && { consult: sessionOf(JSON.parse(r.consult_json) as SessionRecord) }),
  };
}

// The item keys of the snapshot stay on the server: only the answer route sends them.
const sessionOf = (s: SessionRecord): NonNullable<RunDto["consult"]> => ({
  session: s.session,
  title: s.title,
  bytes: s.bytes,
  tokens: s.tokens,
  items: s.items,
  textBytes: s.textBytes,
  ...(s.mode && { mode: s.mode }),
  ...(s.run !== undefined && { run: s.run }),
});

export function toItemDto(r: ItemRow): ReviewItemDto {
  const stored = JSON.parse(r.payload_json) as AnchoredFinding | Question | ReplyPayload;
  // A reply draft stored before Release 3 has no judgement.
  const payload = r.kind === "reply" ? { ...stored, judgement: (stored as ReplyPayload).judgement ?? null } : stored;
  const anchor =
    r.kind === "finding" && r.path !== null && r.side !== null && r.line !== null && r.line_end !== null && r.anchor_state !== null
      ? {
          state: r.anchor_state,
          path: r.path,
          oldPath: (payload as AnchoredFinding).anchor.oldPath,
          line: r.line,
          lineEnd: r.line_end,
          excerpt: JSON.parse(r.excerpt_json ?? "[]"),
          side: r.side,
        }
      : null;
  return {
    id: r.id,
    run: r.run,
    kind: r.kind,
    body: r.body,
    payload,
    anchor,
    status: r.status,
    revision: r.revision,
    edited: r.edited === 1,
    ...(r.kind === "reply" &&
      r.run_kind !== undefined && {
        drafted: { kind: r.run_kind, startedAt: r.run_started as number, finishedAt: r.run_finished ?? null, head: r.run_head as string },
      }),
  };
}
