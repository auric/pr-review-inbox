// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Open the PR" of a task part (docs/plans/review-v2/spec.md sections 6.8, 6.9, 6.12, and 6.16.8), "Push to <branch>" and the move of a
// part after its lower part merged (section 6.20.10), and the part diff of the Diff tab. The pushes, the PR creates, and the PR moves
// run only on the user's click: the routes are that click. The one exception is openRows with a GrantedOpen (section 6.38). push.ts
// refuses the target branch and every branch that is not a part branch of the task before git runs. Each push is a fast-forward with
// the lease of the last push, or of the commit on the server that the pushed commit holds. With several repositories, all pushes run
// first, deepest first, then the creates, submodules first, and each description links the other PRs. "Point <parent> at the merged commit" commits the gitlink of a merged submodule and pushes the
// parent, also only on its click.
import type { Database } from "bun:sqlite";
import type { PointerLeave, TaskDiffDto } from "../../shared/dto";
import { DEFAULT_TITLE_FORMAT, fillTitle, stripTitleKey, titleHead } from "../../shared/pr-title";
import { MAX_PR_TITLE } from "../../shared/review";
import { BUILT_PARTS, clickReason, type PartKind, type PartState, type StepDetail, staleText, TASK_STATE_TEXT } from "../../shared/task";
import { childPushes, mainPush, noChange, otherState, pointerRow, takesPr } from "../../shared/task-status";
import type { PrRef, PullRequest } from "../../shared/types";
import { ForgeError } from "../bitbucket/client";
import { unknownOutcome, writeProblem } from "../bitbucket/errors";
import type { CreateResult, ForgeProvider } from "../bitbucket/provider";
import { foundOf } from "../context/task-file";
import { followKey } from "../inbox/queries";
import type { Live } from "../live";
import { log } from "../log";
import { AI_MARK, markedDescription, unmarked } from "../publish/plan";
import { identity } from "../review/clone";
import { recordDescriptionHead } from "../review/description-head";
import { parseDiff } from "../review/diffmap";
import { git } from "../review/git";
import { titleFormatOf } from "../review/instructions";
import type { ReviewJobs } from "../review/jobs";
import { type BranchRemote, cachePath, diffArgs, gitSetup, longPath, noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import { partFolders } from "./folders";
import { followOthers } from "./gates";
import { endStep, insertStep, patchStep, recordGo } from "./implement";
import { moveText } from "./move";
import { type Docs, docsLevel, type Plan, type PlanLevel, tickDoc } from "./plan";
import { commitGitlink, keepLeft, leaveOf, noMergeText, notBehind, onServer, pointerTarget } from "./pointer";
import { type PreflightDeps, preflight } from "./preflight";
import { failedText, type PushInput, type PushResult, pushRefusal, pushTaskBranch } from "./push";
import {
  baseCommitOf,
  fullPath,
  type PrRow,
  prRows,
  sourceOf,
  startsOf,
  type TaskRepoRow,
  taskRepos,
  type UpdateRepo,
  unsentChild,
  updateRepos,
} from "./repos";
import { liveTaskPart } from "./task-pr";
import {
  ADOPTED,
  advance,
  advancePart,
  awayLoop,
  awayOf,
  baseCheckOf,
  blockedOf,
  canSettle,
  docsOf,
  type PartRow as FullPart,
  holdBlocked,
  keysOf,
  lowerOf,
  OPENING,
  onTop,
  partDocsOf,
  partNames,
  partsPlan,
  setBlocked,
  TASK_CHANGED,
  type TaskResult,
  type TaskRow,
  taskDto,
  taskRow,
  taskSettingsOf,
  wayOff,
} from "./tasks";
import { BranchGone, fetchBase, landedIn, ontoText } from "./update";
import { mergeBase, remoteBranches } from "./worktree";

const MAX_ROWS = 2000;
const NO_ROWS: ReadonlySet<number> = new Set();
const MAX_LINE = 2000;
const DIFF_MS = 60_000;
// spec.md section 6.16.8, Links: the heading of the PR links at the end of each description.
const RELATED = "Related PRs:";
const BUSY = "Claude is still working on this task. Wait for the step to end.";
// spec.md section 6.20.10: a lower branch deleted at its merge declines the PR on top of it (Gate G5), and the move opens it again.
const MOVABLE: ReadonlySet<string> = new Set([...BUILT_PARTS, "declined"]);
const IN_OTHERS: ReadonlySet<string> = new Set(["pr_open", "changes_requested", "approved", "merged", "declined"]);
// add-repo.md section 12.4: the other repositories of a merged part still push. Its main branch never does.
const PUSHABLE: ReadonlySet<string> = new Set([...BUILT_PARTS, "merged"]);

// A PR that the app created. head: the pushed commit that its description was written for, null for a PR that existed before. other: the
// line of otherHead.
// found: the sentence about a PR that was there before the create.
type Created = { prId: number; dropped: string[]; head: string | null; other: string | null; found: string | null };

type PartRow = {
  id: number;
  ord: number;
  kind: string;
  title: string;
  branch: string;
  base_branch: string;
  base_commit: string | null;
  state: string;
  head: string | null;
  pushed: string | null;
  pr: number | null;
  remote_pr: number | null;
  lines: number | null;
  files: number | null;
  keys_json: string | null;
  after_part: number | null;
  adopted: number;
};

// The rows of the PR list of a part of a task with sub-tasks (spec.md section 6.20.6).
type ListRow = {
  id: number;
  ord: number;
  kind: PartKind;
  title: string;
  branch: string;
  base_branch: string;
  state: string;
  remote_pr: number | null;
  keys_json: string | null;
  start_mode: string | null;
  after_part: number | null;
  spec_dir: string | null;
};

const Q = {
  part: `SELECT id, ord, kind, title, branch, base_branch, base_commit, state, head, pushed, pr, remote_pr, lines, files, keys_json,
    after_part, adopted FROM task_part WHERE id = $part AND task = $task`,
  list: `SELECT id, ord, kind, title, branch, base_branch, state, remote_pr, keys_json, start_mode, after_part, spec_dir FROM task_part
    WHERE task = $task ORDER BY ord`,
  rows: "SELECT * FROM task_part WHERE task = $task ORDER BY ord",
  // A later round of a repository can wait for its PR (library-again.md), so its merged PR counts.
  others: `SELECT r.project, r.repo, COALESCE(x.remote_pr, x.earlier_json ->> '$[#-1].remotePr') AS pr FROM task_pr x
    JOIN task_repo r ON r.id = x.task_repo WHERE x.part = $part AND COALESCE(x.remote_pr, x.earlier_json) IS NOT NULL ORDER BY r.id`,
  // AC-PRG198: the part ends as merged without a PR, as after MISSED.
  unlink: "UPDATE task_part SET pr = NULL, remote_pr = NULL WHERE id = $id",
  // spec.md section 6.20.2: never the branch of a PR that the app did not create.
  branches: "SELECT branch FROM task_part WHERE task = $task AND adopted = 0",
  // A PR that the app tracks on this branch and that no part of a task created.
  foreignPr: `SELECT p.id, p.pr_id, p.state, p.target_branch AS target FROM pull_request p WHERE p.project = $project COLLATE NOCASE AND p.repo = $repo COLLATE NOCASE
    AND p.source_branch = $branch AND NOT EXISTS (SELECT 1 FROM task_part x WHERE x.pr = p.id AND x.adopted = 0)
    AND NOT EXISTS (SELECT 1 FROM task_pr x WHERE x.pr = p.id) ORDER BY p.pr_id DESC`,
  // The commits that the push steps of a repository sent, the newest first. away: 1 when the server did not have it after the failed push.
  // It can still arrive later (AC-PRG127). round: StepDetail.branch of the pushes that count.
  sent: `SELECT json_extract(detail_json, '$.sent') AS sent, state = 'failed' AND json_extract(detail_json, '$.lost') IS NULL AS away
    FROM task_step WHERE part = $part AND kind = 'push' AND item IN ($name, $branch) AND json_extract(detail_json, '$.branch') IS $round
    AND json_extract(detail_json, '$.sent') IS NOT NULL ORDER BY id DESC`,
  // AC-PRG177: a "Get their commits" that nobody undid brought this commit into the repository.
  got: `SELECT 1 FROM task_step s, json_each(s.detail_json, '$.update.postHeads') h
    WHERE s.part = $part AND s.kind = 'update' AND s.state = 'ok' AND json_extract(s.detail_json, '$.updateFrom') = 'branch'
    AND json_extract(s.detail_json, '$.update.undone') IS NOT 1
    AND json_extract(h.value, '$.taskRepo') = $repo AND json_extract(h.value, '$.head') = $head
    AND NOT EXISTS (SELECT 1 FROM json_each(s.detail_json, '$.update.preHeads') p
      WHERE json_extract(p.value, '$.taskRepo') = $repo AND json_extract(p.value, '$.head') = $head)`,
  found: "SELECT found_json FROM task_subtask WHERE task = $task AND key = $key",
  retargeted: "UPDATE task_part SET base_branch = $branch, base_commit = $base, updated_at = $now WHERE id = $id",
  // The code parts that wait for their PR after this one opens. None left: LAST_PR_OPEN.
  unopened:
    "SELECT 1 FROM task_part WHERE task = $task AND id <> $part AND kind <> 'spec' AND state IN ('planned', 'implementing', 'self_reviewed')",
  // An answer of the server ends the doubt about each earlier push of a repository (StepDetail.lost).
  answered: `UPDATE task_step SET detail_json = json_remove(detail_json, '$.lost') WHERE part = $part AND kind = 'push'
    AND item IN ($name, $branch) AND json_extract(detail_json, '$.branch') IS $round AND json_extract(detail_json, '$.lost') = 1`,
  // AC-PRG122: a create of the PR grant whose answer the app did not get. The grant opens no PR of a later round (AC-LG47).
  unsureCreate: `SELECT 1 FROM task_step WHERE $round IS NULL AND part = $part AND kind = 'pr' AND state = 'failed' AND item IN ($name, $branch)
    AND json_extract(detail_json, '$.byApp') = 1`,
  pushed: "UPDATE task_part SET pushed = $commit, updated_at = $now WHERE id = $id",
  linked: "UPDATE task_part SET pr = $pr, remote_pr = $remote, updated_at = $now WHERE id = $id",
  // The part state follows the PR state one step later.
  mainMerged: `SELECT 1 FROM task_part p LEFT JOIN pull_request r ON r.id = p.pr
    WHERE p.id = $part AND (p.state = 'merged' OR r.state = 'MERGED')`,
  busy: "SELECT 1 FROM task_step WHERE task = $id AND state IN ('waiting', 'running')",
  // spec.md section 6.16.9: the task_pr row of a repository other than the main one.
  // A row with a PR keeps the state of its PR (sync/engine.ts taskPrs).
  subPushed: `UPDATE task_pr SET pushed = $commit, state = iif(remote_pr IS NULL, 'pushed', state), error = NULL
    WHERE part = $part AND task_repo = $repo`,
  // The server is not at a commit that the app pushed, so the row has a push to do.
  subLease: "UPDATE task_pr SET pushed = $commit, state = iif(state = 'pushed', 'changed', state) WHERE part = $part AND task_repo = $repo",
  subFailed: `UPDATE task_pr SET state = iif(remote_pr IS NULL, 'failed', state), error = $error
    WHERE part = $part AND task_repo = $repo`,
  subLinked: `UPDATE task_pr SET pr = $pr, remote_pr = $remote, state = 'pr_open', error = NULL, pointer_state = 'task_branch'
    WHERE part = $part AND task_repo = $repo`,
  pointerRow: `SELECT p.id, p.part, p.task_repo, p.base_branch, p.remote_pr, p.state, p.pointer_state FROM task_pr p
    JOIN task_part t ON t.id = p.part WHERE p.id = $id AND t.task = $task`,
  repoRow: "SELECT * FROM task_repo WHERE id = $id",
  pointerError: "UPDATE task_pr SET error = $error WHERE id = $id",
  settled: "SELECT head FROM task_pr WHERE part = $part AND task_repo = $repo AND state = 'merged' AND head = base_commit",
  pointed: "UPDATE task_pr SET pointer_state = 'merged_commit', error = NULL WHERE id = $id",
  // After the pointer move, the merge commit is the base of the submodule and its head (spec.md section 6.16.6, Changed repositories).
  moved: "UPDATE task_repo SET pinned = $commit, base_commit = $commit WHERE id = $id",
  otherOpen: "SELECT 1 FROM task_part WHERE task = $task AND id <> $part AND state NOT IN ('merged', 'abandoned') LIMIT 1",
  startCommit: "SELECT base_commit FROM task_pr WHERE part = $part AND task_repo = $repo",
  // The commits that the move left out are the choice of the user, and the backup ref keeps them. So no push and no Close waits for them.
  subHead: "UPDATE task_pr SET head = $commit, base_commit = $commit WHERE id = $id",
  partHead: "UPDATE task_part SET head = $head, updated_at = $now WHERE id = $id",
  clone: "SELECT path FROM repo_clone WHERE project = $project AND repo = $repo",
};

// The PR text of a task in pieces. prefix: the key part, "ABC-13 (part 2 of 2)". head: the title format of the repository with the key
// and the part filled (shared/pr-title.ts titleHead). name: the {title} text. body: the text that the user and Claude may rewrite. tail:
// the app-owned lines that follow it.
export type TextParts = { prefix: string; head: string; name: string; body: string; tail: string };
const joined = (p: TextParts, mark: boolean) => {
  const description = p.body ? `${p.body}\n${p.tail}` : p.tail;
  return { title: fillTitle(p.head, p.name), description: mark ? markedDescription(description) : description };
};

// spec.md section 6.12, the PR text: the title and the description that the user or Claude wrote, without the app parts.
export type OwnText = { title?: string | undefined; description?: string | undefined };

const ROBOT = AI_MARK.trimEnd();

// The parts with an own title and description. A leading copy of the prefix or of a key leaves the title, as the prefix adds it again.
// A key counts only as a whole token (spec.md section 6.20.2). The description loses the app lines, the related section, and the mark,
// as keepTaskLines does. An empty title keeps the template title. An empty description leaves the app lines only. keys: the part keys
// and the task key.
export function ownParts(p: TextParts, keys: readonly string[], own: OwnText): TextParts {
  const name = stripTitleKey(own.title?.trim() ?? "", [p.prefix, ...keys]);
  const app = new Set(p.tail.split("\n").filter((l) => l.trim()));
  const body =
    own.description === undefined
      ? p.body
      : unmarked(splitRelated(own.description).body)
          .split("\n")
          .filter((l) => !app.has(l.trimEnd()))
          .join("\n")
          .trim();
  return {
    ...p,
    name: name ? name.slice(0, Math.max(1, MAX_PR_TITLE - (p.head.length - "{title}".length))) : p.name,
    body: own.description === undefined || !body ? body : `${body}\n`,
  };
}

// part-session.md section 2.19: the description of a card (small) is the card: the goal, acceptance, and tests, then the app-owned task
// list, because git holds no plan file to link. A brief (medium) gives the goal and acceptance. The other levels link the file that Claude
// ticks.
function prParts(t: Pick<TaskRow, "key" | "title" | "spec_dir">, plan: Plan, level: PlanLevel, head: string): TextParts {
  const out: string[] = [];
  for (const p of plan.parts) {
    out.push(plan.parts.length > 1 ? `Part ${p.n}: ${p.goal}` : p.goal, "");
    out.push("Acceptance:", ...p.acceptance.map((a) => `- ${a.id} ${a.text}`), "");
    if (level !== "brief" && p.tests.length) out.push("Tests:", ...p.tests.map((x) => `- ${x.test}: proves ${x.proves.join(", ")}`), "");
  }
  const tail =
    level === "card"
      ? ["Tasks:", ...plan.parts.flatMap((p) => p.tasks.map((x) => `- ${x.id} ${x.title}`))].join("\n")
      : `The plan: ${t.spec_dir.replace(/\/+$/, "")}/${tickDoc(level)}.md`;
  return { prefix: t.key, head, name: t.title, body: out.join("\n"), tail };
}

// spec.md section 6.9, the PR text: the title in the format of the repository, and a description with the goal, the acceptance
// criteria, and the tests of the plan. The mark follows the markAi setting.
export function prText(
  t: Pick<TaskRow, "key" | "title" | "spec_dir">,
  plan: Plan,
  mark: boolean,
  level: PlanLevel,
  format = DEFAULT_TITLE_FORMAT,
) {
  return joined(prParts(t, plan, level, titleHead(format, t.key, "")), mark);
}

// spec.md section 6.20.6: the PR text of a part of a parts plan. The title and the plan link name the part. The description adds the
// parent key of a task with sub-tasks, one line with the PR of each part, and a keep-branch sentence for each part that builds on this one
// (section 6.9).
// null: the part has no plan part.
function subtaskParts(db: Database, t: TaskRow, partId: number, format: string): TextParts | null {
  const rows = db.query(Q.list).all({ task: t.id }) as ListRow[];
  const part = rows.find((p) => p.id === partId);
  const docs = part ? partDocsOf(db, t, part) : null;
  if (!part || !docs) return null;
  const names = partNames(t.key, rows);
  const name = (p: ListRow) => names.get(p.id)?.text ?? t.key;
  const own = prParts(
    { key: names.get(part.id)?.commit ?? t.key, title: part.title, spec_dir: part.spec_dir ?? t.spec_dir },
    docs.parsed,
    docsLevel(docs),
    titleHead(
      format,
      keysOf(part).length > 1 ? keysOf(part).join(", ") : (names.get(part.id)?.key ?? t.key),
      names.get(part.id)?.part ?? "",
    ),
  );
  const stateOf = (p: ListRow) => {
    if (p.id === part.id) return "this PR";
    // no-main-pr.md rule 8: a part without a main PR. A bare number would link a PR of the main repository.
    const own =
      p.remote_pr !== null || !IN_OTHERS.has(p.state) ? [] : (db.query(Q.others).all({ part: p.id }) as (RepoKey & { pr: number })[]);
    const prs = p.remote_pr !== null ? `#${p.remote_pr}` : own.map((r) => `${nameOf(r)} #${r.pr}`).join(", ");
    if (prs) return `${prs} (${p.state === "merged" ? "merged" : p.state === "declined" ? "declined" : "in review"})`;
    if (p.after_part !== part.id) return "next";
    return p.start_mode === "merge" ? "next, after this PR merges" : "next, builds on this PR";
  };
  const live = rows.filter((p) => p.state !== "abandoned");
  // A planned part takes the branch of its lower part at its start.
  const uppers = live.filter(
    (p) =>
      p.after_part === part.id &&
      p.start_mode === "stack" &&
      p.state !== "merged" &&
      (p.state === "planned" || p.base_branch === part.branch),
  );
  const tail = [
    own.tail,
    "",
    // self-approved-plans.md section 5.6: a stack plan has no parent issue.
    ...(t.subtasks === 1 ? [`Parent: ${t.key}`] : []),
    live.map((p) => `${name(p)}: ${stateOf(p)}`).join(" · "),
    ...uppers.map((p) => `Please keep this branch until ${name(p)} moves to the new target.`),
  ].join("\n");
  return { ...own, tail };
}

export function subtaskPrText(
  db: Database,
  t: TaskRow,
  partId: number,
  mark: boolean,
  format = DEFAULT_TITLE_FORMAT,
): { title: string; description: string } | null {
  const p = subtaskParts(db, t, partId, format);
  return p && joined(p, mark);
}

type RepoKey = { project: string; repo: string };

// The PR text of a part: the text of its part of a parts plan, else the text of the task at the level of its docs. repo: the repository
// of the PR, whose title format applies.
export const partsOf = (db: Database, t: TaskRow, part: { id: number }, docs: Docs, repo: RepoKey = t) => {
  const format = titleFormatOf(db, repo);
  return (
    (partsPlan(t) ? subtaskParts(db, t, part.id, format) : null) ?? prParts(t, docs.parsed, docsLevel(docs), titleHead(format, t.key, ""))
  );
};
// own: the text of the open-PR dialog (spec.md section 6.12). Absent: the template.
const textOf = (
  db: Database,
  t: TaskRow,
  part: Pick<PartRow, "id" | "keys_json">,
  docs: Docs,
  mark: boolean,
  own: OwnText = {},
  repo: RepoKey = t,
) => joined(ownParts(partsOf(db, t, part, docs, repo), [...keysOf(part), t.key], own), mark);

// Write description on a live task PR: the app keeps its own lines. The text loses each line of the current tail. It also loses each
// line of the old app block: the stored description from its plan link (or the "Tasks:" line of a card) on, as Claude reads it. Its
// related section goes too. The current tail and the stored related section follow the rest. A leading AI mark stays. Any other PR keeps
// the text. Without that first line in the stored text, old part list lines stay, because only it marks the start of the old app block.
export function keepTaskLines(db: Database, pr: number, text: string, stored: string | null): string {
  const live = liveTaskPart(db, pr);
  const t = live && taskRow(db, live.task);
  const docs = t && docsOf(t);
  if (!live || !t || !docs) return text;
  const { tail } = partsOf(db, t, { id: live.part }, docs);
  const own = tail.split("\n");
  const before = splitRelated(stored ?? "");
  const old = unmarked(before.body).split("\n");
  const at = old.lastIndexOf(own[0] as string);
  const app = new Set([...own, ...(at >= 0 ? old.slice(at) : [])].filter((l) => l.trim()));
  // A copy of the marked first line of the stored text loses the mark, so the mark stays only at the start.
  const first = before.body.split("\n")[0] as string;
  const mine = splitRelated(text).body;
  const body = unmarked(mine)
    .split("\n")
    .filter((l) => !app.has(l.trimEnd()))
    .map((l) => (first.startsWith(ROBOT) && l === first ? unmarked(l) : l))
    .join("\n")
    .trim();
  const rest = (body ? `${body}\n\n${tail}` : tail) + before.related;
  return mine.startsWith(ROBOT) ? markedDescription(rest) : rest;
}

// spec.md section 6.20.6: the PR target of a part with its own base, else the task base. The push guard takes the key of the part.
const targetOf = (t: TaskRow, part: Pick<PartRow, "base_branch" | "base_commit">) =>
  part.base_commit ? part.base_branch : t.target_branch;
const keyOf = (t: TaskRow, part: Pick<PartRow, "keys_json">) => keysOf(part)[0] ?? t.key;
// spec.md section 6.20.2: the found branch of the part key that the plan approval took for "Continue on <branch>". The approval stores
// another name for "Start a new branch", so a part branch with a found name is a Continue.
function continued(db: Database, t: TaskRow, part: Pick<PartRow, "branch" | "keys_json">): string[] {
  const row = t.subtasks === 1 ? (db.query(Q.found).get({ task: t.id, key: keyOf(t, part) }) as { found_json: string } | null) : null;
  return row && foundOf(row.found_json).some((f) => f.kind === "branch" && f.error === null && f.name === part.branch) ? [part.branch] : [];
}
const targetBranch = (t: TaskRow, r: PrRow) => (r.role === "main" ? t.target_branch : r.baseBranch);
// library-again.md section 4: the branch name on the server of a later round of a repository, which its push steps keep. The branch in the
// folder and in the cache keeps the name of the part.
const roundOf = (r: PrRow) => (r.earlier ? r.branch : undefined);
// Each push step of a round has its branch from the start, so a refusal or an app end leaves no step that counts for round 1.
const pushStep = (db: Database, task: number, r: PrRow, now: number): number =>
  db.transaction(() => {
    const step = insertStep(db, { task, part: r.part, kind: "push", item: nameOf(r) }, now);
    if (r.earlier) patchStep(db, step, { branch: r.branch });
    return step;
  })();
// The names that pushRefusal checks. target: the target branch of the repository. r.branch counts only as the name that
// roundStart (loop.ts) stored for the current round of this repository, never as the name of a tracked PR.
function pushTask(db: Database, t: TaskRow, part: PartRow, r: PrRow): PushInput["task"] {
  const key = keyOf(t, part);
  // The prefix of the plan approval. A part made before spec.md section 6.16 keeps the prefix that its stored branch carries.
  const prefix = taskSettingsOf(t).branchPrefix ?? part.branch.slice(0, Math.max(0, part.branch.indexOf(`${key}-`)));
  const branches = (db.query(Q.branches).all({ task: t.id }) as { branch: string }[]).map((b) => b.branch);
  const next = r.earlier && part.adopted === 0 ? [r.branch] : [];
  const found = continued(db, t, part);
  return { key, prefix, branches: [...branches, ...next], target: targetBranch(t, r), found: found.length ? [...found, ...next] : found };
}
// spec.md section 6.20.10: a part on a merged lower part moves before its PR opens.
const movedFirst = (db: Database, t: TaskRow, part: PartRow) => {
  const lower = lowerOf(db, t, part);
  return lower ? `${lower.name} merged. Move this part to ${t.target_branch} first.` : null;
};

// spec.md section 6.16.8, Links: the description without an earlier link section, then "Related PRs:" and one line per other PR of the
// task, with its link when Bitbucket gave one of the configured origin.
export function withRelated(description: string, others: { name: string; id: number; url?: string | undefined }[]): string {
  const { body } = splitRelated(description);
  if (!others.length) return body;
  const lines = others.map((o) => (o.url ? `- [${o.name} #${o.id}](${o.url})` : `- ${o.name} #${o.id}`));
  return `${body}\n\n${RELATED}\n${lines.join("\n")}`;
}

// A description without and with its last link section. related: "" or the section with its leading blank line.
function splitRelated(description: string): { body: string; related: string } {
  const text = description.replaceAll("\r\n", "\n");
  const at = text.lastIndexOf(`\n\n${RELATED}\n`);
  return at >= 0 ? { body: text.slice(0, at).trimEnd(), related: text.slice(at).trimEnd() } : { body: text.trimEnd(), related: "" };
}

const endedMain = (at: { project: string; repo: string }, state: string) =>
  `The PR of ${nameOf(at)} is ${state}, so its branch takes no new commit.`;

// The sentence of a push that did not happen, or null after the push.
function pushSentence(r: Exclude<PushResult, { status: "stale" }>, branch: string): string | null {
  if (r.status === "refused") return r.reason;
  if (r.status === "failed") return r.sentence;
  if (r.status === "needs_force") return `${branch} on the server has commits that this part does not have. Get them first.`;
  return null;
}
// The Log notes of a push: the sentence, then the git output of a failed push.
const pushNotes = (r: PushResult, sentence: string) => (r.status === "failed" ? [sentence, `git: ${noUrl(r.message)}`] : [sentence]);
// A push that threw: the plain line for the user, and the error in the Log.
const thrown = (branch: string, e: unknown) => {
  const message = (e as Error).message;
  const error = failedText(branch, message);
  return { error, notes: [error, `git: ${noUrl(message)}`] };
};

// Why a create cannot work, or why the PR grant does not try it (spec.md AC-PRG68, AC-PRG74).
const unreadText = (branch: string, repo: string) =>
  `The app could not read the branch ${branch} of ${repo} on the server. Open the PR to go on.`;
const noTargetText = (branch: string, repo: string) =>
  `The PR goes into the branch ${branch} of ${repo}, but the server does not have that branch. Bring the branch back, then try again.`;
const offTargetText = (branch: string, repo: string) =>
  `The change in ${repo} starts from a commit that the branch ${branch} on the server does not have. The PR would show commits that are not part of the change. Look at the branch, then open the PR.`;

const notPushedText = (branch: string, repo: string) =>
  `The branch ${branch} of ${repo} is not at the commit that the app pushed. Look at the branch, then open the PR.`;
// AC-PRG256: "Get their commits" works only while the PR is open, and "Push and move" takes an open PR into the target.
const theirsDeclinedText = (branch: string, to: string) =>
  `Someone else pushed to ${branch}. Open a PR from ${branch} to ${to} on Bitbucket, then click again.`;
// Why the click does not make a branch again that is gone from the server (AC-PRG82), or cannot push to it (AC-PRG87).
const endedText = (pr: { id: number; state: string | null }, branch: string, repo: string, way: string) =>
  pr.state === "MERGED"
    ? `PR #${pr.id} from the branch ${branch} of ${repo} is merged, and the server does not have that branch any more. If the change is complete, ${way}. If not, bring the branch back, then try again.`
    : `PR #${pr.id} uses the branch ${branch} of ${repo}, but the server does not have that branch any more. Bring the branch back, then try again.`;
// Why "Push and move" does nothing with a PR that merged (AC-PRG115). to: the target that the move wanted. stack: the PR went into the
// branch of another part, so the sync brings the part back to its PR step when the target does not have the change (AC-PRG153).
const mergedText = (pr: PullRequest, to: string, stack: boolean) =>
  `PR #${pr.ref.id} is merged into ${pr.targetBranch} already, so the app moved nothing.${
    pr.targetBranch === to
      ? ""
      : stack
        ? ` The app reads that PR now. If ${to} does not have the change, move this part to ${to} after that, then open a new PR.`
        : ` If ${to} does not have the change, open a PR from ${pr.targetBranch} to ${to} on Bitbucket.`
  }`;
// Why the app opens no second PR for a commit whose PR ended while the branch stays (AC-PRG119).
const endedAtText = (pr: PullRequest, repo: string, way: string) =>
  pr.state === "MERGED"
    ? `PR #${pr.ref.id} of ${repo} merged this commit already, so a new PR would be empty. If the change is complete, ${way}. If not, add a commit, then try again.`
    : `PR #${pr.ref.id} of ${repo} has this commit and is declined. Open it again on Bitbucket, then try again.`;
// Why the app opens no PR that shows no change (AC-PRG132). way: what ends the part.
const emptyText = (branch: string, to: string, repo: string, way: string) =>
  `${to} of ${repo} has the change of ${branch} already, so a new PR would be empty. If the change is complete, ${way}. If not, add a commit, then try again.`;
// no-main-pr.md rule 2 and section 7: why the app pushes nothing. An update can drop a change that the base branch has already, so the text
// does not say that Claude changed nothing.
const noChangeText = (db: Database, t: TaskRow, r: PrRow, rows: readonly PrRow[]) =>
  rows.every(noChange)
    ? `${r.branch} has no change against ${r.baseBranch}, so a new PR would be empty. If this is correct, ${wayOut(db, t, rows.find((x) => x.role === "main") as PrRow)}. If not, tell Claude what to change.`
    : `${nameOf(r)} has no change, so it gets no PR.`;
const uncomparedText = (branch: string, to: string, repo: string) =>
  `The app could not compare ${branch} of ${repo} with ${to}. Open the PR to go on.`;
// Why the app opens no PR beside an open one that goes into another branch (AC-PRG126).
const otherTargetText = (pr: PullRequest, to: string, repo: string) =>
  `PR #${pr.ref.id} of ${repo} is open from the same branch into ${pr.targetBranch}, so the app opened no PR into ${to}. Change its target to ${to} on Bitbucket, or open a PR into ${to} there. Then try again.`;
// The server has a commit that the app sent and that the row does not hold (AC-PRG127). An open PR needs its branch.
const ownCommitText = (r: PrRow) =>
  `The app pushed a commit to ${r.branch} of ${nameOf(r)} that the task does not have now. "Undo the update" can be the cause. Get that commit first.${r.remotePr === null ? " If nobody needs it, delete that branch on the server, then try again." : ""}`;
// done: the PR merged exactly the pushed commit, so the row takes it instead of a new one. pr: null for no PR, or when the app cannot read the
// PRs.
// landed: the target has the change already (AC-PRG132).
type Twin = { text: string; pr: PullRequest | null; done: boolean; landed?: StepDetail["landed"] };
// AC-PRG260: the grant sets no reason (AC-WAR39), so the page has no pick and no "Try again" before the click that opens the PR.
const grantText = (pf: { text: string; base?: object | undefined }) => {
  const text = pf.text.replace(/^Needs you: /, "");
  if (!pf.base) return text;
  return text.replace("Pick another base branch.", "Open the PR to pick another base branch.").replace('click "Try again"', "open the PR");
};
// AC-PRG259: why the PR grant opens nothing on a branch that has a PR already.
const byHandText = (id: number, branch: string, repo: string) =>
  `PR #${id} of ${repo} from the branch ${branch} is open already. Look at it, then open the PR. The app then uses PR #${id} and opens no second one.`;
const unreadPrsText = (branch: string, repo: string) =>
  `The server does not have the branch ${branch} of ${repo} any more, and the app could not read its PRs. Try again, or bring the branch back.`;
const goneText = (branch: string, repo: string, commit: string) =>
  `The server does not have the branch ${branch} of ${repo} any more. Bring it back at commit ${commit}, then try again.`;
// The line of a click that sent commits again which somebody can have taken back on purpose (AC-PRG84).
const movedBackText = (branch: string, repo: string, commit: string) =>
  `The branch ${branch} of ${repo} was at commit ${commit.slice(0, 12)} on the server, without the last push of the app. Your click sent those commits again. If a colleague took them back, ask them before you merge the PR.`;

const createSentence = (e: unknown, at: { project: string; repo: string }) =>
  e instanceof ForgeError ? writeProblem(e, "create", at).sentence : `The PR create failed: ${noUrl((e as Error).message)}`;

const nameOf = (r: Pick<PrRow, "project" | "repo">) => `${r.project}/${r.repo}`;

// AC-PRG164: what ends a row whose change is in the target already. Skip takes a part without a PR, and Drop a declined one. AC-PRG197: only
// clicks that the server takes now, so a started part on top goes first.
const wayOut = (db: Database, t: TaskRow, r: PrRow) => {
  if (r.role !== "main" || !partsPlan(t)) return "finish the task";
  const end =
    r.remotePr === null ? "skip this part" : r.state === "declined" ? `drop this ${t.subtasks === 1 ? "sub-task" : "part"}` : null;
  if (!end) return "finish the task";
  const rows = db.query(Q.rows).all({ task: t.id }) as FullPart[];
  const part = rows.find((p) => p.id === r.part) as FullPart;
  const top = onTop(rows, part);
  const inside = rows.some((p) => awayOf(db, p.id)?.lower === part.id);
  if (!top && !inside) return end;
  if (canSettle(t, part) || lowerOf(db, t, part, rows)) return `move this part to ${t.target_branch}`;
  const off = top && !inside ? wayOff(db, t, top.id) : null;
  return off ? `${off}, then ${end}` : "finish the task";
};
// AC-PRG196, AC-PRG239: a PR of these commits would show no change, and the target does not have all of it. The last exit is for an update
// that merged the commit which took the change out, because a revert on Bitbucket does not help there.
const takenOutText = (name: string, to: string) =>
  `The app cannot find the whole change of ${name} in ${to}. A later commit can have taken it out again. Revert that commit on Bitbucket and click again, or tell Claude to make the change again. If nothing is missing in ${to}, finish the task.`;

// spec.md AC-PRG69: the line for a new PR that is not at the commit that the app pushed, else null. The server makes the PR from the
// branch, and somebody else can push to it. An empty head and the null object ID of git name no commit.
const otherHead = (pr: PullRequest, pushed: string | null, at: { project: string; repo: string }) =>
  /^0*$/.test(pr.sourceHead) || pr.sourceHead === pushed
    ? null
    : `PR #${pr.ref.id} of ${nameOf(at)} is not at the commit that the app pushed. Look at its commits before you merge it.`;
const createdOf = (res: CreateResult, pushed: string, at: { project: string; repo: string }): Created => ({
  prId: res.pr.ref.id,
  dropped: res.status === "created" ? res.dropped : [],
  head: res.status === "created" ? pushed : null,
  other: otherHead(res.pr, pushed, at),
  found: res.status === "exists" ? `was ${res.pr.state === "MERGED" ? "merged" : "open"} already. ${res.pr.author.name} opened it.` : null,
});
// The end of a create step.
const openedDetail = (c: Created, into: string) => ({
  notes: [
    c.found ? `PR #${c.prId} into ${into} ${c.found}` : `Opened PR #${c.prId} into ${into}.`,
    ...(c.dropped.length ? [`Bitbucket did not add these reviewers: ${c.dropped.join(", ")}.`] : []),
    ...(c.other ? [c.other] : []),
  ],
  ...(c.other && { otherHead: c.other }),
});
// The PRs of the rows, for "Related PRs:". now: the PR of the current round of its repository, not a merged one from before (AC-LG50).
const prsOf = (rows: readonly PrRow[]) =>
  rows.flatMap((row) =>
    [...(row.earlier ?? []).map((e) => ({ row, id: e.remotePr, now: false })), { row, id: row.remotePr, now: true }].filter(
      (x): x is { row: PrRow; id: number; now: boolean } => x.id !== null,
    ),
  );
// A row whose commit is on the server and that has no PR yet.
const takesCreate = (r: PrRow) => r.remotePr === null && !!r.head && r.pushed === r.head;

// Why the push of a parent stops: its commit points at a commit of r.waits that is not on the server (repos.ts prRows).
const waitsText = (r: PrRow, rows: readonly PrRow[]) => {
  const state = rows.find((x) => nameOf(x) === r.waits)?.state;
  if (state === "declined")
    return `${nameOf(r)} waits, because the PR of ${r.waits} is declined and its new commits are not on the server. Open that PR again, or tell Claude to take the change of ${r.waits} back. Then try again.`;
  if (state === "merged")
    return `${nameOf(r)} waits, because the PR of ${r.waits} merged and its new commits are not on the server. ${backText(String(r.waits))}`;
  return `${nameOf(r)} waits, because ${r.waits} is not on the server yet.`;
};
// commitTask then puts the branch back at the merged commit.
const backText = (repo: string) => `Tell Claude to take the new change of ${repo} back. Then push again.`;

// spec.md AC-PRG46: a commit that nobody can fetch. "Run the checks again" records a commit that the rows do not hold.
const NOTHING = "Nothing was pushed. ";
const missingText = (parent: string, sub: string, commit: string) =>
  `${NOTHING}${parent} points at commit ${commit.slice(0, 12)} of ${sub}, which is not on the server.`;
export const strayText = (parent: string, sub: string, commit: string, go: string) =>
  `${missingText(parent, sub, commit)} ${go} If this comes back, push that commit to a branch of ${sub}.`;

// ps6-ps7-plan.md section 1 item 7: the most time that "Push to <branch>" waits for one sync cycle.
export const SYNC_WAIT_MS = 60_000;

export type OpenPrDeps = {
  review: ReviewJobs;
  settings: Settings;
  // true while the build loop works on the task (loop.running).
  working: (id: number) => boolean;
  // Starts a sync cycle, so the new PR shows in My PRs. A promise resolves when that cycle ends. A test can return any value.
  // pr: a closed PR that the sync must read again now.
  syncNow: (pr?: number) => unknown;
  // The most time that a push waits for its sync cycle. Absent: SYNC_WAIT_MS.
  syncWaitMs?: number;
  // A PR of the task opened. The sync cycle after it reads the Jira statuses (spec.md section 6.20.9).
  opened?: (db: Database, id: number) => void;
  live: Pick<Live, "broadcast">;
  // The line end repair of a part (loop.matchBase, spec.md section 6.7). It can move the part head.
  matchBase?: (db: Database, id: number, partId: number) => Promise<void>;
  now?: () => number;
};

// kept: the pointer of the parent already holds the merged commit, so it stays.
type PointerMove = { commit: string; leave: PointerLeave & { merges: number }; kept: boolean };

// spec.md section 6.38: an opening by the PR grant, without a click. heads: per task_repo ID, the commit that the checks and the own review
// saw. Another commit is never pushed. holds: false when the task moved since the guards passed. stopped: the user stopped the task since
// then, also when it works again.
export type GrantedOpen = { heads: ReadonlyMap<number, string>; holds: () => boolean; stopped: () => boolean };
export const EOL_AFTER_CHECKS = "The app changed line endings after the checks. Look at the change, then open the PR.";
export const STOPPED_OPENING = "You stopped or changed the task while the app opened its PRs. Look at the PRs, then open the rest.";
export const STOPPED_FIRST = "You stopped the task, so the app pushed nothing and opened no PR.";
export const stoppedPush = (name: string) => `You stopped the task. The app did not push ${name}.`;

export function createPrOpener(deps: OpenPrDeps) {
  const now = deps.now ?? Date.now;
  // Two tabs that click "Open the PR" run one push and one create. The second click gets 409 while the first one runs. The PR rows and
  // the pointer move of a task share this lock, because they push the same branches.
  const opening = new Set<number>();
  // The tasks whose grant runs its pre-flight. It pushes nothing after another action of the user (AC-PRG15), so that action goes first.
  const yields = new Set<number>();
  // The PR rows and the pointer moves that run after their 202.
  const running = new Map<number, Promise<void>>();
  const conflict = (db: Database, id: number, error: string): TaskResult => {
    const t = taskRow(db, id);
    return t ? { status: 409, error, task: taskDto(db, t) } : { status: 404, error: "Task not found." };
  };
  const changed = (id: number) => deps.live.broadcast("changed", { tasks: [id] });
  // AC-PRG36: checked after the last await before each push, create, and PR update. The lock refuses Continue until the work ends, so a
  // Stop stays visible here. The pre-flight of the grant holds no such lock, so the grant keeps its own mark (GrantedOpen.stopped).
  const stopped = (db: Database, id: number) => {
    const t = taskRow(db, id);
    return !t || t.closed_at !== null || t.state === "stopped";
  };
  // A failed repair does not stop the push. The PR then shows the line end changes.
  const matchBase = async (db: Database, id: number, partId: number) => {
    try {
      await deps.matchBase?.(db, id, partId);
    } catch (e) {
      log(`Task ${id}: the line end repair failed: ${noUrl((e as Error).message)}`);
    }
  };
  const preflightDeps: PreflightDeps = {
    dataDir: deps.review.dataDir,
    provider: () => deps.settings.provider().catch(() => null),
    remote: (project, repo) => deps.review.taskRemote(project, repo),
    now,
  };
  // spec.md section 6.16.7: after "Pick a base branch" the commits stand on the old base until the update rebases them. A merged part takes
  // no update, so there only the repositories of the click (ids) count.
  // Without a refusal it waits for nothing, so a second click cannot pass before opening has the task.
  const baseChanged = (db: Database, t: TaskRow, part: PartRow, ids: readonly number[] = []): string | Promise<string> | null => {
    const merged = part.state === "merged";
    const list = updateRepos(db, t, part).filter((r) => r.picked && (!merged || ids.includes(r.row.id)));
    const [first] = list;
    // library-again.md section 4: the mark of a round can come from a squash merge, without a pick of the user.
    const next = first && prRows(db, t, part).find((r) => r.taskRepo === first.row.id && r.earlier);
    // AC-WAR40: a merge keeps the commits of the old base, so only a rebase helps.
    if (merged && first) {
      const end = db.query(Q.otherOpen).get({ task: t.id, part: part.id }) ? "" : " Then finish the task.";
      const why = next
        ? `${part.branch} of ${nameOf(first)} has commits that its next PR must not show.`
        : `The base branch of ${nameOf(first)} is now ${first.base}.`;
      const what = next ? `HEAD to a new branch ${next.branch}` : "the branch";
      return ontoText(deps.review.dataDir, t.id, first, part.branch, `of ${nameOf(first)}`).then(
        (run) =>
          `${why} The app cannot update ${part.branch}, because the main PR merged. ${run ? `${run} Then push` : "Push"} ${what}, and open its PR in Bitbucket.${end}`,
      );
    }
    if (next && list.length === 1)
      return `PR #${next.earlier?.at(-1)?.remotePr} of ${nameOf(first)} merged. Update from ${first.base} first. The new PR then has only the new commits.`;
    return list.length
      ? `The base branch is now ${[...new Set(list.map((r) => r.base))].join(", ")}. Update from it first, so the PR has only your commits.`
      : null;
  };
  const fresh = (db: Database, id: number, partId: number) => {
    const t = taskRow(db, id) as TaskRow;
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow;
    return { t, part, rows: prRows(db, t, part) };
  };

  async function open(
    db: Database,
    id: number,
    partId: number,
    input: { version: number; reviewers: string[] } & OwnText,
  ): Promise<TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow | null;
    if (!part) return { status: 404, error: "Part not found." };
    // spec.md section 6.14: a second "Open PR" gets the same part with its PR.
    if (part.remote_pr !== null && part.state !== "self_reviewed") return { status: 200, task: taskDto(db, t) };
    if (t.version !== input.version) return conflict(db, id, TASK_CHANGED);
    if (opening.has(id)) return conflict(db, id, "The PR of this part opens now.");
    const b = blockedOf(t);
    if (t.state !== "implementing" || (b && !clickReason(b)) || part.state !== "self_reviewed" || !part.head)
      return conflict(db, id, "This part is not ready for its PR.");
    if (deps.working(id) || db.query(Q.busy).get({ id })) return conflict(db, id, BUSY);
    const docs = docsOf(t);
    if (!docs) return conflict(db, id, "The task has no approved plan.");
    const moved = baseChanged(db, t, part) ?? movedFirst(db, t, part);
    if (moved) return conflict(db, id, await moved);
    const rows = prRows(db, t, part);
    const main = rows.find((r) => r.role === "main") as PrRow;
    if (noChange(main)) return conflict(db, id, noChangeText(db, t, main, rows));
    opening.add(id);
    try {
      await matchBase(db, id, partId);
      const cur = db.query(Q.part).get({ part: partId, task: id }) as PartRow;
      return await push(db, t, cur, docs, input.reviewers, { title: input.title, description: input.description });
    } finally {
      opening.delete(id);
      changed(id);
    }
  }

  async function push(db: Database, t: TaskRow, part: PartRow, docs: Docs, reviewers: string[], own: OwnText): Promise<TaskResult> {
    const id = t.id;
    const head = part.head as string;
    const step = insertStep(db, { task: id, part: part.id, kind: "push", item: part.branch }, now());
    changed(id);
    const fail = (status: 409 | 502, error: string, at = step, notes = [error]): TaskResult => {
      endStep(db, at, "failed", { notes }, now());
      return status === 409 ? conflict(db, id, error) : { status, error };
    };
    let remote: BranchRemote;
    try {
      remote = await deps.review.taskRemote(t.project, t.repo);
    } catch (e) {
      return fail(409, writeProblem(e, "create", { project: t.project, repo: t.repo }).sentence);
    }
    // spec.md section 6.16.7: the pre-flight runs again before each push.
    const main = prRows(db, t, part).filter((r) => r.role === "main");
    const pf = await beforePush(db, t, part, main, part.pushed !== head);
    if (pf) return fail(409, pf.text);
    // The pre-flight can change it.
    const lease = fresh(db, id, part.id).part.pushed;
    const sends = lease !== head;
    const want = main.map((r) => r.taskRepo);
    const stray = await strayPointer(db, id, part.id, want);
    if (stray) return fail(409, stray.text);
    if (stopped(db, id)) return fail(409, sends ? stoppedPush(part.branch) : STOPPED_FIRST);
    let sent: Awaited<ReturnType<typeof send>> | null = null;
    try {
      if (sends) sent = await send(db, t, part, { ...(main[0] as PrRow), head, pushed: lease }, step, remote);
    } catch (e) {
      const x = thrown(part.branch, e);
      return fail(502, x.error, step, x.notes);
    }
    if (sent?.error) return fail(sent.failed ? 502 : 409, sent.error, step, sent.notes);
    db.transaction(() => {
      db.query(Q.pushed).run({ id: part.id, commit: head, now: now() });
      const note = sends ? `Pushed ${head} to ${part.branch}.` : `The app pushed ${head} to ${part.branch} before.`;
      endStep(db, step, "ok", { notes: [note] }, now());
    })();

    const prStep = insertStep(db, { task: id, part: part.id, kind: "pr", item: part.branch }, now());
    changed(id);
    // spec-pr-path.md section 4.7: the spec PR keeps its own text.
    const text = textOf(db, t, part, docs, deps.settings.config()?.markAi ?? true, part.kind === "spec" ? {} : own);
    let created: Created;
    try {
      const provider = await deps.settings.provider();
      if (!provider) return fail(409, "Configure the Bitbucket URL and token first.", prStep);
      const twin = await twinOf(db, t, fresh(db, id, part.id).rows.find((x) => x.role === "main") as PrRow);
      const done = twin?.done ? twin.pr : null;
      if (twin && !done) return fail(409, twin.text, prStep);
      if (stopped(db, id))
        return fail(409, `You stopped the task. ${part.branch} is on the server, but the app did not open its PR.`, prStep);
      const res: CreateResult = done
        ? { status: "exists", pr: done }
        : await provider.createPullRequest(t.project, t.repo, { ...text, from: part.branch, to: targetOf(t, part), reviewers });
      created = createdOf(res, head, t);
      claim(db, main[0] as PrRow, prStep, res);
    } catch (e) {
      // The step must end in every case, or the task stays busy.
      log(`Task ${id}: the PR create of ${part.branch} failed: ${noUrl((e as Error).message)}`);
      return fail(502, await createFailed(db, t, e, main[0] as PrRow), prStep);
    }
    linkMain(db, t, part, created, prStep);
    void deps.syncNow(fresh(db, id, part.id).part.pr as number);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // The PR of the main repository: the task follows it, so the sync reads it (spec.md section 6.10), and the part and the task move.
  // no-main-pr.md rule 7: a part that followed its other PRs moved already. The next sync gives it the state of this PR.
  function linkMain(db: Database, t: TaskRow, part: PartRow, created: Created, prStep: number) {
    const id = t.id;
    const row = followKey(db, { project: t.project, repo: t.repo, pr_id: created.prId });
    const error = db.transaction((): string | null => {
      db.query(Q.linked).run({ id: part.id, pr: row.id, remote: created.prId, now: now() });
      if (created.head) recordDescriptionHead(db, row.id, created.head);
      endStep(db, prStep, "ok", openedDetail(created, targetOf(t, part)), now());
      const cur = taskRow(db, id) as TaskRow;
      if (fresh(db, id, part.id).part.state !== "self_reviewed") return null;
      const p = advancePart(db, { task: id, version: cur.version, part: part.id }, { type: "PR_OPENED" }, {}, now());
      if (p.status !== 200) return p.error;
      if (db.query(Q.unopened).get({ task: id, part: part.id })) return null;
      const a = advance(db, { task: id, version: p.version }, { type: "LAST_PR_OPEN" }, {}, now());
      return a.status === 200 ? null : a.error;
    })();
    if (error) log(`Task ${id}: PR #${created.prId} is open, but the task state did not move: ${error}`);
    deps.opened?.(db, id);
    deps.live.broadcast("changed", { prs: [row.id], tasks: [id] });
  }

  // Runs work after its 202 under the lock of the task. Each end sends one change notice.
  function start(id: number, work: () => Promise<void>) {
    opening.add(id);
    const p = work()
      .catch((e) => log(`Task ${id}: the PR work failed: ${noUrl((e as Error).message)}`))
      .finally(() => {
        opening.delete(id);
        running.delete(id);
        changed(id);
      });
    running.set(id, p);
  }

  // The checks of the PR rows and of the pointer move: the task, its version, its state, and no work on it.
  function ready(db: Database, id: number, version: number): TaskRow | TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== version) return conflict(db, id, TASK_CHANGED);
    if (opening.has(id)) return conflict(db, id, OPENING);
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
    const b = blockedOf(t);
    // The pre-flight of the click finds a base branch that this part needs.
    if (b && !clickReason(b)) return conflict(db, id, b.text);
    if (deps.working(id) || db.query(Q.busy).get({ id })) return conflict(db, id, BUSY);
    return t;
  }

  // POST /api/tasks/:id/parts/:part/prs (spec.md section 6.16.8). The pre-flight runs first. Then all pushes, deepest first, and the
  // creates, submodules first. One row is a retry, and a row with its PR gets no second create. The title and the description of each
  // row go to the PR of that row (pr-texts-per-repo.md section 2.1). A row without them gets the plan template.
  async function openRows(
    db: Database,
    id: number,
    partId: number,
    input: { version: number; rows: ({ taskRepo: number; reviewers: string[] } & OwnText)[] },
    grant?: GrantedOpen,
  ): Promise<TaskResult> {
    const t = ready(db, id, input.version);
    if ("status" in t) return t;
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow | null;
    if (!part) return { status: 404, error: "Part not found." };
    const all = prRows(db, t, part);
    const ids = input.rows.map((r) => r.taskRepo);
    // add-repo.md section 12.2: the main PR merged. The part opens only the PRs of its other repositories.
    const merged = part.state === "merged";
    const at = { state: part.state as PartState };
    if ((!merged && !BUILT_PARTS.has(at.state)) || !part.head || all.some((r) => ids.includes(r.taskRepo) && !takesPr(at, r)))
      return conflict(db, id, "This part is not ready for its PR.");
    if (!docsOf(t)) return conflict(db, id, "The task has no approved plan.");
    const moved = baseChanged(db, t, part, ids) ?? (merged ? null : movedFirst(db, t, part));
    if (moved) return conflict(db, id, await moved);
    if (new Set(ids).size !== ids.length) return { status: 400, error: "Each repository is listed once." };
    for (const x of ids)
      if (!all.some((r) => r.taskRepo === x)) return { status: 400, error: `Repository ${x} has no change in this part.` };
    const want = all
      .filter((r) => ids.includes(r.taskRepo) && !noChange(r) && (merged ? otherState(r) === "late" : r.remotePr === null))
      .map((r) => r.taskRepo);
    if (!want.length) {
      if (merged) return conflict(db, id, `${part.branch} has no new commits.`);
      const none = all.find((r) => ids.includes(r.taskRepo) && noChange(r));
      return none ? conflict(db, id, noChangeText(db, t, none, all)) : { status: 200, task: taskDto(db, t) };
    }
    opening.add(id);
    if (grant) yields.add(id);
    let pf: Awaited<ReturnType<typeof preflight>>;
    try {
      // spec.md section 6.16.7: the pre-flight before each push, with the lease of each row. AC-PRG79: only the rows of the click and the
      // submodules that go before them count.
      const click = all.filter((r) => want.includes(r.taskRepo));
      const main = grant ? undefined : mainPush(all, click);
      const listed = main ? [...click, main] : click;
      const rows = [...listed, ...childPushes(all, listed)];
      const low = grant ? await lowerEnded(db, id, partId) : null;
      // It uses no try of the grant (AC-PRG16), because the next sync brings the state of that PR and the guards then see it.
      if (low) return conflict(db, id, low);
      pf = await beforePush(
        db,
        t,
        part,
        rows,
        rows.some((r) => r.pushed !== r.head),
        !!grant,
      );
    } catch (e) {
      pf = { kind: "preflight", step: null, text: `Needs you: the pre-flight failed. ${noUrl((e as Error).message)}` };
    } finally {
      opening.delete(id);
      yields.delete(id);
    }
    // AC-PRG15: a Stop, a revoke, or other work during the pre-flight pushes nothing and writes no step.
    if (grant && !grant.holds()) return conflict(db, id, TASK_CHANGED);
    if (stopped(db, id)) return conflict(db, id, STOPPED_FIRST);
    if (pf) {
      const repo = pf.taskRepo ?? pf.base?.taskRepo;
      if (grant)
        refuse(
          db,
          id,
          partId,
          grantText(pf),
          all.find((r) => r.taskRepo === repo),
        );
      return conflict(db, id, pf.text);
    }
    const rows = new Map(input.rows.map((r) => [r.taskRepo, r]));
    start(id, () => runRows(db, id, partId, want, rows, grant));
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // AC-PRG16: the PR grant has one try per part. This failed push step of the main row, or of row, uses it, and the row shows its sentence.
  // landed: a PR of the row would be empty, so the row has no change from here on (no-main-pr.md rule 1).
  function refuse(db: Database, id: number, partId: number, text: string, row?: PrRow, landed?: StepDetail["landed"]) {
    const r = row ?? (fresh(db, id, partId).rows.find((x) => x.role === "main") as PrRow);
    db.transaction(() => {
      const step = pushStep(db, id, r, now());
      endStep(db, step, "failed", { notes: [text], ...(landed && { landed }) }, now());
      // The server has the head of a marked row, so an old error of the row goes.
      if (landed) {
        storePush(db, r);
        followOthers(db, id, partId, now());
      } else if (r.role !== "main") db.query(Q.subFailed).run({ part: partId, repo: r.taskRepo, error: text });
    })();
    changed(id);
  }

  // spec.md AC-PRG46: each submodule pointer that the push of want adds to the branch on the server is the head that goes out in the same
  // list, or a commit that a branch or a tag on the server of the submodule has now. The rows can be older than the server, so no row
  // answers for it. Returns the first other pointer. It runs before the first push, so then no repository gets one, and again right before
  // each push (pushOne). A submodule that the task does not know has no address to ask.
  async function strayPointer(
    db: Database,
    id: number,
    partId: number,
    want: readonly number[],
  ): Promise<{ row: PrRow; text: string } | null> {
    const { t, part, rows } = fresh(db, id, partId);
    const repos = taskRepos(db, t);
    const dir = longPath(deps.review.dataDir);
    const { env } = gitSetup(dir);
    for (const row of rows) {
      const from = startOf(db, t, part, row);
      if (!want.includes(row.taskRepo) || !row.head || row.head === row.pushed || !from) continue;
      try {
        const cache = cachePath(dir, { project: row.project, repo: row.repo, id });
        // The lease of the push holds the branch on the server at row.pushed. When git cannot read that commit, each pointer counts as new.
        const had = row.pushed ? await gitlinksOf(cache, env, from, row.pushed).catch(() => []) : [];
        for (const { path, head } of await gitlinksOf(cache, env, from, row.head)) {
          if (had.some((x) => x.path === path && x.head === head)) continue;
          const sub = repos.find((r) => r.role === "submodule" && r.parent === row.taskRepo && r.path === path);
          const src = sub && sourceOf(repos, sub);
          if (!sub || !src?.project || !src.repo) continue;
          const kid = rows.find((r) => r.taskRepo === sub.id);
          if (kid && head === kid.head && want.includes(sub.id)) continue;
          const at = { id: sub.id, project: src.project, repo: src.repo };
          const name = nameOf(at);
          if (await onServer(dir, id, at, await deps.review.taskRemote(at.project, at.repo), head)) continue;
          if (kid && head === kid.head && head !== kid.pushed && kid.state !== "merged")
            return { row, text: waitsText({ ...row, waits: name }, rows) };
          const missing = missingText(nameOf(row), name, head);
          return pointerRow(rows)?.taskRepo === sub.id
            ? { row, text: `${missing} Click "Point ${nameOf(row)} at the merged commit".` }
            : { row, text: strayText(nameOf(row), name, head, recordGo(db, id)) };
        }
      } catch (e) {
        return {
          row,
          text: `Nothing was pushed. The app could not check the submodules of ${nameOf(row)}. ${noUrl((e as Error).message)}`,
        };
      }
    }
    return null;
  }

  // The commit that the branch of a row starts from. An update moves it to the new base commit.
  const startOf = (db: Database, t: TaskRow, part: PartRow, r: Pick<PrRow, "role" | "taskRepo">) =>
    r.role === "main"
      ? (part.base_commit ?? t.base_commit)
      : (db.query(Q.startCommit).get({ part: part.id, repo: r.taskRepo }) as { base_commit: string } | null)?.base_commit;

  // true: the target branch of the row is on the server. A failed read throws.
  const hasTarget = async (r: PrRow) =>
    (await remoteBranches(deps.review.dataDir, await deps.review.taskRemote(r.project, r.repo), r.baseBranch)).has(r.baseBranch);

  // Why a row whose target branch is not on the server gets no PR. AC-PRG166: Bitbucket can delete the branch of a lower part when its PR
  // merges into another part.
  function noTarget(db: Database, t: TaskRow, r: PrRow): string {
    const list = db.query(Q.list).all({ task: t.id }) as ListRow[];
    const lower = r.role === "main" ? list.find((p) => p.branch === r.baseBranch) : undefined;
    if (!lower || !awayOf(db, lower.id)) return noTargetText(r.baseBranch, nameOf(r));
    const names = partNames(t.key, list);
    const name = (id: number) => names.get(id)?.text ?? t.key;
    return `The branch of ${name(lower.id)} is gone. Wait until ${t.target_branch} has ${name(lower.id)}, then move ${name(r.part)} to ${t.target_branch}.`;
  }

  // The sentence of a failed create. Bitbucket answers 404 for a missing branch as for a missing repository.
  const createFailed = async (db: Database, t: TaskRow, e: unknown, r: PrRow) =>
    e instanceof ForgeError && e.kind === "not_found" && !(await hasTarget(r).catch(() => true))
      ? noTarget(db, t, r)
      : createSentence(e, r);

  // spec.md AC-PRG74: a PR shows each commit that its target branch does not have. So under the PR grant, the target on the server must hold
  // the start commit of each row of list, else the PR has commits that no check of the grant saw. Returns the first other row.
  async function offTarget(
    db: Database,
    id: number,
    partId: number,
    list: readonly number[],
  ): Promise<{ row: PrRow; text: string } | null> {
    const { t, part, rows } = fresh(db, id, partId);
    const { dataDir } = deps.review;
    for (const row of rows) {
      if (!list.includes(row.taskRepo) || row.remotePr !== null) continue;
      const at = { project: row.project, repo: row.repo };
      const from = startOf(db, t, part, row);
      try {
        if (!(await hasTarget(row))) return { row, text: noTarget(db, t, row) };
        const repo = { row: { id: row.taskRepo }, ...at, base: row.baseBranch } as UpdateRepo;
        const target = await fetchBase(dataDir, id, repo, await deps.review.taskRemote(row.project, row.repo));
        if (!from || (await mergeBase(dataDir, cachePath(longPath(dataDir), { ...at, id }), from, target)) !== from)
          return { row, text: offTargetText(row.baseBranch, nameOf(row)) };
      } catch (e) {
        log(`Task ${id}: cannot read ${row.baseBranch} of ${nameOf(row)}: ${noUrl((e as Error).message)}`);
        return { row, text: unreadText(row.baseBranch, nameOf(row)) };
      }
    }
    return null;
  }

  // commit: what the server has on the branch of the row, null for no branch.
  function storeLease(db: Database, r: PrRow, commit: string | null) {
    if (r.role === "main") db.query(Q.pushed).run({ id: r.part, commit, now: now() });
    else db.query(Q.subLease).run({ part: r.part, repo: r.taskRepo, commit });
  }
  function storePush(db: Database, r: PrRow) {
    if (r.role === "main") db.query(Q.pushed).run({ id: r.part, commit: r.head, now: now() });
    else db.query(Q.subPushed).run({ part: r.part, repo: r.taskRepo, commit: r.head });
  }

  // Why a refused lease stopped the push of a row. A failed read keeps the sentence of a branch that moved.
  async function staleSentence(db: Database, t: TaskRow, r: PrRow, lease: string | null, remote: BranchRemote): Promise<string> {
    const there = await remoteBranches(deps.review.dataDir, remote, r.branch).then(
      (h) => h.has(r.branch),
      () => true,
    );
    return there || lease === null ? theirsText(db, t, r) : goneText(r.branch, nameOf(r), lease);
  }
  const theirsText = (db: Database, t: TaskRow, r: PrRow) =>
    staleText(r.branch, taskRepos(db, t).filter((x) => x.access === "edit").length > 1 ? nameOf(r) : null);

  // The PRs that the app tracks on the branch of a row and that are not its own. AC-PRG160: missed holds the IDs of the ones that merged
  // into the branch of another part while the target did not get the code. They stop nothing. first: the newest other one.
  function foreignPrs(db: Database, r: PrRow) {
    const all = db.query(Q.foreignPr).all({ project: r.project, repo: r.repo, branch: r.branch }) as {
      id: number;
      pr_id: number;
      state: string | null;
      target: string | null;
    }[];
    const missed = r.role === "main" ? all.filter((x) => awayOf(db, r.part, [], x.id)?.state === "gone") : [];
    return {
      first: all.find((x) => !missed.includes(x)),
      missed: new Set(missed.map((x) => x.pr_id)),
      open: all.some((x) => x.state === "OPEN" && x.target === r.baseBranch),
    };
  }

  // AC-PRG259: the server has exactly the commit of the row, which the grant did not push. An open PR from there into the target is the one
  // of a person, also when the sync does not know it yet.
  async function openByHand(r: PrRow): Promise<string | null> {
    try {
      const prs = await ((await deps.settings.provider()) as ForgeProvider).pullRequestsFrom(r.project, r.repo, r.branch);
      const pr = prs.find((p) => p.state === "OPEN" && p.targetBranch === r.baseBranch);
      return pr ? byHandText(pr.ref.id, r.branch, nameOf(r)) : null;
    } catch (e) {
      log(`Cannot read the PRs from ${r.branch} of ${nameOf(r)}: ${noUrl((e as Error).message)}`);
      return unreadText(r.branch, nameOf(r));
    }
  }

  // AC-PRG82: why the app does not make the branch of a row again: a PR of somebody else came from it. The app asks the server only when it
  // tracks no such PR. null: no PR.
  async function endedPr(db: Database, t: TaskRow, r: PrRow): Promise<string | null> {
    const { first, missed } = foreignPrs(db, r);
    if (first) return endedText({ id: first.pr_id, state: first.state }, r.branch, nameOf(r), wayOut(db, t, r));
    try {
      const prs = await ((await deps.settings.provider()) as ForgeProvider).pullRequestsFrom(r.project, r.repo, r.branch);
      const pr = prs.find((p) => !missed.has(p.ref.id));
      return pr ? endedText({ id: pr.ref.id, state: pr.state }, r.branch, nameOf(r), wayOut(db, t, r)) : null;
    } catch (e) {
      log(`Cannot read the PRs from ${r.branch} of ${nameOf(r)}: ${noUrl((e as Error).message)}`);
      return unreadPrsText(r.branch, nameOf(r));
    }
  }

  // The names of the push steps of a row: a task with one PR names the branch.
  const itemsOf = (r: PrRow) => ({
    part: r.part,
    name: nameOf(r),
    branch: r.role === "main" ? r.branch : nameOf(r),
    round: roundOf(r) ?? null,
  });
  const sentOf = (db: Database, r: PrRow) => db.query(Q.sent).all(itemsOf(r)) as { sent: string; away: number }[];
  // AC-PRG122: a create that finds the PR of an earlier create of the PR grant, whose answer got lost, takes its mark.
  // AC-PRG253: a PR of another author is never a PR that the app opened.
  const claim = (db: Database, r: PrRow, step: number, res: CreateResult) => {
    if (res.status !== "exists") return;
    const me = deps.settings.config()?.userSlug;
    if (me && res.pr.author.slug !== me) patchStep(db, step, { byApp: undefined });
    else if (db.query(Q.unsureCreate).get(itemsOf(r))) patchStep(db, step, { byApp: true });
  };

  // Which push the app can do on a branch at head, another commit than the one of the row. "new": the row holds head, and head is the
  // last commit that the app sent, or newer (AC-PRG76, AC-PRG83). "older": the app sent a later commit than head, so somebody can have taken
  // that one back (AC-PRG84). null: none.
  async function leaseOf(db: Database, t: TaskRow, r: PrRow, head: string): Promise<"new" | "older" | null> {
    const { dataDir } = deps.review;
    const cache = cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id: t.id });
    const holds = async (a: string, b: string) => (await mergeBase(dataDir, cache, a, b)) === a;
    // An ended PR takes its commits only when the row has new ones.
    if (r.pushed === r.head && (r.state === "merged" || (r.state === "declined" && r.role !== "main"))) return null;
    if (!(await holds(head, r.head as string))) return null;
    if (r.pushed !== null) return (await holds(r.pushed, head)) ? "new" : "older";
    if (db.query(Q.got).get({ part: r.part, repo: r.taskRepo, head })) return "new";
    const sent = sentOf(db, r);
    return sent[0]?.sent === head ? "new" : sent.some((x) => x.sent === head) ? "older" : null;
  }

  // The pre-flight before the pushes of rows (spec.md section 6.16.7), with the lease of each row. The app can stop after the server took a
  // push and before the app stored it. The branch is then exactly at the commit of the row, and the app stores that push here. The rules of
  // push.ts still hold, and a branch with a PR that the app did not create is no such push, except in AC-PRG259. sends: false when the click only creates
  // PRs. A branch that somebody else moved after the push of the app stops this click too (AC-PRG250), else the PR shows commits that the
  // task does not have. The grant reads the branch again before each create (AC-PRG68). sent: AC-WAR49.
  // leaseOf says which other commits of the server take a push. Each one is a fast-forward, and its lease is the commit that the
  // pre-flight read. AC-PRG77: a branch that somebody deleted before its PR opened is new again. grant: the PR grant sends nothing again that
  // somebody can have taken back. A refused pre-flight stores nothing.
  async function beforePush(db: Database, t: TaskRow, part: PartRow, rows: PrRow[], sends = true, grant = false, sent = NO_ROWS) {
    const found: (() => void)[] = [];
    const landed = async (taskRepo: number, head: string | null): Promise<boolean | string> => {
      const r = rows.find((x) => x.taskRepo === taskRepo);
      if (!r?.head) return false;
      if (head === null) {
        // Without a lease and an earlier push, the branch is new.
        if (r.remotePr !== null || (r.pushed === null && sentOf(db, r).every((x) => x.away))) return true;
        // AC-PRG119: the merge can delete the branch. The click then links that PR.
        if (!grant && (await twinOf(db, t, r))?.done) return true;
        const why = grant ? notPushedText(r.branch, nameOf(r)) : await endedPr(db, t, r);
        if (!why)
          found.push(() => {
            storeLease(db, r, null);
            db.query(Q.answered).run(itemsOf(r));
          });
        return why ?? true;
      }
      // The click sends no commit of this row.
      const idle = !sends && r.pushed === r.head;
      const lease = r.head === head ? "new" : await leaseOf(db, t, r, head);
      if (!lease || (grant && lease === "older")) {
        // A PR of the branch that ended, or that goes into another target, has its own sentence at the create.
        if (idle && (grant || (await twinOf(db, t, r)))) return true;
        if (grant && r.pushed !== null) return notPushedText(r.branch, nameOf(r));
        if (!lease && part.state === "merged" && r.pushed !== null) {
          // AC-PRG181: the push by hand of the sentence below. AC-PRG251: before the PR opens, the folder must hold these commits too, because
          // a colleague can push on top of the commit of the task.
          const cache = cachePath(longPath(deps.review.dataDir), { project: r.project, repo: r.repo, id: t.id });
          const holds = async (a: string, b: string) => (await mergeBase(deps.review.dataDir, cache, a, b)) === a;
          if ((await holds(r.head, head)) && (r.remotePr !== null || (await holds(head, `refs/heads/${part.branch}`)))) {
            found.push(() => storePush(db, r));
            return true;
          }
          const folder = partFolders(deps.review.dataDir, db, t, part.ord).find((f) => f.taskRepo === r.taskRepo)?.path;
          return `Someone else pushed to ${r.branch} of ${nameOf(r)}. The main PR merged, so the app cannot merge these commits. Open the folder ${folder}, fetch and merge that branch, and push the result to it with git. Then click the push button again.`;
        }
        const rewrote = baseCheckOf(db, t.id)?.moves.find((m) => m.part === part.id && m.taskRepo === taskRepo)?.rewrote;
        if (!lease && rewrote) return rewrote;
        return !lease && sentOf(db, r).some((x) => x.sent === head) && ownCommitText(r);
      }
      if (pushRefusal({ branch: r.branch, commit: head, lease: null, task: pushTask(db, t, part, r) })) return idle;
      if (grant && r.head === head) {
        const why = await openByHand(r);
        if (why) return why;
      }
      const other = foreignPrs(db, r);
      // AC-PRG259: nothing goes out, and the create links the open PR.
      if (other.first && !(other.open && r.head === head)) return idle;
      found.push(() => {
        // The step of the push ended as failed at the restart, so a new one takes its place on the row.
        const note = (detail: Partial<StepDetail>) => endStep(db, pushStep(db, t.id, r, now()), "ok", detail, now());
        if (r.head === head) {
          storePush(db, r);
          note({ notes: [`${r.branch} of ${nameOf(r)} is on the server at ${head} already.`] });
          return;
        }
        storeLease(db, r, head);
        const movedBack = movedBackText(r.branch, nameOf(r), head);
        if (lease === "older") note({ notes: [movedBack], movedBack });
      });
      return true;
    };
    const branches = (id: number) => rows.find((r) => r.taskRepo === id)?.branch ?? part.branch;
    const pf = await preflight(db, preflightDeps, t, branches, new Map(rows.map((r) => [r.taskRepo, r.pushed])), landed, sent);
    if (!pf)
      db.transaction(() => {
        for (const store of found) store();
      })();
    // AC-WAR39: "Pick a base branch" and "Try again" need the reason. The newest click replaces the reason of an earlier one.
    const cur = grant ? null : taskRow(db, t.id);
    if (cur && (cur.state === "implementing" || cur.state === "ready")) {
      const old = blockedOf(cur);
      const next = pf?.base ? { ...pf, part: part.id } : null;
      if (clickReason(old) && (next || (!pf && old.part === part.id))) setBlocked(db, { task: t.id, version: cur.version }, next, now());
      else if (next) holdBlocked(db, cur, next, now());
    }
    return pf;
  }

  // The pushes of the changed rows of a part in the list, deepest first, each with its step. Returns the first failure. git: the push
  // itself failed, not a refusal. stop: true after a Stop, read again until git starts. halted: true before a push that must not start.
  // Both end the list with a failure.
  async function pushRows(
    db: Database,
    id: number,
    partId: number,
    want: number[],
    stop: () => boolean = () => stopped(db, id),
    halted = stop,
  ): Promise<{ error: string; git: boolean } | null> {
    let first: { error: string; git: boolean } | null = null;
    const start = fresh(db, id, partId);
    // AC-PRG165: a push after "Pick a base branch" would publish the commits of the old base.
    const picked = want.length ? await baseChanged(db, start.t, start.part, want) : null;
    if (picked) return { error: picked, git: false };
    const order = start.rows.filter((r) => want.includes(r.taskRepo)).map((r) => r.taskRepo);
    // AC-LG24: a commit by hand can point a merged submodule at a commit of another branch of its server. It needs no push.
    const there = new Set<number>();
    for (const c of start.rows) {
      if (c.role !== "submodule" || c.state !== "merged" || c.same || !c.head || c.pushed === c.head) continue;
      const at = { id: c.taskRepo, project: c.project, repo: c.repo };
      try {
        if (await onServer(longPath(deps.review.dataDir), id, at, await deps.review.taskRemote(c.project, c.repo), c.head))
          there.add(c.taskRepo);
      } catch {
        // The push of this repository reports the error.
      }
    }
    for (const taskRepo of order) {
      if (there.has(taskRepo)) continue;
      const { t, part, rows } = fresh(db, id, partId);
      const r = rows.find((x) => x.taskRepo === taskRepo) as PrRow;
      if (r.head && r.pushed === r.head) continue;
      // library-again.md section 3: a base check took the round back during the awaits, so the row has its merged PR again.
      if (r.state === "merged" && r.same) continue;
      if (halted()) return first ?? { error: stoppedPush(nameOf(r)), git: false };
      const step = pushStep(db, id, r, now());
      changed(id);
      // A parent commit points at the commit of each changed child, so a child that is not on the server stops the parent push.
      let out: { error: string | null; failed: boolean; notes?: string[] };
      try {
        const child = unsentChild(rows, r, there);
        out = child ? { error: waitsText({ ...r, waits: nameOf(child) }, rows), failed: false } : await pushOne(db, t, part, r, step, stop);
      } catch (e) {
        out = { ...thrown(r.branch, e), failed: true };
      }
      const error = out.error;
      db.transaction(() => {
        if (error) {
          endStep(db, step, "failed", { notes: out.notes ?? [error] }, now());
          if (r.role !== "main") db.query(Q.subFailed).run({ part: partId, repo: r.taskRepo, error });
          return;
        }
        storePush(db, r);
        endStep(db, step, "ok", { notes: [`Pushed ${r.head} to ${r.branch} of ${nameOf(r)}.`] }, now());
      })();
      changed(id);
      if (error && !first) first = { error, git: out.failed };
    }
    return first;
  }

  // AC-PRG132: why a PR of the row into the target `to` would show no change. null: it has a change, or the app cannot compute it. strict: the
  // last case gives a sentence.
  async function emptyIn(db: Database, t: TaskRow, r: PrRow, to: string, strict = false): Promise<Twin | null> {
    const at = { project: r.project, repo: r.repo };
    const { dataDir } = deps.review;
    try {
      // The server makes the PR from its own branch.
      if ((await headOf(r)) !== r.head) throw new Error("The branch on the server is at another commit.");
      const target = { row: { id: r.taskRepo }, ...at, base: to } as UpdateRepo;
      const onTo = await fetchBase(dataDir, t.id, target, await deps.review.taskRemote(r.project, r.repo));
      const cache = cachePath(longPath(dataDir), { ...at, id: t.id });
      const head = r.head as string;
      const has = await landedIn(dataDir, cache, baseCommitOf(db, t, r), head, onTo, startsOf(db, r.part, r.taskRepo));
      if (has === "no") return null;
      if (has === "undone") return { text: takenOutText(r.branch, to), pr: null, done: false };
      const text = emptyText(r.branch, to, nameOf(r), r.role === "main" ? wayOut(db, t, r) : "go on without it");
      return { text, pr: null, done: false, landed: { head, to, onto: onTo } };
    } catch (e) {
      log(`Task ${t.id}: cannot compare ${r.branch} of ${nameOf(r)} with ${to}: ${noUrl((e as Error).message)}`);
      return strict ? { text: uncomparedText(r.branch, to, nameOf(r)), pr: null, done: false } : null;
    }
  }

  // Why a create would open a second PR or an empty one. null: it would not, the row takes no create, or the app cannot tell. strict: the
  // last case gives a sentence.
  async function twinOf(db: Database, t: TaskRow, r: PrRow, strict = false): Promise<Twin | null> {
    if (!takesCreate(r)) return null;
    const empty = await emptyIn(db, t, r, r.baseBranch, strict);
    try {
      const provider = (await deps.settings.provider()) as ForgeProvider;
      // The last read before the create.
      return await twinIn(db, t, r, r.baseBranch, await provider.pullRequestsFrom(r.project, r.repo, r.branch), empty);
    } catch (e) {
      log(`Cannot read the PRs from ${r.branch} of ${nameOf(r)}: ${noUrl((e as Error).message)}`);
      return strict ? { text: unreadText(r.branch, nameOf(r)), pr: null, done: false } : null;
    }
  }

  // AC-PRG119: the newest PR into the target ended at the pushed commit, or it merged the commit that the branch has now. AC-PRG126: an open
  // PR of the branch goes into another target. null for an open PR into the target, because the callers link it. prs: the newest first. empty:
  // the result of emptyIn, for a branch without such a PR.
  async function twinIn(
    db: Database,
    t: TaskRow,
    r: PrRow,
    to: string,
    prs: readonly PullRequest[],
    empty: Twin | null,
  ): Promise<Twin | null> {
    const into = prs.filter((p) => p.targetBranch === to);
    if (into.some((p) => p.state === "OPEN")) return null;
    // A newer declined PR takes nothing back from the merge of the pushed commit.
    const last = into.find((p) => p.state === "MERGED" && p.sourceHead === r.pushed) ?? into[0];
    const merged = last?.state === "MERGED";
    if (last && (last.sourceHead === r.pushed || (merged && last.sourceHead === (await headOf(r)))))
      return { text: endedAtText(last, nameOf(r), wayOut(db, t, r)), pr: last, done: merged && last.sourceHead === r.pushed };
    const open = prs.find((p) => p.state === "OPEN");
    if (open) return { text: otherTargetText(open, to, nameOf(r)), pr: open, done: false };
    return empty;
  }

  const headOf = async (r: PrRow) =>
    (await remoteBranches(deps.review.dataDir, await deps.review.taskRemote(r.project, r.repo), r.branch)).get(r.branch);

  // spec.md AC-PRG68: why the PR grant does not create the PR of a row: its branch on the server is not at the pushed commit, or the app
  // cannot read it. null: it can, or the row takes no create.
  async function notAtPushed(db: Database, id: number, partId: number, taskRepo: number): Promise<string | null> {
    const { t, rows } = fresh(db, id, partId);
    const r = rows.find((x) => x.taskRepo === taskRepo) as PrRow;
    if (!takesCreate(r)) return null;
    try {
      const head = await headOf(r);
      if (head === r.head) return null;
      return head && !(await leaseOf(db, t, r, head)) ? theirsText(db, t, r) : notPushedText(r.branch, nameOf(r));
    } catch (e) {
      log(`Task ${id}: cannot read ${r.branch} of ${nameOf(r)}: ${noUrl((e as Error).message)}`);
      return unreadText(r.branch, nameOf(r));
    }
  }

  // AC-PRG199: why the PR grant opens no PR on the parts below: the PR of one of them is not open on the server. The stored state can be
  // older, and G15 reads only that one. A PR that the app knows as merged into the branch of another part stops nothing (merged-below.md
  // rule 3). null: each PR is open, or the part stands on the target.
  async function lowerEnded(db: Database, id: number, partId: number): Promise<string | null> {
    const t = taskRow(db, id) as TaskRow;
    const rows = db.query(Q.rows).all({ task: id }) as FullPart[];
    const names = partNames(t.key, rows);
    let on = rows.find((p) => p.id === partId);
    for (let n = 0; on && n < rows.length && on.base_branch !== t.target_branch; n++) {
      const { after_part, base_branch }: FullPart = on;
      const low: FullPart | undefined = rows.find((p) => p.id === after_part && p.branch === base_branch);
      if (low && low.remote_pr !== null) {
        const name = names.get(low.id)?.text ?? t.key;
        let state: string;
        try {
          const provider = (await deps.settings.provider()) as ForgeProvider;
          ({ state } = await provider.getPullRequest({ project: t.project, repo: t.repo, id: low.remote_pr }));
        } catch (e) {
          log(`Task ${id}: cannot read PR #${low.remote_pr}: ${noUrl((e as Error).message)}`);
          return `The app could not read the PR of ${name}, which this part builds on. Open the PR to go on.`;
        }
        if (state !== "OPEN" && !(state === "MERGED" && awayOf(db, low.id))) {
          void deps.syncNow(low.pr ?? undefined);
          return `The PR of ${name} is ${state.toLowerCase()} on Bitbucket now, and this part builds on it. Look at that part first, or open the PR.`;
        }
      }
      on = low;
    }
    return null;
  }

  async function runRows(
    db: Database,
    id: number,
    partId: number,
    want: number[],
    input: Map<number, { reviewers: string[] } & OwnText>,
    grant?: GrantedOpen,
  ) {
    const order = fresh(db, id, partId)
      .rows.filter((r) => want.includes(r.taskRepo))
      .map((r) => r.taskRepo);
    // The repair can commit in the main repository, whose merged PR takes no commit.
    if (fresh(db, id, partId).part.state !== "merged") await matchBase(db, id, partId);
    // A row with its PR cannot be in the list, but its new commits must not stop the push of its parent.
    const all = fresh(db, id, partId).rows;
    const listed = all.filter((r) => want.includes(r.taskRepo));
    const listOf = (parents: PrRow[]) => [
      ...want,
      ...childPushes(all, parents)
        .filter((r) => r.remotePr !== null)
        .map((r) => r.taskRepo),
    ];
    const also = grant ? undefined : mainPush(all, listed);
    // The PR of the library does not need the push of the main repository. "Push to <branch>" names the reason of a refusal.
    const main = also && !(await strayPointer(db, id, partId, [...listOf([...listed, also]), also.taskRepo])) ? also : undefined;
    const list = listOf(main ? [...listed, main] : listed);
    const stray = (await strayPointer(db, id, partId, list)) ?? (grant ? await offTarget(db, id, partId, list) : null);
    if (stray) return !grant || grant.holds() ? refuse(db, id, partId, stray.text, stray.row) : undefined;
    const { rows } = fresh(db, id, partId);
    // AC-PRG32: no push of a commit that the checks and the own review did not see. No await may come between here and the first push.
    if (grant && rows.some((r) => r.head !== grant.heads.get(r.taskRepo))) return refuse(db, id, partId, EOL_AFTER_CHECKS);
    if (grant && !grant.holds()) return;
    // AC-PRG36: no push and no create follows a Stop, and under the grant none sends another commit than the checked one.
    const stop = () => stopped(db, id) || !!grant?.stopped();
    const halted = () => stop() || (!!grant && fresh(db, id, partId).rows.some((r) => r.head !== grant.heads.get(r.taskRepo)));
    const failed = await pushRows(db, id, partId, list, stop, halted);
    // library-again.md section 4: after a refused library, nothing of the main repository goes out. Its PR can be merged on the server already.
    if (main && !failed && (await mainEnded(db, id, partId).catch(() => "unread")) === null)
      await pushRows(db, id, partId, [main.taskRepo], stop, halted);
    const provider = await deps.settings.provider().catch(() => null);
    const urls = new Map<number, string>();
    let opened = 0;
    // AC-PRG75: the open PRs of somebody else that the create found.
    const theirs = new Set<number>();
    for (const taskRepo of order) {
      const off = grant
        ? ((await notAtPushed(db, id, partId, taskRepo)) ??
          (await offTarget(db, id, partId, [taskRepo]))?.text ??
          (await lowerEnded(db, id, partId)))
        : null;
      // The last read before the create, because somebody can end the PR of the branch during the slower ones. No other await may come
      // between it and the create, so the check for a Stop comes after it.
      const cur = fresh(db, id, partId);
      const twin = off ? null : await twinOf(db, cur.t, cur.rows.find((x) => x.taskRepo === taskRepo) as PrRow, !!grant);
      const done = twin?.done ? twin.pr : null;
      const other = grant ? (off ?? (done ? null : (twin?.text ?? null))) : null;
      const { t, part, rows } = fresh(db, id, partId);
      const r = rows.find((x) => x.taskRepo === taskRepo) as PrRow;
      const why = halted() ? STOPPED_OPENING : other;
      if (why) {
        // The main PR of a click can be open or merged already.
        refuse(db, id, partId, why, why === other || !grant ? r : undefined, why === twin?.text ? twin.landed : undefined);
        if (opened) void deps.syncNow();
        return;
      }
      if (!takesCreate(r)) continue;
      if (twin && !done) {
        refuse(db, id, partId, twin.text, r, twin.landed);
        continue;
      }
      const step = insertStep(db, { task: id, part: partId, kind: "pr", item: nameOf(r) }, now());
      // Before the create, so an app end or a lost answer keeps it.
      if (grant && !done) patchStep(db, step, { byApp: true });
      changed(id);
      try {
        if (!provider) throw new Error("Configure the Bitbucket URL and token first.");
        const docs = docsOf(t) as NonNullable<ReturnType<typeof docsOf>>;
        const own = input.get(r.taskRepo);
        const text = textOf(db, t, part, docs, deps.settings.config()?.markAi ?? true, own ?? {}, r);
        const others = prsOf(rows).map((o) => ({ name: nameOf(o.row), id: o.id, url: o.now ? urls.get(o.row.taskRepo) : undefined }));
        const res: CreateResult = done
          ? { status: "exists", pr: done }
          : await provider.createPullRequest(r.project, r.repo, {
              title: text.title,
              description: withRelated(text.description, others),
              from: r.branch,
              to: r.baseBranch,
              reviewers: own?.reviewers ?? [],
            });
        if (res.pr.webUrl) urls.set(r.taskRepo, res.pr.webUrl);
        const created = createdOf(res, r.head as string, r);
        claim(db, r, step, res);
        if (grant && res.status === "exists") theirs.add(r.taskRepo);
        opened++;
        if (r.role === "main") linkMain(db, t, part, created, step);
        else linkSub(db, id, r, created, step);
        // The sync reads a PR that it knows as merged only when it gets the ID.
        if (done) void deps.syncNow(fresh(db, id, partId).rows.find((x) => x.taskRepo === taskRepo)?.pr as number);
      } catch (e) {
        log(`Task ${id}: the PR create of ${r.branch} in ${nameOf(r)} failed: ${noUrl((e as Error).message)}`);
        const error = provider ? await createFailed(db, t, e, r) : (e as Error).message;
        if (!(e instanceof ForgeError && unknownOutcome(e))) patchStep(db, step, { byApp: undefined });
        db.transaction(() => {
          endStep(db, step, "failed", { notes: [error] }, now());
          if (r.role !== "main") db.query(Q.subFailed).run({ part: partId, repo: r.taskRepo, error });
        })();
        changed(id);
      }
    }
    if (opened && provider) await linkRows(db, id, partId, provider, urls, theirs, stop);
    if (opened) void deps.syncNow();
  }

  // The PR of a submodule or an added repository (spec.md section 6.16.9, task_pr). no-main-pr.md rule 3: without a change in the main
  // repository, the part moves in the same transaction.
  function linkSub(db: Database, id: number, r: PrRow, created: Created, step: number) {
    const row = followKey(db, { project: r.project, repo: r.repo, pr_id: created.prId });
    db.transaction(() => {
      db.query(Q.subLinked).run({ part: r.part, repo: r.taskRepo, pr: row.id, remote: created.prId });
      if (created.head) recordDescriptionHead(db, row.id, created.head);
      endStep(db, step, "ok", openedDetail(created, `${r.baseBranch} of ${nameOf(r)}`), now());
      followOthers(db, id, r.part, now());
    })();
    deps.opened?.(db, id);
    deps.live.broadcast("changed", { prs: [row.id], tasks: [id] });
  }

  // One push of a row from the cache of its repository, with the lease of its last push. failed: the push itself failed, not a refusal.
  async function pushOne(
    db: Database,
    t: TaskRow,
    part: PartRow,
    r: PrRow,
    step: number,
    stop: () => boolean = () => stopped(db, t.id),
  ): Promise<{ error: string | null; failed: boolean; notes?: string[] }> {
    if (r.access !== "edit") return { error: `The token cannot push to ${nameOf(r)}.`, failed: false };
    if (!r.head) return { error: `${nameOf(r)} has no commit to push.`, failed: false };
    let remote: BranchRemote;
    try {
      remote = await deps.review.taskRemote(r.project, r.repo);
    } catch (e) {
      return { error: writeProblem(e, "create", { project: r.project, repo: r.repo }).sentence, failed: false };
    }
    // A list can have sent other repositories before.
    const stray = await strayPointer(db, t.id, part.id, [r.taskRepo]);
    if (stray) return { error: stray.text.replace(NOTHING, ""), failed: false };
    if (stop()) return { error: stoppedPush(nameOf(r)), failed: false };
    return send(db, t, part, r, step, remote, stop);
  }

  // The push itself. The step keeps the commit before git starts. AC-PRG118: when git fails, the server can have the commit all the same, so
  // the app reads the branch. At that commit, the push is done. Without a read, the step stays lost. Elsewhere, the push can still arrive
  // after the read, so the step keeps its commit (AC-PRG127).
  async function send(
    db: Database,
    t: TaskRow,
    part: PartRow,
    r: PrRow,
    step: number,
    remote: BranchRemote,
    stop: () => boolean = () => stopped(db, t.id),
  ): Promise<{ error: string | null; failed: boolean; notes?: string[] }> {
    const dataDir = longPath(deps.review.dataDir);
    patchStep(db, step, { sent: r.head as string, lost: true });
    const res = await pushTaskBranch({
      cache: cachePath(dataDir, { project: r.project, repo: r.repo, id: t.id }),
      emptyGlobal: gitSetup(dataDir).empty,
      url: remote.url,
      config: remote.config,
      commit: r.head as string,
      branch: r.branch,
      lease: r.pushed,
      task: pushTask(db, t, part, r),
      // Every push of the app comes through here, and the main PR can merge while the app prepares the push.
      halted: () => {
        if (stop()) return stoppedPush(nameOf(r));
        return r.role === "main" && db.query(Q.mainMerged).get({ part: part.id }) ? endedMain(r, "merged") : null;
      },
    });
    if (res.status === "failed") {
      const at = await remoteBranches(deps.review.dataDir, remote, r.branch).then(
        (h) => h.get(r.branch) ?? null,
        () => undefined,
      );
      if (at === r.head) log(`The push of ${r.branch} of ${nameOf(r)} failed, but the server has its commit.`);
      // At the lease, no earlier push without an answer arrived either.
      if (at === r.head || at === r.pushed) db.query(Q.answered).run(itemsOf(r));
      if (at === r.head) return { error: null, failed: false };
      if (at !== undefined) patchStep(db, step, { lost: undefined });
    } else patchStep(db, step, res.status === "pushed" ? { lost: undefined } : { sent: undefined, lost: undefined });
    // The branch on the server holds commits of the task that the head left: after a squash merge, and after a taken back change.
    // "Get their commits" gets no commits of the task.
    const left =
      res.status === "needs_force" && r.role !== "main" && (r.state === "merged" ? "merged" : r.same && r.remotePr !== null && "open");
    const error =
      res.status === "stale"
        ? await staleSentence(db, t, r, r.pushed, remote)
        : left === "merged"
          ? `The PR of ${nameOf(r)} merged, and ${r.branch} on the server does not take the new commits. ${backText(nameOf(r))}`
          : left
            ? `The PR of ${nameOf(r)} is open again, but this part took its change back. Decline that PR, then push again.`
            : pushSentence(res, r.branch);
    return { error, failed: res.status === "failed", ...(error && { notes: pushNotes(res, error) }) };
  }

  // spec.md section 6.16.8, Links: after the last create, each open PR of the part lists the other PRs. A fresh read gives the version
  // and the text of each PR; a PR that changed in between keeps its text, and the log says so. theirs: the rows whose PR keeps its text.
  async function linkRows(
    db: Database,
    id: number,
    partId: number,
    provider: ForgeProvider,
    urls: Map<number, string>,
    theirs: ReadonlySet<number>,
    stop: () => boolean,
  ) {
    const listed = prsOf(fresh(db, id, partId).rows);
    if (listed.length < 2) return;
    const read = new Map<(typeof listed)[number], PullRequest>();
    for (const x of listed)
      try {
        read.set(x, await provider.getPullRequest({ project: x.row.project, repo: x.row.repo, id: x.id }));
      } catch (e) {
        log(`Task ${id}: cannot read PR #${x.id} of ${nameOf(x.row)}: ${noUrl((e as Error).message)}`);
      }
    for (const x of listed) {
      const { row: r } = x;
      const pr = read.get(x);
      if (!x.now || r.state !== "pr_open" || pr?.state !== "OPEN" || theirs.has(r.taskRepo)) continue;
      const others = listed
        .filter((o) => o !== x)
        .map((o) => ({ name: nameOf(o.row), id: o.id, url: read.get(o)?.webUrl ?? (o.now ? urls.get(o.row.taskRepo) : undefined) }));
      const before = (pr.description ?? "").replaceAll("\r\n", "\n");
      const description = withRelated(before, others);
      if (description === before) continue;
      if (stop()) return;
      try {
        await provider.updatePullRequest(pr.ref, {
          version: pr.version,
          title: pr.title,
          description,
          reviewers: pr.reviewers.map((x) => x.login),
        });
      } catch (e) {
        log(`Task ${id}: the PR links of ${nameOf(r)} #${pr.ref.id} did not change: ${noUrl((e as Error).message)}`);
      }
    }
  }

  // Why the branch of the main PR takes no pointer commit: its PR ended, in the row or on the server. A failed read throws.
  async function mainEnded(db: Database, id: number, partId: number): Promise<string | null> {
    const t = taskRow(db, id) as TaskRow;
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow;
    const row = part.state === "merged" || part.state === "declined" || part.state === "abandoned" ? part.state : null;
    if (part.remote_pr === null && !row) return null;
    const provider = row ? null : await deps.settings.provider();
    if (!row && !provider) throw new Error("Configure the Bitbucket URL and token first.");
    const ref = { project: t.project, repo: t.repo, id: part.remote_pr as number };
    const state = row ?? (await provider?.getPullRequest(ref))?.state.toLowerCase();
    return state === "open" ? null : endedMain(t, String(state));
  }

  // POST /api/tasks/:id/prs/:taskPr/pointer (spec.md section 6.16.8, Pointer after a submodule merge). The merge commit comes from the
  // MERGED activity, else from properties.mergeCommit (Gate G17). Without one, 409 asks for the newest base commit (newest). Commits of the
  // submodule branch that are in no merged PR give 409 with their list. leave: the head of that list, which the user confirmed.
  async function pointer(
    db: Database,
    id: number,
    taskPr: number,
    input: { version: number; newest?: true | undefined; leave?: string | undefined },
  ): Promise<TaskResult> {
    const t = ready(db, id, input.version);
    if ("status" in t) return t;
    // The checks below wait for the forge and for git, so the lock starts here.
    opening.add(id);
    let r: TaskResult | (() => Promise<void>);
    try {
      r = await pointerChecks(db, id, t, taskPr, input);
    } finally {
      opening.delete(id);
    }
    if (typeof r !== "function") return r;
    // Claude or a Stop can start during the checks. No await comes between this and start().
    const again = ready(db, id, (taskRow(db, id) as TaskRow).version);
    if ("status" in again) return again;
    // library-again.md section 4: the sync can start the next round of the repository during the checks.
    if ((db.query(Q.pointerRow).get({ id: taskPr, task: id }) as { state: string }).state !== "merged")
      return conflict(db, id, "This repository has new commits for another PR. The pointer moves after that PR merged.");
    start(id, r);
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // The checks of the click. Returns the answer of a refusal, else the work of the move.
  async function pointerChecks(
    db: Database,
    id: number,
    t: TaskRow,
    taskPr: number,
    input: { newest?: true | undefined; leave?: string | undefined },
  ): Promise<TaskResult | (() => Promise<void>)> {
    const row = db.query(Q.pointerRow).get({ id: taskPr, task: id }) as {
      id: number;
      part: number;
      task_repo: number;
      base_branch: string;
      remote_pr: number | null;
      state: string;
      pointer_state: string | null;
    } | null;
    if (!row) return { status: 404, error: "PR not found." };
    const sub = db.query(Q.repoRow).get({ id: row.task_repo }) as TaskRepoRow | null;
    const part = db.query(Q.part).get({ part: row.part, task: id }) as PartRow | null;
    if (!sub?.project || !sub.repo || sub.role !== "submodule" || !part?.head || row.remote_pr === null)
      return conflict(db, id, "This PR moves no pointer.");
    const sname = `${sub.project}/${sub.repo}`;
    if (row.pointer_state === "merged_commit") return { status: 200, task: taskDto(db, t) };
    if (row.state !== "merged") return conflict(db, id, `The ${sname} PR is not merged yet.`);
    try {
      const ended = await mainEnded(db, id, part.id);
      if (ended) return conflict(db, id, ended);
    } catch (e) {
      return { status: 502, error: `Cannot read the PR of ${t.project}/${t.repo}. ${noUrl((e as Error).message)}` };
    }
    // The push of the parent would point at commits of a declined PR that nobody can fetch.
    const rows = prRows(db, t, part);
    const main = rows.find((r) => r.role === "main") as PrRow;
    if (rows.some((r) => nameOf(r) === main.waits && r.state === "declined")) return conflict(db, id, waitsText(main, rows));
    const provider = await deps.settings.provider().catch(() => null);
    if (!provider) return conflict(db, id, "Configure the Bitbucket URL and token first.");
    let merge: string | null = null;
    let source: string;
    try {
      const ref = { project: sub.project, repo: sub.repo, id: row.remote_pr };
      source = (await provider.getPullRequest(ref)).sourceHead;
      if (!input.newest) merge = await provider.mergeCommit(ref);
    } catch (e) {
      return { status: 502, error: `Cannot read the merge of ${sname} #${row.remote_pr}. ${noUrl((e as Error).message)}` };
    }
    if (!input.newest && !merge) return conflict(db, id, noMergeText(`${t.project}/${t.repo}`, row.base_branch, sname));
    let pf: Awaited<ReturnType<typeof preflight>>;
    let to: PointerMove | { error: string } = { error: "" };
    try {
      // The click does not push the branch of a merged submodule, so its state on the server does not matter.
      pf = await beforePush(
        db,
        t,
        part,
        rows.filter((r) => r.role === "main" || r.state !== "merged"),
      );
      if (!pf) to = await pointerMove(db, t, row.base_branch, sub, part, merge, source);
    } catch (e) {
      pf = { kind: "preflight", step: null, text: `Needs you: the pre-flight failed. ${noUrl((e as Error).message)}` };
    }
    if (pf) return conflict(db, id, pf.text);
    if ("leave" in to && to.leave.count && input.leave !== to.leave.head) {
      const n = to.leave.count;
      const r = conflict(db, id, `${sname} has ${n === 1 ? "1 commit that is" : `${n} commits that are`} not in its merged PR.`);
      const { merges: _, ...leave } = to.leave;
      return r.status === 409 ? { ...r, leave } : r;
    }
    return () => movePointer(db, id, row.id, sub, part.id, to);
  }

  // The commit that the pointer moves to, and the commits of the submodule branch that the move leaves out.
  async function pointerMove(
    db: Database,
    t: TaskRow,
    base: string,
    row: TaskRepoRow,
    { id: part, branch }: Pick<PartRow, "id" | "branch">,
    merge: string | null,
    source: string,
  ): Promise<PointerMove | { error: string }> {
    const { dataDir } = deps.review;
    const sub = { id: row.id, project: row.project as string, repo: row.repo as string };
    try {
      const remote = await deps.review.taskRemote(sub.project, sub.repo);
      const settled = db.query(Q.settled).get({ part, repo: row.id }) as { head: string } | null;
      let target = await pointerTarget(dataDir, t.id, { ...sub, base }, remote, merge);
      if ("error" in target) {
        // library-again.md section 4: the user picked another base branch, and it got the whole change without the merge commit of the PR.
        const tip = settled ? await pointerTarget(dataDir, t.id, { ...sub, base }, remote, null) : target;
        if (!settled || "error" in tip) return target;
        const cache = cachePath(longPath(dataDir), { ...sub, id: t.id });
        if ((await landedIn(dataDir, cache, merge, settled.head, tip.commit, startsOf(db, part, row.id), true).catch(() => "no")) !== "yes")
          return target;
        target = tip;
      }
      const to = await notBehind(
        dataDir,
        t.id,
        t,
        fullPath(taskRepos(db, t), row),
        branch,
        sub,
        remote,
        target.commit,
        settled && { ...settled, starts: startsOf(db, part, row.id) },
      );
      if ("error" in to) return to;
      return { commit: to.commit, leave: await leaveOf(dataDir, t.id, sub, branch, source, to.commit), kept: to.kept === true };
    } catch (e) {
      return { error: `The app could not move the pointer of ${sub.project}/${sub.repo}: ${noUrl((e as Error).message)}` };
    }
  }

  // to: from the checks of the click. An error of them is the result of the step, so the row shows it.
  async function movePointer(
    db: Database,
    id: number,
    taskPr: number,
    sub: TaskRepoRow,
    partId: number,
    to: PointerMove | { error: string },
  ) {
    const project = sub.project as string;
    const repo = sub.repo as string;
    const t = taskRow(db, id) as TaskRow;
    const part = db.query(Q.part).get({ part: partId, task: id }) as PartRow;
    const path = fullPath(taskRepos(db, t), sub);
    const step = insertStep(db, { task: id, part: partId, kind: "commit", item: "pointer" }, now());
    changed(id);
    const fail = (at: number, error: string, notes = [error]) =>
      db.transaction(() => {
        endStep(db, at, "failed", { notes }, now());
        db.query(Q.pointerError).run({ id: taskPr, error });
      })();
    if ("error" in to) return fail(step, to.error);
    const kept: string[] = [];
    const saved: string[] = [];
    try {
      const ended = await mainEnded(db, id, partId);
      if (ended) return fail(step, ended);
      const clone = db.query(Q.clone).get({ project: t.project, repo: t.repo }) as { path: string } | null;
      const who = await identity(clone?.path ?? null);
      if (!who) return fail(step, "Set user.name and user.email in your git config.");
      const { head } = to.leave;
      const count = to.leave.count + to.leave.merges;
      if (count) {
        const ref = await keepLeft(deps.review.dataDir, id, { project, repo }, head);
        const n = count === 1 ? "1 commit" : `${count} commits`;
        kept.push(`The task left out ${n} of ${path}. The old head ${head} is at ${ref} in the app copy of ${project}/${repo}.`);
      }
      const remote = (p: string, r: string) => deps.review.taskRemote(p, r);
      const { dataDir } = deps.review;
      const c = await commitGitlink({ dataDir, db, t, part, sub, from: head, commit: to.commit, who, step, notes: saved, remote });
      if ("error" in c) return fail(step, c.error, [c.error, ...saved]);
      db.transaction(() => {
        db.query(Q.partHead).run({ id: partId, head: c.head, now: now() });
        db.query(Q.moved).run({ id: sub.id, commit: to.commit });
        db.query(Q.subHead).run({ id: taskPr, commit: to.commit });
        for (const f of c.followed) db.query(Q.moved).run(f);
        const said = to.kept
          ? `The app kept the pointer of ${path} at ${to.commit}, because it already holds the merged commit.`
          : `Pointed ${path} at ${to.commit}.`;
        endStep(db, step, "ok", { notes: [said, ...kept, ...saved] }, now());
      })();
    } catch (e) {
      const error = `The app could not move the pointer of ${path}: ${noUrl(moveText(e, `${t.project}/${t.repo}`))}`;
      return fail(step, error, [error, ...kept, ...saved]);
    }
    changed(id);
    // The push of the parent with its lease. Its commit can also move the pin of another submodule, which goes first.
    const f = fresh(db, id, partId);
    const main = f.rows.find((r) => r.role === "main") as PrRow;
    const kids = childPushes(f.rows, [main]).map((r) => r.taskRepo);
    const stray = await strayPointer(db, id, partId, [...kids, main.taskRepo]);
    // The main PR can end while the app commits or pushes.
    const ended = () =>
      mainEnded(db, id, partId).catch((e) => `The app could not read the PR of ${nameOf(main)}: ${noUrl((e as Error).message)}`);
    const stop = stray?.text ?? (await ended());
    const kidFailed = stop ? { error: stop } : await pushRows(db, id, partId, kids);
    if (kidFailed) {
      db.query(Q.pointerError).run({ id: taskPr, error: kidFailed.error });
      return;
    }
    const push = insertStep(db, { task: id, part: partId, kind: "push", item: nameOf(main) }, now());
    changed(id);
    let error: string | null;
    let notes: string[] | undefined;
    try {
      const late = await ended();
      const out = late || main.pushed === main.head ? null : await pushOne(db, f.t, f.part, main, push);
      error = late ?? out?.error ?? null;
      notes = out?.notes;
    } catch (e) {
      ({ error, notes } = thrown(main.branch, e));
    }
    if (error) return fail(push, error, notes);
    db.transaction(() => {
      db.query(Q.pushed).run({ id: partId, commit: main.head, now: now() });
      db.query(Q.pointed).run({ id: taskPr });
      endStep(db, push, "ok", { notes: [`Pushed ${main.head} to ${main.branch} of ${nameOf(main)}.`] }, now());
    })();
    void deps.syncNow();
  }

  // The checks of the push and the move: the part, not a tracked PR, with a built head.
  function partOf(db: Database, t: TaskRow, partId: number, states: ReadonlySet<string>): PartRow | TaskResult {
    const part = db.query(Q.part).get({ part: partId, task: t.id }) as PartRow | null;
    if (!part) return { status: 404, error: "Part not found." };
    if (part.adopted === 1) return conflict(db, t.id, ADOPTED);
    if (!states.has(part.state) || !part.head) return conflict(db, t.id, "This part has no built commit.");
    return part;
  }

  // After the pointer move, the head of a merged submodule is the merge commit, which is on the server already.
  const unsent = (r: PrRow) => !!r.head && r.pushed !== r.head && !noChange(r) && !(r.state === "merged" && r.same);
  // A declined PR takes no push. Only the main row can be declined here: "Push and move" opens its PR again after the push. A merged part
  // sends only new commits of the open PRs of its other repositories.
  const goes = (part: PartRow) => (r: PrRow) =>
    part.state === "merged" ? r.role !== "main" && otherState(r) === "ahead" : unsent(r) && (r.role === "main" || r.state !== "declined");

  // AC-WAR49: the rows of a push that send nothing. Their PR is there, so they need no base branch.
  const stays = (rows: PrRow[]) =>
    new Set(rows.filter((r) => r.remotePr !== null && r.pushed === r.head && r.state !== "declined").map((r) => r.taskRepo));

  // The pushes of every row of the part with commits that are not on the server, after the pre-flight.
  async function pushChanged(db: Database, t: TaskRow, before: PartRow): Promise<TaskResult | null> {
    // The repair can commit in the main repository, whose merged PR takes no commit.
    if (before.state !== "merged") await matchBase(db, t.id, before.id);
    const part = db.query(Q.part).get({ part: before.id, task: t.id }) as PartRow;
    const rows = prRows(db, t, part);
    const out = goes(part);
    if (!rows.some(out)) return null;
    // AC-PRG120: the branch of an ended submodule PR takes no push, so its state on the server does not matter.
    const open = (r: PrRow) => part.state !== "merged" && (r.role === "main" || (r.state !== "merged" && r.state !== "declined"));
    const pf = await beforePush(
      db,
      t,
      part,
      rows.filter((r) => !noChange(r) && (open(r) || out(r))),
      true,
      false,
      stays(rows),
    );
    if (pf) return conflict(db, t.id, pf.text);
    // AC-PRG85: the pre-flight can find that a row has to go out again.
    const want = prRows(db, t, fresh(db, t.id, part.id).part)
      .filter(out)
      .map((r) => r.taskRepo);
    const stray = await strayPointer(db, t.id, part.id, want);
    if (stray) return conflict(db, t.id, stray.text);
    const failed = await pushRows(db, t.id, part.id, want);
    return failed ? (failed.git ? { status: 502, error: failed.error } : conflict(db, t.id, failed.error)) : null;
  }

  // The version moves, so a second tab gets 409.
  const bump = (db: Database, id: number) =>
    db.transaction(() => {
      const t = taskRow(db, id) as TaskRow;
      setBlocked(db, { task: id, version: t.version }, blockedOf(t), now());
    })();

  async function syncWait() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((done) => {
      timer = setTimeout(done, deps.syncWaitMs ?? SYNC_WAIT_MS);
    });
    try {
      await Promise.race([Promise.resolve(deps.syncNow()), cap]);
    } finally {
      clearTimeout(timer);
    }
  }

  // POST /api/tasks/:id/parts/:part/push (spec.md section 6.20.10): "Push to <branch>" of the commits that are not on the server yet, as a
  // fast-forward with the lease of the last push. 409 for a tracked PR, a push that needs force, or a lease failure. After the main PR
  // merged, only the commits of the other open PRs go out (add-repo.md section 12.4).
  async function pushNow(db: Database, id: number, partId: number, input: { version: number }): Promise<TaskResult> {
    const t = ready(db, id, input.version);
    if ("status" in t) return t;
    const part = partOf(db, t, partId, PUSHABLE);
    if ("status" in part) return part;
    const merged = part.state === "merged";
    const moved = merged ? null : movedFirst(db, t, part);
    if (moved) return conflict(db, id, moved);
    if (merged && !prRows(db, t, part).some(goes(part))) return conflict(db, id, `${part.branch} has no new commits.`);
    opening.add(id);
    try {
      // AC-PRG84: without a new commit, the server can still be behind the last push.
      if (!merged && !prRows(db, t, part).some(unsent)) {
        const sent = prRows(db, t, part).filter((r) => !noChange(r));
        const pf = await beforePush(db, t, part, sent, false, false, stays(sent));
        if (pf) return conflict(db, id, pf.text);
        if (!fresh(db, id, partId).rows.some(unsent)) return conflict(db, id, `${part.branch} has no new commits.`);
      }
      const failed = await pushChanged(db, t, part);
      if (failed) return failed;
      // ps6-ps7-plan.md section 1 item 7: "Push and post" confirms its replies after this answer, so the PR commits of the push must be
      // stored first. A slow forge ends the wait, and the replies then wait as unpushed.
      await syncWait();
      bump(db, id);
      return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
    } finally {
      opening.delete(id);
      changed(id);
    }
  }

  // true: branch is the branch of a part of the task.
  const inStack = (db: Database, id: number, branch: string) =>
    (db.query(Q.list).all({ task: id }) as ListRow[]).some((p) => p.branch === branch);

  // merged-below.md rule 5: whether the target head to has the change of a part, for example after a merge of the lower branch by hand.
  // AC-PRG196: a revert leaves the commits in the history of the target, so its files count too. "no" when git cannot compare.
  async function arrived(db: Database, id: number, part: PartRow, cache: string, to: string): Promise<"yes" | "no" | "undone"> {
    const { dataDir } = deps.review;
    const head = part.head as string;
    const main = taskRepos(db, taskRow(db, id) as TaskRow).find((r) => r.role === "main") as TaskRepoRow;
    try {
      return await landedIn(dataDir, cache, part.base_commit, head, to, startsOf(db, part.id, main.id));
    } catch (e) {
      log(`Task ${id}: cannot compare ${part.branch} with its target: ${noUrl((e as Error).message)}`);
      return "no";
    }
  }

  // POST /api/tasks/:id/parts/:part/move (spec.md section 6.20.10): the part whose lower part merged points at the task base. push: the
  // pushes first. A PR gets one PUT of the new target. A part without a PR moves in the app only. The base commit becomes the merge base of
  // the part and the newest task base. 409 when the lower part did not merge, or when the PR would show commits of the lower part. A part
  // whose change the target has already ends as merged (arrived). A part whose base is the target already, and parts whose PRs merged into
  // each other, take only that check (AC-PRG197, AC-PRG198).
  async function move(db: Database, id: number, partId: number, input: { version: number; push?: true | undefined }): Promise<TaskResult> {
    const t = ready(db, id, input.version);
    if ("status" in t) return t;
    const part = partOf(db, t, partId, MOVABLE);
    if ("status" in part) return part;
    const lower = lowerOf(db, t, part);
    const loop = awayLoop(db, part.id);
    if (!part.base_commit || (!lower && !loop && !canSettle(t, part as FullPart)))
      return conflict(db, id, "The part below this one did not merge.");
    const name = partNames(t.key, db.query(Q.list).all({ task: id }) as ListRow[]).get(part.id)?.text ?? t.key;
    const dataDir = deps.review.dataDir;
    const cache = cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id });
    const holds = async (a: string, b: string) => (await mergeBase(dataDir, cache, a, b)) === a;
    opening.add(id);
    try {
      let head: string;
      try {
        const main = taskRepos(db, t).find((r) => r.role === "main") as TaskRepoRow;
        const at = { row: main, project: t.project, repo: t.repo, base: t.target_branch } as UpdateRepo;
        head = await fetchBase(dataDir, id, at, await deps.review.taskRemote(t.project, t.repo));
      } catch (e) {
        if (e instanceof BranchGone) return conflict(db, id, e.message);
        return { status: 502, error: `Cannot read ${t.target_branch}. ${noUrl((e as Error).message)}` };
      }
      const settle = (cur: PartRow, base: string) => {
        db.query(Q.retargeted).run({ id: partId, branch: t.target_branch, base, now: now() });
        db.query(Q.unlink).run({ id: partId });
        const step = insertStep(db, { task: id, part: partId, kind: "retarget", item: cur.branch }, now());
        endStep(db, step, "ok", { notes: [`${t.target_branch} already has ${name}. The app marked it as merged.`] }, now());
        const { version } = taskRow(db, id) as TaskRow;
        const p = advancePart(db, { task: id, version, part: partId }, { type: "MERGED" }, {}, now());
        if (p.status !== 200) throw new Error(p.error);
        // The next sync cycle sends ALL_MERGED.
        if (!db.query(Q.unopened).get({ task: id, part: partId }))
          advance(db, { task: id, version: p.version }, { type: "LAST_PR_OPEN" }, {}, now());
      };
      if (!lower) {
        const has = await arrived(db, id, part, cache, head);
        if (stopped(db, id)) return conflict(db, id, `You stopped the task. The app did not move ${name}.`);
        if (has === "undone") return conflict(db, id, takenOutText(name, t.target_branch));
        if (has === "no")
          return conflict(
            db,
            id,
            loop
              ? `${t.target_branch} does not have ${name} yet. Its PR and the PR of another part merged into each other. Merge ${part.branch} into ${t.target_branch} on Bitbucket, then click again.`
              : `${t.target_branch} does not have ${name} yet. Open its PR.`,
          );
        db.transaction(() => settle(part, part.base_commit as string))();
        log(`Task ${id}: ${t.target_branch} has ${name} already.`);
        return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
      }
      // The PR diff shows only the commits of the part when the task base holds its base commit (spec.md section 6.20.10).
      if (!(await holds(part.base_commit, head))) return conflict(db, id, `Update ${name} from ${t.target_branch} first.`);
      if (input.push && part.remote_pr !== null) {
        // A PR that merged takes no push. The app can still show it as declined or open. Without a read, retarget looks again.
        const provider = await deps.settings.provider().catch(() => null);
        const pr = await provider?.getPullRequest({ project: t.project, repo: t.repo, id: part.remote_pr }).catch(() => null);
        if (pr?.state === "MERGED") {
          void deps.syncNow(part.pr as number);
          return conflict(db, id, mergedText(pr, t.target_branch, inStack(db, id, pr.targetBranch)));
        }
        const failed = await pushChanged(db, t, part);
        if (failed) return failed;
      }
      const cur = fresh(db, id, partId).part;
      const served = cur.remote_pr === null ? cur.head : cur.pushed;
      if (!served || !(await holds(part.base_commit, served)))
        return conflict(db, id, `The update of ${name} is not on the server yet. Push it and move it in one step.`);
      const base = await mergeBase(dataDir, cache, cur.head as string, head);
      if (!base) return conflict(db, id, `${name} shares no commit with ${t.target_branch}.`);
      const missed = cur.remote_pr === null && awayOf(db, partId)?.state === "gone";
      const has = missed ? await arrived(db, id, cur, cache, head) : "no";
      if (stopped(db, id)) return conflict(db, id, `You stopped the task. The app did not move ${name}.`);
      if (has === "undone") return conflict(db, id, takenOutText(name, t.target_branch));
      if (cur.remote_pr !== null) {
        const failed = await retarget(db, t, cur, lower.branch, t.target_branch);
        if (failed) return failed.status === 409 ? conflict(db, id, failed.error) : failed;
      }
      db.transaction(() => {
        if (has === "yes") return settle(cur, base);
        db.query(Q.retargeted).run({ id: partId, branch: t.target_branch, base, now: now() });
        // AC-PRG261: retarget wrote the step of a part with a PR.
        if (cur.remote_pr === null)
          endStep(
            db,
            insertStep(db, { task: id, part: partId, kind: "retarget", item: cur.branch }, now()),
            "ok",
            { notes: [`Moved ${name} from ${lower.branch} to ${t.target_branch}.`] },
            now(),
          );
        bump(db, id);
      })();
      log(`Task ${id}: ${name} moved from ${lower.branch} to ${t.target_branch}.`);
      if (cur.remote_pr !== null) void deps.syncNow();
      return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
    } finally {
      opening.delete(id);
      changed(id);
    }
  }

  // The new target of the PR of a part, from a fresh read of the PR. A declined PR opens again first, or a new PR opens when Bitbucket
  // refuses the reopen (spec.md section 6.8). The state on the server counts, not the one that the app shows (AC-PRG115). One retarget step
  // records it. Returns the failure, or null.
  async function retarget(
    db: Database,
    t: TaskRow,
    part: PartRow,
    from: string,
    to: string,
  ): Promise<{ status: 409 | 502; error: string } | null> {
    const step = insertStep(db, { task: t.id, part: part.id, kind: "retarget", item: part.branch }, now());
    changed(t.id);
    const fail = (status: 409 | 502, error: string) => {
      endStep(db, step, "failed", { notes: [error] }, now());
      return { status, error };
    };
    const provider = await deps.settings.provider().catch(() => null);
    if (!provider) return fail(502, "Configure the Bitbucket URL and token first.");
    const ref = { project: t.project, repo: t.repo, id: part.remote_pr as number };
    const reopened = (pr: number, remote: number) =>
      db.transaction(() => {
        db.query(Q.linked).run({ id: part.id, pr, remote, now: now() });
        const cur = taskRow(db, t.id) as TaskRow;
        advancePart(db, { task: t.id, version: cur.version, part: part.id }, { type: "REOPENED" }, {}, now());
      })();
    // No await may come between this check and a write.
    const halted = (done = "") =>
      stopped(db, t.id) ? fail(409, `You stopped the task. ${done}The app did not move PR #${ref.id}.`) : null;
    // Another PR takes the place of the declined one.
    const link = (res: CreateResult) => {
      const row = followKey(db, { project: t.project, repo: t.repo, pr_id: res.pr.ref.id });
      reopened(row.id, res.pr.ref.id);
      if (res.status === "created") recordDescriptionHead(db, row.id, part.pushed);
      endStep(db, step, "ok", openedDetail(createdOf(res, part.pushed as string, t), to), now());
      return null;
    };
    try {
      let pr = await provider.getPullRequest(ref);
      if (pr.state === "DECLINED" && part.state !== "declined") {
        void deps.syncNow();
        return fail(409, `PR #${ref.id} is declined on Bitbucket now. Click again to open it again and move it.`);
      }
      const row = fresh(db, t.id, part.id).rows.find((x) => x.role === "main") as PrRow;
      const empty = pr.state === "DECLINED" ? await emptyIn(db, t, row, to) : null;
      const prs = (await provider.pullRequestsFrom(t.project, t.repo, part.branch)).filter((p) => p.ref.id !== ref.id);
      // AC-PRG130: the rules of a create also hold here.
      const twin = pr.state === "MERGED" ? null : await twinIn(db, t, row, to, prs, empty);
      if (twin?.pr?.state === "MERGED") return fail(409, twin.text);
      if (pr.state === "DECLINED") {
        // AC-PRG128: an earlier click can have opened a PR and lost the answer.
        const open = prs.find((p) => p.state === "OPEN" && p.targetBranch === to);
        const stop = halted();
        if (stop) return stop;
        if (open) return link({ status: "exists", pr: open });
        try {
          pr = await provider.reopenPullRequest(ref, pr.version);
        } catch (e) {
          log(`Task ${t.id}: Bitbucket did not open PR #${ref.id} again: ${noUrl((e as Error).message)}`);
          // Bitbucket can take the reopen and lose its answer.
          pr = await provider.getPullRequest(ref);
        }
      }
      if (pr.state === "MERGED") {
        void deps.syncNow(part.pr as number);
        return fail(409, mergedText(pr, to, inStack(db, t.id, pr.targetBranch)));
      }
      if (pr.state === "DECLINED") {
        if (twin) return fail(409, twin.text);
        const head = await headOf(row);
        if (head && head !== row.head && !(await leaseOf(db, t, row, head))) return fail(409, theirsDeclinedText(row.branch, to));
        const docs = docsOf(t) as NonNullable<ReturnType<typeof docsOf>>;
        const text = textOf(db, t, part, docs, deps.settings.config()?.markAi ?? true);
        const reviewers = pr.reviewers.map((r) => r.login);
        const stop = halted();
        if (stop) return stop;
        return link(await provider.createPullRequest(t.project, t.repo, { ...text, from: part.branch, to, reviewers }));
      }
      if (part.state === "declined") reopened(part.pr as number, ref.id);
      const stop = halted(part.state === "declined" ? `PR #${ref.id} is open again. ` : "");
      if (stop) return stop;
      if (pr.targetBranch !== to)
        await provider.updatePullRequest(ref, {
          version: pr.version,
          title: pr.title,
          description: pr.description ?? "",
          reviewers: pr.reviewers.map((r) => r.login),
          toBranch: to,
        });
      endStep(db, step, "ok", { notes: [`Moved PR #${ref.id} from ${from} to ${to}.`] }, now());
      return null;
    } catch (e) {
      log(`Task ${t.id}: the move of PR #${ref.id} failed: ${noUrl((e as Error).message)}`);
      return fail(502, `The PR still points at ${from}.`);
    }
  }

  return {
    open,
    openRows,
    pointer,
    pushNow,
    move,
    // true while the pre-flight, a push, or a create of the task runs.
    opening: (id: number) => opening.has(id),
    // The same for the clicks of the user in the loop.
    locks: (id: number) => opening.has(id) && !yields.has(id),
    // Resolves when the PR work of the task ends.
    idle: (id: number): Promise<void> => running.get(id) ?? Promise.resolve(),
    // At app stop: the PR work ends first.
    async shutdown() {
      await Promise.all(running.values());
    },
  };
}
export type PrOpener = ReturnType<typeof createPrOpener>;

// spec-pr-path.md SP-6: "Build without a spec PR" moves the PR of code part 1 from the spec branch to the target, after the confirm. One
// fresh read, then one PUT with its version (Gates G4 and G19). A 409 reads the PR once more. No PUT repeats. null: the PR targets `to`
// now, also when it did before the click. name: "PR #12 of ABC-10".
export async function moveSpecPr(
  provider: ForgeProvider | null,
  ref: PrRef,
  name: string,
  from: string,
  to: string,
): Promise<{ status: 409 | 502; error: string } | null> {
  if (!provider) return { status: 409, error: "Configure the Bitbucket URL and token first." };
  const fault = (e: unknown) => ({ status: 502 as const, error: `The app could not move ${name}: ${noUrl((e as Error).message)}` });
  let pr: PullRequest;
  try {
    pr = await provider.getPullRequest(ref);
  } catch (e) {
    return fault(e);
  }
  if (pr.state !== "OPEN") return { status: 409, error: `${name} is not open on Bitbucket. The app moved nothing.` };
  if (pr.targetBranch === to) return null;
  if (pr.targetBranch !== from) return { status: 409, error: `${name} targets ${pr.targetBranch} now. The app moved nothing.` };
  try {
    await provider.updatePullRequest(ref, {
      version: pr.version,
      title: pr.title,
      description: pr.description ?? "",
      reviewers: pr.reviewers.map((r) => r.login),
      toBranch: to,
    });
    return null;
  } catch (e) {
    if (!(e instanceof ForgeError) || e.status !== 409) return fault(e);
    // Each change of the PR raises its version. Without a higher version, the 409 has another cause, and the error of the server shows.
    const now = await provider.getPullRequest(ref).catch(() => null);
    if (!now || now.version === pr.version) return { ...fault(e), status: 409 };
    return {
      status: 409,
      error: `${name} changed on Bitbucket while the app moved it. It targets ${now.targetBranch}. Check the PR, then try again.`,
    };
  }
}

// GET /api/tasks/:id/parts/:part/diff: the diff of the part head against the base commit of the part, from the cache of the task. A part
// of a task with sub-tasks has its own base commit (spec.md section 6.20.6); else the task base commit.
// rows: the repositories of the task (taskRepos). Each gitlink change to an Edit submodule adds the diff of that submodule from its
// own cache. The answer reads the local caches only.
export async function partDiff(
  dataDir: string,
  t: TaskRow,
  partHead: string | null,
  base = t.base_commit,
  rows: readonly TaskRepoRow[] = [],
): Promise<TaskDiffDto | null> {
  if (!base || !partHead) return null;
  const dir = longPath(dataDir);
  const { env } = gitSetup(dir);
  const cache = cachePath(dir, { project: t.project, repo: t.repo, id: t.id });
  const files = await diffFiles(cache, env, base, partHead);
  const subs: NonNullable<TaskDiffDto["subs"]> = [];
  for (const s of await movedSubs(dir, env, t.id, rows, cache, base, partHead)) {
    const sub = { path: s.full, project: s.project, repo: s.repo, base: s.base, head: s.head, parent: s.row.parent };
    try {
      subs.push({ ...sub, files: await diffFiles(s.cache, env, s.base, s.head) });
    } catch (e) {
      subs.push({ ...sub, files: [], error: noUrl((e as Error).message) });
    }
  }
  return subs.length ? { base, head: partHead, files, subs } : { base, head: partHead, files };
}

type SubChange = { row: TaskRepoRow; full: string; project: string; repo: string; cache: string; base: string; head: string };

// The gitlinks at head that base..head moves or adds in cache. git-diff(1) --raw: mode 160000 is a gitlink. base null: no gitlink before.
async function gitlinksOf(cache: string, env: Record<string, string>, base: string, head: string) {
  const out = await git([`--git-dir=${cache}`, "diff", "--raw", "--no-abbrev", "--no-renames", "-z", base, head], {
    env,
    timeoutMs: DIFF_MS,
  });
  const f = out.split("\0");
  const moves: { path: string; base: string | null; head: string }[] = [];
  for (let i = 0; i + 1 < f.length; i += 2) {
    const m = /^:(\d{6}) 160000 ([0-9a-f]+) ([0-9a-f]+) [AMT]$/.exec(f[i] as string);
    if (m) moves.push({ path: f[i + 1] as string, base: m[1] === "160000" ? (m[2] as string) : null, head: m[3] as string });
  }
  return moves;
}

// The Edit submodules that base..head of the main cache moves, each parent before its nested submodules.
export async function movedSubs(
  dir: string,
  env: Record<string, string>,
  task: number,
  rows: readonly TaskRepoRow[],
  cache: string,
  base: string,
  head: string,
): Promise<SubChange[]> {
  const main = rows.find((r) => r.role === "main");
  const out: SubChange[] = [];
  const walk = async (parent: TaskRepoRow, at: string, from: string, to: string) => {
    for (const l of await gitlinksOf(at, env, from, to)) {
      const row = rows.find((r) => r.role === "submodule" && r.parent === parent.id && r.path === l.path && r.access === "edit");
      const src = row && sourceOf(rows, row);
      // A new submodule has no old commit to compare with.
      if (!row || !l.base || !src?.project || !src.repo) continue;
      const c = cachePath(dir, { project: src.project, repo: src.repo, id: task });
      out.push({ row, full: fullPath(rows, row), project: src.project, repo: src.repo, cache: c, base: l.base, head: l.head });
      await walk(row, c, l.base, l.head).catch(() => undefined);
    }
  };
  if (main) await walk(main, cache, base, head);
  return out;
}

async function diffFiles(cache: string, env: Record<string, string>, base: string, head: string): Promise<TaskDiffDto["files"]> {
  return patchFiles(await git([`--git-dir=${cache}`, "diff", ...diffArgs, base, head], { env, timeoutMs: DIFF_MS }));
}

// The files of a patch with the row and line caps of the page.
export const patchFiles = (text: string): TaskDiffDto["files"] =>
  parseDiff(text).map((f) => {
    let added = 0;
    let removed = 0;
    for (const r of f.rows) {
      if (r.kind === "add") added++;
      else if (r.kind === "del") removed++;
    }
    const rows = f.rows.slice(0, MAX_ROWS).map((r) => (r.text.length > MAX_LINE ? { ...r, text: r.text.slice(0, MAX_LINE) } : r));
    return { path: f.path, oldPath: f.oldPath, binary: f.binary, added, removed, rows, more: f.rows.length - rows.length };
  });
