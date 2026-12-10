// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The unsent texts of a task: the interview answers, the Tell box of each part, and "Ask again" of the plan. A reload keeps them. A
// successful send clears them. Storage can be absent, blocked, or full. Then the box keeps its text in memory only.

// slot: "q:<question ID>", "tell:<part ID>", or "again".
const key = (task: number, slot: string) => `rl:task:${task}:${slot}`;

export function loadTaskDraft(task: number, slot: string): string {
  try {
    return localStorage.getItem(key(task, slot)) ?? "";
  } catch {
    return "";
  }
}

export function saveTaskDraft(task: number, slot: string, text: string) {
  try {
    if (text) localStorage.setItem(key(task, slot), text);
    else localStorage.removeItem(key(task, slot));
  } catch {}
}

// The answer of one question: the picked option and the note. null: no stored answer, so the form starts on the recommended option.
export type AnswerDraft = { choice: number | null; text: string };

export function loadAnswer(task: number, question: number): AnswerDraft | null {
  const raw = loadTaskDraft(task, `q:${question}`);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AnswerDraft>;
    if (typeof v.text !== "string" || !(v.choice === null || Number.isInteger(v.choice))) return null;
    return { choice: v.choice as number | null, text: v.text };
  } catch {
    return null;
  }
}

export const saveAnswer = (task: number, question: number, a: AnswerDraft | null) =>
  saveTaskDraft(task, `q:${question}`, a ? JSON.stringify(a) : "");
