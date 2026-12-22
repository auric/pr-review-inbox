// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The choices in the sorted comment groups of a task (CommentGroups.tsx), kept per task in sessionStorage, so they survive a reload
// (docs/plans/review-v2/task-comments.md section 3.2). No DOM access except the store.
import type { CommentPicks } from "./model";

const key = (task: number) => `rl:task-picks:${task}`;

// Storage can be absent, blocked, or hold old text. Then the choices start empty.
export function loadTaskPicks(task: number): CommentPicks {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key(task)) ?? "{}");
    return raw && typeof raw === "object"
      ? Object.fromEntries(Object.entries(raw).filter(([, c]) => c === "fix" || c === "reply" || c === null))
      : {};
  } catch {
    return {};
  }
}

export function saveTaskPicks(task: number, picks: CommentPicks) {
  try {
    sessionStorage.setItem(key(task), JSON.stringify(picks));
  } catch {}
}
