// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Add as draft of an Explain risk (docs/plans/review-v2/spec.md AC-B480 to AC-B482): the risk becomes a finding item of its explain
// run, as the questions of that run are question items. Nothing posts here. The user accepts the finding and posts it in Drafts.
import type { Database } from "bun:sqlite";
import type { ReviewItemDto } from "../../shared/dto";
import { explainResult, type FindingPayload } from "../../shared/review";
import { findingItem, type StoredRisk } from "./judge";
import { type ItemRow, SQL as ROWS, RUN_COLS, toItemDto } from "./run-rows";

export type RiskDraftResult =
  | { status: 200 | 201; item: ReviewItemDto; pr: number }
  | { status: 404; error: string }
  | { status: 409; error: string };

const SQL = {
  run: `SELECT r.id, r.explain_json, r.source_head, p.source_head AS pr_head FROM review_run r JOIN pull_request p ON p.id = r.pr
    WHERE r.id = $run AND r.pr = $pr AND r.kind = 'explain'`,
  // The run whose questions the Drafts list shows (web/review/model.ts latestExplain).
  newest: `SELECT id FROM review_run WHERE pr = $pr AND kind = 'explain' AND status IN ('completed', 'incomplete')
    ORDER BY id DESC LIMIT 1`,
  draft: `SELECT i.*, ${RUN_COLS} FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.run = $run AND i.kind = 'finding' AND json_extract(i.payload_json, '$.fromExplain') = $risk`,
  byId: `SELECT i.*, ${RUN_COLS} FROM review_item i JOIN review_run r ON r.id = i.run WHERE i.id = $id`,
};

// risk: the index in explain_json risks. A second call returns the item of the first call.
export function riskDraft(db: Database, pr: number, run: number, risk: number): RiskDraftResult {
  const row = db.query(SQL.run).get({ pr, run }) as {
    id: number;
    explain_json: string | null;
    source_head: string | null;
    pr_head: string | null;
  } | null;
  if (!row) return { status: 404, error: "Explain run not found." };
  const newest = db.query(SQL.newest).get({ pr }) as { id: number } | null;
  if (newest?.id !== row.id) return { status: 409, error: "A newer Explain result exists. Open it first." };
  let raw: { risks?: StoredRisk[] } | null = null;
  try {
    raw = JSON.parse(row.explain_json ?? "null");
  } catch {}
  if (!raw || !explainResult.safeParse(raw).success) return { status: 409, error: "The Explain result cannot be read." };
  const r = raw.risks?.[risk];
  if (!r) return { status: 404, error: "Risk not found." };
  // An Explain run from before Add as draft stored no anchor. Its risk links into the diff only.
  const a = r.anchor;
  if (r.path === null || r.line === null || !a || !Array.isArray(a.excerpt))
    return { status: 409, error: "This risk has no stored place in the diff. Run Explain again to add it as a draft." };
  const add = db.transaction((): RiskDraftResult => {
    const had = db.query(SQL.draft).get({ run, risk }) as ItemRow | null;
    if (had) return { status: 200, item: toItemDto(had), pr };
    // A draft at an older head could never post (outbox.ts blockedDrafts), so the user runs Explain again first.
    if (row.source_head !== row.pr_head)
      return { status: 409, error: "The head changed since this Explain result. Run Explain again, then add the new risk." };
    // Explain gives no severity, confidence, or evidence. minor and medium add no Nit or "Can you check this?" lead to the post.
    const f: FindingPayload = {
      path: r.path as string,
      side: r.side,
      line: r.line as number,
      lineEnd: r.lineEnd,
      anchorText: r.anchorText,
      severity: "minor",
      category: "risk",
      body: r.text,
      evidence: "",
      evidenceStatus: "unverified",
      confidence: "medium",
      agent: null,
      title: "",
      trigger: "",
      cause: null,
      rule: "",
      module: "core",
      anchor: a,
      fromExplain: risk,
    };
    const { id } = db.query(`${ROWS.item} RETURNING id`).get({ run, ...findingItem(f) }) as { id: number };
    return { status: 201, item: toItemDto(db.query(SQL.byId).get({ id }) as ItemRow), pr };
  });
  return add();
}
