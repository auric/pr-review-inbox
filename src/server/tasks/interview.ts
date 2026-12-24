// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The interview of a task (docs/plans/review-v2/spec.md sections 6.2, 6.5, and 6.6): the checks of the questions, the round rules,
// the recommended answers, and context/answers.md.
import { indentBlock, oneLine } from "../../shared/consult";
import type { TaskInterviewDto } from "../../shared/dto";
import { type AskState, INTERVIEW_QUESTIONS, INTERVIEW_ROUNDS, type InterviewResult } from "../../shared/task";
import { collapse } from "../review/validate";
import type { ContextFile } from "../review/workspace";
import { changesText, type PlanChangeRow, replacedLine } from "./plan-changes";

export type Question = InterviewResult["questions"][number];
export type Answer = { choice: number | null; text: string };
// A stored task_question of the interview.
export type QuestionRow = {
  id: number;
  round: number;
  ord: number;
  text: string;
  why: string;
  kind: "choice" | "text";
  options_json: string;
  recommended: number | null;
  answer_json: string | null;
  // docs/plans/task-builder-v2.md section 7.1. blocking 0: an assumption of Claude. Absent in a row of before migration 065.
  state?: AskState;
  blocking?: number;
};

// The questions that the round may ask, with each recommended index inside its options. A choice with fewer than 2 options cannot be
// a choice, so it becomes a text question. skipped: the coverage lines of what the app left out.
// rounds: Settings > Tasks "Interview rounds". A round after the last asks nothing.
export function checkQuestions(
  list: Question[],
  round: number,
  rounds: number = INTERVIEW_ROUNDS,
): { questions: Question[]; skipped: string[] } {
  const cap = round > rounds ? 0 : (INTERVIEW_QUESTIONS[Math.min(round, INTERVIEW_QUESTIONS.length) - 1] ?? 0);
  const skipped =
    list.length > cap ? [`Round ${round} may ask ${cap} questions. The app left out ${list.length - cap} more questions.`] : [];
  const questions = list.slice(0, cap).map((q): Question => {
    const options = q.kind === "choice" && q.options.length >= 2 ? q.options : [];
    const kind = options.length ? "choice" : "text";
    const recommended = kind === "choice" && q.recommended !== null && q.recommended < options.length ? q.recommended : null;
    return { ...q, kind, options, recommended };
  });
  return { questions, skipped };
}

// spec.md section 6.2: the step after an interview result of round. "ask": the questions wait for the user. "spec": the spec run
// starts. AC-B3: a result after the last round is stored, and the spec run starts anyway.
export const afterInterview = (round: number, questions: number, rounds: number = INTERVIEW_ROUNDS): "ask" | "spec" =>
  questions > 0 && round <= rounds ? "ask" : "spec";

// The run after the answers of round. done false: Claude said that the answers can raise new questions, so the next round runs first
// while rounds allows one.
export const afterAnswers = (round: number, done: boolean, rounds: number = INTERVIEW_ROUNDS): "interview" | "spec" =>
  !done && round < rounds ? "interview" : "spec";

// "Use the recommended answers": the recommended option of a choice, else no answer, and Claude decides.
export const recommendedAnswer = (q: Pick<QuestionRow, "kind" | "recommended">): Answer => ({
  choice: q.kind === "choice" ? q.recommended : null,
  text: "",
});

// The checks of one answer of the user. null: the answer is valid.
export function answerProblem(q: Pick<QuestionRow, "id" | "kind" | "options_json">, a: { choice?: number; text?: string }): string | null {
  const options = JSON.parse(q.options_json) as unknown[];
  if (q.kind === "text") return a.choice === undefined ? null : `Question ${q.id} takes text, not a choice.`;
  if (a.choice === undefined && !a.text?.trim()) return `Question ${q.id} needs a choice or a note.`;
  if (a.choice !== undefined && a.choice >= options.length) return `Question ${q.id} has no option ${a.choice}.`;
  return null;
}

// The lines of one row in context/answers.md. Claude wrote the question, so its text stays on one line, and the notes of the user are
// indented blocks. An assumption that the user confirmed or changed is an answer of the user too.
function answerLines(q: QuestionRow, head: string): string[] {
  const assumption = q.blocking === 0;
  const options = JSON.parse(q.options_json) as { label: string; detail: string }[];
  const a = q.answer_json === null ? null : (JSON.parse(q.answer_json) as Answer);
  const out = [head, ""];
  if (!assumption || q.why.trim()) out.push(`- Why: ${oneLine(q.why)}`);
  const picked = a?.choice === null || a?.choice === undefined ? undefined : options[a.choice];
  if (!a) out.push("- Answer: not asked. The interview had no round left.");
  else if (picked) out.push(`- Answer: ${oneLine(picked.label)}. ${oneLine(picked.detail)}`);
  else if (assumption && !a.text.trim()) out.push("- Answer: the user confirmed it.");
  else if (!a.text.trim()) out.push("- Answer: none. Decide yourself, and say so in the plan.");
  if (a?.text.trim()) out.push(picked ? "- Note of the user:" : "- Answer of the user:", "", indentBlock(a.text.trim()));
  out.push("");
  return out;
}

const kind = (q: QuestionRow) => (q.blocking === 0 ? "Assumption" : "Question");
const headOf = (q: QuestionRow) => `### ${kind(q)}${q.blocking === 0 ? "" : ` ${q.ord + 1}`}: ${oneLine(q.text)}`;

// The row of the only answer in answers.md that holds the quote. null: none, or more than one.
export function answerHolding(rows: readonly QuestionRow[], quote: string): number | null {
  const q = collapse(quote);
  const held = q ? rows.filter((r) => collapse(answerLines(r, headOf(r)).join("\n")).includes(q)) : [];
  return held.length === 1 ? (held[0]?.id ?? null) : null;
}

// context/answers.md of a task run: the changes of the user (verdict-talk.md section 3), the newest summary of Claude, its unknowns, every
// answer, and the answers of the earlier tasks of the same Jira key (task-builder-v2.md section 7.5). The user picked or wrote each
// answer, so the file has no UNTRUSTED banner. An open assumption is no answer of the user, so it stays out. earlier.changes: the changes
// of those tasks. They only mark an answer, because the plan of another task is not here. repos: the lines of repoAskLines (repos.ts).
export function answersFile(
  rows: QuestionRow[],
  interview: TaskInterviewDto | null,
  earlier: { key: string; rows: QuestionRow[]; changes?: PlanChangeRow[] } | null = null,
  changes: readonly PlanChangeRow[] = [],
  repos: readonly string[] = [],
): ContextFile | null {
  const own = rows.filter((q) => q.state !== "assumed");
  const old = earlier?.rows ?? [];
  if (!own.length && !interview && !old.length && !changes.length && !repos.length) return null;
  const replaced = [...changes, ...(earlier?.changes ?? [])];
  const answer = (q: QuestionRow, head: string) => {
    const by = replaced.find((c) => c.ask === q.id);
    const [h = "", gap = "", ...lines] = answerLines(q, head);
    return [h, gap, ...(by ? [replacedLine(by)] : []), ...lines];
  };
  const out = ["# Answers", "", "The user picked or wrote each answer. An earlier interview run wrote the questions.", ""];
  if (changes.length) out.push(changesText(changes), "");
  if (repos.length) out.push("## Repositories", "", ...repos.map((l) => `- ${l}`), "");
  if (interview) {
    out.push("## Your summary of the task", "", indentBlock(interview.summary.trim() || "(none)"), "");
    if (interview.unknowns.length) out.push("## Unknowns", "", ...interview.unknowns.map((u) => `- ${oneLine(u)}`), "");
  }
  for (const round of [...new Set(own.map((r) => r.round))].sort((a, b) => a - b)) {
    out.push(`## Round ${round}`, "");
    for (const q of own.filter((r) => r.round === round).sort((a, b) => a.ord - b.ord)) out.push(...answer(q, headOf(q)));
  }
  if (earlier && old.length) {
    out.push(`## Earlier answers for ${earlier.key}`, "", "The user gave these answers in an earlier task of the same Jira key.", "");
    for (const q of old) out.push(...answer(q, `### ${kind(q)}: ${oneLine(q.text)}`));
  }
  return { name: "answers.md", text: out.join("\n") };
}
