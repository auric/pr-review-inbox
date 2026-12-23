// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The plan changes of the user (docs/plans/review-v2/verdict-talk.md sections 3 and 4.2): one answered task_question row with cause
// 'plan' for each text that a PR comment replaced. The text of a comment never goes into a row, because answers.md is trusted.
import type { Database } from "bun:sqlite";
import { indentBlock, oneLine } from "../../shared/consult";
import type { CommentBack, PlanKept, PlanSource } from "../../shared/dto";
import { replyVerdict } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { type InstructComments, type InstructDetail, stepDetail, type TaskDoc } from "../../shared/task";
import { collapse } from "../review/validate";
import { type PlanPart, parseDoc } from "./plan";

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
type Payload = Rests & { threads: ChangeThread[]; item: string | null; talk: boolean; file?: PlanFile };
// Section 4.3: the try of the app to correct the plan file. path: the file that holds the new text, or why it keeps the old one. lease:
// task_part.pushed at that time, so a later push shows that the server has the commit.
export type PlanFile = { path: string | null; why: PlanKept | null; lease: string | null };
// part: null when the part is gone.
export type PlanChangeRow = Payload & { id: number; at: number; now: string; part: number | null; ord: number | null };

const SQL = {
  list: `SELECT id, part, (SELECT ord FROM task_part p WHERE p.id = part) AS ord, answered_at AS at, answer_json, payload_json
    FROM task_question WHERE task = $task AND cause = 'plan'
    AND state = 'answered' ORDER BY id DESC`,
  insert: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, answer_json, part, asked_at,
      answered_at, cause, state, payload_json)
    VALUES ($task, 'loop', (SELECT COALESCE(MAX(round), 0) + 1 FROM task_question WHERE task = $task), 0, $text, '', 'text', '[]', NULL,
      $answer, $part, $now, $now, 'plan', 'answered', $payload)`,
  send: "UPDATE task_question SET payload_json = json_set(payload_json, '$.item', $item) WHERE id = $id",
  file: "UPDATE task_question SET payload_json = json_set(payload_json, '$.file', json($file)) WHERE id = $id",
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
  (db.query(SQL.list).all({ task }) as (Omit<PlanChangeRow, keyof Payload | "now"> & { answer_json: string; payload_json: string })[]).map(
    (r) => ({
      ...(JSON.parse(r.payload_json) as Payload),
      id: r.id,
      at: r.at,
      part: r.part,
      ord: r.ord,
      now: (JSON.parse(r.answer_json) as { text: string }).text,
    }),
  );

// Section 4.2: a send that fixes none of the threads withdraws its change. The step row holds the end of the send, so no end path writes
// here, and Continue brings the change back. Section 4.3: a change that the plan file holds stays, because the branch says so too.
function inForce(db: Database, task: number, c: PlanChangeRow): boolean {
  if (c.item === null || c.file?.path) return true;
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

// Only a change from a talk takes Undo, until a send takes it, a run reads it, or the plan file holds it.
export const canUndo = (db: Database, task: number, c: PlanChangeRow) =>
  c.item === null && !c.file?.path && !db.query(SQL.started).get({ task, at: c.at });

// Undo of a change from a talk. false: no such change, or canUndo refuses it.
export function dropChange(db: Database, task: number, id: number): boolean {
  const c = planChanges(db, task).find((x) => x.id === id);
  if (!c || !canUndo(db, task, c)) return false;
  db.query(SQL.drop).run({ id });
  return true;
}

// ---------- The plan file of the branch (section 4.3) ----------

// The changes in force of a part that the app did not try in the plan file yet, oldest first. old: the text to replace. A newer change
// of the same text replaces what the older one wrote.
export function untried(db: Database, task: number, part: number): (PlanChangeRow & { old: string })[] {
  const rows = rowsOf(db, task);
  return planChanges(db, task)
    .filter((c) => c.part === part && c.quote !== "" && !c.file)
    .reverse()
    .map((c) => {
      const prev = rows.find((o) => o.id < c.id && o.part === part && o.file?.path && collapse(o.quote) === collapse(c.quote));
      return { ...c, old: prev ? asLine(prev.now) : c.quote };
    });
}
export const setPlanFile = (db: Database, id: number, file: PlanFile) => db.query(SQL.file).run({ id, file: JSON.stringify(file) });

const MARKER = /^(?:[-*+]|\d+[.)])\s+(?:\[[ x-]\]\s+)?/;
const FENCE = /^[ \t>]*(`{3,}|~{3,})(.*)$/;

// The new text as the plan file takes it: one line, without the marker of a list item.
const asLine = (now: string) => collapse(now).replace(MARKER, "");

// true: the characters from..to touch a fenced code block (CommonMark 0.31 section 4.5: the closing fence has the character of the
// opening one, at least its length, and no text after it).
function inCode(text: string, from: number, to: number): boolean {
  let fence: string | null = null;
  let at = 0;
  for (const raw of text.split("\n")) {
    if (at >= to) return false;
    const [, mark, rest = ""] = FENCE.exec(raw.replace(/\r$/, "")) ?? [];
    if ((fence !== null || mark) && at + raw.length > from) return true;
    if (mark && fence === null) fence = mark;
    else if (mark && fence !== null && mark[0] === fence[0] && mark.length >= fence.length && !rest.trim()) fence = null;
    at += raw.length + 1;
  }
  return false;
}

// The lines that give a plan file its form: the headings, the fences, and the cell count of each table row.
const frame = (text: string) =>
  text
    .split(/\r?\n/)
    .flatMap((l) => (/^ {0,3}#{1,6}(\s|$)/.test(l) || FENCE.test(l) ? [l] : /^\s*\|/.test(l) ? [`|${l.split("|").length}`] : []));

// The parse of a file with the tasks grammar, without the texts that a change may replace. "": the file has no grammar. null: no parse.
function work(doc: TaskDoc, text: string, parts: PlanPart[]): string | null {
  const p = parseDoc(doc, text.replaceAll("\r\n", "\n"), parts);
  if (p === null) return "";
  if ("error" in p) return null;
  const kept = p.parts.map((x) => ({
    ...x,
    goal: "",
    acceptance: x.acceptance.map((a) => ({ ...a, text: "" })),
    tasks: x.tasks.map((t) => ({ ...t, done: "" })),
  }));
  return JSON.stringify([kept, p.external]);
}

// One plan file with quote replaced by now, as one line. The match has the white space rule of the basis check (judge.ts citeHolds). It
// counts over all files together, and it never cuts a word. Every other character stays. parts: the stored plan parts, for parseDoc.
export type PlanText = { doc: TaskDoc; text: string };
export function replacePlan(files: readonly PlanText[], quote: string, now: string, parts: PlanPart[]): PlanText | { why: PlanKept } {
  const q = collapse(quote);
  if (!q) return { why: "missing" };
  const words = q.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(words.join("\\s+"), "g");
  const inWord = (s: string, i: number) => /^[\p{L}\p{N}_]{2}$/u.test(s.slice(Math.max(0, i - 1), i + 1));
  const found: { f: PlanText; from: number; to: number }[] = [];
  for (const f of files)
    for (let m = re.exec(f.text); m; m = re.exec(f.text)) {
      const to = m.index + m[0].length;
      if (!inWord(f.text, m.index) && !inWord(f.text, to)) found.push({ f, from: m.index, to });
      // Two matches can overlap.
      re.lastIndex = m.index + 1;
    }
  const [at, more] = found;
  if (!at) return { why: "missing" };
  if (more) return { why: "many" };
  const { text, doc } = at.f;
  if (inCode(text, at.from, at.to)) return { why: "code" };
  const first = !text.slice(text.lastIndexOf("\n", at.from - 1) + 1, at.from).trim();
  const from = at.from + (first ? (MARKER.exec(text.slice(at.from, at.to))?.[0].length ?? 0) : 0);
  const line = asLine(now);
  const next = text.slice(0, from) + line + text.slice(line.endsWith(".") && text[at.to] === "." ? at.to + 1 : at.to);
  const was = work(doc, text, parts);
  const same = was !== null && was === work(doc, next, parts) && frame(text).join("\n") === frame(next).join("\n");
  return same ? { doc, text: next } : { why: "format" };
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
      // A run can read an older copy, such as the stored plan or a pushed head.
      ...(c.file?.path ? [`- The plan file on the branch of part ${c.ord} holds the new text already.`] : []),
    ]),
  ].join("\n");
}
