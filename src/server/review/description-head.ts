// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Description may be out of date": the pr_description row of a PR (migration 067).
import type { Database } from "bun:sqlite";
import type { DescriptionStale } from "../../shared/dto";

// The columns that DescriptionRow needs, for a query on pull_request p.
export const DESCRIPTION_COLUMNS = `p.my_role, p.state, p.source_head, (SELECT head FROM pr_description WHERE pr = p.id) AS description_head,
  (SELECT ask FROM pr_description WHERE pr = p.id) AS description_ask`;

const SQL = {
  written: `INSERT INTO pr_description (pr, head, ask) VALUES ($id, $head, NULL)
    ON CONFLICT (pr) DO UPDATE SET head = excluded.head, ask = NULL`,
  keep: `INSERT INTO pr_description (pr, head, ask) SELECT id, source_head, NULL FROM pull_request WHERE id = $id
    ON CONFLICT (pr) DO UPDATE SET head = excluded.head, ask = NULL`,
  ask: `INSERT INTO pr_description (pr, head, ask) VALUES ($id, NULL, $ask) ON CONFLICT (pr) DO UPDATE SET ask = excluded.ask`,
};

export type DescriptionRow = {
  my_role: string | null;
  state: string | null;
  source_head: string | null;
  description_head: string | null;
  description_ask: string | null;
};

// Only an own open PR shows the chip, because only there Write description can start.
export function descriptionStale(r: DescriptionRow): DescriptionStale | null {
  if (r.my_role !== "AUTHOR" || r.state !== "OPEN") return null;
  if (r.description_ask) return { why: "ask", text: r.description_ask };
  if (r.description_head && r.source_head && r.source_head !== r.description_head) return { why: "commits", text: "" };
  return null;
}

// The app posted a description that was written for head. A new record clears the reviewer request.
export function recordDescriptionHead(db: Database, id: number, head: string | null): void {
  db.query(SQL.written).run({ id, head });
}

// Keep as is: the current head counts as described. false: no such PR.
export function keepDescription(db: Database, id: number): boolean {
  return db.query(SQL.keep).run({ id }).changes > 0;
}

export function storeDescriptionAsk(db: Database, id: number, ask: string): void {
  db.query(SQL.ask).run({ id, ask });
}
