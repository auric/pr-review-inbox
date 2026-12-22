// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The plan changes of the user (docs/plans/review-v2/verdict-talk.md sections 3 and 4.2): one answered task_question row with cause
// 'plan' for each text that a PR comment replaced. The text of a comment never goes into a row, because answers.md is trusted.
import type { Database } from "bun:sqlite";
import { indentBlock, oneLine } from "../../shared/consult";
import type { CommentBack, PlanSource } from "../../shared/dto";
import { replyVerdict } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { type InstructComments, type InstructDetail, stepDetail } from "../../shared/task";
import { collapse } from "../review/validate";

// ---------- The end of a sent thread ----------

// The note of a comment run whose uncommitted work the app reset. The state of a thread reads it.
export const RESET_COMMENTS = "The app reset the work before its commit, so it writes no Fixed-in draft for this run.";

export type Sent = { id: number; open: boolean; info: InstructDetail; k: InstructComments; reset: boolean };
export type SentRow = { id: number; state: string; detail_json: string };
export function sentOf(r: SentRow): Sent | null {
  const { instruct: info, notes } = stepDetail.parse(JSON.parse(r.detail_json));
  const open = r.state === "waiting" || r.state === "running";
  return info?.comments ? { id: r.id, open, info, k: info.comments, reset: notes.includes(RESET_COMMENTS) } : null;
}
export const verdictOf = (k: InstructComments, pr: number, thread: number) =>
  k.verdicts?.find((v) => v.thread === thread && (v.pr ?? k.pr) === pr);
// The run is not over, or its fix waits for the commit.
export const worksOn = (r: Sent, pr: number, thread: number) => r.open || (!r.k.drafted && verdictOf(r.k, pr, thread)?.verdict === "fixed");

// Why an ended comment run left the draft that it got (task-comments.md section 3.2). null: it wrote its own reply. An old run wrote the
// reason of a push-back as the reply.
export function backOf(r: Sent, pr: number, thread: number): CommentBack | null {
  if (!r.k.verdicts) return "stopped";
  const v = verdictOf(r.k, pr, thread);
  if (!v) return "no-answer";
  if (v.verdict === "cannot" || v.verdict === "objection") return v.verdict;
  if (v.verdict === "pushback") return null;
  if (r.info.result === "no_change") return "no-change";
  return r.reset || (r.info.result === "stopped" && !r.info.committed) ? "stopped" : null;
}

// ---------- The changes ----------

// What a push-back rests on. quote: the text in the plan or in an answer, "" for a point that the sort left to the user. ask: the
// task_question row of the only answer that holds the quote.
export type Rests = { source: PlanSource; quote: string; ask: number | null };
// at: the PR, the thread, and its place, from the app.
export type ChangeThread = { pr: number; thread: number; replyTo: number; at: string };
// item: the item of the send that carries the change (task_step.item). null: a change from a talk that no send took yet.
type Payload = Rests & { threads: ChangeThread[]; item: string | null; talk: boolean };
// part: null when the part is gone.
export type PlanChangeRow = Payload & { id: number; at: number; now: string; part: number | null };

const SQL = {
  list: `SELECT id, part, answered_at AS at, answer_json, payload_json FROM task_question WHERE task = $task AND cause = 'plan'
    AND state = 'answered' ORDER BY id DESC`,
  insert: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, answer_json, part, asked_at,
      answered_at, cause, state, payload_json)
    VALUES ($task, 'loop', (SELECT COALESCE(MAX(round), 0) + 1 FROM task_question WHERE task = $task), 0, $text, '', 'text', '[]', NULL,
      $answer, $part, $now, $now, 'plan', 'answered', $payload)`,
  send: "UPDATE task_question SET payload_json = json_set(payload_json, '$.item', $item) WHERE id = $id",
  drop: "DELETE FROM task_question WHERE id = $id",
  // A requeued send keeps its item, so the newest row says how the send ended.
  sent: "SELECT id, state, detail_json FROM task_step WHERE task = $task AND kind = 'instruct' AND item = $item ORDER BY id DESC LIMIT 1",
  // A run that can change files reads answers.md at its start.
  started: `SELECT 1 FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.task = $task
    AND s.kind IN ('tests', 'implement', 'fix', 'instruct') AND r.started_at >= $at`,
};

const holds = (text: string, quote: string) => quote !== "" && collapse(text).includes(collapse(quote));

// null: the draft is no push-back, or it rests on the code or the task text. "Already done" is a claim about the code.
export function restsOn(p: ReplyPayload): Omit<Rests, "ask"> | null {
  const v = replyVerdict(p);
  if (v === "decision") return { source: "decision", quote: "" };
  if ((v !== "invalid" && v !== "scope") || !p.basis?.found || p.basis.source === "task") return null;
  return { source: p.basis.source, quote: p.basis.quote };
}

const rowsOf = (db: Database, task: number): PlanChangeRow[] =>
  (db.query(SQL.list).all({ task }) as { id: number; part: number | null; at: number; answer_json: string; payload_json: string }[]).map(
    (r) => ({
      ...(JSON.parse(r.payload_json) as Payload),
      id: r.id,
      at: r.at,
      part: r.part,
      now: (JSON.parse(r.answer_json) as { text: string }).text,
    }),
  );

// Section 4.2: a send that fixes none of the threads withdraws its change. The step row holds the end of the send, so no end path writes
// here, and Continue brings the change back.
function inForce(db: Database, task: number, c: PlanChangeRow): boolean {
  if (c.item === null) return true;
  const row = db.query(SQL.sent).get({ task, item: c.item }) as SentRow | null;
  const run = row && sentOf(row);
  return !!run && c.threads.some((t) => worksOn(run, t.pr, t.thread) || backOf(run, t.pr, t.thread) === null);
}

// The changes in force, newest first. A newer change of the same text hides the older one.
export function planChanges(db: Database, task: number): PlanChangeRow[] {
  const out: PlanChangeRow[] = [];
  for (const c of rowsOf(db, task)) if (!out.some((n) => holds(n.quote, c.quote)) && inForce(db, task, c)) out.push(c);
  return out;
}

// The change that replaced the text of a push-back. A quote of the new text is no old text.
export const replacedBy = (changes: readonly PlanChangeRow[], r: Rests) =>
  changes.find(
    (c) => !holds(c.now, r.quote) && ((c.ask !== null && c.ask === r.ask) || holds(c.quote, r.quote) || holds(r.quote, c.quote)),
  );

type At = { task: number; part: number; now: number };
const OLD: Record<PlanSource, (quote: string) => string> = {
  plan: (q) => `The plan says: “${oneLine(q)}”.`,
  answers: (q) => `Your earlier answer says: “${oneLine(q)}”.`,
  decision: () => "Claude left this point to you.",
};
function insert(db: Database, at: At, p: Payload, now: string) {
  db.query(SQL.insert).run({
    task: at.task,
    part: at.part,
    text: `${p.threads.map((t) => t.at).join("; ")}. ${OLD[p.source](p.quote)} What applies now?`,
    answer: JSON.stringify({ choice: null, text: now }),
    payload: JSON.stringify(p),
    now: at.now,
  });
}

// The changes of one send, in its transaction. where: the work that shows the new text, such as "the code of part 2". A change from a
// talk goes with the send of its thread. Threads with one basis give one row.
export function storeSent(
  db: Database,
  at: At & { item: string; where: string },
  threads: readonly (ChangeThread & { rests: Rests | null })[],
): void {
  for (const c of rowsOf(db, at.task))
    if (c.talk && c.threads.some((x) => threads.some((t) => t.pr === x.pr && t.thread === x.thread && t.replyTo === x.replyTo)))
      db.query(SQL.send).run({ id: c.id, item: at.item });
  const out: Payload[] = [];
  for (const { rests, ...t } of threads) {
    if (!rests) continue;
    const same = out.find((o) => holds(o.quote, rests.quote) || holds(rests.quote, o.quote));
    if (!same) out.push({ ...rests, threads: [t], item: at.item, talk: false });
    else Object.assign(same, rests.quote.length > same.quote.length && rests, { threads: [...same.threads, t] });
  }
  for (const p of out) {
    const old = p.source === "decision" ? "a decision that Claude took alone" : "this text";
    insert(db, at, p, `The PR comment wins over ${old}. After its fix, ${at.where} shows what applies.`);
  }
}

// "Change the plan and fix" of a talk: Claude proposed the text, the app found the quote, and the user accepted it.
export const storeTalk = (db: Database, at: At, r: Omit<Rests, "source">, now: string, thread: ChangeThread) =>
  insert(db, at, { ...r, source: r.ask === null ? "plan" : "answers", threads: [thread], item: null, talk: true }, now);

// Only a change from a talk takes Undo, until a send takes it or a run reads it.
export const canUndo = (db: Database, task: number, c: PlanChangeRow) => c.item === null && !db.query(SQL.started).get({ task, at: c.at });

// Undo of a change from a talk. false: no such change, a send took it, or a run read it.
export function dropChange(db: Database, task: number, id: number): boolean {
  const c = planChanges(db, task).find((x) => x.id === id);
  if (!c || !canUndo(db, task, c)) return false;
  db.query(SQL.drop).run({ id });
  return true;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const REPLACED: Record<PlanSource, (quote: string) => string> = {
  plan: (q) => `- Replaced text of the plan: “${oneLine(q)}”`,
  answers: (q) => `- Replaced answer of the user: “${oneLine(q)}”`,
  decision: () => "- Claude left this point to the user.",
};

// The line of an answer that a change replaced, for answers.md.
export const replacedLine = (c: PlanChangeRow) =>
  `- Replaced on ${day(c.at)}. This answer does not apply. What applies now: ${oneLine(c.now)}`;

// The section "Changes of the user" of answers.md and of each task.md with the plan. "": no change.
export function changesText(changes: readonly PlanChangeRow[]): string {
  if (!changes.length) return "";
  return [
    "## Changes of the user",
    "",
    "The user decided these points after the plan. Each one wins over the plan, over an older answer, and over a decision that Claude took alone. A newer one wins over an older one. Code that follows one of them is no fault. Do not change it back.",
    ...changes.flatMap((c) => [
      "",
      `### ${day(c.at)}: ${c.threads.map((t) => t.at).join("; ")}`,
      "",
      REPLACED[c.source](c.quote),
      "- What applies now:",
      "",
      indentBlock(c.now),
    ]),
  ].join("\n");
}
