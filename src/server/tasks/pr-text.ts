// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR text of a task part (docs/plans/review-v2/spec.md section 6.12): Claude writes the title and the description from the change.
// The open-PR dialog starts the run. It reads a snapshot of the part head, has no task step, and moves no task state, so "Push and open
// PR" works while it runs. The newest run at a head stays, so the dialog starts a second run at the same head only on "Write the text again". The server adds the key
// prefix and the app lines to the text that the dialog sends (pr.ts ownParts). A part with several changed repositories has one run per
// PR row, each on the base..head of its own repository (pr-texts-per-repo.md section 2.1).
import type { Database } from "bun:sqlite";
import type { RunConflict, TaskPrTextDto } from "../../shared/dto";
import { titleEnds } from "../../shared/pr-title";
import { describeResult } from "../../shared/review";
import type { PartKind, PartState } from "../../shared/task";
import { noChange, takesPr } from "../../shared/task-status";
import { log } from "../log";
import { git } from "../review/git";
import type { ReviewJobs, TaskReviewStart } from "../review/jobs";
import { type ContextFile, cachePath, gitSetup, longPath, noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import { type Docs, docsLevel, levelDocs } from "./plan";
import { changesText, planChanges } from "./plan-changes";
import { movedSubs, ownParts, partsOf, type TextParts } from "./pr";
import { type PrRow, prRows, taskRepos } from "./repos";
import { docsOf, keysOf, partDocsOf, type TaskRow, taskFilesOf, taskProfile, taskRow } from "./tasks";

const Q = {
  part: `SELECT id, ord, kind, title, branch, base_branch, state, pr, remote_pr, base_commit, head, pushed, lines, files, keys_json
    FROM task_part WHERE id = $part AND task = $task`,
  rowBase: "SELECT base_commit FROM task_pr WHERE part = $part AND task_repo = $repo",
  newest: `SELECT id, status, error_text, describe_json FROM review_run WHERE task = $task AND kind = 'describe' AND idem_key = $key
    ORDER BY id DESC LIMIT 1`,
};

type PartRow = {
  id: number;
  ord: number;
  kind: PartKind;
  title: string;
  branch: string;
  base_branch: string;
  state: string;
  pr: number | null;
  remote_pr: number | null;
  base_commit: string | null;
  head: string | null;
  pushed: string | null;
  lines: number | null;
  files: number | null;
  keys_json: string | null;
};

export type PrTextResult =
  | { status: 200 | 202; text: TaskPrTextDto }
  | { status: 404 | 409; error: string; running?: RunConflict["running"] };

const NO_TEXT = "The run ended without a text.";
// Caps of submodules.md per submodule.
const SUB_COMMITS = 30;
const SUB_FILES = 50;
const SUBJECT_MAX = 200;
const SUB_MS = 60_000;

// row: the repository of a part with several PR rows. The main repository of a part with one row keeps the old key, so stored runs stay.
const runKey = (task: number, part: number, head: string, row?: number) =>
  `task:${task}:part:${part}:describe:${row === undefined ? "" : `${row}:`}${head}`;

// row: the PR row of the text. head and base: the commits of its repository. under: the changed submodules that the row moves.
type Found = {
  t: TaskRow;
  part: PartRow;
  row: PrRow;
  head: string;
  base: string;
  key: string;
  under: PrRow[];
  docs: Docs;
  parts: TextParts;
};

const nameOf = (r: Pick<PrRow, "project" | "repo">) => `${r.project}/${r.repo}`;

// pr-texts-per-repo.md section 2.1: the PR of a parent repository names the merge order of its open submodule PRs.
function orderLine(under: PrRow[]): string {
  const open = under.filter((r) => r.state !== "merged" && r.state !== "declined");
  if (!open.length) return "";
  const names = new Intl.ListFormat("en", { type: "conjunction" }).format(open.map(nameOf));
  return open.length === 1
    ? `Merge order: Merge the ${names} PR first. This PR then moves the pin to its merged commit.`
    : `Merge order: Merge the ${names} PRs first. This PR then moves the pins to their merged commits.`;
}
const withOrder = (text: string, line: string) => (!line || text.includes(line) ? text : text ? `${text}\n\n${line}` : line);

// taskRepo: the repository of the PR row. Absent: the main repository.
function find(db: Database, id: number, partId: number, taskRepo?: number): Found | { status: 404 | 409; error: string } {
  const t = taskRow(db, id);
  if (!t) return { status: 404, error: "Task not found." };
  const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow | null;
  if (!part) return { status: 404, error: "Part not found." };
  const none = { status: 409 as const, error: "This part has no commit for a PR yet." };
  // spec-pr-path.md section 4.7: the spec PR keeps its own text.
  if (part.kind === "spec" || !part.head) return none;
  const rows = prRows(db, t, part);
  const row = rows.find((r) => (taskRepo === undefined ? r.role === "main" : r.taskRepo === taskRepo));
  if (!row) return { status: 404, error: "This part has no change in that repository." };
  const base =
    row.role === "main"
      ? (part.base_commit ?? t.base_commit)
      : (db.query(Q.rowBase).get({ part: part.id, repo: row.taskRepo }) as { base_commit: string } | null)?.base_commit;
  if (!row.head || !base) return none;
  const docs = docsOf(t);
  if (!docs) return { status: 409, error: "The task has no approved plan." };
  return {
    t,
    part,
    row,
    head: row.head,
    base,
    key: runKey(t.id, part.id, row.head, rows.length > 1 ? row.taskRepo : undefined),
    under: rows.filter((r) => r.parent === row.taskRepo),
    docs,
    parts: partsOf(db, t, part, docs, row),
  };
}

function textOf(db: Database, f: Found): TaskPrTextDto {
  const { t, part, parts } = f;
  const order = orderLine(f.under);
  const row = db.query(Q.newest).get({ task: t.id, key: f.key }) as {
    id: number;
    status: string;
    error_text: string | null;
    describe_json: string | null;
  } | null;
  let proposal: TaskPrTextDto["proposal"] = null;
  if (row?.status === "running") proposal = { state: "running", run: row.id };
  else if (row) {
    const parsed = row.describe_json === null ? null : describeResult.safeParse(JSON.parse(row.describe_json));
    const own = parsed?.success ? ownParts(parts, [...keysOf(part), t.key], parsed.data) : null;
    proposal = own
      ? { state: "done", run: row.id, title: own.name, description: withOrder(own.body.trimEnd(), order) }
      : { state: "failed", run: row.id, error: row.error_text ?? NO_TEXT };
  }
  const ends = titleEnds(parts.head);
  return {
    head: f.head,
    prefix: parts.prefix,
    before: ends.prefix,
    after: ends.suffix,
    title: parts.name,
    description: withOrder(parts.body.trimEnd(), order),
    proposal,
  };
}

// GET /api/tasks/:id/parts/:part/describe. Reading starts no run.
export function prTextOf(db: Database, id: number, partId: number, taskRepo?: number): PrTextResult {
  const f = find(db, id, partId, taskRepo);
  return "status" in f ? f : { status: 200, text: textOf(db, f) };
}

// POST /api/tasks/:id/parts/:part/describe: starts the run at the head of the row, unless a run at this head exists. again: a new run
// after a run that ended, so changed rules reach the text. A full run pool gives 409 with its oldest run.
export async function startPrText(
  db: Database,
  deps: { review: ReviewJobs; settings: Settings },
  id: number,
  partId: number,
  again = false,
  taskRepo?: number,
): Promise<PrTextResult> {
  const gate = (): Found | PrTextResult => {
    const f = find(db, id, partId, taskRepo);
    if ("status" in f) return f;
    // The run serves the open-PR dialog only, as pr.ts openRows() checks.
    if (!takesPr({ state: f.part.state as PartState }, f.row) || f.row.remotePr !== null || noChange(f.row))
      return { status: 409, error: "This part is not ready for its PR." };
    const now = textOf(db, f);
    if (now.proposal && (now.proposal.state === "running" || !again)) return { status: 200, text: now };
    return f;
  };
  const first = gate();
  if ("status" in first) return first;
  // pr-texts-per-repo.md section 2.1: only the run of the main repository gets submodules.md.
  const subs =
    first.row.role === "main"
      ? await subsFile(db, deps.review.dataDir, first).catch((e: unknown) => {
          log(`The submodule facts of task ${id} part ${partId} are missing: ${noUrl((e as Error).message)}`);
          return null;
        })
      : null;
  // The check and the start stay in one synchronous block, so a second click starts no second run.
  const f = gate();
  if ("status" in f) return f;
  const s = deps.review.taskRun(db, describeRun(db, f, deps, f.head === first.head ? subs : null));
  if (s.status === 409) return { status: 409, error: s.conflict.error, running: s.conflict.running };
  return { status: 202, text: textOf(db, f) };
}

// pr-texts-per-repo.md section 2.4, "Write the PR texts when the build ends": a part that entered self_reviewed starts the run of each PR
// row. A refusal, such as a full run pool, leaves the start to the open-PR dialog.
// It never throws: the caller runs it after the part state moved.
export async function startPrTexts(db: Database, deps: { review: ReviewJobs; settings: Settings }, id: number, partId: number) {
  try {
    if (deps.settings.config()?.taskPrTexts !== true) return;
    const t = taskRow(db, id);
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow | null;
    if (!t || !part?.head) return;
    for (const r of prRows(db, t, part).filter((x) => !noChange(x))) {
      const s = await startPrText(db, deps, id, partId, false, r.taskRepo).catch((e: unknown) => ({
        status: 500,
        error: noUrl((e as Error).message),
      }));
      if ("error" in s) log(`Task ${id} part ${partId}: the PR text of ${nameOf(r)} did not start: ${s.error}`);
    }
  } catch (e) {
    log(`Task ${id} part ${partId}: the PR texts did not start: ${noUrl((e as Error).message)}`);
  }
}

// submodules.md: the git facts of each Edit submodule that the part moves. The main PR moves only the gitlink, so without these facts
// its text cannot name the submodule change. Each submodule PR gets the text of its own run (startPrText with its taskRepo).
async function subsFile(db: Database, dataDir: string, f: Found): Promise<ContextFile | null> {
  const { t, base, head } = f;
  const dir = longPath(dataDir);
  const { env } = gitSetup(dir);
  const cache = cachePath(dir, { project: t.project, repo: t.repo, id: t.id });
  const subs = await movedSubs(dir, env, t.id, taskRepos(db, t), cache, base, head);
  if (!subs.length) return null;
  const blocks: string[] = [];
  for (const s of subs) {
    const g = (args: string[]) => git([`--git-dir=${s.cache}`, ...args], { env, timeoutMs: SUB_MS });
    const subjects = (await g(["log", `-n${SUB_COMMITS + 1}`, "--format=%s", `${s.base}..${s.head}`])).split("\n").filter(Boolean);
    const stat = (await g(["diff", "--stat=200", s.base, s.head])).split("\n").filter(Boolean);
    // The last line of --stat is the total.
    const files =
      stat.length > SUB_FILES + 1 ? [...stat.slice(0, SUB_FILES), `(${stat.length - 1 - SUB_FILES} more files)`, ...stat.slice(-1)] : stat;
    const commits = subjects.slice(0, SUB_COMMITS).map((x) => `- ${x.slice(0, SUBJECT_MAX)}`);
    if (subjects.length > SUB_COMMITS) commits.push("- (more commits)");
    blocks.push(
      `## ${s.full}: ${s.project}/${s.repo}\n\nThe gitlink moves from ${s.base} to ${s.head}.\n\n### Commits\n\n${commits.join("\n") || "(none)"}\n\n### Files\n\n\`\`\`\n${files.join("\n")}\n\`\`\``,
    );
  }
  return {
    name: "submodules.md",
    text: `# Submodule changes\n\nThe app wrote these facts from git. This PR moves the gitlink of each submodule below. Each submodule has its own PR with the change itself.\n\n${blocks.join("\n\n")}\n`,
  };
}

// context/task.md of a read-only task run: the task text and the plan files, as the own review gets them (loop.ts reviewRun).
// spec.md section 6.20.3: a part of a task with sub-tasks gets the files of its own sub-task keys only.
export function taskPlanFile(
  db: Database,
  dataDir: string,
  t: TaskRow,
  part: Parameters<typeof partDocsOf>[2],
  fallback: Docs,
): { file: ContextFile; attachments: TaskReviewStart["attachments"]; docs: Docs } {
  const task = taskFilesOf(db, dataDir, t, t.subtasks === 1 ? { keys: keysOf(part) } : {});
  const issue = task.files.map((x) => x.text).join("\n\n");
  const docs = partDocsOf(db, t, part) ?? fallback;
  const changes = changesText(planChanges(db, t.id));
  const plans = levelDocs(docsLevel(docs)).flatMap((n) => (docs[n] ? [`## ${n}.md\n\n${docs[n]}`] : []));
  if (changes) plans.unshift(changes);
  return {
    file: { name: "task.md", text: `${issue || "(no task text)"}\n\n# The plan of the task\n\n${plans.join("\n\n")}\n` },
    attachments: task.attachments,
    docs,
  };
}

// The context of the run: task.md with the task text and the plan files, as the own review gets them (loop.ts reviewRun), and pr.md
// with the goals of the part. pr.md holds no template title or body, so the run does not copy them. A row other than the main one reads
// its own repository, as the own review of that repository does.
function describeRun(
  db: Database,
  f: Found,
  deps: { review: ReviewJobs; settings: Settings },
  subs: ContextFile | null = null,
): TaskReviewStart {
  const { t, part, row } = f;
  const task = taskPlanFile(db, deps.review.dataDir, t, part, f.docs);
  const goals = task.docs.parsed.parts.map((p) => `- ${p.goal}`).join("\n");
  const scope =
    row.role === "main"
      ? ""
      : ` This PR covers the ${row.role === "added" ? "repository" : "submodule"} at ${row.path} only. Each other changed repository gets its own PR.`;
  const order = orderLine(f.under) ? "\nThe app adds the merge order of the PRs to the end of your text. Do not write it.\n" : "";
  return {
    task: t.id,
    kind: "describe",
    key: f.key,
    profile: taskProfile(deps.settings.profiles(), t),
    project: row.project,
    repo: row.repo,
    base: f.base,
    head: f.head,
    taskKey: t.key,
    files: [
      task.file,
      {
        name: "pr.md",
        text: `# ${f.parts.prefix}\n\nThis change has no pull request yet. The app builds it for task ${t.key} on the branch ${row.branch}.${scope}\n\n## Goal\n\n${goals}\n${subs ? "\nThe change also moves submodules. ./context/submodules.md lists their changes.\n" : ""}${order}`,
      },
      ...(subs ? [subs] : []),
    ],
    attachments: task.attachments,
    started: () => {},
    finish: () => undefined,
  };
}
