// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Claude's asks and assumptions (docs/plans/task-builder-v2.md sections 7.3, 7.5, and 11.3, TB-5a): the insert of the assumptions, the
// state changes of an ask, the Tell Claude text of a changed assumption, and the answers of the other tasks of the same Jira key.
// moveAsk is the only writer of task_question.state after the insert.
import type { Database } from "bun:sqlite";
import { transition } from "xstate";
import { indentBlock, oneLine } from "../../shared/consult";
import type { AskRow, AskState, QuestionSource } from "../../shared/task";
import type { Answer, QuestionRow } from "./interview";
import { type AskEvent, askMachine } from "./machine";

const SQL = {
  assume: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, step, part, asked_at, cause,
      state, blocking)
    VALUES ($task, $source, $round, $ord, $text, $why, 'choice', $options, $recommended, $step, $part, $now, 'decision', 'assumed', 0)`,
  row: "SELECT * FROM task_question WHERE id = $id AND task = $task",
  move: "UPDATE task_question SET state = $state, answer_json = $answer, answered_at = $at WHERE id = $id AND state = $from",
  // Section 7.5: the key query reads the other tasks of the same project, repository, and Jira key.
  earlier: `SELECT q.* FROM task_question q JOIN task t ON t.id = q.task
    WHERE t.project = $project AND t.repo = $repo AND t.key = $key AND q.task <> $id AND q.state IN ('answered', 'overridden')
      AND q.cause IS NOT 'plan'
    ORDER BY q.task, q.round, q.ord, q.id`,
};

export type AskDbRow = QuestionRow & {
  task: number;
  source: QuestionSource;
  cause: string | null;
  state: AskState;
  blocking: number;
  step: number | null;
  part: number | null;
};

const STATE_TEXT: Record<AskState, string> = {
  open: "This question waits for your answer in the Questions form.",
  assumed: "Use Change on the Task view for this decision.",
  answered: "This question has its answer already.",
  overridden: "You changed this decision already.",
  withdrawn: "This question does not apply now.",
};

// Section 11.3, ASSUME: the assumptions of one run. at.ord: the ord of the first row.
export function insertAssumed(
  db: Database,
  at: { task: number; source: QuestionSource; round: number; ord: number; step: number | null; part: number | null },
  rows: readonly AskRow[],
  now: number,
): void {
  for (const [i, r] of rows.entries())
    db.query(SQL.assume).run({
      ...at,
      ord: at.ord + i,
      text: r.text,
      why: r.why,
      options: JSON.stringify(r.options),
      recommended: r.recommended,
      now,
    });
}

export const askRow = (db: Database, task: number, ask: number) => db.query(SQL.row).get({ id: ask, task }) as AskDbRow | null;

// One event of the ask machine. A refused event writes nothing. answer null: the ask has no answer again.
export function moveAsk(
  db: Database,
  task: number,
  ask: number,
  event: AskEvent["type"],
  answer: Answer | null,
  now: number,
): { status: 200 } | { status: 404 | 409; error: string } {
  const row = askRow(db, task, ask);
  if (!row) return { status: 404, error: "The task has no such question." };
  const snapshot = askMachine.resolveState({ value: row.state, context: {} });
  if (!snapshot.can({ type: event })) return { status: 409, error: STATE_TEXT[row.state] };
  const state = transition(askMachine, snapshot, { type: event })[0].value as AskState;
  db.query(SQL.move).run({ id: ask, from: row.state, state, answer: answer && JSON.stringify(answer), at: answer && now });
  return { status: 200 };
}

// The answer and the Tell Claude text of a changed assumption (section 7.3). option: another option. text: the note of the user.
export function changeOf(row: AskDbRow, input: { option?: number; text?: string }): { answer: Answer; text: string } | { error: string } {
  const options = JSON.parse(row.options_json) as { label: string; detail: string }[];
  const note = input.text?.trim() ?? "";
  const option = input.option ?? null;
  if (option !== null && option >= options.length) return { error: `This decision has no option ${option}.` };
  if ((option === null || option === row.recommended) && !note) return { error: "Pick another option or write a note." };
  const picked = option === null ? undefined : options[option];
  const lines = [`The user changed your decision: ${oneLine(row.text)}`];
  if (picked) lines.push(`The user picked: ${oneLine(picked.label)}. ${oneLine(picked.detail)}`);
  if (note) lines.push("The note of the user:", "", indentBlock(note));
  lines.push("Change your work to match.");
  return { answer: { choice: option, text: note }, text: lines.join("\n") };
}

export const earlierAnswers = (db: Database, t: { id: number; project: string; repo: string; key: string }) =>
  db.query(SQL.earlier).all({ id: t.id, project: t.project, repo: t.repo, key: t.key }) as AskDbRow[];
