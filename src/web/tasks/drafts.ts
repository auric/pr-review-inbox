// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The unsent texts of a task: the interview answers, the Tell box of each part, "Ask again" of the plan, an edit of a plan file, the note,
// and the PR text of each PR. NEW_TASK holds the Build form. A reload keeps them. A successful send and Cancel clear them. Storage can be
// absent, blocked, or full. Then the box keeps its text in memory only.
import type { TaskDoc } from "../../shared/task";

// slot: "q:<question ID>", "tell:<part ID>", "again", "doc:<file>", "note", "pr:<part ID>", "pr:<part ID>:<repository ID>", or "form".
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

// null: no stored object, or a damaged one.
function loadObject(task: number, slot: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(loadTaskDraft(task, slot));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// The answer of one question or the change of one decision: the picked option and the note. null: no stored answer, so the form starts on the recommended option.
export type AnswerDraft = { choice: number | null; text: string };

export function loadAnswer(task: number, question: number): AnswerDraft | null {
  const v = loadObject(task, `q:${question}`);
  if (typeof v?.text !== "string" || !(v.choice === null || Number.isInteger(v.choice))) return null;
  return { choice: v.choice as number | null, text: v.text };
}

export const saveAnswer = (task: number, question: number, a: AnswerDraft | null) =>
  saveTaskDraft(task, `q:${question}`, a ? JSON.stringify(a) : "");

// An edit of a text that the server holds. base: that text when the edit began. Another base on screen means a newer text.
export type EditDraft = { base: string; text: string };
export const docSlot = (doc: TaskDoc) => `doc:${doc}`;

// now: the text on the server. An edit with that same text is no edit.
export function loadEdit(task: number, slot: string, now: string): EditDraft | null {
  const v = loadObject(task, slot);
  return typeof v?.base === "string" && typeof v.text === "string" && v.text !== now ? { base: v.base, text: v.text } : null;
}

export const saveEdit = (task: number, slot: string, e: EditDraft | null) => saveTaskDraft(task, slot, e ? JSON.stringify(e) : "");

// The PR text that the user typed before the PR opens. An absent field has no edit. head: the commit at the first edit. sent: the text is
// on its way with "Push and open PR".
export type PrTextDraft = { head: string | null; title?: string; description?: string; sent?: boolean };
export const prSlot = (part: number, taskRepo?: number) => (taskRepo === undefined ? `pr:${part}` : `pr:${part}:${taskRepo}`);

export function loadPrText(task: number, slot: string): PrTextDraft | null {
  const v = loadObject(task, slot);
  if (!v || !(v.head === null || typeof v.head === "string")) return null;
  const title = typeof v.title === "string" ? { title: v.title } : null;
  const description = typeof v.description === "string" ? { description: v.description } : null;
  return title || description ? { head: v.head, ...title, ...description, ...(v.sent === true && { sent: true }) } : null;
}

export const savePrText = (task: number, slot: string, d: PrTextDraft | null) => saveTaskDraft(task, slot, d ? JSON.stringify(d) : "");

export function markPrTextSent(task: number, slot: string) {
  const d = loadPrText(task, slot);
  if (d) savePrText(task, slot, { ...d, sent: true });
}

// The Build form. No task has the ID 0. profile: the picked profile of the picked repository.
const NEW_TASK = 0;
export type FormDraft = { key: string; repo: string; note: string; workflow: string; profile: string };
export const EMPTY_FORM: FormDraft = { key: "", repo: "", note: "", workflow: "", profile: "" };

export function loadForm(): FormDraft | null {
  const v = loadObject(NEW_TASK, "form");
  if (!v) return null;
  const text = (k: keyof FormDraft) => (typeof v[k] === "string" ? v[k] : "");
  return { key: text("key"), repo: text("repo"), note: text("note"), workflow: text("workflow"), profile: text("profile") };
}

export const saveForm = (f: FormDraft | null) =>
  saveTaskDraft(NEW_TASK, "form", f && Object.values(f).some(Boolean) ? JSON.stringify(f) : "");
