// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The second opinion on push-backs (docs/plans/review-v2/pushback.md section 6.23.12): one read-only run judges all open push-backs of
// one part on a snapshot of the part head. It has no task step and moves no task state, so the answers and Stop of the task stay
// allowed while it runs. Its advice goes to task_question.advice_json and never answers a question.
import type { Database } from "bun:sqlite";
import { type AdviceEntry, adviceEntry, type FindingPayload } from "../../shared/review";
import type { ReviewJobs, TaskReviewStart } from "../review/jobs";
import type { Settings } from "../settings";
import { taskPlanFile } from "./pr-text";
import { adviceKey, docsOf, openPushbacks, taskProfile, taskRow } from "./tasks";

const Q = {
  part: "SELECT id, ord, kind, title, keys_json, head, base_commit FROM task_part WHERE id = $part AND task = $task",
  question: "SELECT q.id, q.text, r.payload_json FROM task_question q LEFT JOIN review_item r ON r.id = q.point WHERE q.id = $id",
  running: "SELECT id FROM review_run WHERE task = $task AND kind = 'advice' AND status = 'running' AND idem_key LIKE $prefix LIMIT 1",
  store: "UPDATE task_question SET advice_json = $advice WHERE id = $id AND task = $task",
};

// done: resolves after the run end and the store of its advice.
export type AdviceStart = { status: 202; run: number; done: Promise<void> } | { status: 404 | 409; error: string };

export const ADVICE_RUNNING = "A second opinion runs already for this part.";
export const ADVICE_NONE = "This part has no open push-back.";

// The context of one push-back: the review point, its check, and Claude's push-back with its proof.
function pushbackBlock(db: Database, id: number): string {
  const q = db.query(Q.question).get({ id }) as { id: number; text: string; payload_json: string | null } | null;
  if (!q) return "";
  const p = q.payload_json === null ? null : (JSON.parse(q.payload_json) as FindingPayload);
  const b = p?.pushback;
  return [
    `## Push-back ${id}: ${q.text}`,
    "",
    ...(p ? [`- Place: ${p.path}${p.line ? `:${p.line}` : ""}`, `- Severity: ${p.severity}`, "", p.body, ""] : []),
    ...(p?.verify?.reason ? [`- Check: ${p.verify.reason}`] : []),
    `- Push-back${b?.why ? ` (${b.why})` : ""}: ${b?.reason ?? "(none)"}`,
    `- Proof: ${b?.cite || "(none)"}`,
  ].join("\n");
}

// POST /api/tasks/:id/parts/:part/advice. A run that runs for the part gives 409, and so does a full run pool.
export function startAdvice(db: Database, deps: { review: ReviewJobs; settings: Settings }, id: number, partId: number): AdviceStart {
  const t = taskRow(db, id);
  if (!t) return { status: 404, error: "Task not found." };
  const part = db.query(Q.part).get({ part: partId, task: id }) as
    | (Parameters<typeof taskPlanFile>[3] & { head: string | null; base_commit: string | null })
    | null;
  if (!part) return { status: 404, error: "Part not found." };
  const ids = openPushbacks(db, id).get(partId) ?? [];
  const docs = docsOf(t);
  const base = part.base_commit ?? t.base_commit;
  if (!ids.length) return { status: 409, error: ADVICE_NONE };
  if (!part.head || !base || !docs) return { status: 409, error: "This part has no commit or no approved plan." };
  if (db.query(Q.running).get({ task: id, prefix: `task:${id}:part:${partId}:advice:%` })) return { status: 409, error: ADVICE_RUNNING };
  const task = taskPlanFile(db, deps.review.dataDir, t, part, docs);
  const start: TaskReviewStart = {
    task: id,
    kind: "advice",
    key: adviceKey(id, partId, ids),
    profile: taskProfile(deps.settings.profiles(), t),
    project: t.project,
    repo: t.repo,
    base,
    head: part.head,
    taskKey: t.key,
    files: [
      task.file,
      {
        name: "pushbacks.md",
        text: `# Push-backs\n\nThe fix step of Claude declined to fix these review points of the change. The user decides each one.\n\n${ids.map((q) => pushbackBlock(db, q)).join("\n\n")}\n`,
      },
    ],
    attachments: task.attachments,
    started: () => {},
    finish: (d, run, e) => {
      if (e.status !== "completed" && e.status !== "incomplete") return undefined;
      storeAdvice(d, id, run.id, ids, e.result?.task);
      return undefined;
    },
  };
  // The check above and the insert of taskRun stay in one synchronous block, so a second click starts no second run.
  const s = deps.review.taskRun(db, start);
  return s.status === 409 ? { status: 409, error: s.conflict.error } : { status: 202, run: s.run, done: s.done };
}

// Each entry for a question of the run replaces the stored advice of that question. Other IDs drop.
export function storeAdvice(db: Database, task: number, run: number, ids: readonly number[], result: unknown): void {
  const list = Array.isArray(result) ? result : [];
  for (const raw of list) {
    const a = adviceEntry.safeParse(raw);
    if (!a.success || !ids.includes(a.data.id)) continue;
    const { recommend, reason, cite }: AdviceEntry = a.data;
    db.query(Q.store).run({ id: a.data.id, task, advice: JSON.stringify({ recommend, reason, cite, run }) });
  }
}
