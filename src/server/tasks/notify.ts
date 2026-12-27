// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Task notifications (docs/plans/review-v2/spec.md section 6.13): needs_you for a new wait or a stop by the restart recovery,
// part_ready for each part head that waits for its PR and for each PR that the PR grant opened (section 6.38), needs_you for a new part
// wait (section 6.25.7), and spec_approved for each head of the spec part that colleagues approved. One tab claims each event, as
// src/web/notify.ts.
import type { Database } from "bun:sqlite";
import type { ClaimedTaskEvent, PartWaitKind, TaskRowDto } from "../../shared/dto";
import { type PartKind, RUN_CANCELLED, type TaskEventKind } from "../../shared/task";
import { rowStatus } from "../../shared/task-status";
import { baseCheckOf, hasGrant, opensItself, partsPlan, RESTART_REF, rowDto, type TaskRow, taskRow } from "./tasks";

const SQL = {
  last: "SELECT ref FROM task_event WHERE task = $task AND kind = 'needs_you' AND ref NOT LIKE 'pr|%' ORDER BY id DESC LIMIT 1",
  lastPr: "SELECT ref FROM task_event WHERE task = $task AND kind = 'needs_you' AND ref LIKE 'pr|%' ORDER BY id DESC LIMIT 1",
  // A red build that runs again and fails again is no new wait.
  toldBuild: "SELECT 1 FROM task_event WHERE task = $task AND kind = 'needs_you' AND ref LIKE 'pr|%' AND instr(ref, $key) > 0 LIMIT 1",
  // The parts that hold a reason or a step that waits or runs, so partWait gives them no wait. A sort of the PR comments counts too: a
  // Stop of it brings the last wait back, which is no new wait.
  busy: `SELECT p.id FROM task_part p WHERE p.task = $task AND (p.blocked_json IS NOT NULL
    OR EXISTS (SELECT 1 FROM task_step s WHERE s.part = p.id AND s.state IN ('waiting', 'running'))
    OR EXISTS (SELECT 1 FROM review_run r WHERE r.kind = 'reply' AND r.status = 'running'
      AND (r.pr = p.pr OR r.pr IN (SELECT x.pr FROM task_pr x WHERE x.part = p.id))))`,
  linked: `SELECT p.task FROM task_part p JOIN json_each($prs) j ON j.value = p.pr
    UNION SELECT p.task FROM task_pr x JOIN json_each($prs) j ON j.value = x.pr JOIN task_part p ON p.id = x.part`,
  insert: "INSERT INTO task_event (task, kind, ref, created_at) VALUES ($task, $kind, $ref, $now) ON CONFLICT DO NOTHING",
  // One statement, so two concurrent claims never return the same event.
  claim: "UPDATE task_event SET claimed_at = $now WHERE claimed_at IS NULL RETURNING id, task, kind, ref, created_at",
  // part-session.md section 9.4 rule 6: held is no waiting reason.
  waits: `SELECT json_extract(blocked_json, '$.step') AS step FROM task_part WHERE task = $task AND blocked_json IS NOT NULL
    AND json_extract(blocked_json, '$.kind') IS NOT 'held' ORDER BY ord`,
  // A part waits for its PR only while its task builds, neither the part nor the task holds a reason, and no step of it waits or runs,
  // such as "Fix these too" or an update. spec-pr-path.md section 4.2: the spec part waits for its spec PR too.
  ready: `SELECT p.id, p.ord, p.head, p.kind, p.state FROM task_part p JOIN task t ON t.id = p.task AND t.state = 'implementing'
    WHERE p.task = $task AND p.state = 'self_reviewed' AND p.blocked_json IS NULL AND t.blocked_json IS NULL
    AND NOT EXISTS (SELECT 1 FROM task_step s WHERE s.part = p.id AND s.state IN ('waiting', 'running')) ORDER BY p.ord`,
  // spec-pr-path.md section 4.4: the spec part after the spec gate passed.
  spec: "SELECT head FROM task_part WHERE task = $task AND kind = 'spec' AND state = 'approved' ORDER BY ord LIMIT 1",
  // prs: the PRs that the app opened, not a PR of somebody else that it found (spec.md AC-PRG254).
  opened: `SELECT ord, kind, (SELECT COUNT(DISTINCT s.item) FROM task_step s WHERE s.part = p.id AND s.kind = 'pr' AND s.state = 'ok'
      AND json_extract(s.detail_json, '$.byApp') = 1) AS prs
    FROM task_part p WHERE id = $part AND state <> 'self_reviewed'`,
  part: "SELECT id, ord, head, kind, state FROM task_part WHERE id = $part",
  told: "SELECT 1 FROM task_event WHERE task = $task AND kind = 'part_ready' AND ref = $ref",
  // An opening after the newest commit of the part.
  tried: `SELECT 1 FROM task_step WHERE part = $part AND kind IN ('push', 'pr') AND id > (SELECT COALESCE(MAX(id), 0) FROM task_step
    WHERE part = $part AND kind IN ('commit', 'update') AND state = 'ok') LIMIT 1`,
};

export const RESTART_TEXT = "The app restarted and stopped this task. Continue goes on from there.";
// spec.md section 6.36.1: code part 1 starts by itself after the spec gate.
export const specApprovedText = (key: string) => `Colleagues approved the plan of ${key}. Part 1 starts.`;
export const specReadyText = (key: string) => `The plan of ${key} is ready for its spec PR.`;

type Ready = { id: number; ord: number; head: string | null; kind: PartKind; state: string };
// parts: the count of the code parts.
const readyText = (key: string, p: Ready, parts: number) =>
  p.kind === "spec" ? specReadyText(key) : `Part ${p.ord} of ${parts} is ready for its PR.`;
// no-main-pr.md section 7: a part without a change waits for no PR. Its own wait tells of it.
const readyParts = (db: Database, t: TaskRow): Ready[] => {
  const all = db.query(SQL.ready).all({ task: t.id }) as Ready[];
  const waits = all.length ? rowDto(db, t, null).progress.waits : [];
  return all.filter((p) => !waits.some((w) => w.part === p.id && w.kind === "no-change"));
};
// spec.md section 6.13: the ref of part_ready is the part ID and its head, so a new head after a fix notifies again.
const readyRef = (p: Pick<Ready, "id" | "head">) => `${p.id}@${p.head ?? ""}`;

// AC-PRG3: the ref of the part_ready event of an opened PR. The kind stays, so the CHECK of the table needs no migration.
const OPENED = "opened|";
export const noteOpened = (db: Database, task: number, part: number, now: number) =>
  insert(db, task, "part_ready", `${OPENED}${part}`, now);
// AC-PRG28: the ref of the one event of an opening that failed or that the app refused, by the part head. It takes the place of part_ready
// and of the "open-failed" wait. openingFailed: only for a part that is not done with its PRs.
const UNOPENED = "failed|";
export const openingFailed = (db: Database, part: number) => db.query(SQL.tried).get({ part }) !== null;
const unopenedRef = (p: { id: number; head: string | null }) => `${UNOPENED}${readyRef(p)}`;
const told = (db: Database, task: number, p: { id: number; head: string | null }) =>
  db.query(SQL.told).get({ task, ref: unopenedRef(p) }) !== null;
export const noteUnopened = (db: Database, task: number, part: number, now: number) =>
  insert(db, task, "part_ready", unopenedRef(db.query(SQL.part).get({ part }) as Ready), now);
// The grant tells of the failed opening of this part itself.
function grantTells(db: Database, task: number, part: number, grant: boolean) {
  const p = db.query(SQL.part).get({ part }) as Ready | null;
  return p !== null && (told(db, task, p) || (grant && p.state === "self_reviewed" && openingFailed(db, part)));
}

// The spec part of a task that colleagues approved, with the head of its PR, the ref of spec_approved.
const approvedSpec = (db: Database, id: number) => db.query(SQL.spec).get({ task: id }) as { head: string | null } | null;

// The wait of each task at its last check, per database. null: the task did not wait. prs: the part waits of the task by their keys.
const seen = new WeakMap<Database, { waits: Map<number, string | null>; prs: Map<number, string[]> }>();

const lastRef = (db: Database, sql: string, task: number) => {
  const last = db.query(sql).get({ task }) as { ref: string } | null;
  return last && last.ref.slice(0, last.ref.lastIndexOf("@"));
};

const PR = "pr|";
// The base check of this app run finds these waits (tasks.ts lowerHowOf, baseCheckOf, partHoldOf).
const CHECKED: ReadonlySet<string> = new Set<PartWaitKind>(["lower", "asked", "theirs", "uncommitted"]);

// spec.md section 6.25.7: the part waits that the row status names, without those that part_ready tells of. No count is in a key.
function prWaits(row: TaskRowDto): { keys: string[]; text: string } | null {
  if (row.closedAt !== null || row.blocked !== null || (row.state !== "implementing" && row.state !== "ready")) return null;
  if (row.progress.planReady) return null;
  const waits = row.progress.waits.filter((w) => w.kind !== "open-pr");
  return {
    keys: waits.map((w) => `${w.part}:${w.kind}${w.head ? `:${w.head}` : ""}`).sort(),
    text: waits.length ? rowStatus({ ...row, progress: { ...row.progress, waits } }).text : "",
  };
}

// The keys of the part waits after this check, with the last keys of each part that this check cannot judge.
function prKeys(db: Database, id: number, keys: string[], last: string[]): string[] {
  const part = (k: string) => Number(k.slice(0, k.indexOf(":")));
  const open = new Set((db.query(SQL.busy).all({ task: id }) as { id: number }[]).map((p) => p.id));
  // After a restart, the base check did not run yet.
  if (!baseCheckOf(db, id)) for (const k of last) if (CHECKED.has(k.split(":")[1] as string)) open.add(part(k));
  return [...last.filter((k) => open.has(part(k))), ...keys.filter((k) => !open.has(part(k)))].sort();
}

// The tasks of the parts with one of these PRs.
export const linkedTasks = (db: Database, prs: number[]): number[] =>
  (db.query(SQL.linked).all({ prs: JSON.stringify(prs) }) as { task: number }[]).map((r) => r.task);

// The wait of the task that is no part wait, or null. A Stop of the user or a cancelled run is no wait to notify.
function waitOf(db: Database, id: number): { wait: string; text: string } | null {
  const t = taskRow(db, id);
  if (!t) return null;
  const row = rowDto(db, t, null);
  const s = rowStatus(row);
  if (!s.needsYou || row.closedAt !== null) return null;
  if (row.state === "stopped" && (row.blocked === null || row.blocked.text === RUN_CANCELLED)) return null;
  if (row.progress.waits.length && prWaits(row)) return null;
  // spec.md section 6.25.7: the steps of the reasons that wait in part rows. A wait without them keeps the old form.
  const queued = (db.query(SQL.waits).all({ task: id }) as { step: number | null }[]).map((r) => r.step ?? "");
  const wait = `${row.state}|${s.text}|${row.blocked?.step ?? ""}|${row.progress.part}${queued.length ? `|${queued.join(",")}` : ""}`;
  return { wait, text: s.text };
}

// The reasons of a wait by step: the first reason, then each waiting one.
const reasonsOf = (w: string) => {
  const f = w.split("|");
  return { state: f[0], steps: [f[2] ?? "", ...(f[4] ? f[4].split(",") : [])] };
};

// spec.md section 6.25.7: a reason that moved up after the user acted on the first one is no new wait. Its reasons are fewer than the
// last ones, and the last wait held each of them.
function movedUp(w: string, last: string): boolean {
  const a = reasonsOf(w);
  const b = reasonsOf(last);
  return a.state === b.state && a.steps.length < b.steps.length && a.steps.every((x) => b.steps.includes(x));
}

const insert = (db: Database, task: number, kind: TaskEventKind, ref: string, now: number) =>
  db.query(SQL.insert).run({ task, kind, ref, now }).changes > 0;

// Adds a needs_you event for each task of ids that starts a new wait, a part_ready event for each new head of a part that waits for its
// PR, and one spec_approved event for each head of the spec PR. true: an event went in, so the caller broadcasts "events".
// The ref of needs_you: the wait, "@", and the time. An equal wait after the task moved on gets a new row.
// prs: the user slug and the tasks that the loop works on. Without them, the check notes no part wait.
export function noteTaskWaits(
  db: Database,
  ids: Iterable<number>,
  now: number,
  prs?: { me: string | null; on?: (task: number) => boolean },
): boolean {
  const s = seen.get(db) ?? { waits: new Map(), prs: new Map() };
  seen.set(db, s);
  const m = s.waits;
  let added = false;
  for (const id of ids) {
    const t = taskRow(db, id);
    const grant = t !== null && hasGrant(db, t);
    if (t && t.closed_at === null) {
      // AC-PRG28: no notice while the app can still open the PR by itself.
      for (const p of readyParts(db, t))
        if (!opensItself(db, t, p) && !told(db, id, p) && insert(db, id, "part_ready", readyRef(p), now)) added = true;
      const spec = approvedSpec(db, id);
      if (spec && insert(db, id, "spec_approved", spec.head ?? "", now)) added = true;
    }
    // The loop works on the part of a task without a parts plan also between two steps.
    const pr = t && prs && (partsPlan(t) || !prs.on?.(id)) ? prWaits(rowDto(db, t, prs.me)) : null;
    if (pr) {
      const last = s.prs.get(id) ?? lastRef(db, SQL.lastPr, id)?.slice(PR.length).split(",") ?? [];
      const keys = prKeys(db, id, pr.keys, last);
      s.prs.set(id, keys);
      const mine = (k: string) => k.endsWith(":open-failed") && grantTells(db, id, Number(k.slice(0, k.indexOf(":"))), grant);
      const again = (k: string) => k.includes(":build:") && db.query(SQL.toldBuild).get({ task: id, key: k }) !== null;
      if (keys.some((k) => !last.includes(k) && !mine(k) && !again(k)) && insert(db, id, "needs_you", `${PR}${keys.join(",")}@${now}`, now))
        added = true;
    }
    // After a restart, the newest event gives the last wait, so a wait that goes on does not notify again.
    if (!m.has(id)) m.set(id, lastRef(db, SQL.last, id));
    const w = waitOf(db, id)?.wait ?? null;
    const last = m.get(id) ?? null;
    if (w === last) continue;
    m.set(id, w);
    if (w !== null && last !== null && movedUp(w, last)) continue;
    // The restart note of recoverTasks already tells of this stop.
    if (last === RESTART_REF && w?.startsWith("stopped|")) continue;
    if (w !== null && insert(db, id, "needs_you", `${w}@${now}`, now)) added = true;
  }
  return added;
}

type EventRow = { id: number; task: number; kind: TaskEventKind; ref: string; created_at: number };

// The text of an event that still holds at claim time, or null.
function eventText(db: Database, t: TaskRow, r: EventRow, me: string | null): string | null {
  if (t.closed_at !== null) return null;
  if (r.kind === "spec_approved") return approvedSpec(db, t.id) ? specApprovedText(t.key) : null;
  if (r.ref.startsWith(OPENED)) {
    const p = db.query(SQL.opened).get({ part: Number(r.ref.slice(OPENED.length)) }) as
      | (Pick<Ready, "ord" | "kind"> & { prs: number })
      | null;
    if (!p?.prs) return null;
    if (p.kind === "spec") return `The app opened the spec PR of ${t.key}. Read its text.`;
    const part = `part ${p.ord} of ${rowDto(db, t, me).progress.parts}`;
    return p.prs > 1 ? `The app opened the ${p.prs} PRs of ${part}. Read their texts.` : `The app opened the PR of ${part}. Read its text.`;
  }
  if (r.ref.startsWith(UNOPENED)) {
    const part = Number(r.ref.slice(UNOPENED.length, r.ref.indexOf("@")));
    const p = db.query(SQL.part).get({ part }) as Ready | null;
    const { waits, parts } = rowDto(db, t, me).progress;
    if (!p || unopenedRef(p) !== r.ref || !waits.some((w) => w.part === part && (w.kind === "open-pr" || w.kind === "open-failed")))
      return null;
    return p.kind === "spec"
      ? `The app could not open the spec PR of ${t.key}.`
      : `The app could not open a PR of part ${p.ord} of ${parts}.`;
  }
  if (r.kind === "part_ready") {
    const p = readyParts(db, t).find((x) => readyRef(x) === r.ref);
    return p ? readyText(t.key, p, rowDto(db, t, me).progress.parts) : null;
  }
  if (r.ref.startsWith(`${RESTART_REF}@`)) return t.state === "stopped" ? RESTART_TEXT : null;
  if (r.ref.startsWith(PR)) return prWaits(rowDto(db, t, me))?.text || null;
  return waitOf(db, t.id)?.text ?? null;
}

// An event whose fact no longer holds at claim time, or of a removed task, stays claimed and gives no notification.
export function claimTaskEvents(db: Database, now: number, me: string | null): ClaimedTaskEvent[] {
  const rows = db.query(SQL.claim).all({ now }) as EventRow[];
  const out: ClaimedTaskEvent[] = [];
  for (const r of rows.sort((a, b) => a.id - b.id)) {
    const t = taskRow(db, r.task);
    const text = t && eventText(db, t, r, me);
    if (t && text) out.push({ id: r.id, task: r.task, kind: r.kind, createdAt: r.created_at, key: t.key, title: t.title, text });
  }
  return out;
}
