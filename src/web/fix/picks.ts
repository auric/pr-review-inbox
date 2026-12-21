// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The choices of the user on the Verdicts screen (Fix, Push back, Reply only), kept per pull request in sessionStorage, so they survive a
// PR switch and a reload. No DOM access except the store.
import type { Choice } from "../../shared/outcome";
import type { ThreadModel } from "../pr/threads";

// at: the newest message of another person in the thread at the time of the choice.
export type Pick = { choice: Choice | null; at: number };

const CHOICES: readonly unknown[] = ["fix", "pushback", "reply", null] satisfies (Choice | null)[];
const key = (pr: number) => `rl:judge-picks:${pr}`;

const isEntry = (e: unknown): e is [number, Pick] => {
  if (!Array.isArray(e) || !Number.isSafeInteger(e[0])) return false;
  const p = e[1] as Partial<Pick> | null;
  return !!p && typeof p === "object" && Number.isSafeInteger(p.at) && CHOICES.includes(p.choice);
};

// Storage can be absent, blocked, or hold old text. Then the choices start empty.
export function loadPicks(pr: number): ReadonlyMap<number, Pick> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key(pr)) ?? "[]");
    return new Map(Array.isArray(raw) ? raw.filter(isEntry) : []);
  } catch {
    return new Map();
  }
}

export function savePicks(pr: number, picks: ReadonlyMap<number, Pick>) {
  try {
    if (picks.size) sessionStorage.setItem(key(pr), JSON.stringify([...picks]));
    else sessionStorage.removeItem(key(pr));
  } catch {}
}

// Your own messages do not count, so a posted reply keeps your choice.
export const newestOf = (t: ThreadModel) => Math.max(0, ...t.msgs.filter((m) => !m.who.me).map((m) => m.id));

// The choices that still hold. A thread that the PR does not have, or one with a newer message of another person, has none.
export function livePicks(picks: ReadonlyMap<number, Pick>, threads: ThreadModel[]): ReadonlyMap<number, Choice | null> {
  return new Map(
    threads.flatMap((t) => {
      const p = picks.get(t.id);
      return p && newestOf(t) <= p.at ? [[t.id, p.choice] as const] : [];
    }),
  );
}
