// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR grant (docs/plans/review-v2/pr-grant.md, spec.md section 6.38): "Open the PRs when they are ready" of the plan approval. After
// each task change, the app pushes and opens the first PRs of a part once, when the guards G1 to G10 hold. Every state follows from the
// stored rows, so a restart needs no recovery of its own. pr.ts openRows is the only path to a push, with its pre-flight and leases.
import type { Database } from "bun:sqlite";
import type { PartKind } from "../../shared/task";
import type { Live } from "../live";
import { log } from "../log";
import type { ReviewJobs } from "../review/jobs";
import { noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import type { TaskLoop } from "./loop";
import { handBack, noteOpened, noteTaskWaits } from "./notify";
import type { OwnText, PrOpener } from "./pr";
import { prTextOf, startPrText } from "./pr-text";
import { type PrRow, prRows } from "./repos";
import { defaultReviewers, rowDto, type TaskRow, taskRow, taskSettingsOf } from "./tasks";

const Q = {
  granted: "SELECT id FROM task WHERE state = 'implementing' AND json_extract(settings_json, '$.autoOpen') = 1 ORDER BY id",
  waiting: "SELECT id FROM task_part WHERE task = $task AND state = 'self_reviewed' ORDER BY ord",
  part: `SELECT id, kind, title, branch, base_branch, base_commit, state, head, pushed, lines, files, pr, remote_pr, blocked_json
    FROM task_part WHERE id = $part AND task = $task`,
  busy: "SELECT 1 FROM task_step WHERE task = $task AND state IN ('waiting', 'running')",
  tried: "SELECT 1 FROM task_step WHERE part = $part AND kind IN ('push', 'pr')",
  assumed: "SELECT 1 FROM task_question WHERE task = $task AND part = $part AND source = 'loop' AND state = 'assumed'",
  // TaskDto.needsBase (tasks.ts needsBaseOf) reads only the newest steps, so this query reads all of them.
  asked: `SELECT 1 FROM task_step s WHERE s.task = $task AND json_extract(s.detail_json, '$.needsBase') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM task_step u WHERE u.task = s.task AND u.id >= s.id AND u.kind = 'update' AND u.state = 'ok'
      AND COALESCE(json_extract(u.detail_json, '$.update.undone'), 0) = 0)`,
  // The row of loop.ts Q.lastGate. ran: its commands that ran.
  gate: `SELECT json_extract(detail_json, '$.head') AS head, (SELECT COUNT(*) FROM json_each(detail_json, '$.commands') c
      WHERE COALESCE(json_extract(c.value, '$.skipped'), 0) = 0) AS ran
    FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base') ORDER BY id DESC LIMIT 1`,
  lastStep: "SELECT MAX(id) AS id FROM task_step WHERE task = $task",
};

type Part = Parameters<typeof prRows>[2] & { kind: PartKind; blocked_json: string | null };
// gate: the last gate row, null for none. stamp: it differs when the task moved.
type Ready = { t: TaskRow; part: Part; rows: PrRow[]; gate: { head: string | null; ran: number } | null; stamp: string };

export type GrantDeps = {
  review: ReviewJobs;
  settings: Settings;
  live: Pick<Live, "broadcast">;
  open: () => Database | null;
  loop: Pick<TaskLoop, "running" | "hasWork">;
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
  // AC-PRG31: the repositories of a part head that only G10 stops.
  const missing = new Map<number, { head: string | null; repos: string[] }>();
  const me = () => deps.settings.config()?.userSlug ?? null;

  // The guards that the rows answer. "wait": the part has no wait for its PR now, or work runs whose end sends a change notice. "yours": the
  // part waits for the click.
  function guards(db: Database, id: number, partId: number): Ready | "wait" | "yours" {
    const t = taskRow(db, id);
    if (!t || taskSettingsOf(t).autoOpen !== true) return "wait";
    const part = db.query(Q.part).get({ part: partId, task: id }) as Part;
    // G1
    if (t.state !== "implementing" || t.blocked_json !== null || part.blocked_json !== null) return "wait";
    // G3
    if (loop.running(id) || prs.opening(id) || db.query(Q.busy).get({ task: id })) return "wait";
    // G2
    if (!rowDto(db, t, me()).progress.waits.some((w) => w.part === partId && w.kind === "open-pr")) return "yours";
    // G4
    if (db.query(Q.tried).get({ part: partId })) return "yours";
    // G6
    if (db.query(Q.assumed).get({ task: id, part: partId })) return "yours";
    // G7
    if (db.query(Q.asked).get({ task: id })) return "yours";
    // G8. The main row has no "same", so its base commit tells.
    const rows = prRows(db, t, part);
    const base = part.base_commit ?? t.base_commit;
    if (rows.some((r) => r.pushed !== null || !r.head || r.same || (r.role === "main" && r.head === base))) return "yours";
    const { id: step } = db.query(Q.lastStep).get({ task: id }) as { id: number };
    const gate = db.query(Q.gate).get({ part: partId }) as Ready["gate"];
    return { t, part, rows, gate, stamp: JSON.stringify([t.version, step, rows.map((r) => r.head)]) };
  }

  // G5: the setup, the checks, and the own review are done at the commit that the push sends. A spec part has no gate row.
  const passed = async (db: Database, g: Ready) =>
    !(await loop.hasWork(db, g.t.id, g.part.id)) &&
    (g.part.kind === "spec" || g.gate?.head === g.rows.find((r) => r.role === "main")?.head);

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

  // One pass over the guards of a part, then the opening. "again": the task moved during the pass.
  async function judge(db: Database, id: number, partId: number): Promise<"wait" | "yours" | "again" | { noChecks: string[] }> {
    const g = guards(db, id, partId);
    if (typeof g === "string") return g;
    const moved = () => {
      const cur = guards(db, id, partId);
      return typeof cur === "string" || cur.stamp !== g.stamp;
    };
    const ok = await passed(db, g);
    if (moved()) return "again";
    if (!ok) return "yours";
    const noChecks = unchecked(g);
    if (noChecks.length) return { noChecks };
    const own = await texts(db, g);
    if (moved()) return "again";
    if (!own) return "wait";
    const { version } = g.t;
    const holds = () => !closing && taskRow(db, id)?.version === version && !loop.running(id) && !db.query(Q.busy).get({ task: id });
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
      { heads: new Map(g.rows.map((x) => [x.taskRepo, x.head as string])), holds },
    );
    if (r.status !== 202) return holds() ? "yours" : "again";
    await prs.idle(id);
    if ((db.query(Q.part).get({ part: partId, task: id }) as Part).remote_pr === null) return "again";
    if (noteOpened(db, id, partId, now())) deps.live.broadcast("events", { count: 1 });
    return "wait";
  }

  async function pass(db: Database, id: number) {
    for (const { id: partId } of db.query(Q.waiting).all({ task: id }) as { id: number }[]) {
      if (closing) return;
      const end = await judge(db, id, partId).catch((e: unknown) => {
        log(`Task ${id} part ${partId}: the check of the PR grant failed: ${noUrl((e as Error).message)}`);
        return "yours" as const;
      });
      if (end === "again") again.add(id);
      const { head } = db.query(Q.part).get({ part: partId, task: id }) as Part;
      const before = missing.get(partId);
      if (typeof end === "object") missing.set(partId, { head, repos: end.noChecks });
      else missing.delete(partId);
      if (end === "yours" || typeof end === "object") {
        handBack(db, partId, head);
        if (noteTaskWaits(db, [id], now(), { me: me(), on: loop.running })) deps.live.broadcast("events", { count: 1 });
      }
      if (!Bun.deepEquals(before, missing.get(partId))) deps.live.broadcast("changed", { tasks: [id] });
    }
  }

  // Checks the parts of a task that wait for their PR. It returns at once.
  function check(id: number) {
    if (closing) return;
    if (checks.has(id)) {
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
    noChecks: (part: number, head: string | null): string[] => {
      const m = missing.get(part);
      return m?.head === head ? m.repos : [];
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
