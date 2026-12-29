// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task part of a PR (docs/plans/review-v2/ps6-ps7-plan.md section 1 item 11).
import type { Database } from "bun:sqlite";
import type { CommentBack, CommentState, Objection, PartCommentsDto, RunDto, TaskPartDto, TaskSortDto } from "../../shared/dto";
import { isMe } from "../../shared/me";
import { fromTalk, proofState, replyVerdict } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { type InstructComments, type PartKind, TASK_DOCS, type TaskDoc, type TaskSize } from "../../shared/task";
import { takesChoice } from "../../shared/task-status";
import { byThread, newestLive, type TurnMsg, threadTurn } from "../../shared/turn";
import { threadPlace } from "../review/context-files";
import { currentDrafts, revisions, touched, withRevision } from "../review/drafts";
import type { ItemRow } from "../review/run-rows";
import type { ContextFile } from "../review/workspace";
import { answerHolding, type QuestionRow } from "./interview";
import { docsLevel, levelDocs, sizeLevel } from "./plan";
import {
  backOf,
  canUndo,
  type PlanChangeRow,
  planChanges,
  type Rests,
  replacedBy,
  restsOn,
  type Sent,
  type SentRow,
  sentOf,
  verdictOf,
  worksOn,
} from "./plan-changes";
import { ROUND_PRS } from "./repos";
import { committedPlan, partDocsOf, shownAnswers, sliced, taskRow } from "./tasks";

// A live task PR: the PR of a task_part or task_pr row whose part is not adopted and whose task is not done or failed. The newest
// part wins. main: the PR is task_part.pr, so its branch holds the plan files. plan: the repository paths of the plan files.
export type LiveTaskPart = { task: number; key: string; part: number; main: boolean; plan: string[] };

// docs: the plan file names that task.docs_json holds, as a JSON array.
const LIVE = `SELECT t.id AS task, t.key, p.id AS part, p.kind, p.pr = $pr AS main, COALESCE(p.spec_dir, t.spec_dir) AS specDir, t.size,
    t.subtasks, t.settings_json, (SELECT json_group_array(d.key) FROM json_each(t.docs_json) d) AS docs
  FROM task_part p JOIN task t ON t.id = p.task
  WHERE p.adopted = 0 AND t.state NOT IN ('done', 'failed')
    AND (p.pr = $pr OR EXISTS (SELECT 1 FROM ${ROUND_PRS} x WHERE x.part = p.id AND x.pr = $pr))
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
const IN_REVIEW = "SELECT 1 FROM task_part WHERE id = $part AND state IN ('pr_open', 'changes_requested', 'approved')";

// The open PRs of the other repositories of a part, submodules deepest first, then its main PR. []: the part has no live PR in review.
// early: before the main PR opens, the open PRs of the other repositories. A send needs a part in review, and no-main-pr.md rule 6: such a
// part can have no main PR.
export function partPrs(db: Database, part: number, early = false): PartPr[] {
  const main = db
    .query("SELECT r.id AS pr, r.project, r.repo, r.pr_id AS prId FROM task_part p JOIN pull_request r ON r.id = p.pr WHERE p.id = $part")
    .get({ part }) as PartPr | null;
  const others = () => (db.query(PART_PRS).all({ part }) as PartPr[]).filter((r) => liveTaskPart(db, r.pr)?.part === part);
  if (!main) return early || db.query(IN_REVIEW).get({ part }) ? others() : [];
  const live = liveTaskPart(db, main.pr);
  return live?.main && live.part === part ? [...others(), main] : [];
}

const MAX_SORTS = 20;
// The key of a reply run holds one "<thread>@<message>" for each thread (review/jobs.ts startReplies).
const threadCount = (key: string) => key.split(":").filter((x) => /^\d+@\d+$/.test(x)).length;

const LIST = {
  // The comment runs of the part, newest first.
  sent: `SELECT id, state, detail_json FROM task_step WHERE part = $part AND kind = 'instruct'
    AND json_extract(detail_json, '$.instruct.comments') IS NOT NULL ORDER BY id DESC`,
  sort: `SELECT id AS run, status, idem_key AS key, started_at AS startedAt, error_text AS error FROM review_run WHERE pr = $pr AND kind = 'reply'
    ORDER BY id DESC LIMIT 1`,
  // MAX_SORTS keeps the DTO small. The PR view lists every run.
  sorts: `SELECT r.id AS run, p.project, p.repo, p.pr_id AS prId, r.status, r.idem_key AS key, r.started_at AS startedAt, r.error_text AS error
    FROM review_run r JOIN pull_request p ON p.id = r.pr
    WHERE r.kind = 'reply' AND (r.pr IN (SELECT pr FROM task_part WHERE task = $task)
      OR r.pr IN (SELECT x.pr FROM ${ROUND_PRS} x JOIN task_part t ON t.id = x.part WHERE t.task = $task))
    ORDER BY r.id DESC LIMIT ${MAX_SORTS}`,
  at: "SELECT my_role, source_head AS head FROM pull_request WHERE id = $pr",
  // The reply posts that did not end, and the sent ones with a failed resolve. body: the text that went to the outbox, with its AI mark.
  posts: `SELECT id, state, body, IIF(state = 'confirmed', resolve_error, last_error) AS error, json_extract(items_json, '$[0].id') AS item FROM post
    WHERE pr = $pr AND kind = 'reply' AND run IS NOT NULL AND (state <> 'confirmed' OR resolve_state = 'failed')
    ORDER BY id`,
  // The turns of the talks about verdicts (verdict-talk.md section 4.1). A talk belongs to the thread of its draft.
  talks: `SELECT r.id AS run, r.status, i.thread, r.started_at AS startedAt FROM review_run r JOIN review_item i ON i.id = r.item AND i.kind = 'reply'
    WHERE r.pr = $pr AND r.kind = 'discuss' ORDER BY r.id`,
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

// The comment runs of a part, newest first.
export function sentRuns(db: Database, part: number): Sent[] {
  return (db.query(LIST.sent).all({ part }) as SentRow[]).flatMap((r) => sentOf(r) ?? []);
}
const sentRun = (k: InstructComments, pr: number) => (k.pr === pr ? k.run : (k.more?.find((m) => m.pr === pr)?.run ?? 0));

// The plan changes in force and the answers of the task, for the push-backs of one part. kind: a Fix on the plan PR changes the plan
// text itself, so it goes against no plan.
type Change = NonNullable<PartCommentsDto["groups"][number]["threads"][number]["change"]>;
type PlanOf = { kind: PartKind; changes: (PlanChangeRow & { undo: boolean; shown: Change["file"] })[]; answers: () => QuestionRow[] };
function planOf(db: Database, part: number): PlanOf {
  const p = db.query("SELECT task, kind, pr, pushed FROM task_part WHERE id = $part").get({ part }) as {
    task: number;
    kind: PartKind;
    pr: number | null;
    pushed: string | null;
  };
  // verdict-talk.md section 4.3. An answer can stand in no plan file, so only a changed file counts for it.
  const shown = ({ file: f, ...c }: PlanChangeRow): Change["file"] => {
    if (f) return c.source === "plan" || f.path ? { path: f.path, why: f.why, push: f.lease === p.pushed } : null;
    const waits = c.talk && c.source === "plan" && c.part === part && p.pr !== null;
    return waits && liveTaskPart(db, p.pr as number)?.plan.length ? { path: null, why: null, push: false } : null;
  };
  let rows: QuestionRow[] | null = null;
  const changes = planChanges(db, p.task).map((c) => ({ ...c, undo: canUndo(db, p.task, c), shown: shown(c) }));
  return { kind: p.kind, changes, answers: () => (rows ??= shownAnswers(db, p.task)) };
}
function ofPlan(o: PlanOf, p: ReplyPayload): Rests | null {
  const r = restsOn(p);
  if (!r || (r.source === "plan" && o.kind === "spec")) return null;
  return { ...r, ask: r.quote ? answerHolding(o.answers(), r.quote) : null };
}

// A listed thread: its open draft d with the state of task-comments.md section 3.1. last: its newest live message. by: the step ID of the
// comment run that gave it back, else 0. objection: the proof of Claude's reason against the fix. anyway: the user saw such a reason, and
// nobody wrote since, so the next Fix is final (section 3.7).
type Back = { back: CommentBack | null; backReason: string | null; objection: Objection | null; by: number };
type Post = { id: number; body: string; error: string | null; unknown: boolean };
type Listed = Back & { thread: number; d: ItemRow; p: ReplyPayload; state: CommentState; last: number; anyway: boolean; post: Post | null };
const NOT_BACK: Back = { back: null, backReason: null, objection: null, by: 0 };
type NumberedGroup = { key: string; n: number; threads: Listed[] };
type TalkTurn = { run: number; status: RunDto["status"]; thread: number; startedAt: number };
type Row = Omit<TurnMsg, "deleted" | "threadResolved"> & { deleted: number; threadResolved: number };

// The threads of one PR of a part, from the stored rows only. fresh: your turn, and no draft answers the newest message. An untouched
// draft of a sort for an older message is no answer, unless Claude got it: then Claude read the thread. A draft with a talk stays in the
// list too, so the answer and the typed text of the talk stay on the page.
function prThreads(db: Database, sent: readonly Sent[], pr: number, me: string | null) {
  const at = db.query(LIST.at).get({ pr }) as { my_role: string; head: string | null } | null;
  const author = at?.my_role === "AUTHOR";
  const threads = byThread(
    (db.query(LIST.turns).all({ pr }) as Row[]).map((m) => ({ ...m, deleted: m.deleted === 1, threadResolved: m.threadResolved === 1 })),
  );
  const current = currentDrafts(db, pr);
  const revs = revisions(db, pr);
  const posts = new Map(
    (db.query(LIST.posts).all({ pr }) as (Omit<Post, "unknown"> & { state: string; item: number })[]).map((x) => [x.item, x]),
  );
  const talks = db.query(LIST.talks).all({ pr }) as TalkTurn[];
  const payload = (d: ItemRow) => JSON.parse(d.payload_json) as ReplyPayload;
  const fresh: number[] = [];
  const rows: Listed[] = [];
  for (const [thread, msgs] of [...threads].sort((a, b) => a[0] - b[0])) {
    const last = newestLive(msgs)?.id;
    const turn = threadTurn(msgs, me, author);
    if (last === undefined || turn === "resolved") continue;
    const d = current.get(thread);
    const p = d && payload(d);
    const waits = d && revs.get(d.id);
    // A new message ends a verdict of a talk (review/items.ts takeRevision refuses it then), so it is no decision that waits.
    const rev = waits && fromTalk(payload(waits)) && payload(waits).replyTo !== last ? undefined : waits;
    const answers = p?.replyTo === last || (!!rev && payload(rev).replyTo === last);
    const runs = sent.filter((r) => r.k.threads.some((t) => t.thread === thread && (t.pr ?? r.k.pr) === pr));
    const claude = runs.some((r) => worksOn(r, pr, thread));
    if (!d || !p || (d.status !== "new" && d.status !== "accepted")) {
      const post = d && posts.get(d.id);
      const list = (state: CommentState, x: Post | null) => {
        if (d && p) rows.push({ thread, d, p, last, state, post: x, anyway: false, ...NOT_BACK });
      };
      const unknown = post?.state === "unknown";
      const state = (): CommentState | null => {
        if (post?.state === "confirmed") return turn === "your" && !answers ? null : "unresolved";
        if (post?.state !== "failed" && !unknown) return "posting";
        if (answers) return "failed";
        // The thread went on. The newest message can be this reply, so an unknown post waits for its check in every turn.
        return turn === "your" || unknown ? "late" : null;
      };
      const at = post && state();
      if (at) list(at, { id: post.id, body: post.body, error: post.error, unknown });
      if (turn === "your" && !answers && !claude) fresh.push(thread);
      else if (turn === "your" && !claude && d?.status === "discarded") list("none", null);
      continue;
    }
    const got = runs.find((r) => d.run <= sentRun(r.k, pr));
    const written = p.origin === "fix" || p.origin === "nofix" || p.origin === "resolve";
    // verdict-talk.md section 3: the user took the verdict of a talk, and the choice for it is still open.
    const final = written || touched(d) || p.origin === "user" || (p.revisionOf !== undefined && !fromTalk(p));
    const objected = (r: Sent) =>
      verdictOf(r.k, pr, thread)?.verdict === "objection" &&
      r.k.threads.some((t) => t.thread === thread && (t.pr ?? r.k.pr) === pr && t.replyTo === last);
    const ended = got && !got.open ? backOf(got, pr, thread) : null;
    // A new message ends an objection.
    const back = got && ended === "objection" && !objected(got) ? null : ended;
    const v = got && verdictOf(got.k, pr, thread);
    const from = {
      backReason: back === "cannot" || back === "objection" ? (v?.reason ?? null) : null,
      objection: back === "objection" && v ? { cite: v.cite, quote: v.quote ?? "", found: v.citeFound === true } : null,
    };
    const row = {
      thread,
      d,
      p,
      last,
      post: null,
      anyway: runs.some(objected),
      ...(got && back ? { back, ...from, by: got.id } : NOT_BACK),
    };
    if (claude) rows.push({ ...row, state: "claude" });
    else if (answers) {
      // A draft of the app on a thread that waits for a reviewer is no waiting comment. The PR view keeps its card (takenThreads).
      if (turn === "your" || !written) rows.push({ ...row, state: rev ? "decide" : final ? "ready" : "choose" });
    } else if (turn === "your") {
      if (final || got || talks.some((x) => x.thread === thread && x.run >= d.run)) rows.push({ ...row, state: "again" });
      else fresh.push(thread);
    }
  }
  return { threads, revs, fresh, rows, talks, head: at?.head ?? null };
}

// The threads that take a choice, by group. The groups of an older run come first and keep their numbers, and the numbers of each later
// run go on after them. Each other thread stands alone after the groups. A group that came back, that got a new message, or that holds
// other threads now gets a new key. So the choice that the page kept does not press again.
function numbered(rows: readonly Listed[]): NumberedGroup[] {
  const out: NumberedGroup[] = [];
  const byRun = [...Map.groupBy(rows.filter(takesChoice), (r) => r.d.run)].sort((a, b) => a[0] - b[0]);
  const top = () => out.at(-1)?.n ?? 0;
  for (const [run, list] of byRun) {
    const from = top();
    for (const g of groupsOf(list.map((r) => ({ ...r, group: r.p.group ?? null })))) {
      const by = Math.max(...g.threads.map((t) => t.by));
      const wrote = Math.max(0, ...g.threads.filter((t) => t.state === "again").map((t) => t.last));
      const key = `${run}:t${g.threads.map((t) => t.thread).join("-")}${by ? `:${by}` : ""}${wrote ? `:m${wrote}` : ""}`;
      out.push({ key, n: from + g.n, threads: g.threads });
    }
  }
  for (const r of rows) if (!takesChoice(r)) out.push({ key: `${r.d.run}:t${r.thread}`, n: top() + 1, threads: [r] });
  return out;
}

// A thread that can go to Claude, for the comments route. group: the number of its group, null when the sort gave it none. rests: what the
// push-back of its draft rests on.
export function sendable(db: Database, part: number, pr: number, me: string | null) {
  const { rows } = prThreads(db, sentRuns(db, part), pr, me);
  const plan = planOf(db, part);
  return new Map(
    numbered(rows).flatMap((g) =>
      g.threads.flatMap((t) =>
        takesChoice(t)
          ? [
              [
                t.thread,
                {
                  ...{ run: t.d.run, replyTo: t.last, group: t.p.group == null ? null : g.n },
                  ...{ anyway: t.anyway, place: placeOf(db, pr, t.thread), rests: ofPlan(plan, t.p) },
                },
              ] as const,
            ]
          : [],
      ),
    ),
  );
}

export function placeOf(db: Database, pr: number, thread: number): string {
  const root = db.query(LIST.root).get({ pr, thread }) as { anchor_json: string | null; excerpt_json: string | null } | null;
  return threadPlace(root?.anchor_json ?? null, root?.excerpt_json ?? null).place;
}

// The part of a PR ended: the task posts nothing for it any more (web model.ts closed).
const PART_ENDED = `SELECT 1 FROM task_part p LEFT JOIN pull_request r ON r.id = p.pr
  WHERE p.id = $part AND (p.state IN ('merged', 'abandoned', 'declined') OR r.state IN ('MERGED', 'DECLINED'))`;
const NO_WAIT: ReadonlySet<CommentState> = new Set(["none", "posting", "claude"]);

// AC-B396: the live task part whose Task view handles the comments of the PR. After the main PR ended, another repository of the part can
// still have an open PR, and then that PR page handles them (add-repo.md section 12.3). null: no such part.
export function commentPart(db: Database, pr: number): LiveTaskPart | null {
  const live = liveTaskPart(db, pr);
  return live && !db.query(PART_ENDED).get({ part: live.part }) ? live : null;
}

// docs/plans/review-v2/task-comments.md section 3.8: the threads whose replies only the task edits and posts, and the count of them that
// waits for the user. They are the threads that the Task view lists or sorts, so each draft has exactly one place. null: the task takes no
// comment of this PR.
export type TakenThreads = { key: string; threads: ReadonlySet<number>; waits: number };
export function takenThreads(db: Database, pr: number, me: string | null): TakenThreads | null {
  const live = commentPart(db, pr);
  if (!live || !partPrs(db, live.part, true).some((p) => p.pr === pr)) return null;
  const { fresh, rows } = prThreads(db, sentRuns(db, live.part), pr, me);
  const waits = new Set([...fresh, ...rows.flatMap((r) => (NO_WAIT.has(r.state) ? [] : [r.thread]))]);
  return { key: live.key, threads: new Set([...fresh, ...rows.map((r) => r.thread)]), waits: waits.size };
}

// TaskPartDto.comments of one part. me: the user slug of the settings.
export function partComments(db: Database, part: { id: number }, me: string | null): TaskPartDto["comments"] {
  const prs = partPrs(db, part.id, true);
  if (!prs.length) return null;
  const sent = sentRuns(db, part.id);
  const plan = planOf(db, part.id);
  return prs.map((p) => prComments(db, sent, p, me, plan));
}

// TaskDto.sorts.
export const taskSorts = (db: Database, task: number): TaskSortDto[] =>
  (db.query(LIST.sorts).all({ task }) as (TaskSortDto & { key: string })[]).map(({ key, ...r }) => ({ ...r, threads: threadCount(key) }));

function prComments(db: Database, sent: readonly Sent[], at: PartPr, me: string | null, plan: PlanOf): PartCommentsDto {
  const { pr, project, repo, prId } = at;
  const { threads, revs, fresh, rows, talks, head } = prThreads(db, sent, pr, me);
  // The newest message of another person, which the user decides on. null: the server deleted them all.
  const comment = (thread: number) => {
    const others = (threads.get(thread) ?? []).filter((m) => !isMe({ slug: m.authorSlug, login: m.authorLogin }, me));
    const id = newestLive(others)?.id;
    return id === undefined ? null : (db.query(LIST.message).get({ pr, id }) as { author: string; text: string } | null);
  };
  const groups = numbered(rows).map((g) => ({
    key: g.key,
    n: g.n,
    threads: g.threads.map(({ thread, last, d, p, state, post, back, backReason, objection }) => {
      const rests = ofPlan(plan, p);
      const c = plan.changes.find((x) => x.threads.some((t) => t.pr === pr && t.thread === thread));
      return {
        thread,
        last,
        state,
        post,
        back,
        backReason,
        objection,
        comment: comment(thread),
        place: placeOf(db, pr, thread),
        judgement: p.judgement ?? null,
        verdict: replyVerdict(p),
        proof: proofState(p),
        at: p.proof?.found ? `${p.proof.path}:${p.proof.line}` : null,
        basis: p.basis ?? null,
        plan: rests && { source: rests.source, changedAt: replacedBy(plan.changes, rests)?.at ?? null },
        change: c ? { id: c.id, source: c.source, quote: c.quote, now: c.now, undo: c.undo, file: c.shown } : null,
        draft: withRevision(d, revs),
      };
    }),
  }));
  const r = db.query(LIST.sort).get({ pr }) as {
    run: number;
    status: RunDto["status"];
    key: string;
    startedAt: number;
    error: string | null;
  } | null;
  // A failed sort counts until no thread waits for one (task-comments.md section 3.3).
  const state = r?.status === "running" || (r?.status === "failed" && fresh.length) ? r.status : null;
  const sort = r && state && { run: r.run, state, threads: threadCount(r.key), startedAt: r.startedAt, error: r.error };
  const running = talks
    .filter((x) => x.status === "running")
    .map(({ run, thread, startedAt }) => ({ run, thread, place: placeOf(db, pr, thread), startedAt }));
  return { pr, project, repo, prId, head, sort, talks: running, groups, fresh };
}

// ps6-ps7-plan.md section 3: the refusal of a part route that needs the main PR of a live task part.
export const NO_TASK_PR = "This part has no PR of the app.";
