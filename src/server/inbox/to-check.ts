// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// PrRow.toCheck: the N of "Check N drafts" (web/review/useReview.tsx open), so the row and the button of the PR give one number. The
// folds More and Pre-existing and the refuted findings do not count (docs/plans/ui-polish-design.md section 3).
import type { Database } from "bun:sqlite";
import type { ReviewItemDto, Volume } from "../../shared/dto";
import { undecided, undecidedGone } from "../../shared/outcome";
import { displayGroup, type FindingPayload } from "../../shared/review";
import type { TurnMsg } from "../../shared/turn";
import { NOT_REVISION, toItemDto } from "../review/run-rows";
import type { OpenDraft } from "./stale";

// The runs of the Drafts list: web/review/model.ts latestReview and latestExplain, and each ask run for the drafts that the user made
// from its answer (run-rows.ts askItems). One query for all PRs. $pr null: every PR.
// volume: read once per run, because the text of the run row before it can be large.
const OPEN = `WITH latest(pr, run, ask) AS (
    SELECT p.id, (SELECT r.id FROM review_run r WHERE r.pr = p.id AND r.kind = 'review'
      ORDER BY r.status IN ('cancelled', 'failed'), r.id DESC LIMIT 1), 0 FROM pull_request p WHERE $pr IS NULL OR p.id = $pr
    UNION ALL
    SELECT p.id, (SELECT r.id FROM review_run r WHERE r.pr = p.id AND r.kind = 'explain' AND r.status IN ('completed', 'incomplete')
      ORDER BY r.id DESC LIMIT 1), 0 FROM pull_request p WHERE $pr IS NULL OR p.id = $pr
    UNION ALL
    SELECT r.pr, r.id, 1 FROM review_run r WHERE r.kind = 'ask' AND r.pr IS NOT NULL AND ($pr IS NULL OR r.pr = $pr)),
  runs(pr, run, ask, volume) AS MATERIALIZED (
    SELECT l.pr, l.run, l.ask, json_extract(r.summary_json, '$.volume') FROM latest l JOIN review_run r ON r.id = l.run)
  SELECT x.pr, i.kind, i.payload_json, x.volume
  FROM runs x CROSS JOIN review_item i ON i.run = x.run
  WHERE i.status = 'new' AND i.kind IN ('finding', 'question') AND ${NOT_REVISION}
    AND (x.ask = 0 OR json_extract(i.payload_json, '$.fromAsk') = x.run)`;

// The open findings of the main list and the open questions, by PR.
export function openItems(db: Database, pr: number | null): Map<number, number> {
  type Raw = { pr: number; kind: ReviewItemDto["kind"]; payload_json: string; volume: Volume | null };
  const out = new Map<number, number>();
  for (const r of db.query(OPEN).all({ pr }) as Raw[])
    if (r.kind === "question" || displayGroup(JSON.parse(r.payload_json) as FindingPayload, r.volume ?? undefined) === "main")
      out.set(r.pr, (out.get(r.pr) ?? 0) + 1);
  return out;
}

// drafts: openDrafts of the PR, without those that a live task takes (queries.ts). threads: the messages of the PR by thread. A draft without a card on the page does not wait.
export const openReplies = (drafts: OpenDraft[], threads: Map<number, TurnMsg[]>) =>
  drafts.filter((d) => {
    const msgs = threads.get(d.thread as number);
    const it = toItemDto(d);
    return !!msgs && undecided(it) && !(undecidedGone(it) && msgs.some((m) => m.threadResolved));
  }).length;
