// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The part gate and the part events of the sync (docs/plans/review-v2/spec.md sections 6.10, 6.20.7, and 6.20.11). Nothing here
// pushes, posts, or reads a server: the sync wrote every fact to SQLite before.
import type { Database } from "bun:sqlite";
import type { BuildState } from "../../shared/build";
import type { PartKind, PartState } from "../../shared/task";
import { buildOf } from "../inbox/builds";
import type { PartEvent } from "./machine";
import {
  advance,
  advancePart,
  awayOf,
  lowerHowOf,
  lowerOf,
  type PartRow,
  repoSettings,
  scheduleOf,
  type TaskRow,
  taskRow,
  taskSettingsOf,
} from "./tasks";

export type PartGate = { pass: boolean; why: string };

const SQL = {
  pr: "SELECT state, reviewers_json FROM pull_request WHERE id = $id",
  // The parts of open tasks that follow one of the changed PRs, and each part whose PR merged into the branch of another part, because an
  // app stop can lose the change (merged-below.md rule 2).
  linked: `SELECT p.id, p.task, p.pr, p.kind, p.state, p.adopted, r.state AS pr_state FROM task_part p JOIN task t ON t.id = p.task JOIN pull_request r ON r.id = p.pr
    WHERE t.state NOT IN ('done', 'failed') AND (p.pr IN (SELECT value FROM json_each($prs)) OR (r.state = 'MERGED'
      AND EXISTS (SELECT 1 FROM task_part l WHERE l.task = p.task AND l.id <> p.id AND l.branch = r.target_branch))) ORDER BY p.task, p.ord`,
  busy: "SELECT 1 FROM task_step WHERE task = $task AND part = $part AND state IN ('waiting', 'running')",
  unlink: "UPDATE task_part SET pr = NULL, remote_pr = NULL WHERE id = $id",
  parts: "SELECT * FROM task_part WHERE task = $id ORDER BY ord",
  states: "SELECT state FROM task_part WHERE task = $id",
  ended: `SELECT id, version FROM task t WHERE state = 'ready' AND EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id)
    AND NOT EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id AND p.state NOT IN ('merged', 'abandoned'))`,
};

const WAITS_PR = new Set<PartState>(["planned", "implementing", "self_reviewed"]);

type Reviewer = { name: string; status: string };

const reviewersOf = (json: string | null): Reviewer[] => (json === null ? [] : (JSON.parse(json) as Reviewer[]));
const asksOf = (list: Reviewer[]) => list.filter((r) => r.status === "NEEDS_WORK").map((r) => r.name);

const BUILD_WHY: Record<BuildState, string> = {
  none: "No builds reported.",
  failed: "A build failed.",
  running: "A build runs.",
  passed: "The builds passed.",
  other: "A build was cancelled, or its state is unknown.",
};

export const approvalsOf = (db: Database, t: TaskRow) => taskSettingsOf(t).approvals ?? repoSettings(db, t.project, t.repo).approvals;

// null: the part has no open PR. Builds never hold the gate, and why names their state (spec.md section 6.10). A pr_build row of an older
// head counts as not read. The sync stores no properties.openTaskCount, so no task rule applies (section 6.20.11). kind spec: the spec
// gate, which reads no build (section 6.10).
export function partGate(db: Database, part: { pr: number | null; kind?: PartKind }, approvals: number): PartGate | null {
  if (part.pr === null) return null;
  const pr = db.query(SQL.pr).get({ id: part.pr }) as { state: string | null; reviewers_json: string | null } | null;
  if (pr?.state !== "OPEN") return null;
  const reviewers = reviewersOf(pr.reviewers_json);
  const asks = asksOf(reviewers);
  if (asks.length) return { pass: false, why: `${asks.join(", ")} ${asks.length === 1 ? "asks" : "ask"} for changes.` };
  const approved = reviewers.filter((r) => r.status === "APPROVED").length;
  if (approved < approvals) return { pass: false, why: `Waits for approvals: ${approved} of ${approvals}.` };
  if (part.kind === "spec") return { pass: true, why: "Approved." };
  const build = buildOf(db, part.pr);
  return { pass: true, why: `Approved. ${build ? BUILD_WHY[build.state] : "The app has not read the builds of the newest commit yet."}` };
}

type LinkedPart = { id: number; task: number; pr: number; kind: PartKind; state: PartState; adopted: number; pr_state: string | null };

// The event of one part for the synced PR. The part machine refuses an event that its state does not take. A PR in the branch of another
// part ends its part only when the target has the code. A tracked PR has no branch that the app can move, so its part ends as declined
// (merged-below.md rules 1 and 7).
function eventOf(db: Database, part: LinkedPart, approvals: number): PartEvent["type"] | null {
  if (part.pr_state === "MERGED") {
    const away = awayOf(db, part.id);
    if (!away) return "MERGED";
    return away.state !== "gone" ? null : part.adopted === 1 ? "DECLINED" : "MISSED";
  }
  if (part.pr_state === "DECLINED") return "DECLINED";
  const pr = db.query(SQL.pr).get({ id: part.pr }) as { reviewers_json: string | null } | null;
  if (asksOf(reviewersOf(pr?.reviewers_json ?? null)).length) return "CHANGES_REQUESTED";
  const gate = partGate(db, part, approvals);
  return gate === null ? null : gate.pass ? "GATE_PASSED" : "GATE_FAILED";
}

// spec.md section 6.20.11: after a sync cycle, the part events of the parts that follow the changed PRs, then LAST_PR_OPEN of their tasks.
// add-repo.md section 12.4: then ALL_MERGED of each ready task whose parts all ended, also without a changed PR, because an app stop can
// lose the change. Returns the IDs of the changed tasks.
export function syncParts(db: Database, prIds: readonly number[], now = Date.now()): number[] {
  const rows = db.query(SQL.linked).all({ prs: JSON.stringify(prIds) }) as LinkedPart[];
  const changed = new Set<number>();
  for (const r of rows)
    db.transaction(() => {
      // AC-PRG116: somebody opened the declined PR again. The event of its gate comes after that.
      const was = taskRow(db, r.task);
      if (was && r.state === "declined" && r.pr_state === "OPEN") {
        const a = advancePart(db, { task: was.id, version: was.version, part: r.id }, { type: "REOPENED" }, {}, now);
        if (a.status === 200) changed.add(was.id);
      }
      const t = taskRow(db, r.task);
      const event = t && eventOf(db, r, approvalsOf(db, t));
      if (!t || !event) return;
      const missed = event === "MISSED";
      // A push, a move, or a run of the part works on the PR that MISSED takes away.
      if (missed && ((t.state !== "implementing" && t.state !== "ready") || db.query(SQL.busy).get({ task: t.id, part: r.id }))) return;
      const a = advancePart(db, { task: t.id, version: t.version, part: r.id }, { type: event }, { gate: event === "GATE_PASSED" }, now);
      if (a.status !== 200) return;
      changed.add(t.id);
      if (!missed) return;
      db.query(SQL.unlink).run({ id: r.id });
      if (t.state === "ready") advance(db, { task: t.id, version: a.version }, { type: "START_BUILDING" }, {}, now);
    })();
  for (const id of changed)
    db.transaction(() => {
      const t = taskRow(db, id);
      if (!t) return;
      const states = (db.query(SQL.states).all({ id }) as { state: PartState }[]).map((p) => p.state);
      if (t.state === "implementing" && !states.some((s) => WAITS_PR.has(s)))
        advance(db, { task: id, version: t.version }, { type: "LAST_PR_OPEN" }, {}, now);
    })();
  for (const t of db.query(SQL.ended).all() as { id: number; version: number }[])
    if (advance(db, { task: t.id, version: t.version }, { type: "ALL_MERGED" }, {}, now).status === 200) changed.add(t.id);
  return [...changed];
}

// spec.md section 6.20.11: the loop starts only for a task in implementing, with no reason, and with a part that the scheduler starts.
export function startable(db: Database, id: number): boolean {
  const t = taskRow(db, id);
  if (t?.state !== "implementing" || t.blocked_json !== null) return false;
  return (scheduleOf(db, t, db.query(SQL.parts).all({ id }) as PartRow[])?.starts.length ?? 0) > 0;
}

// spec.md section 6.20.10: a part whose lower part merged, while no base check told how it merged yet.
export function lowerUnread(db: Database, id: number): boolean {
  const t = taskRow(db, id);
  if (!t) return false;
  const rows = db.query(SQL.parts).all({ id }) as PartRow[];
  return rows.some((p) => lowerOf(db, t, p, rows) !== null && lowerHowOf(db, p.id) === null);
}
