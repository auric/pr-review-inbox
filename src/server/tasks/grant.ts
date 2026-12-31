// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR grant (docs/plans/review-v2/pr-grant.md, spec.md section 6.38): "Open the PRs when they are ready" of the plan approval. After
// each task change, the app pushes and opens the first PRs of a part once, when the guards of guards() hold. Every state follows from the
// stored rows, so a restart needs no recovery of its own. pr.ts openRows is the only path to a push, with its pre-flight and leases.
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { oneLine } from "../../shared/consult";
import type { RunSummary } from "../../shared/dto";
import type { FindingPayload } from "../../shared/review";
import { GRANT_BASE, isVersionNote, type PartKind } from "../../shared/task";
import { noChange } from "../../shared/task-status";
import type { Live } from "../live";
import { log } from "../log";
import type { ReviewJobs } from "../review/jobs";
import { noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import { recordClick } from "./implement";
import { FOLLOW, NO_POINTS, type TaskLoop } from "./loop";
import { MARK } from "./machine";
import { noteOpened, noteTaskWaits, noteUnopened, openingFailed } from "./notify";
import { EOL_AFTER_CHECKS, type OwnText, type PrOpener, STOPPED_OPENING } from "./pr";
import { prTextOf, startPrText } from "./pr-text";
import { type PrRow, prRows } from "./repos";
import { partSkips } from "./skips";
import { defaultReviewers, hasGrant, ownReviewKey, rowDto, setGrantHold, type TaskRow, taskRow } from "./tasks";
import { OffBranch, partDir } from "./worktree";

const Q = {
  granted: "SELECT id FROM task WHERE state = 'implementing' AND json_extract(settings_json, '$.autoOpen') = 1 ORDER BY id",
  waiting: "SELECT id FROM task_part WHERE task = $task AND state = 'self_reviewed' ORDER BY ord",
  part: `SELECT id, ord, kind, title, branch, base_branch, base_commit, state, head, pushed, lines, files, pr, remote_pr, blocked_json
    FROM task_part WHERE id = $part AND task = $task`,
  busy: "SELECT 1 FROM task_step WHERE task = $task AND state IN ('waiting', 'running')",
  // later: a good update or move came after it (repos.ts prRows).
  tried: `SELECT json_extract(detail_json, '$.notes[0]') AS note, EXISTS (SELECT 1 FROM task_step m WHERE m.part = s.part AND m.id > s.id
      AND m.kind IN ('update', 'retarget') AND m.state = 'ok' AND COALESCE(m.detail_json ->> '$.update.undone', 0) = 0) AS later
    FROM task_step s WHERE part = $part AND kind IN ('push', 'pr') ORDER BY id DESC LIMIT 1`,
  // An app end during a push or a create: tasks.ts recoverTasks ends the step without a note. The one-PR route names the branch.
  cut: `SELECT 1 FROM task_step WHERE part = $part AND kind = $kind AND state = 'failed' AND (item = $name OR item = $branch)
    AND COALESCE(json_array_length(detail_json, '$.notes'), 0) = 0`,
  // The newest follow-up after the last "Start again". lost: a Stop undid it, or it never ended ok. A row with nothing to fix lost nothing.
  // unchanged: it ended ok and changed no file. A fix row stores no result, so its missing commit tells.
  request: `SELECT state = 'failed' AS failed, (state IN ('cancelled', 'failed') OR json_extract(detail_json, '$.undone') = 1)
      AND COALESCE(json_extract(detail_json, '$.notes[0]'), '') <> $none AS lost,
      state = 'ok' AND COALESCE(json_extract(detail_json, '$.instruct.result') = 'no_change', NOT EXISTS (SELECT 1 FROM task_step c
        WHERE c.part = $part AND c.kind = 'commit' AND c.id > task_step.id)) AS unchanged
    FROM task_step WHERE part = $part AND ${FOLLOW} AND id > ${MARK} ORDER BY id DESC LIMIT 1`,
  assumed: "SELECT COUNT(*) AS n FROM task_question WHERE task = $task AND part = $part AND source = 'loop' AND state = 'assumed'",
  // TaskDto.needsBase (tasks.ts needsBaseOf) reads only the newest steps of the task, so this query reads all steps of the part.
  asked: `SELECT 1 FROM task_step s WHERE s.part = $part AND json_extract(s.detail_json, '$.needsBase') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM task_step u WHERE u.part = s.part AND u.id >= s.id AND u.kind = 'update' AND u.state = 'ok'
      AND json_extract(u.detail_json, '$.updateFrom') IS NULL AND COALESCE(json_extract(u.detail_json, '$.update.undone'), 0) = 0)`,
  // The part below, whose branch is the target of the PR.
  lower: `SELECT 1 FROM task_part p JOIN task_part l ON l.id = p.after_part WHERE p.id = $part AND p.base_branch = l.branch
    AND l.state IN ('declined', 'abandoned')`,
  below: `SELECT l.id, l.ord FROM task_part p JOIN task_part l ON l.id = p.after_part WHERE p.id = $part AND p.base_branch = l.branch
    AND l.state <> 'merged'`,
  // The plan tasks of the part that a build run moved to the checklist (loop.ts moveOutside).
  moved: `SELECT 1 FROM task_external e JOIN task_part p ON p.task = e.task AND p.ord = e.part WHERE p.id = $part
    AND e.plan_task IS NOT NULL`,
  // The own reviews of one repository at one head (loop.ts Q.reviewAt), and their points that the user did not discard.
  reviews: `SELECT r.id, r.status, r.summary_json AS summary FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.kind = 'review'
    AND s.item = 'review' AND s.state = 'ok' AND r.idem_key LIKE $key`,
  // The newest own review of one repository at one head, whatever its end.
  lastReview: `SELECT r.status, r.error_text AS error FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part
    AND s.kind = 'review' AND s.item = 'review' AND r.idem_key LIKE $key ORDER BY s.id DESC LIMIT 1`,
  // An item that the user accepted, posted, or discarded is not new.
  points: "SELECT payload_json FROM review_item WHERE run = $run AND kind = 'finding' AND status = 'new' ORDER BY id",
  questions:
    "SELECT json_extract(payload_json, '$.text') AS text FROM review_item WHERE run = $run AND kind = 'question' AND status = 'new'",
  // The row of loop.ts Q.lastGate. ran: its commands that ran.
  gate: `SELECT (SELECT COUNT(*) FROM json_each(detail_json, '$.commands') c
      WHERE COALESCE(json_extract(c.value, '$.skipped'), 0) = 0) AS ran
    FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base') ORDER BY id DESC LIMIT 1`,
  // spec.md AC-PRG50: the repositories whose commits something other than the app changed, after the last "Start again".
  foreign: `SELECT DISTINCT f.value AS repo FROM task_step s, json_each(s.detail_json, '$.foreign') f WHERE s.part = $part AND s.id > ${MARK}
    ORDER BY f.value`,
  // AC-PRG282: the notes of the updates after the last "Start again". The Undo of an update takes its isVersionNote out (loop.ts undoUpdate).
  asides: `SELECT a.value AS note FROM task_step s, json_each(s.detail_json, '$.aside') a WHERE s.part = $part AND s.kind = 'update'
    AND s.state = 'ok' AND s.id > ${MARK}`,
  lastStep: "SELECT MAX(id) AS id FROM task_step WHERE task = $task",
};

type Part = Parameters<typeof prRows>[2] & { ord: number; kind: PartKind; blocked_json: string | null };
// The part waits for the user's click. text: the sentence of TaskPartDto.grantHold. null: the page shows another reason, the error of the
// row that failed or a wait of another kind. questions, problems, folder: TaskPartDto.grantQuestions, grantProblems, and grantFolder.
// failed: the opening failed at the current commit.
type Hold = { text: string | null; questions?: string[]; problems?: string[]; folder?: string; failed?: boolean };
// gate: the last gate row, null for none. unchanged: of Q.request. stamp: it differs when the task moved. tried: the one try is used, and
// its reason is old (AC-PRG261).
type Ready = {
  t: TaskRow;
  part: Part;
  rows: PrRow[];
  gate: { ran: number } | null;
  unchanged: boolean;
  tried: boolean;
  stamp: string;
};

const HOLD = {
  stopped: "You stopped a request for this part. Send it again, or open the PR.",
  unfinished: "A request for this part did not finish. Send it again, or open the PR.",
  unchanged: "Claude changed no file for your last request. Look at the answer, or open the PR.",
  lower: "The PR of the part below this one was declined. Look at that part first, or open the PR.",
  base: GRANT_BASE,
  moved: "Claude moved a plan task to your checklist. Look at it, then open the PR.",
  oneSide: "An update kept only one side of a conflict in a file. Read the note about that file, then open the PR.",
  unreviewed: "No own review covers the newest commit. Look at the change, then open the PR.",
  question: "The own review has an open question. Answer it in Tell Claude, or open the PR.",
  blocker: "The own review has a possible blocker that it could not confirm. Look at it, or open the PR.",
  problem: "The own review has a possible problem that it could not confirm. Look at it, or open the PR.",
  pushed: "A branch of this part is on the server already. Look at the change, then open the PR.",
  same: "A repository of this part has no change to push. Look at the change, then open the PR.",
  broken: "The app could not check this part. Look at the change, then open the PR.",
  skipped: "You went on without fixes for some review points. Look at them, then open the PR.",
  tried: "The app tries to open a PR by itself only once. Open the PR to go on.",
};
// AC-PRG257: go is a click that the server takes. "Run the checks again" needs a check command.
const DUE = {
  setup: (go: string) => `The setup is not up to date. ${go}, or open the PR.`,
  checks: (go: string) => `The checks are not up to date with the newest commit and commands. ${go}, or open the PR.`,
  review: (go: string) => `The own review of the newest commit did not end. ${go} to start it, or open the PR.`,
  reviewStopped: (go: string) => `The own review of the newest commit was stopped. ${go} to start it, or open the PR.`,
};
const goOf = (db: Database, id: number) => {
  const go = recordClick(db, id).replaceAll('"', "");
  return go.startsWith("add") ? go : `click ${go}`;
};
// The notes of a push step that the opening of the grant writes instead of a push.
const NOTES: ReadonlySet<string> = new Set([EOL_AFTER_CHECKS, STOPPED_OPENING]);
const MAX_NAMES = 3;
const names = (list: readonly string[], more: string) => {
  const shown = list.slice(0, MAX_NAMES);
  if (list.length > MAX_NAMES) shown.push(`${list.length - MAX_NAMES} more ${more}`);
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const LOOK = "Look at the change, then open the PR.";
// AC-PRG123: what the app knows about the gaps of these runs. A coverage line can come from the model, so only the MCP lines
// (judge.ts unavailable, user-mcp.ts) and a check phase without a result have a sentence.
function incompleteText(summaries: readonly (string | null)[]): string {
  const causes = summaries.flatMap((x) => {
    const s = x === null ? null : (JSON.parse(x) as Partial<RunSummary>);
    const down = (s?.coverage?.unavailable ?? []).filter((l) => l.startsWith("MCP server "));
    const failed = s?.verify?.unchecked ? s.verify.failed : undefined;
    return [
      ...down.map((l) => sentence(oneLine(l))),
      ...(failed ? [["Its check did not finish.", ...(failed.text ? [sentence(oneLine(failed.text))] : [])].join(" ")] : []),
    ];
  });
  return ["The own review of this part is not complete.", ...[...new Set(causes)].slice(0, MAX_NAMES), LOOK].join(" ");
}

export type GrantDeps = {
  review: ReviewJobs;
  settings: Settings;
  live: Pick<Live, "broadcast">;
  open: () => Database | null;
  loop: Pick<TaskLoop, "running" | "dueWork" | "changedRepos" | "leftFiles" | "specWork" | "offCommits" | "checkBases">;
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

  // skip-check.md section 4: a check that the user skipped, in this part or in a part below it whose commits the branch holds.
  function skipHold(db: Database, id: number, partId: number): string | null {
    let at: { id: number; ord: number } | null = { id: partId, ord: 0 };
    for (const seen = new Set<number>(); at && !seen.has(at.id); at = db.query(Q.below).get({ part: at.id }) as typeof at) {
      seen.add(at.id);
      const list = [...partSkips(db, id, at.id).values()].map((s) => oneLine(s.name));
      if (list.length)
        return `You skipped ${names(list, "checks")} in ${at.id === partId ? "this part" : `part ${at.ord}, which this part builds on`}. ${LOOK}`;
    }
    return null;
  }

  // The guards that the rows answer. "wait": the part has no wait for its PR now, or work runs whose end sends a change notice.
  function guards(db: Database, id: number, partId: number): Ready | "wait" | Hold {
    const t = taskRow(db, id);
    if (!t || !hasGrant(db, t)) return "wait";
    const part = db.query(Q.part).get({ part: partId, task: id }) as Part;
    // G1
    if (t.state !== "implementing" || t.blocked_json !== null || part.blocked_json !== null) return "wait";
    // G3
    if (loop.running(id) || prs.opening(id) || db.query(Q.busy).get({ task: id })) return "wait";
    // G4, before G2: a failed row has another wait than "open-pr".
    const tried = db.query(Q.tried).get({ part: partId }) as { note: string | null; later: number } | null;
    const rows = prRows(db, t, part);
    // AC-PRG261: no row has the reason of the try any more, so the next guards name the wait.
    const old = !!tried?.note && !!tried.later && rows.every((r) => r.state !== "failed" && r.pushed === null && r.remotePr === null);
    if (tried && !old) return { text: NOTES.has(tried.note ?? "") ? tried.note : partly(db, rows), failed: openingFailed(db, partId) };
    // G2
    if (!rowDto(db, t, me()).progress.waits.some((w) => w.part === partId && w.kind === "open-pr")) return { text: null };
    // G14
    const request = db.query(Q.request).get({ part: partId, none: NO_POINTS }) as {
      failed: number;
      lost: number;
      unchanged: number;
    } | null;
    if (request?.lost) return { text: request.failed ? HOLD.unfinished : HOLD.stopped };
    // G15
    if (db.query(Q.lower).get({ part: partId })) return { text: HOLD.lower };
    // G6
    const { n } = db.query(Q.assumed).get({ task: id, part: partId }) as { n: number };
    if (n)
      return {
        text: `Claude made ${n > 1 ? `${n} decisions` : "a decision"} during the build. Look at ${n > 1 ? "them" : "it"}, then open the PR.`,
      };
    // G7
    if (db.query(Q.asked).get({ part: partId })) return { text: HOLD.base };
    // G11
    if (db.query(Q.moved).get({ part: partId })) return { text: HOLD.moved };
    // G16
    const foreign = (db.query(Q.foreign).all({ part: partId }) as { repo: string }[]).map((r) => r.repo);
    if (foreign.length)
      return {
        text: `Something other than the app changed the commits of ${names(foreign, "repositories")}. Look at them, then open the PR.`,
      };
    // G17
    if ((db.query(Q.asides).all({ part: partId }) as { note: string }[]).some((a) => isVersionNote(a.note))) return { text: HOLD.oneSide };
    const skip = skipHold(db, id, partId);
    if (skip) return { text: skip };
    // G8
    if (rows.some((r) => r.pushed !== null)) return { text: HOLD.pushed };
    if (rows.some((r) => !r.head || r.same)) return { text: HOLD.same };
    const { id: step } = db.query(Q.lastStep).get({ task: id }) as { id: number };
    const gate = db.query(Q.gate).get({ part: partId }) as Ready["gate"];
    return {
      t,
      part,
      rows,
      gate,
      unchanged: !!request?.unchanged,
      tried: old,
      stamp: JSON.stringify([t.version, step, rows.map((r) => r.head)]),
    };
  }

  // AC-PRG42: an opening that ended between two steps, such as at an app end, has no failed row. null: a failed row has its error. The
  // server can hold a push or a PR whose step was cut, so the sentence does not deny it.
  function partly(db: Database, rows: PrRow[]): string | null {
    if (rows.some((r) => r.state === "failed" && r.error !== null)) return null;
    const list = (of: (r: PrRow) => boolean) =>
      names(
        rows.filter(of).map((r) => `${r.project}/${r.repo}`),
        "repositories",
      );
    const open = list((r) => r.remotePr !== null);
    const cut = (r: PrRow, kind: "push" | "pr") => {
      const name = `${r.project}/${r.repo}`;
      return !!db.query(Q.cut).get({ part: r.part, kind, name, branch: r.role === "main" ? r.branch : name });
    };
    const pushed = list((r) => r.remotePr === null && r.pushed !== null && !cut(r, "pr"));
    const created = list((r) => r.remotePr === null && r.pushed !== null && cut(r, "pr"));
    const sent = list((r) => r.remotePr === null && r.pushed === null && cut(r, "push"));
    const rest = list((r) => r.remotePr === null && r.pushed === null && !cut(r, "push"));
    return [
      "The opening stopped before the end.",
      ...(open ? [`PR open: ${open}.`] : []),
      ...(pushed ? [`Branch pushed, no PR: ${pushed}.`] : []),
      ...(created ? [`Branch pushed, PR not confirmed: ${created}.`] : []),
      ...(sent ? [`Push not confirmed: ${sent}.`] : []),
      ...(rest ? [`Not pushed: ${rest}.`] : []),
      "Open the PR to go on.",
    ].join(" ");
  }

  const reviewKey = (g: Ready, r: PrRow) => `${ownReviewKey(g.t.id, g.part.id, r.role === "main" ? null : r.taskRepo, r.head as string)}%`;
  const lastReview = (db: Database, g: Ready, r: PrRow) =>
    db.query(Q.lastReview).get({ part: g.part.id, key: reviewKey(g, r) }) as { status: string; error: string | null } | null;

  // G12: an own review covers the pushed commit of each row, it is complete, its check step confirmed or refuted each blocker and major
  // point, no question is open, and the user did not choose "Go on without these fixes". It is no guard of GO: another review at the same commit would give the same result.
  function unreviewed(db: Database, g: Ready): Hold | null {
    if (g.part.kind === "spec") return null;
    let skipped = false;
    const incomplete: (string | null)[] = [];
    const questions: string[] = [];
    const problems: { blocker: boolean; text: string }[] = [];
    for (const r of g.rows) {
      const runs = db.query(Q.reviews).all({ part: g.part.id, key: reviewKey(g, r) }) as {
        id: number;
        status: string;
        summary: string | null;
      }[];
      if (!runs.length) {
        const last = lastReview(db, g, r);
        if (last?.status !== "failed") return { text: HOLD.unreviewed };
        const why = last.error ? `${sentence(oneLine(noUrl(last.error)))} ` : "";
        return { text: `The own review of ${r.project}/${r.repo} failed. ${why}${LOOK}` };
      }
      for (const run of runs) {
        if (run.status !== "completed") incomplete.push(run.summary);
        questions.push(...(db.query(Q.questions).all({ run: run.id }) as { text: string }[]).map((q) => q.text));
        for (const { payload_json } of db.query(Q.points).all({ run: run.id }) as { payload_json: string }[]) {
          const p = JSON.parse(payload_json) as FindingPayload;
          if (p.skipFix) skipped = true;
          if (p.verify?.verdict === "confirmed" || p.verify?.verdict === "refuted") continue;
          // capOf stores a point that the check could not confirm as minor, so its severities before the cap count.
          const all = [p.severity, p.finderSeverity, p.verify?.severity];
          const blocker = all.includes("blocker");
          if (blocker || all.includes("major")) problems.push({ blocker, text: p.title?.trim() || p.body });
        }
      }
    }
    if (problems.length || questions.length)
      return {
        text: !problems.length ? HOLD.question : problems.some((p) => p.blocker) ? HOLD.blocker : HOLD.problem,
        ...(questions.length && { questions }),
        ...(problems.length && { problems: problems.map((p) => p.text) }),
      };
    return incomplete.length ? { text: incompleteText(incomplete) } : skipped ? { text: HOLD.skipped } : null;
  }

  // G13: the checks saw files that the push does not send.
  async function leftOut(db: Database, g: Ready): Promise<Hold | null> {
    // The paths start at the folder of the main repository, also for an added repository (repos.ts fullPath).
    const folder = join(partDir(deps.review.dataDir, db, g.t.id, g.part.ord), "repo");
    if (g.part.kind === "spec") {
      const { moved, changed } = await loop.specWork(db, g.t.id, g.part.id);
      const where = (repos: string[]) => `The folder of ${names(repos, "repositories")}`;
      if (moved.length)
        return {
          text: `${where(moved)} is not at the last commit of the app. The spec PR will have only that commit. To go on, open the PR.`,
          folder,
        };
      if (changed.length)
        return {
          text: `${where(changed)} has changes that are not in a commit. The spec PR will not have them. To go on without them, open the PR.`,
          folder,
        };
      return null;
    }
    const { fresh, changed, goes } = await loop.leftFiles(db, g.t.id, g.part.id);
    const n = fresh.length + changed.length;
    if (!n) return null;
    // One text for both, because the click opens the PR without both.
    const lead = [
      fresh.length === 1 && `The checks used a new file that is not in the commit: ${fresh[0]}. `,
      fresh.length > 1 && `The checks used new files that are not in the commit: ${names(fresh, "files")}. `,
      changed.length === 1 && `The change in ${changed[0]} is not in the commit. `,
      changed.length > 1 && `The changes in ${names(changed, "files")} are not in the commit. `,
    ].filter(Boolean);
    const to = changed.length ? "PR" : "change";
    const [it, belongs] = n === 1 ? ["it", "it belongs"] : ["them", "they belong"];
    const add = goes ? goOf(db, g.t.id) : `tell Claude to add ${it}`;
    const tail = `The PR will not have ${it}. If ${belongs} to the ${to}, ${add}. If not, open the PR.`;
    return { text: lead.join("") + tail, folder };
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
    // G5: the setup, the checks, and the own review are done at HEAD of each repository, and the rows hold that HEAD.
    let due: Awaited<ReturnType<typeof loop.dueWork>>;
    let files: Hold | null;
    let off: string[];
    let changed: Set<number>;
    try {
      // AC-PRG265: dueWork compares HEAD, so it comes last. A commit or a merge by hand between these reads then shows in one of them.
      off = await loop.offCommits(db, id, partId);
      files = await leftOut(db, g);
      changed = await loop.changedRepos(db, id, partId);
      due = await loop.dueWork(db, id, partId);
    } catch (e) {
      if (e instanceof OffBranch)
        // A spec part runs no commands.
        return { text: `${e.message} End your work there, then ${g.part.kind === "spec" ? "" : `${goOf(db, id)}, or `}open the PR.` };
      throw e;
    }
    if (moved()) return "again";
    if (due) {
      const stoppedRun = due === "review" && g.rows.some((r) => lastReview(db, g, r)?.status === "cancelled");
      return { text: DUE[stoppedRun ? "reviewStopped" : due](goOf(db, id).replace(/^./, (c) => c.toUpperCase())) };
    }
    // AC-PRG258: the PR would lack these commits, and G16 sees only the ones on the branch.
    if (off.length)
      return {
        text: `${off.join(" ")} ${g.part.kind === "spec" ? "" : `After that, ${goOf(db, id)}. `}To go on without them, open the PR.`,
      };
    // G14. After G5: a request whose commit failed has work left.
    if (g.unchanged) return { text: HOLD.unchanged };
    // AC-PRG270: G8 for commits that cancel each other out. Such a repository gets no own review.
    if (g.rows.some((r) => !changed.has(r.role === "main" ? 0 : r.taskRepo))) return { text: HOLD.same };
    const hold = unreviewed(db, g) ?? files;
    if (hold) return hold;
    const repos = unchecked(g);
    if (repos.length) return { text: `No checks ran in ${names(repos, "repositories")}. Look at the change, then open the PR.` };
    if (g.tried) return { text: HOLD.tried };
    const own = await texts(db, g);
    if (moved()) return "again";
    if (!own) return "text";
    const { version } = g.t;
    const holds = () =>
      !closing &&
      taskRow(db, id)?.version === version &&
      !loop.running(id) &&
      !db.query(Q.busy).get({ task: id }) &&
      skipHold(db, id, partId) === null;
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
    if ("error" in r && !db.query(Q.tried).get({ part: partId }))
      return holds() ? { text: `The app did not open the PR. ${noUrl(r.error)}` } : "again";
    await prs.idle(id);
    const part = db.query(Q.part).get({ part: partId, task: id }) as Part;
    // The main PR is the last one, so a row without a PR failed, except a main row whose PR would be empty (no-main-pr.md).
    const open = prRows(db, taskRow(db, id) as TaskRow, part).every((x) => x.remotePr !== null || noChange(x));
    // AC-PRG255: as after a refused click (routes.ts checkRefused), the status then names the click for commits of a colleague. G4 holds now,
    // so the change notice of the check opens nothing.
    if (!open) void loop.checkBases(db, id).catch((e) => log(`Task ${id}: the base check failed: ${noUrl((e as Error).message)}`));
    if ("error" in r || part.state === "self_reviewed") return "again";
    if ((open ? noteOpened : noteUnopened)(db, id, partId, now())) deps.live.broadcast("events", { count: 1 });
    return "wait";
  }

  async function pass(db: Database, id: number) {
    for (const { id: partId } of db.query(Q.waiting).all({ task: id }) as { id: number }[]) {
      if (closing) return;
      const end = await judge(db, id, partId).catch((e: unknown): Hold => {
        log(`Task ${id} part ${partId}: the check of the PR grant failed: ${noUrl((e as Error).message)}`);
        return { text: HOLD.broken };
      });
      if (end === "again") again.add(id);
      if (end === "text" && setGrantHold(db, partId, null)) deps.live.broadcast("changed", { tasks: [id] });
      // While other work runs, a hold of the same head stays.
      if (typeof end === "string") continue;
      const { head } = db.query(Q.part).get({ part: partId, task: id }) as Part;
      // AC-PRG28: one notice, of the failed opening or of the wait for the click.
      const failed = end.failed === true && noteUnopened(db, id, partId, now());
      const changed = setGrantHold(db, partId, {
        head,
        text: end.text,
        questions: end.questions,
        problems: end.problems,
        folder: end.folder,
      });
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
