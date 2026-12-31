// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The names of threads and findings in a sentence for the user. The page shows no ID, so a sentence names the place and the author of a
// comment as the Fix list does, and the title of a finding. The names hold text of other people: they are plain text on one line.
import type { Database } from "bun:sqlite";
import { oneLine } from "../../shared/consult";
import { isMe } from "../../shared/me";
import { mdSnippet, snippet } from "../../shared/outcome";
import type { FindingPayload } from "../../shared/review";
import { commentLines, lineText } from "../../shared/types";
import { andList } from "./context-files";
import { findingName } from "./discuss";

const MAX_NAMES = 3;
const MAX_NAME = 80;
const SQL = {
  thread: `SELECT comment_id AS id, author_slug AS slug, author_login AS login, author_name AS name, anchor_json AS anchor, excerpt_json AS excerpt,
      tombstoned_at IS NOT NULL AS deleted FROM comment WHERE pr = $pr AND root_id = $thread ORDER BY created_at, comment_id`,
  finding: "SELECT payload_json AS payload, body FROM review_item WHERE id = $id",
};
type Row = { id: number; slug: string; login: string | null; name: string; anchor: string | null; excerpt: string | null; deleted: number };

const parse = (json: string | null) => {
  try {
    return json ? JSON.parse(json) : undefined;
  } catch {
    return undefined;
  }
};

export type Point = { thread?: number; finding?: number };

// me: the slug of the user. A thread with a deleted first comment has the author of its newest live message.
export function pointName(db: Database, pr: number, me: string | null, t: Point): string {
  if (t.thread === undefined) {
    const f = db.query(SQL.finding).get({ id: t.finding as number }) as { payload: string; body: string } | null;
    const title = f && mdSnippet(oneLine(findingName(JSON.parse(f.payload) as FindingPayload, f.body)), MAX_NAME);
    return title ? `the finding "${title}"` : "a finding";
  }
  const rows = db.query(SQL.thread).all({ pr, thread: t.thread }) as Row[];
  const root = rows.find((r) => r.id === t.thread);
  const head = root?.deleted ? (rows.findLast((r) => !r.deleted) ?? root) : (root ?? rows[0]);
  if (!head) return "a comment";
  const anchor = parse(root?.anchor ?? null) as { path?: unknown } | undefined;
  const lines = commentLines({ anchor, excerpt: parse(root?.excerpt ?? null) });
  const path = typeof anchor?.path === "string" ? oneLine(anchor.path) : null;
  const what = path === null ? "general comment" : "comment";
  const at = path === null ? "" : ` on ${path}${lines ? `:${lineText(lines)}` : ""}`;
  return isMe(head, me) ? `your ${what}${at}` : `the ${what} by ${snippet(oneLine(head.name), MAX_NAME)}${at}`;
}

export const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// At most three names: "the comment by A on x.ts:1, your general comment, the finding "B", and 2 more".
export const listed = (names: string[]) =>
  andList(names.length > MAX_NAMES ? [...names.slice(0, MAX_NAMES), `${names.length - MAX_NAMES} more`] : names);

// The reasons of several points as one text, at most three.
export const reasons = (why: string[]) =>
  [...why.slice(0, MAX_NAMES), ...(why.length > MAX_NAMES ? [`${why.length - MAX_NAMES} more cannot go on either.`] : [])].join(" ");
