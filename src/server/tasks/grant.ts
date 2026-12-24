// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR grant (docs/plans/review-v2/pr-grant.md, spec.md section 6.38): "Open the PRs when they are ready" of the plan approval. After
// each task change, the app pushes and opens the first PRs of a part once, when the guards G1 to G13 hold. Every state follows from the
// stored rows, so a restart needs no recovery of its own. pr.ts openRows is the only path to a push, with its pre-flight and leases.
import type { Database } from "bun:sqlite";
import type { PartKind } from "../../shared/task";
import type { Live } from "../live";
import { log } from "../log";
import type { ReviewJobs } from "../review/jobs";
import { noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import type { TaskLoop } from "./loop";
import { noteOpened, noteTaskWaits, noteUnopened, openingFailed } from "./notify";
import { EOL_AFTER_CHECKS, type OwnText, type PrOpener, STOPPED_OPENING } from "./pr";
import { prTextOf, startPrText } from "./pr-text";
import { type PrRow, prRows } from "./repos";
import { defaultReviewers, rowDto, setGrantHold, type TaskRow, taskRow, taskSettingsOf } from "./tasks";

const Q = {
  granted: "SELECT id FROM task WHERE state = 'implementing' AND json_extract(settings_json, '$.autoOpen') = 1 ORDER BY id",
  waiting: "SELECT id FROM task_part WHERE task = $task AND state = 'self_reviewed' ORDER BY ord",
  part: `SELECT id, kind, title, branch, base_branch, base_commit, state, head, pushed, lines, files, pr, remote_pr, blocked_json
    FROM task_part WHERE id = $part AND task = $task`,
  busy: "SELECT 1 FROM task_step WHERE task = $task AND state IN ('waiting', 'running')",
  tried: `SELECT json_extract(detail_json, '$.notes[0]') AS note FROM task_step WHERE part = $part AND kind IN ('push', 'pr')
    ORDER BY id DESC LIMIT 1`,
  assumed: "SELECT 1 FROM task_question WHERE task = $task AND part = $part AND source = 'loop' AND state = 'assumed'",
  // TaskDto.needsBase (tasks.ts needsBaseOf) reads only the newest steps, so this query reads all of them.
  asked: `SELECT 1 FROM task_step s WHERE s.task = $task AND json_extract(s.detail_json, '$.needsBase') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM task_step u WHERE u.task = s.task AND u.id >= s.id AND u.kind = 'update' AND u.state = 'ok'
      AND COALESCE(json_extract(u.detail_json, '$.update.undone'), 0) = 0)`,
  // The plan tasks of the part that a build run moved to the checklist (loop.ts moveOutside).
  moved: `SELECT 1 FROM task_external e JOIN task_part p ON p.task = e.task AND p.ord = e.part WHERE p.id = $part
    AND e.plan_task IS NOT NULL`,
  // The own reviews of one repository at one head (loop.ts Q.reviewAt), and their points that the user did not discard.
  reviews: `SELECT r.id, r.status FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.kind = 'review'
    AND s.item = 'review' AND s.state = 'ok' AND r.idem_key LIKE $key`,
  points: `SELECT json_extract(payload_json, '$.severity') AS severity, json_extract(payload_json, '$.verify.verdict') AS verdict,
      json_extract(payload_json, '$.skipFix') AS skipped
    FROM review_item WHERE run = $run AND kind = 'finding' AND status <> 'discarded'`,
  // The row of loop.ts Q.lastGate. ran: its commands that ran.
  gate: `SELECT json_extract(detail_json, '$.head') AS head, (SELECT COUNT(*) FROM json_each(detail_json, '$.commands') c
      WHERE COALESCE(json_extract(c.value, '$.skipped'), 0) = 0) AS ran
    FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base') ORDER BY id DESC LIMIT 1`,
  lastStep: "SELECT MAX(id) AS id FROM task_step WHERE task = $task",
};

type Part = Parameters<typeof prRows>[2] & { kind: PartKind; blocked_json: string | null };
// The part waits for the user's click. text: the sentence of TaskPartDto.grantHold, null for a wait that needs none. failed: the opening
// failed at the current commit.
type Hold = { text: string | null; failed?: boolean };
// gate: the last gate row, null for none. stamp: it differs when the task moved.
type Ready = { t: TaskRow; part: Part; rows: PrRow[]; gate: { head: string | null; ran: number } | null; stamp: string };

const HOLD = {
  assumed: "Claude made a decision during the build. Look at it, then open the PR.",
  base: "Claude asked for a newer base. Update from the base branch, or open the PR.",
  moved: "Claude moved a plan task to your checklist. Look at it, then open the PR.",
  unreviewed: "No own review covers the newest commit. Look at the change, then open the PR.",
  incomplete: "The own review of this part is not complete. Look at the change, then open the PR.",
  skipped: "You went on without fixes for some review points. Look at them, then open the PR.",
};
// The notes of a push step that the opening of the grant writes instead of a push.
const NOTES: ReadonlySet<string> = new Set([EOL_AFTER_CHECKS, STOPPED_OPENING]);
const MAX_NAMES = 3;
const names = (list: readonly string[], more: string) => {
  const shown = list.slice(0, MAX_NAMES);
  if (list.length > MAX_NAMES) shown.push(`${list.length - MAX_NAMES} more ${more}`);
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};

export type GrantDeps = {
  review: ReviewJobs;
  settings: Settings;
  live: Pick<Live, "broadcast">;
  open: () => Database | null;
  loop: Pick<TaskLoop, "running" | "hasWork" | "leftFiles">;
  prs: Pick<PrOpener, "openRows" | "opening" | "idle">;
  now?: () => number;
};

export function createGrant(deps: GrantDeps) {
  const { loop, prs } = deps;
  const now = deps.now ?? Date.now;
  let closing = false;
  // One check of a task runs at a time. again: a change came during it.
  const checks = new Map<number, Promise<void>>();
  const again = new Set<number>();
  // AC-PRG36: the tasks that the user stopped since the last opening began.
  const stops = new Set<number>();
  const stopped = (t: TaskRow | null) => !t || t.closed_at !== null || t.state === "stopped";
  const me = () => deps.settings.config()?.userSlug ?? null;

  // The guards that the rows answer. "wait": the part has no wait for its PR now, or work runs whose end sends a change notice.
  function guards(db: Database, id: number, partId: number): Ready | "wait" | Hold {
    const t = taskRow(db, id);
    if (!t || taskSettingsOf(t).autoOpen !== true) return "wait";
    const part = db.query(Q.part).get({ part: partId, task: id }) as Part;
    // G1
    if (t.state !== "implementing" || t.blocked_json !== null || part.blocked_json !== null) return "wait";
    // G3
    if (loop.running(id) || prs.opening(id) || db.query(Q.busy).get({ task: id })) return "wait";
    // G4, before G2: a failed row has another wait than "open-pr".
    const tried = db.query(Q.tried).get({ part: partId }) as { note: string | null } | null;
    if (tried) return { text: NOTES.has(tried.note ?? "") ? tried.note : null, failed: openingFailed(db, partId) };
    // G2
    if (!rowDto(db, t, me()).progress.waits.some((w) => w.part === partId && w.kind === "open-pr")) return { text: null };
    // G6
    if (db.query(Q.assumed).get({ task: id, part: partId })) return { text: HOLD.assumed };
    // G7
    if (db.query(Q.asked).get({ task: id })) return { text: HOLD.base };
    // G11
    if (db.query(Q.moved).get({ part: partId })) return { text: HOLD.moved };
    // G8. The main row has no "same", so its base commit tells.
    const rows = prRows(db, t, part);
    const base = part.base_commit ?? t.base_commit;
    if (rows.some((r) => r.pushed !== null || !r.head || r.same || (r.role === "main" && r.head === base))) return { text: null };
    const { id: step } = db.query(Q.lastStep).get({ task: id }) as { id: number };
    const gate = db.query(Q.gate).get({ part: partId }) as Ready["gate"];
    return { t, part, rows, gate, stamp: JSON.stringify([t.version, step, rows.map((r) => r.head)]) };
  }

  // G5: the setup, the checks, and the own review are done at the commit that the push sends. A spec part has no gate row.
  const passed = async (db: Database, g: Ready) =>
    !(await loop.hasWork(db, g.t.id, g.part.id)) &&
    (g.part.kind === "spec" || g.gate?.head === g.rows.find((r) => r.role === "main")?.head);

  // G12: an own review covers the pushed commit of each row, it is complete, each blocker and major point has a verdict, and the user did not
  // choose "Go on without these fixes". It is no guard of GO: another review at the same commit would give the same result.
  function unreviewed(db: Database, g: Ready): string | null {
    if (g.part.kind === "spec") return null;
    let skipped = false;
    let incomplete = false;
    for (const r of g.rows) {
      const key = `task:${g.t.id}:part:${g.part.id}:review:${r.role === "main" ? "" : `${r.taskRepo}:`}${r.head}:%`;
      const runs = db.query(Q.reviews).all({ part: g.part.id, key }) as { id: number; status: string }[];
      if (!runs.length) return HOLD.unreviewed;
      for (const run of runs) {
        if (run.status !== "completed") incomplete = true;
        for (const p of db.query(Q.points).all({ run: run.id }) as { severity: string; verdict: string | null; skipped: number | null }[]) {
          if (p.skipped) skipped = true;
          if (p.verdict === null && (p.severity === "blocker" || p.severity === "major")) incomplete = true;
        }
      }
    }
    return incomplete ? HOLD.incomplete : skipped ? HOLD.skipped : null;
  }

  // G13: the checks saw files that the push does not send.
  async function leftOut(db: Database, g: Ready): Promise<string | null> {
    if (g.part.kind === "spec") return null;
    const files = await loop.leftFiles(db, g.t.id, g.part.id);
    if (!files.length) return null;
    return files.length === 1
      ? `The checks used a new file that is not in the commit: ${files[0]}. Look at it, then open the PR.`
      : `The checks used new files that are not in the commit: ${names(files, "files")}. Look at them, then open the PR.`;
  }

  // G10: the commands run in the work tree of the main repository. A submodule sits inside it, and an added repository does not.
  const unchecked = (g: Ready) =>
    g.part.kind === "spec" ? [] : g.rows.filter((r) => r.role === "added" || !g.gate?.ran).map((r) => `${r.project}/${r.repo}`);

  // G9 and AC-PRG13: Claude's text of each row at its head, else the plan text. It starts the missing runs. null: a run still runs.
  async function texts(db: Database, g: Ready): Promise<Map<number, OwnText> | null> {
    const out = new Map<number, OwnText>();
    if (g.part.kind === "spec") return out;
    let running = false;
    for (const { taskRepo } of g.rows) {
      const s = await startPrText(db, deps, g.t.id, g.part.id, false, taskRepo).catch((e: unknown) => ({ error: (e as Error).message }));
      if ("error" in s) log(`Task ${g.t.id} part ${g.part.id}: the PR text did not start: ${noUrl(s.error)}`);
      const r = "text" in s ? s : prTextOf(db, g.t.id, g.part.id, taskRepo);
      if (!("text" in r)) continue;
      if (r.text.proposal?.state === "running") running = true;
      const { title, description } = r.text.proposal?.state === "done" ? r.text.proposal : r.text;
      out.set(taskRepo, { title, description });
    }
    return running ? null : out;
  }

  // One pass over the guards of a part, then the opening. "again": the task moved during the pass. "text": all guards but G9 hold.
  async function judge(db: Database, id: number, partId: number): Promise<"wait" | "text" | "again" | Hold> {
    const g = guards(db, id, partId);
    if (typeof g === "string" || !("stamp" in g)) return g;
    const moved = () => {
      const cur = guards(db, id, partId);
      return typeof cur === "string" || !("stamp" in cur) || cur.stamp !== g.stamp;
    };
    const ok = await passed(db, g);
    const files = ok ? await leftOut(db, g) : null;
    if (moved()) return "again";
    if (!ok) return { text: null };
    const text = unreviewed(db, g) ?? files;
    if (text) return { text };
    const repos = unchecked(g);
    if (repos.length) return { text: `No checks ran in ${names(repos, "repositories")}. Look at the change, then open the PR.` };
    const own = await texts(db, g);
    if (moved()) return "again";
    if (!own) return "text";
    const { version } = g.t;
    const holds = () => !closing && taskRow(db, id)?.version === version && !loop.running(id) && !db.query(Q.busy).get({ task: id });
    stops.delete(id);
    const r = await prs.openRows(
      db,
      id,
      partId,
      {
        version,
        rows: g.rows.map((x) => ({
          taskRepo: x.taskRepo,
          reviewers: defaultReviewers(db, g.t, x.project, x.repo),
          ...own.get(x.taskRepo),
        })),
      },
      {
        heads: new Map(g.rows.map((x) => [x.taskRepo, x.head as string])),
        holds,
        stopped: () => stops.has(id) || stopped(taskRow(db, id)),
      },
    );
    // A refusal with its push step comes back as G4.
    if (r.status !== 202) return holds() && !db.query(Q.tried).get({ part: partId }) ? { text: null } : "again";
    await prs.idle(id);
    const part = db.query(Q.part).get({ part: partId, task: id }) as Part;
    if (part.remote_pr === null) return "again";
    // The main PR is the last one, so a row without a PR failed.
    const open = prRows(db, taskRow(db, id) as TaskRow, part).every((x) => x.remotePr !== null);
    if ((open ? noteOpened : noteUnopened)(db, id, partId, now())) deps.live.broadcast("events", { count: 1 });
    return "wait";
  }

  async function pass(db: Database, id: number) {
    for (const { id: partId } of db.query(Q.waiting).all({ task: id }) as { id: number }[]) {
      if (closing) return;
      const end = await judge(db, id, partId).catch((e: unknown): Hold => {
        log(`Task ${id} part ${partId}: the check of the PR grant failed: ${noUrl((e as Error).message)}`);
        return { text: null };
      });
      if (end === "again") again.add(id);
      if (end === "text" && setGrantHold(db, partId, null)) deps.live.broadcast("changed", { tasks: [id] });
      // While other work runs, a hold of the same head stays.
      if (typeof end === "string") continue;
      const { head } = db.query(Q.part).get({ part: partId, task: id }) as Part;
      // AC-PRG28: one notice, of the failed opening or of the wait for the click.
      const failed = end.failed === true && noteUnopened(db, id, partId, now());
      const changed = setGrantHold(db, partId, { head, text: end.text });
      if (noteTaskWaits(db, [id], now(), { me: me(), on: loop.running }) || failed) deps.live.broadcast("events", { count: 1 });
      if (changed) deps.live.broadcast("changed", { tasks: [id] });
    }
  }

  // Checks the parts of a task that wait for their PR. It returns at once.
  function check(id: number) {
    if (closing) return;
    // The change notice of a Stop comes in the call of the Stop, so a Continue before the next push does not hide it.
    if (checks.has(id)) {
      const db = deps.open();
      if (db && stopped(taskRow(db, id))) stops.add(id);
      again.add(id);
      return;
    }
    const work = async () => {
      // The sender of a change notice can still write, so the check runs after it.
      await Bun.sleep(0);
      try {
        do {
          again.delete(id);
          const db = closing ? null : deps.open();
          if (db) await pass(db, id);
        } while (again.has(id) && !closing);
      } catch (e) {
        log(`Task ${id}: the check of the PR grant failed: ${noUrl((e as Error).message)}`);
      } finally {
        // In one block with the test of again, so no change is lost.
        checks.delete(id);
      }
    };
    checks.set(id, work());
  }

  return {
    check,
    // AC-PRG21: the first open of the database.
    recover(db: Database) {
      for (const { id } of db.query(Q.granted).all() as { id: number }[]) check(id);
    },
    // Resolves when no check of the task runs.
    idle: (id: number): Promise<void> => checks.get(id) ?? Promise.resolve(),
    // At app stop: an opening that did not push yet pushes nothing.
    async shutdown() {
      closing = true;
      await Promise.all(checks.values());
    },
  };
}
