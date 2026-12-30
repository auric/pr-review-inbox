// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The part gate and the part events of the sync (docs/plans/review-v2/spec.md sections 6.10, 6.20.7, and 6.20.11). Nothing here
// pushes, posts, or reads a server: the sync wrote every fact to SQLite before.
import type { Database } from "bun:sqlite";
import type { BuildState } from "../../shared/build";
import type { PartKind, PartState } from "../../shared/task";
import { otherOpen, pointerRow } from "../../shared/task-status";
import { buildOf } from "../inbox/builds";
import type { PartEvent } from "./machine";
import { type MarkedRow, type PrRow, prRows, unsettled } from "./repos";
import {
  advance,
  advancePart,
  awayOf,
  blockedOf,
  lowerHowOf,
  lowerOf,
  nothingLeft,
  type PartRow,
  partHoldOf,
  partOf,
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
  // The parts of open tasks that have no main PR, while another repository has one (no-main-pr.md).
  others: `SELECT p.id, p.task FROM task_part p JOIN task t ON t.id = p.task WHERE t.state NOT IN ('done', 'failed') AND p.pr IS NULL
    AND p.state IN ('self_reviewed', 'pr_open', 'changes_requested', 'approved', 'declined')
    AND EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id AND (x.pr IS NOT NULL OR x.earlier_json IS NOT NULL)) ORDER BY p.task, p.ord`,
  // The parts that can start a round of a repository, or that have one without a push (library-again.md section 4). $task null: every task.
  rounds: `SELECT p.id, p.task FROM task_part p JOIN task t ON t.id = p.task WHERE t.state IN ('implementing', 'ready') AND p.adopted = 0
    AND ($task IS NULL OR t.id = $task) AND p.state IN ('self_reviewed', 'pr_open', 'changes_requested', 'approved', 'merged')
    AND EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id
      AND (x.state = 'merged' OR (x.earlier_json IS NOT NULL AND x.pushed IS NULL AND x.remote_pr IS NULL))) ORDER BY p.task, p.ord`,
  // The merged parts of open tasks with a mark (StepDetail.landed).
  marked: `SELECT p.id, p.task FROM task_part p JOIN task t ON t.id = p.task WHERE t.state NOT IN ('done', 'failed') AND p.state = 'merged'
    AND EXISTS (SELECT 1 FROM task_step s WHERE s.part = p.id AND s.kind = 'push' AND json_extract(s.detail_json, '$.landed') IS NOT NULL)`,
  // The branch of another part of the task.
  inStack: "SELECT 1 FROM task_part WHERE task = $task AND id <> $part AND branch = $branch",
  part: "SELECT * FROM task_part WHERE id = $part AND task = $task",
  busy: "SELECT 1 FROM task_step WHERE task = $task AND part = $part AND state IN ('waiting', 'running')",
  unlink: "UPDATE task_part SET pr = NULL, remote_pr = NULL WHERE id = $id",
  parts: "SELECT * FROM task_part WHERE task = $id ORDER BY ord",
  states: "SELECT state FROM task_part WHERE task = $id",
  // The building tasks with a part that can wait for another repository of a part below (large-repos.md table 7.3).
  repoWaits: `SELECT id FROM task t WHERE state = 'implementing' AND blocked_json IS NULL
    AND EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id AND p.state = 'planned')
    AND EXISTS (SELECT 1 FROM task_pr x JOIN task_part p ON p.id = x.part WHERE p.task = t.id) ORDER BY id`,
  // $task null: every task.
  ended: `SELECT id, version FROM task t WHERE state = 'ready' AND ($task IS NULL OR id = $task) AND EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id)
    AND NOT EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id AND p.state NOT IN ('merged', 'abandoned'))`,
};

const WAITS_PR = new Set<PartState>(["planned", "implementing", "self_reviewed"]);
const IN_REVIEW = new Set<PartState>(["pr_open", "changes_requested", "approved"]);

type Reviewer = { name: string; status: string };

const reviewersOf = (json: string | null): Reviewer[] => (json === null ? [] : (JSON.parse(json) as Reviewer[]));
const asksOf = (list: Reviewer[]) => list.filter((r) => r.status === "NEEDS_WORK").map((r) => r.name);
const asked = (db: Database, pr: number) =>
  asksOf(reviewersOf((db.query(SQL.pr).get({ id: pr }) as { reviewers_json: string | null } | null)?.reviewers_json ?? null)).length > 0;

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

// The open PRs that a part without a main PR follows.
const followed = (rows: readonly PrRow[]) =>
  rows.flatMap((r) => (r.role !== "main" && r.pr !== null && r.state === "pr_open" ? [{ ...r, pr: r.pr }] : []));

// no-main-pr.md: the gate of a part, without a main PR the one over all open PRs of its other repositories. It passes when each of them
// passes. null also while the sync did not read one of them.
export function gateOf(db: Database, t: TaskRow, part: PartRow, approvals: number): PartGate | null {
  if (part.pr !== null || !IN_REVIEW.has(part.state)) return partGate(db, part, approvals);
  const open = followed(prRows(db, t, part));
  const gates = open.flatMap((r) => {
    const gate = partGate(db, { pr: r.pr }, approvals);
    return gate ? [{ ...gate, name: `${r.project}/${r.repo} #${r.remotePr}` }] : [];
  });
  const failing = gates.filter((g) => !g.pass);
  if (!gates.length || (!failing.length && gates.length < open.length)) return null;
  const shown = failing.length ? failing : gates;
  return { pass: !failing.length, why: shown.map((g) => (open.length > 1 ? `${g.name}: ${g.why}` : g.why)).join(" ") };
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
  if (asked(db, part.pr)) return "CHANGES_REQUESTED";
  const gate = partGate(db, part, approvals);
  return gate === null ? null : gate.pass ? "GATE_PASSED" : "GATE_FAILED";
}

// no-main-pr.md section 6, the holds of MERGED that the stored rows show: a step or a reason of the part, a pointer to move, and a main
// repository on the branch of another part, because that branch can end without a merge (AC-PRG240).
function held(db: Database, t: TaskRow, part: PartRow, rows: readonly PrRow[]): boolean {
  const reason = blockedOf(t);
  if (part.blocked_json !== null || (reason && (partOf(db, reason) ?? part.id) === part.id)) return true;
  if (db.query(SQL.busy).get({ task: t.id, part: part.id }) || pointerRow(rows)) return true;
  const main = rows.find((r) => r.role === "main") as PrRow;
  return db.query(SQL.inStack).get({ task: t.id, part: part.id, branch: main.baseBranch }) !== null;
}

// no-main-pr.md section 6: the event of a part without a main PR, from the PRs of its other repositories. null while the main repository has
// a change, because that change needs its PR first. checked: the base check confirmed each mark and found no uncommitted work. Only then
// the part can end as merged.
function othersEvent(db: Database, t: TaskRow, part: PartRow, checked: boolean): PartEvent["type"] | null {
  const rows = prRows(db, t, part);
  if (part.pr !== null || !rows.some((r) => r.role === "main" && r.same)) return null;
  // The PR of an earlier round merged.
  const states = rows.flatMap((r) => (r.role === "main" ? [] : [...(r.earlier ? ["merged"] : []), ...(r.pr !== null ? [r.state] : [])]));
  // A stopped task takes no LAST_PR_OPEN, so the part waits for the sync after Continue.
  if (part.state === "self_reviewed") return states.length && t.state !== "stopped" ? "PR_OPENED" : null;
  const open = followed(rows);
  if (open.length) {
    if (part.state === "declined") return "REOPENED";
    if (open.some((r) => asked(db, r.pr))) return "CHANGES_REQUESTED";
    const gate = gateOf(db, t, part, approvalsOf(db, t));
    return gate === null ? null : gate.pass ? "GATE_PASSED" : "GATE_FAILED";
  }
  // A repository that still needs its PR.
  if (otherOpen(rows)) return null;
  if (states.includes("merged")) return checked && !held(db, t, part, rows) ? "MERGED" : null;
  return states.includes("declined") ? "DECLINED" : null;
}

function lastOpen(db: Database, id: number, now: number) {
  const t = taskRow(db, id);
  if (!t) return;
  const states = (db.query(SQL.states).all({ id }) as { state: PartState }[]).map((p) => p.state);
  if (t.state === "implementing" && !states.some((s) => WAITS_PR.has(s)))
    advance(db, { task: id, version: t.version }, { type: "LAST_PR_OPEN" }, {}, now);
}

// no-main-pr.md rules 3 and 5: moves a part without a main PR until its machine takes no more event, then its task. pr.ts calls it in the
// transaction of a new PR, and each sync cycle repeats it, so an app stop loses no event. true: the part moved. checked: as othersEvent.
export function followOthers(db: Database, id: number, partId: number, now = Date.now(), checked = false): boolean {
  return db.transaction((): boolean => {
    let moved = false;
    for (;;) {
      const t = taskRow(db, id);
      const part = db.query(SQL.part).get({ part: partId, task: id }) as PartRow | null;
      const type = t && part && othersEvent(db, t, part, checked);
      if (!type) break;
      const a = advancePart(db, { task: id, version: t.version, part: partId }, { type }, { gate: type === "GATE_PASSED" }, now);
      if (a.status !== 200) break;
      moved = true;
    }
    if (moved) lastOpen(db, id, now);
    return moved;
  })();
}

// true: the part ends as merged when its base check finds nothing against it.
export function endDue(db: Database, id: number, partId: number): boolean {
  const t = taskRow(db, id);
  const part = db.query(SQL.part).get({ part: partId, task: id }) as PartRow | null;
  return !!t && !!part && othersEvent(db, t, part, true) === "MERGED";
}

const partRow = (db: Database, id: number, partId: number) => db.query(SQL.part).get({ part: partId, task: id }) as PartRow;
export const rowsOf = (db: Database, id: number, partId: number) => prRows(db, taskRow(db, id) as TaskRow, partRow(db, id, partId));
export const markedRows = (db: Database, id: number, partId: number): MarkedRow[] =>
  unsettled(partRow(db, id, partId).state, rowsOf(db, id, partId));

// The ready tasks that ALL_MERGED ends now. task null: of every task.
export const endsNow = (db: Database, task: number | null) =>
  (db.query(SQL.ended).all({ task }) as { id: number; version: number }[]).filter((t) => nothingLeft(db, t.id));

// no-main-pr.md section 6: the open tasks whose next step is the base check: a part waits for its end, or its last check kept it open, or a
// merged part has a mark without a confirmation, or the task ends when its folders hold no change (AC-LG62). Each sync cycle asks for that
// check, so an app stop holds no part for good.
export function endsDue(db: Database): number[] {
  const out = new Set<number>();
  for (const p of db.query(SQL.others).all() as { id: number; task: number }[])
    if (partHoldOf(db, p.id) || endDue(db, p.task, p.id)) out.add(p.task);
  for (const p of db.query(SQL.marked).all() as { id: number; task: number }[]) if (markedRows(db, p.task, p.id).length) out.add(p.task);
  for (const t of endsNow(db, null)) out.add(t.id);
  // The base check reads no other task state.
  return [...out].filter((id) => ["implementing", "ready"].includes((taskRow(db, id) as TaskRow).state));
}

// library-again.md section 4: the merged rows with new commits (again, elsewhere), and the rounds that sent nothing. task null: of every task.
export type RoundRow = PrRow & { id: number; task: number };
export const roundRows = (db: Database, task: number | null): RoundRow[] =>
  (db.query(SQL.rounds).all({ task }) as { id: number; task: number }[]).flatMap((p) =>
    rowsOf(db, p.task, p.id).flatMap((r) =>
      r.again || r.elsewhere || (r.earlier && r.remotePr === null && r.pushed === null) ? [{ ...r, id: r.id as number, task: p.task }] : [],
    ),
  );
// The tasks whose base check starts a round, or gives a merged row back. Each sync cycle asks for it, so an app stop loses no round.
export const roundsDue = (db: Database): number[] => [
  ...new Set(roundRows(db, null).flatMap((r) => (r.again || (r.same && !r.landed) ? [r.task] : []))),
];

// spec.md section 6.20.11: after a sync cycle, the part events of the parts that follow the changed PRs, then LAST_PR_OPEN of their tasks.
// add-repo.md section 12.4: then ALL_MERGED of each ready task whose parts all ended, also without a changed PR, because an app stop can
// lose the change. later (AC-LG62): the base check ends this task, after the work on it ended and after a look into its folders. Returns the
// IDs of the changed tasks.
export function syncParts(
  db: Database,
  prIds: readonly number[],
  now = Date.now(),
  later: (id: number) => boolean = () => false,
): number[] {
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
  for (const id of changed) db.transaction(() => lastOpen(db, id, now))();
  for (const p of db.query(SQL.others).all() as { id: number; task: number }[])
    if (followOthers(db, p.task, p.id, now)) changed.add(p.task);
  for (const t of endsNow(db, null))
    if (!later(t.id) && advance(db, { task: t.id, version: t.version }, { type: "ALL_MERGED" }, {}, now).status === 200) changed.add(t.id);
  return [...changed];
}

// spec.md section 6.20.11: the loop starts only for a task in implementing, with no reason, and with a part that the scheduler starts.
export function startable(db: Database, id: number): boolean {
  const t = taskRow(db, id);
  if (t?.state !== "implementing" || t.blocked_json !== null) return false;
  return (scheduleOf(db, t, db.query(SQL.parts).all({ id }) as PartRow[])?.starts.length ?? 0) > 0;
}

// large-repos.md section 10: the merge of a library PR changes no part, and the app can end between that merge and the start.
export const repoWaits = (db: Database): number[] => (db.query(SQL.repoWaits).all() as { id: number }[]).map((t) => t.id);

// spec.md section 6.20.10: a part whose lower part merged, while no base check told how it merged yet.
export function lowerUnread(db: Database, id: number): boolean {
  const t = taskRow(db, id);
  if (!t) return false;
  const rows = db.query(SQL.parts).all({ id }) as PartRow[];
  return rows.some((p) => lowerOf(db, t, p, rows) !== null && lowerHowOf(db, p.id) === null);
}
