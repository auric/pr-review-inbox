// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The choices of the user in Judge comments, kept per pull request in sessionStorage, so they survive a PR switch and a reload: the ticks
// of the first screen, and Fix, Push back, or Reply only of the Verdicts screen. No DOM access except the store.
import type { Choice } from "../../shared/outcome";
import type { ThreadModel } from "../pr/threads";

// at: the newest message of another person in the thread at the time of the choice.
export type Pick = { choice: Choice | null; at: number };

const CHOICES: readonly unknown[] = ["fix", "pushback", "reply", null] satisfies (Choice | null)[];
const key = (pr: number) => `rl:judge-picks:${pr}`;

// A tick that the user changed, by cardKey of the row. seen: the state of the row at that time (FixBar.tsx tickRows).
export type Tick = { on: boolean; seen: string };
const ticksKey = (pr: number) => `rl:judge-ticks:${pr}`;

const isTick = (e: unknown): e is [string, Tick] => {
  if (!Array.isArray(e) || typeof e[0] !== "string") return false;
  const t = e[1] as Partial<Tick> | null;
  return !!t && typeof t === "object" && typeof t.seen === "string" && typeof t.on === "boolean";
};

const isEntry = (e: unknown): e is [number, Pick] => {
  if (!Array.isArray(e) || !Number.isSafeInteger(e[0])) return false;
  const p = e[1] as Partial<Pick> | null;
  return !!p && typeof p === "object" && Number.isSafeInteger(p.at) && CHOICES.includes(p.choice);
};

// Storage can be absent, blocked, or hold old text. Then the choices start empty.
function load<K, V>(k: string, is: (e: unknown) => e is [K, V]): ReadonlyMap<K, V> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(k) ?? "[]");
    return new Map(Array.isArray(raw) ? raw.filter(is) : []);
  } catch {
    return new Map();
  }
}

function save(k: string, map: ReadonlyMap<unknown, unknown>) {
  try {
    if (map.size) sessionStorage.setItem(k, JSON.stringify([...map]));
    else sessionStorage.removeItem(k);
  } catch {}
}

export const loadPicks = (pr: number) => load(key(pr), isEntry);
export const savePicks = (pr: number, picks: ReadonlyMap<number, Pick>) => save(key(pr), picks);
export const loadTicks = (pr: number) => load(ticksKey(pr), isTick);
export const saveTicks = (pr: number, ticks: ReadonlyMap<string, Tick>) => save(ticksKey(pr), ticks);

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

// The default ticks of the first screen with the changes of the user. rows: the rows that the screen shows, so a resolved or deleted comment
// has none. A fixed row, or a row whose state changed since the choice, gets its default tick again.
export function withTicks(
  defaults: Iterable<string>,
  ticks: ReadonlyMap<string, Tick>,
  rows: readonly { key: string; fixed: boolean; seen: string }[],
): Set<string> {
  const out = new Set(defaults);
  for (const r of rows) {
    const t = ticks.get(r.key);
    if (!t || r.fixed || r.seen !== t.seen) continue;
    if (t.on) out.add(r.key);
    else out.delete(r.key);
  }
  return out;
}
