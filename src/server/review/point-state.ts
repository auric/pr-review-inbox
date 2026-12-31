// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// What the user can settle by hand while a fix or a reply run waits (docs/plans/review-v2/spec.md section 6.26.3). The queue stores the
// state of each point at the click, and it leaves out a point that changed since. A state that was already so at the click stays the
// wish of the user.
import type { Database } from "bun:sqlite";
import { isMe } from "../../shared/me";
import type { ReplyPayload } from "../../shared/review";
import { liveFixCommit, newestNote } from "./context-files";
import { currentDrafts, touched } from "./drafts";
import type { Point } from "./point-name";

// run, declined: the newest fix note. commit: the newest live fix commit. draft: the reply draft that the user changed or posted, with
// settles: it judges that the comment needs no change. mine: the messages of the user in the thread.
export type PointState = {
  run: number;
  declined: string;
  commit: number;
  draft: { key: string; status: string; settles: boolean } | null;
  mine: number[];
};

const MINE =
  "SELECT comment_id AS id, author_slug AS slug, author_login AS login FROM comment WHERE pr = $pr AND root_id = $root AND tombstoned_at IS NULL";

export function pointState(db: Database, pr: number, me: string | null, t: Point): PointState {
  const n = newestNote(db, pr, t);
  const d = t.thread === undefined ? undefined : currentDrafts(db, pr).get(t.thread);
  const judgement = d && (JSON.parse(d.payload_json) as ReplyPayload).judgement;
  const rows =
    t.thread === undefined ? [] : (db.query(MINE).all({ pr, root: t.thread }) as { id: number; slug: string; login: string | null }[]);
  return {
    run: n?.run ?? 0,
    declined: n?.note.declined ? `${n.run} ${n.note.declined.reason}` : "",
    commit: liveFixCommit(db, pr, t)?.id ?? 0,
    draft:
      d && (touched(d) || d.status === "posted")
        ? {
            key: `${d.id} ${d.status} ${judgement} ${d.body}`,
            status: d.status,
            settles: !!judgement && judgement !== "valid" && judgement !== "partly",
          }
        : null,
    mine: rows.filter((m) => isMe(m, me)).map((m) => m.id),
  };
}

// The reason that a point leaves its waiting start, or null. name: pointName of the point. fixes: the start proposes fixes. replies: it
// writes reply drafts or verdicts. tell: a message about a fix, which goes on after an Apply.
export function settledSince(
  was: PointState,
  now: PointState,
  name: string,
  o: { fixes: boolean; replies: boolean; tell: boolean },
): string | null {
  if (now.declined && now.declined !== was.declined) return `You declined the fix of ${name}.`;
  if (o.fixes && now.run !== was.run) return `There is a newer fix result for ${name}.`;
  if (o.fixes && !o.tell && now.commit && now.commit !== was.commit) return `You applied a fix of ${name}.`;
  const d = now.draft;
  if (d && d.key !== was.draft?.key && (o.replies || d.settles))
    return `You ${d.status === "new" ? "edited" : d.status} ${o.replies ? "the reply" : "a reply without a fix"} to ${name}.`;
  if (o.replies && now.mine.some((id) => !was.mine.includes(id))) return `You answered ${name}.`;
  return null;
}
