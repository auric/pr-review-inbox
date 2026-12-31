// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Re-reviews (plan r2 S-RR): the carried items of the base run and their copies at the run end. Also the proposals of the re-check of
// posted findings (docs/plans/review-v2/recheck-findings.md), which a plain review run makes too.
import type { Database } from "bun:sqlite";
import { isMe } from "../../shared/me";
import { shortHash } from "../../shared/outcome";
import type { Carried, ReplyPayload } from "../../shared/review";
import { newestLive, type TurnMsg } from "../../shared/turn";
import { currentDrafts, keptOpen, keptText, touched, userDraft } from "./drafts";
import { type ItemRow, type NewItem, NO_ANCHOR, SQL } from "./run-rows";
import type { CheckedEarlier, CheckedRecheck } from "./validate";

// A re-review (plan r2 S-RR). since: the source head of the base run. sinceBase: its merge base.
// items: the findings and questions of the base run with status new or accepted at the start, and the accepted ones of the earlier
// review runs (docs/plans/review-v2/stale-drafts.md F2).
export type Carry = {
  base: number;
  since: string;
  sinceBase: string | null;
  incomplete: boolean;
  items: ItemRow[];
};
// A posted inline finding of the PR with an open thread (SQL.posted). root: the thread. run_head, run_base: the heads of its run.
export type PostedFinding = ItemRow & { root: number; run_head: string; run_base: string | null };

export const current = (db: Database, rows: ItemRow[]) =>
  rows.flatMap((r) => (db.query(SQL.itemById).get({ id: r.id }) as ItemRow | null) ?? []);

// Plan r2 S-RR: the copies of the carried items, inside the run-end transaction. Each source becomes discarded.
// A source whose status changed during the run stays as it is.
export function carryOver(db: Database, carry: Carry, checked: CheckedEarlier[]) {
  const byId = new Map(checked.map((c) => [c.id, c]));
  const out = { open: [] as NewItem[], questions: [] as NewItem[], closed: [] as NewItem[] };
  for (const was of carry.items) {
    const r = db.query(SQL.itemById).get({ id: was.id }) as ItemRow | null;
    if (!r || r.status !== was.status) continue;
    const c = byId.get(r.id);
    const payload = JSON.parse(r.payload_json) as object;
    const keep = { body: r.body, edited: r.edited, thread: null };
    if (r.kind === "question") {
      const carried: Carried = { from: r.id, verdict: "open", reason: "", since: carry.since };
      out.questions.push({
        kind: "question",
        payload_json: JSON.stringify({ ...payload, carried }),
        ...NO_ANCHOR,
        status: r.status,
        ...keep,
      });
    } else if (c) {
      // The user can move the finding after the check read its line. Then its place is not the line of the user.
      const late = r.line !== null && (r.line !== c.at.line || r.line_end !== c.at.lineEnd);
      const before = (payload as { carried?: Carried }).carried?.unplaced;
      const unplaced = c.anchor && (late || c.unplaced) ? ((!late && c.unplaced === "unplaced" ? before : null) ?? r.line) : null;
      const carried: Carried = {
        ...{ from: r.id, verdict: c.verdict, reason: c.reason, since: carry.since },
        ...(unplaced !== null && { unplaced }),
      };
      const a = c.anchor;
      const at = a
        ? {
            payload_json: JSON.stringify({ ...c.finding, anchor: a, carried }),
            path: a.path,
            side: c.finding.side,
            line: a.line,
            line_end: a.lineEnd,
            anchor_state: a.state,
            excerpt_json: JSON.stringify(a.excerpt),
          }
        : { payload_json: JSON.stringify({ ...payload, carried }), ...NO_ANCHOR };
      const open = c.verdict === "open";
      (open ? out.open : out.closed).push({
        kind: "finding",
        ...at,
        status: !open ? "discarded" : unplaced !== null ? "new" : r.status,
        ...keep,
      });
    } else continue;
    db.query(SQL.carried).run({ id: r.id });
  }
  return out;
}

// The newest re-review copy of a finding or a question that a re-review closed, else the item itself. A source that the user opened again
// is no longer closed.
export function copyOf(db: Database, id: number): number {
  const next = db.query(SQL.copyOf).get({ id }) as { id: number } | null;
  return next ? copyOf(db, next.id) : id;
}

// The talk and the waiting text of a carried finding or question follow its copy, in the run-end transaction. No talk runs then:
// a talk and a review never share a pull request (shared/dto.ts sharesPr). run: the run of the copy.
export function carryTalk(db: Database, from: number, to: number, run: number) {
  db.query("UPDATE review_run SET item = $to WHERE item = $from AND kind = 'discuss'").run({ from, to });
  db.query(
    `UPDATE review_item SET run = $run, payload_json = json_set(payload_json, '$.revises', $to), revision = revision + 1
      WHERE kind IN ('finding', 'question') AND status = 'discarded' AND json_extract(payload_json, '$.revises') = $from`,
  ).run({ from, to, run });
}

// docs/plans/review-v2/recheck-findings.md sections 4.3 and 6.9: the writes of the re-check phase at the run end.
// items: the new proposals. placeReplies replaces an untouched re-check proposal of the thread with them. discard: the untouched
// re-check proposals that an open verdict ends. notes: the coverage lines.
export type RecheckPlan = { items: NewItem[]; discard: number[]; notes: string[] };

export const stillOpenText = (thread: number) => `Thread ${thread}: the re-check says the point is still open. Your draft stays.`;
// discardedBy ai: drafts.ts userDraft reads any other discard as the user's decline, which blocks every later proposal.
export const DISCARD_PROPOSAL = `UPDATE review_item SET status = 'discarded', payload_json = json_set(payload_json, '$.discardedBy', 'ai'),
    revision = revision + 1 WHERE id = $id AND status = 'new' AND edited = 0`;

// Reads only. posted: the findings of the phase. head: the PR head that the phase checked. threads: the messages by root ID, as they
// are at the run end. A thread that no longer meets section 4.1 gets nothing: it is resolved, its root is gone or not the user's, or
// another person wrote its newest live message.
export function recheckProposals(
  db: Database,
  pr: number,
  posted: readonly PostedFinding[],
  checked: readonly CheckedRecheck[],
  head: string,
  me: string | null,
  threads: Map<number, TurnMsg[]>,
): RecheckPlan {
  const roots = new Map(posted.map((r) => [r.id, r.root]));
  const drafts = currentDrafts(db, pr);
  const mine = (m: TurnMsg) => isMe({ slug: m.authorSlug, login: m.authorLogin }, me);
  const out: RecheckPlan = { items: [], discard: [], notes: [] };
  for (const c of checked) {
    const thread = roots.get(c.id);
    if (thread === undefined) continue;
    const msgs = threads.get(thread) ?? [];
    const root = msgs.find((m) => m.id === thread);
    const last = newestLive(msgs);
    if (!root || root.deleted || !last || msgs.some((m) => m.threadResolved) || !mine(root) || !mine(last)) continue;
    const open = c.verdict === "open";
    const cur = drafts.get(thread);
    if (touched(cur)) {
      out.notes.push(open ? stillOpenText(thread) : keptText(thread));
      continue;
    }
    if (cur?.status === "new") {
      const own = (JSON.parse(cur.payload_json) as ReplyPayload).origin === "resolve";
      if (own && open) out.discard.push(cur.id);
      // drafts.ts writerRank: every other writer is higher than the re-check.
      if (!own && !open) out.notes.push(keptText(thread));
      if (!own || open) continue;
    }
    if (open || userDraft(cur, true)) continue;
    const outdated = c.verdict === "outdated";
    // Keep open answers the outdated verdict of one head.
    if (outdated && cur && keptOpen(cur) && ((JSON.parse(cur.payload_json) as ReplyPayload).recheck?.head ?? cur.run_head) === head)
      continue;
    const body = c.verdict === "fixed" ? `Fixed at ${shortHash(head)}. Thanks.` : c.reply;
    const payload: ReplyPayload = {
      thread,
      action: outdated ? "none" : "reply",
      body,
      reason: c.reason,
      evidenceStatus: "code",
      judgement: outdated ? null : "settled",
      replyTo: last.id,
      resolve: true,
      resolveEvidence: c.reason,
      resolveTick: !outdated,
      threadOpen: true,
      origin: "resolve",
      recheck: { verdict: c.verdict, head },
    };
    out.items.push({ kind: "reply", payload_json: JSON.stringify(payload), body, ...NO_ANCHOR, status: "new", thread, edited: 0 });
  }
  return out;
}
