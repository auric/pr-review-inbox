// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The check of a quote of Claude against the text that it names. tasks/loop.ts checks the quotes of command output with quoteIn.
import type { QuoteCheck } from "../../shared/review";

const QUOTE_PART_MIN = 8;
// The caller normalizes both sides. A quote that one text holds as it is counts. Else a quote with "..." or "…" counts when each part
// is in one text in order. The first part needs QUOTE_PART_MIN characters, each other part needs restMin.
export function quoteIn(q: string, texts: readonly string[], restMin = QUOTE_PART_MIN): boolean {
  if (!q) return false;
  if (texts.some((t) => t.includes(q))) return true;
  const parts = q.split(/\.\.\.|…/).map((p) => p.trim());
  const kept = parts.filter(Boolean);
  if (parts.length < 2 || !kept.length || kept.some((p, i) => p.length < (i ? restMin : QUOTE_PART_MIN))) return false;
  return texts.some((text) => {
    let at = 0;
    for (const p of kept) {
      const i = text.indexOf(p, at);
      if (i < 0) return false;
      at = i + p.length;
    }
    return true;
  });
}

// A message of a thread that can hold an answer: live, not the root, and not of the user. The app posts as the user.
export type ThreadMessage = { id: number; text: string };

// No list markers or blockquote marks at line start, no backticks, no emphasis marks, and one space for each run of white space.
const plain = (s: string) =>
  s
    .replace(/^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?/gm, "")
    .replace(/[`*_]|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();

// A joined quote of a message can end with a short part, such as one list item.
const QUOTE_REST_MIN = 3;
// A file with a line, such as "src/x.ts:12", "a.md:3 says", or "file.cpp line 40:", at the end of the text before a quote.
const FILE_CITE =
  /(?:[\w.-]+[/\\])*[\w.-]*\.[a-z]\w*`?(?::\d+(?:[-–]\d+)?|,?\s+lines?\s+\d+(?:[-–]\d+)?)`?\s*(?:(?:says|reads|has)\b)?\s*:?\s*$/i;

// docs/plans/thread-outcome.md section 9. One evidence text names one message: "message <number>", or a number at its start. The quote is
// the text in double quotes, else the text after the number. Several quotes count when the message holds each.
function checkOne(evidence: string, messages: readonly ThreadMessage[]): { found: boolean; message: number | null } {
  const n = /\bmessage\s+(?:number\s+)?#?(\d+)/i.exec(evidence) ?? /^\W*(\d+)\b/.exec(evidence);
  if (!n) return { found: false, message: null };
  const message = Number(n[1]);
  const text = messages.find((m) => m.id === message)?.text;
  if (text === undefined) return { found: false, message };
  const body = [plain(text)];
  const holds = (quote: string) => {
    const q = plain(quote);
    return /[\p{L}\p{N}]/u.test(q) && quoteIn(q, body, QUOTE_REST_MIN);
  };
  // The quote can hold double quotes itself, so the text from the first to the last mark goes first.
  const outer = /["“](.*)["”]/s.exec(evidence)?.[1];
  if (outer === undefined) {
    const rest = evidence.slice(n.index + n[0].length).replace(/^[\s:,.-]+/, "");
    return { found: holds(rest.replace(/^['‘](.*)['’]$/s, "$1")), message };
  }
  const all = [...evidence.matchAll(/["“]([^"“”]*)["”]/g)];
  // A quote after a file citation quotes the repository, not the message.
  const each = all.filter((m) => !FILE_CITE.test(evidence.slice(0, m.index))).map((m) => m[1] ?? "");
  if (each.length < all.length) return { found: each.length > 0 && each.every(holds), message };
  return { found: holds(outer) || (each.length > 1 && each.every(holds)), message };
}

// Found: each evidence text is found. Else messages holds the named messages of the texts that are not found.
export function checkQuotes(evidence: readonly string[], messages: readonly ThreadMessage[]): QuoteCheck {
  const all = evidence.map((e) => checkOne(e, messages));
  const lost = all.filter((c) => !c.found);
  const found = all.length > 0 && !lost.length;
  return { found, messages: [...new Set((found ? all : lost).flatMap((c) => c.message ?? []))] };
}
