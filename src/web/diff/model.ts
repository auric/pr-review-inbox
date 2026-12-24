// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure diff viewer rules (plan r2 UI-DIFF). No DOM access, so bun test runs them directly.
import type { CommentDto, DiffFileDto, DiffIndexDto, DiffRowDto, DiffSinceDto, ReviewItemDto } from "../../shared/dto";
import { type Spot, threadSpot } from "../../shared/types";
import { plural, shortHash } from "../review/model";

export { type Spot, threadSpot };

// The file of a path: the new path, else the old path of a deleted or renamed file.
export function fileOf(files: DiffFileDto[], path: string): number {
  const i = files.findIndex((f) => f.path === path);
  return i >= 0 ? i : files.findIndex((f) => f.oldPath === path);
}

export const fileName = (f: Pick<DiffFileDto, "path" | "oldPath">) => (f.path ?? f.oldPath) as string;

export type Card = { kind: "thread" | "draft"; id: number };
// why: the reason that the card is not on a line.
export type Off = Card & { why: string };
// stale: a reason that the item cannot sit on a line of this diff. miss: the reason when no row has its line.
// madeAt: the source head that an outdated comment was made on.
export type Item = { card: Card; spot: Spot; stale?: string; miss?: string; madeAt?: string };
// at: the cards after each row index. marked: rows that a card covers. first: the first covered row of each placed card (cardKey).
export type Placement = { at: Map<number, Card[]>; marked: Set<number>; first: Map<string, number>; off: Off[] };

export const cardKey = (c: Card) => `${c.kind[0]}${c.id}`;

export const THREAD_OUTDATED = "Outdated. The code changed after this comment.";
export const DRAFT_OUTSIDE = "Outside the diff. It posts as a general comment.";
export const UNCHANGED = "This line did not change since your review.";
export const OLD_LINE = "The comment is on an old line. Show all changes to see it on its line.";
export const olderHead = (head: string) => `From the review of ${shortHash(head)}. The code changed after it.`;

// null: a general comment.
export function threadItem(t: { id: number; root: Pick<CommentDto, "anchor" | "excerpt"> }): Item | null {
  const s = threadSpot(t.root);
  if (!s) return null;
  const { orphaned, ...spot } = s;
  const madeAt = (t.root.anchor as { toHash?: unknown }).toHash;
  const outdated = orphaned && { stale: THREAD_OUTDATED, ...(typeof madeAt === "string" && { madeAt }) };
  return { card: { kind: "thread", id: t.id }, spot, ...outdated };
}

// The current anchor of a finding draft. null: a discarded draft, or a finding without an anchor (always discarded).
// head: the source head of the review run. indexHead: the source head of the diff.
export function draftItem(it: ReviewItemDto, head: string | null, indexHead: string): Item | null {
  const a = it.anchor;
  if (!a || it.kind !== "finding" || it.status === "discarded") return null;
  const stale = a.state === "outside" ? DRAFT_OUTSIDE : head !== null && head !== indexHead ? olderHead(head) : undefined;
  return {
    card: { kind: "draft", id: it.id },
    spot: { path: a.path, side: a.side, line: a.line, lineEnd: a.lineEnd },
    ...(stale ? { stale } : {}),
  };
}

// ---------- The view "Since your review" (docs/plans/diff-since-review.md section 5) ----------

export type Range = Extract<DiffSinceDto, { state: "ready" }>;
export const rangeOf = (index: DiffIndexDto): Range | null => (index.since?.state === "ready" ? index.since : null);

// The reviewed commit is fixed while the PR is open: a post in the middle of the reading keeps the view. It moves only when no range
// shows. firm: the first read of the PR ended. Before that, the value can come from the cache of an earlier visit.
export type Fixed = { since: string | null; firm: boolean };
export function nextFixed(was: Fixed, reviewed: string | null, head: string | null, settled: boolean): Fixed {
  const since = !was.firm || was.since === null || was.since === head ? reviewed : was.since;
  const firm = was.firm || settled;
  return since === was.since && firm === was.firm ? was : { since, firm };
}

// An item of the full diff in the range. The new side is the same version in both, but the old side is another one, so an old line
// number never names a row here. The old side is the reviewed commit itself only when base equals head. Then an outdated comment made on
// that commit sits on its old line.
export function rangeItem(it: Item, r: Pick<Range, "head" | "base">): Item {
  const { card, spot } = it;
  if (it.stale)
    return it.madeAt === r.head && r.base === r.head && spot.side === "new" && spot.line !== null
      ? { card, spot: { ...spot, side: "old" }, miss: it.stale }
      : it;
  if (spot.line === null) return it;
  return spot.side === "old" ? { card, spot, stale: OLD_LINE } : { card, spot, miss: UNCHANGED };
}

// The open threads and the drafts in files that only the full diff has. null: none.
export function outsideText(files: DiffFileDto[], range: DiffFileDto[], threads: Item[], drafts: Item[]): string | null {
  const count = (items: Item[]) => items.filter((x) => fileOf(range, x.spot.path) < 0 && fileOf(files, x.spot.path) >= 0).length;
  const [t, d] = [count(threads), count(drafts)];
  const parts = [t && plural(t, "open thread"), d && plural(d, "draft")].filter(Boolean);
  return parts.length ? `${parts.join(" and ")} ${t + d === 1 ? "is" : "are"} in files that did not change since your review.` : null;
}

// A del row has only an old-side line, an add row only a new-side line.
export function lineIndex(rows: DiffRowDto[]): { new: Map<number, number>; old: Map<number, number> } {
  const out = { new: new Map<number, number>(), old: new Map<number, number>() };
  rows.forEach((r, i) => {
    if (r.kind !== "del") out.new.set(r.new, i);
    if (r.kind !== "add") out.old.set(r.old, i);
  });
  return out;
}

// complete: rows hold every row of the file. Else a missing line can be on a page that is not loaded.
export function place(rows: DiffRowDto[], complete: boolean, items: Item[]): Placement {
  const lines = lineIndex(rows);
  const out: Placement = { at: new Map(), marked: new Set(), first: new Map(), off: [] };
  for (const { card, spot, stale, miss } of items) {
    if (stale) {
      out.off.push({ ...card, why: stale });
      continue;
    }
    if (spot.line === null) {
      out.off.push({ ...card, why: "A comment on the whole file." });
      continue;
    }
    const at = lines[spot.side];
    // A range can start on a line that the diff leaves out.
    let first: number | undefined;
    for (let k = spot.line; first === undefined && k <= Math.max(spot.line, spot.lineEnd); k++) first = at.get(k);
    if (first === undefined) {
      const why = (complete && miss) || `Line ${spot.line} is not in the ${complete ? "diff" : "lines shown"}.`;
      out.off.push({ ...card, why });
      continue;
    }
    out.first.set(cardKey(card), first);
    let last = first;
    for (let k = spot.line; k <= Math.max(spot.line, spot.lineEnd); k++) {
      const r = at.get(k);
      if (r === undefined) continue;
      out.marked.add(r);
      last = Math.max(last, r);
    }
    const list = out.at.get(last);
    if (list) list.push(card);
    else out.at.set(last, [card]);
  }
  return out;
}

// The unchanged lines that git leaves out before row r. 0: r follows prev in the same hunk.
// diffmap.ts: a del row holds the next new-side line, an add row the next old-side line.
export function hidden(prev: DiffRowDto | undefined, r: DiffRowDto): number {
  if (!prev) return Math.max(0, Math.min(r.old, r.new) - 1);
  return Math.max(0, r.new - (prev.new + (prev.kind === "del" ? 0 : 1)));
}

// DOM IDs. A row takes its new-side line, a del row its old-side line.
export const rowId = (file: number, r: DiffRowDto) => (r.kind === "del" ? `dl-${file}-o${r.old}` : `dl-${file}-n${r.new}`);
export const offId = (file: number, c: Card) => `dn-${file}-${cardKey(c)}`;

// The element that shows a card in this placement: the first row that it covers, else its entry in the list above the rows.
export function targetOf(file: number, rows: DiffRowDto[], p: Placement, c: Card): string | null {
  const i = p.first.get(cardKey(c));
  const r = i === undefined ? undefined : rows[i];
  if (r) return rowId(file, r);
  return p.off.some((x) => cardKey(x) === cardKey(c)) ? offId(file, c) : null;
}
